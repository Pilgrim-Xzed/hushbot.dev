import { randomUUID } from "node:crypto";
import type {
  BotEvent,
  ComputerSurface,
  LiveRun,
  MessageBlock,
  QuestionBlock,
  ScheduleEffort,
  Skill,
  TextBlock,
  ToolBlock,
} from "@hush/contracts";
import { SCHEDULE_OPTION_DEFAULTS } from "@hush/contracts";
import type { AgentHistoryMessage, AgentRuntime, AgentToolResult } from "./agent.js";
import type { AgentMailProvider } from "./agent-mail.js";
import { historyText, messageText, wireMessage } from "./chat.js";
import type { ChatImageStore } from "./chat-images.js";
import { CHAT_IMAGE_MAX_BYTES } from "./chat-images.js";
import type { BotComputer, ComputerAction, ComputerProvider } from "./computer.js";
import { botComputerFor, isComputerGone, localComputerFor } from "./computer.js";
import type { ComputerBoots } from "./computer-boot.js";
import type { ComputerControl } from "./computer-control.js";
import type { ComputerToolSession } from "./computer-tools.js";
import {
  ASK_OWNER_TOOL,
  AskOwnerInput,
  ComputerObserveInput,
  computerToolDefs,
  computerToolTarget,
  createComputerToolSession,
  executeComputerTool,
  isComputerToolName,
} from "./computer-tools.js";
import { delegateToolDefs, executeDelegateTool, isDelegateToolName } from "./delegate-tool.js";
import type { Bot, Message, OwnerRule, Run } from "./domain.js";
import { requireEntitlement } from "./entitlements.js";
import type { BotEvents } from "./events.js";
import { agentInstructions } from "./instructions.js";
import type { LiveRuns } from "./live-runs.js";
import { isLocalGrantActive } from "./local-grant.js";
import type { BotLocks } from "./locks.js";
import { executeMailTool, isMailToolName, mailToolDefs } from "./mail-tools.js";
import { isQuestionToolName, normalizeQuestion, questionToolDefs } from "./question-tool.js";
import { clampRunError } from "./redact.js";
import type { Repos } from "./repos.js";
import { executeSkillTool, isSkillToolName, skillToolDefs } from "./skill-tools.js";
import { enabledSkills } from "./skills.js";
import type { SpaceToolRun } from "./space-tools.js";
import { executeSpaceTool, isSpaceToolName, spaceToolDefs } from "./space-tools.js";

const DELTA_FLUSH_MS = 50;
const MAX_SHARED_IMAGES_PER_RUN = 3;
const STOP_WAIT_MS = 5_000;
/** Model calls that failed before any output are retried this many times, backing off. */
export const RETRY_ATTEMPTS = 3;
const RETRY_BASE_MS = 1_000;
const RETRY_JITTER = 0.25;

/**
 * Leads a scheduled run's prompt. Volatile, so it sits in the prompt rather
 * than the system instructions, which stay stable for prompt caching.
 */
export const SCHEDULED_PROMPT_PREFIX =
  "Scheduled task (runs on its own; the owner isn't watching). Instruction:\n";

/** A scheduled run's step budget per effort. Runs the owner starts use the runtime's default. */
export const SCHEDULE_EFFORT_STEPS: Readonly<Record<ScheduleEffort, number>> = {
  low: 12,
  medium: 40,
  high: 80,
};

export interface ExecutorDeps {
  repos: Repos;
  events: BotEvents;
  /** The reply of every run in flight; shared with `chat.get` and the stream. */
  liveRuns: LiveRuns;
  /** The private model every bot runs on. */
  runtime: AgentRuntime;
  /** The cloud backend serving each owner's shared Confidential machine; null when off. */
  computers: ComputerProvider | null;
  /**
   * The owner's own machine, additive to the Confidential one and gated by a
   * per-bot grant. Null when the host backend is off.
   */
  localComputers: ComputerProvider | null;
  /** Shared with the router, so a run joins a boot its owner or bot creation began. */
  boots: ComputerBoots;
  /** Who holds each desktop; the bot's computer tools wait while its owner does. */
  control: ComputerControl;
  now: () => Date;
  /** Shared with the chat services so claim/stop/send are atomic per bot. */
  locks: BotLocks;
  /** Values that must never appear in persisted errors (e.g. the API key). */
  secrets?: readonly string[];
  /** How long streamed text is batched before it goes out live. */
  deltaFlushMs?: number;
  /** The first retry's delay; test seam. */
  retryBaseMs?: number;
  /** Explicit owner-requested captures only; never the routine model observations. */
  images?: ChatImageStore;
  /** Optional read-only shared inbox; provider responses remain transient tool data. */
  mailProvider?: AgentMailProvider | null;
}

/** What the client that sent a run's prompt can show; only the sender knows. */
export interface RunStartOptions {
  /**
   * It shows the bot's questions, so the bot may ask one. Off unless said:
   * a client from before questions would drop the question and leave the
   * reply waiting on an answer nobody can see.
   */
  questions?: boolean;
}

export interface RunExecutor {
  /** Fire-and-forget; failures end up on the run record, never thrown. */
  start(runId: string, options?: RunStartOptions): void;
  /** Aborts the bot's active run and the sub tasks it delegated. True when there was one. */
  stop(botId: string): Promise<boolean>;
  /** Resolves when the given run has finished (for tests and shutdown). */
  wait(runId: string): Promise<void>;
}

interface ActiveRun {
  runId: string;
  controller: AbortController;
  finished: Promise<void>;
}

export function createRunExecutor(deps: ExecutorDeps): RunExecutor {
  const active = new Map<string, ActiveRun>();
  const finishedByRun = new Map<string, Promise<void>>();
  /** Sub tasks each run delegated and still waits on, by run id, so stops cascade. */
  const children = new Map<string, Set<string>>();
  const flushMs = deps.deltaFlushMs ?? DELTA_FLUSH_MS;
  const retryBaseMs = deps.retryBaseMs ?? RETRY_BASE_MS;

  const start = (runId: string, options: RunStartOptions = {}): void => {
    const finished = execute(runId, options).catch(() => {
      // execute() already recorded the failure on the run.
    });
    const tracked = finished.finally(() => {
      if (finishedByRun.get(runId) === tracked) finishedByRun.delete(runId);
    });
    finishedByRun.set(runId, tracked);
  };

  const execute = async (runId: string, options: RunStartOptions): Promise<void> => {
    // Peek to learn the bot; the authoritative claim happens under the lock
    // so a concurrent stop() cannot cancel a run this driver then resurrects.
    const peek = await deps.repos.runs.findById(runId);
    if (peek?.status !== "queued") return;
    const claimed = await deps.locks.withLock(peek.botId, async () => {
      const run = await deps.repos.runs.findById(runId);
      if (run?.status !== "queued" || active.has(run.botId)) return null;
      const bot = await deps.repos.bots.findById(run.botId);
      if (!bot) return null;
      run.status = "running";
      await deps.repos.runs.update(run);
      const runtime = deps.runtime;
      // The reply shell: written now, filled at each block boundary.
      const reply = await deps.repos.messages.append(bot.id, (seq) => ({
        id: randomUUID(),
        botId: bot.id,
        seq,
        role: "bot" as const,
        blocks: [],
        runId,
        inference: runtime.inference,
        createdAt: deps.now(),
      }));
      await deps.events.append(bot.id, (seq) => ({
        type: "message.created",
        seq,
        message: wireMessage(reply),
      }));
      const live: LiveRun = { runId, message: wireMessage(reply) };
      deps.liveRuns.set(bot.id, live);
      const controller = new AbortController();
      const entry: ActiveRun = {
        runId,
        controller,
        finished: finishedByRun.get(runId) ?? Promise.resolve(),
      };
      active.set(run.botId, entry);
      return { run, bot, runtime, reply, live, entry, controller };
    });
    if (!claimed) return;
    try {
      await drive(claimed, claimed.controller.signal, options);
    } finally {
      if (active.get(claimed.run.botId) === claimed.entry) active.delete(claimed.run.botId);
    }
  };

  /** Stops every sub task `runId` still waits on; each stop is idempotent. */
  const stopChildren = async (runId: string): Promise<void> => {
    for (const childBotId of [...(children.get(runId) ?? [])]) {
      await stop(childBotId).catch(() => {});
    }
  };

  const appendEvent = deps.events.append.bind(deps.events);

  const drive = async (
    claimed: { run: Run; bot: Bot; runtime: AgentRuntime; reply: Message; live: LiveRun },
    signal: AbortSignal,
    started: RunStartOptions,
  ): Promise<void> => {
    const { run, bot, runtime, reply, live } = claimed;
    const botId = bot.id;

    const all = await deps.repos.messages.listByBot(botId).catch(() => [] as Message[]);
    const promptIndex = all.findLastIndex((m) => m.role === "user" && m.runId === run.id);
    const promptMessage = promptIndex >= 0 ? (all[promptIndex] as Message) : undefined;
    const scheduleId = promptMessage?.scheduleId;
    // A schedule fired this run on its own: nobody is there to watch or answer.
    const scheduled = scheduleId !== undefined;
    // The schedule's run options as they stand now (scoped to this bot); the
    // defaults when it was deleted since it fired. Null for the owner's runs.
    const options = scheduled
      ? ((await deps.repos.schedules.findById(botId, scheduleId).catch(() => null)) ??
        SCHEDULE_OPTION_DEFAULTS)
      : null;
    const instruction = promptMessage ? messageText(promptMessage) : "";
    const prompt = scheduled ? `${SCHEDULED_PROMPT_PREFIX}${instruction}` : instruction;
    // A fresh start still posts into the bot's one chat; the model just sees none of it.
    const turns: AgentHistoryMessage[] = options?.freshStart
      ? []
      : all
          .slice(0, promptIndex >= 0 ? promptIndex : all.length)
          .map((message) => ({
            role: message.role === "user" ? ("user" as const) : ("assistant" as const),
            text: historyText(message),
          }))
          .filter((m) => m.text.length > 0);
    // Some models refuse a conversation that opens on the bot, so whatever it
    // said before its owner's first word (a new bot's introduction) is told to
    // it as its opening, and the turns start with the owner.
    const ownerFirst = turns.findIndex((turn) => turn.role === "user");
    const history = ownerFirst < 0 ? [] : turns.slice(ownerFirst);
    const opening = turns
      .slice(0, ownerFirst < 0 ? turns.length : ownerFirst)
      .map((turn) => turn.text)
      .join("\n\n");

    // A scheduled run told to leave the computer alone never sees or boots it.
    // The bot's own screen, on the machine it shares with its owner's other bots.
    const own = options?.useComputer === false ? null : botComputerFor(deps.computers, bot);
    const ownComputer = own?.computer ?? null;
    // Additive to the bot's own screen: the owner's own machine, gated by
    // an active grant. Null when the host is off or the bot has no grant — the
    // single chokepoint that blocks any touch of the Mac without consent — and
    // always for a scheduled run, since that surface is driven only attended.
    const localComputer = scheduled
      ? null
      : localComputerFor(
          deps.localComputers,
          isLocalGrantActive(await deps.repos.localGrants.findByBot(botId).catch(() => null)),
        );
    const spaceRun: SpaceToolRun = { botId, runId: run.id, writes: 0 };
    // Loaded once: a skill turned on or off mid-run takes effect from the next run.
    const skills = await enabledSkills(deps, botId).catch(() => [] as Skill[]);
    // The owner's rules, every bot's including a task session's; likewise loaded once.
    const rules = await deps.repos.rules.listByUser(bot.userId).catch(() => [] as OwnerRule[]);
    // Only a root bot delegates: a sub task of a sub task is refused anyway.
    // Never an unattended run: its child would run attended, outside the
    // schedule's step budget and free to wait on an owner who isn't there.
    const delegation = !bot.parentBotId && !scheduled;
    // Only an owner who is watching can answer: never a scheduled run, and
    // never a sub task, whose owner reads only what it hands back. Only on a
    // client that shows the question, too.
    const asking = !bot.parentBotId && !scheduled && started.questions === true;
    // One question per reply.
    let asked = false;

    // Concurrent tool calls share one boot of the bot's own machine, and join a
    // boot another bot on it began. A failed boot is retried once per run;
    // after that every tool call fails fast with its error. The host (local)
    // computer is never booted or idle-swept.
    let boot: Promise<void> | null = null;
    let bootFailures = 0;
    const ensureComputer = async (target: BotComputer): Promise<void> => {
      await requireEntitlement(deps, bot.userId, { kind: "start_computer" });
      if (!boot) {
        const attempt: Promise<void> = deps.boots.start(botId, target).catch((error: unknown) => {
          bootFailures += 1;
          if (bootFailures === 1 && boot === attempt) boot = null;
          throw error;
        });
        boot = attempt;
      }
      await boot;
      deps.boots.touch(botId, target);
    };

    // One tool session per surface: the model acts in the pixels of whichever
    // screenshot it last saw, and the two desktops scale independently. Any
    // takeover since the last observe (on local, also a hand-back or a revoke
    // that resets the holder) makes that view stale.
    const observedGeneration: Record<ComputerSurface, number> = {
      own: deps.control.generation(botId, "own"),
      local: deps.control.generation(botId, "local"),
    };
    const makeSession = (surface: ComputerSurface): ComputerToolSession => {
      const toolSession = createComputerToolSession();
      toolSession.onActions = async (actions) => {
        for (const action of actions) {
          const event = actionEvent(action);
          if (event) await appendEvent(botId, (seq) => ({ ...event, seq, runId: run.id, surface }));
        }
        // A bot working the owner's machine keeps its hold alive.
        if (surface === "local") deps.control.touch(botId, "local");
      };
      toolSession.shouldContinue = () =>
        !signal.aborted &&
        deps.control.snapshot(botId, surface).holder === "bot" &&
        deps.control.generation(botId, surface) === observedGeneration[surface];
      return toolSession;
    };
    const sessions: Record<ComputerSurface, ComputerToolSession> = {
      own: makeSession("own"),
      local: makeSession("local"),
    };

    const stopped = (): AgentToolResult => ({
      parts: [{ type: "text", text: "Run stopped." }],
      isError: true,
    });
    const failure = (text: string): AgentToolResult => ({
      parts: [{ type: "text", text }],
      isError: true,
    });
    const errorText = (error: unknown): string =>
      clampRunError(error instanceof Error ? error.message : String(error), deps.secrets);
    const imageBlocks: Extract<MessageBlock, { kind: "image" }>[] = [];
    let sharedImageCount = 0;
    const desktopCurrent = (surface: ComputerSurface, generation: number): boolean =>
      !signal.aborted &&
      deps.control.snapshot(botId, surface).holder === "bot" &&
      deps.control.generation(botId, surface) === generation;
    const desktopChanged = (): AgentToolResult =>
      signal.aborted
        ? stopped()
        : failure("Your owner used the desktop. Observe the screen before continuing.");

    const acceptComputerResult = async (
      name: string,
      input: unknown,
      result: AgentToolResult,
      surface: ComputerSurface,
      generation: number,
    ): Promise<AgentToolResult> => {
      // A capture or file read may finish after the owner takes control. Never
      // return those late pixels or contents to the model, even after hand-back.
      if (!desktopCurrent(surface, generation)) return desktopChanged();
      if (name !== "computer_observe" || result.isError) return result;
      observedGeneration[surface] = generation;
      const request = ComputerObserveInput.safeParse(input ?? {});
      if (!request.success || !request.data.share) return result;
      const images = deps.images;
      if (!images) return failure("Screenshot sharing is unavailable. No image was attached.");
      if (sharedImageCount >= MAX_SHARED_IMAGES_PER_RUN) {
        return failure("The screenshot limit for this reply was reached. No image was attached.");
      }
      const image = result.parts.find((part) => part.type === "image");
      if (
        image?.type !== "image" ||
        image.mediaType !== "image/png" ||
        !image.width ||
        !image.height ||
        image.base64.length > Math.ceil(CHAT_IMAGE_MAX_BYTES / 3) * 4
      )
        return failure("The screenshot could not be attached.");
      sharedImageCount += 1;
      try {
        const saved = await images.put({
          botId,
          bytes: Buffer.from(image.base64, "base64"),
          mediaType: "image/png",
          width: image.width,
          height: image.height,
        });
        if (!desktopCurrent(surface, generation)) {
          await images.delete(botId, saved.id).catch(() => {});
          sharedImageCount -= 1;
          return desktopChanged();
        }
        imageBlocks.push({
          kind: "image",
          id: randomUUID(),
          imageId: saved.id,
          width: saved.width,
          height: saved.height,
          mediaType: saved.mediaType,
          alt: "Computer screenshot",
          surface,
        });
        return {
          ...result,
          parts: [...result.parts, { type: "text", text: "Screenshot attached to this reply." }],
        };
      } catch {
        sharedImageCount -= 1;
        return failure("The screenshot could not be attached. Try again.");
      }
    };

    // A run whose owner holds the desktop boots nothing and sees nothing
    // until they hand it back.
    const waitForDesktop = async (): Promise<boolean> => {
      try {
        await deps.control.waitForBot(botId, signal);
        return true;
      } catch {
        return false;
      }
    };

    /** Null once the computer runs; otherwise the boot's failure, for the bot to read. */
    const bootFailure = async (target: BotComputer): Promise<AgentToolResult | null> => {
      try {
        await ensureComputer(target);
        return null;
      } catch (error) {
        return failure(errorText(error));
      }
    };

    const askOwner = async (target: BotComputer, input: unknown): Promise<AgentToolResult> => {
      const parsed = AskOwnerInput.safeParse(input ?? {});
      if (!parsed.success) {
        return failure(
          `Invalid ${ASK_OWNER_TOOL} input: ${parsed.error.issues[0]?.message ?? "bad shape"}`,
        );
      }
      const unbooted = await bootFailure(target);
      if (unbooted) return unbooted;
      try {
        const outcome = await deps.control.requestOwner(botId, parsed.data.reason, signal);
        if (outcome === "aborted") return stopped();
        if (outcome === "timeout") {
          return failure("Your owner did not take over. Continue without it or try again later.");
        }
        return {
          parts: [
            {
              type: "text",
              text: "Your owner has finished with the desktop. Observe the screen before continuing.",
            },
          ],
        };
      } catch (error) {
        return failure(errorText(error));
      }
    };

    const executeTool = async (name: string, input: unknown): Promise<AgentToolResult> => {
      if (signal.aborted) return stopped();
      // Spaces, skills and sub tasks need no computer: no surface, no wait for the desktop, no boot.
      if (isSpaceToolName(name)) return executeSpaceTool(deps, spaceRun, name, input);
      if (isSkillToolName(name)) return executeSkillTool(skills, name, input);
      if (isDelegateToolName(name)) {
        if (!delegation) return failure(`Unknown tool: ${name}`);
        return executeDelegateTool(
          { ...deps, executor: { start, stop, wait } },
          {
            bot,
            signal,
            onChild: (childBotId) => {
              const set = children.get(run.id) ?? new Set<string>();
              set.add(childBotId);
              children.set(run.id, set);
            },
            onChildDone: (childBotId) => {
              children.get(run.id)?.delete(childBotId);
            },
          },
          input,
        );
      }
      if (isMailToolName(name)) {
        const result = await executeMailTool(
          { repos: deps.repos, mailProvider: deps.mailProvider ?? null },
          botId,
          name,
          input,
        );
        return signal.aborted ? stopped() : result;
      }
      if (isQuestionToolName(name)) {
        if (!asking) return failure(`Unknown tool: ${name}`);
        if (asked) return failure("You already asked; end your reply.");
        const parsed = normalizeQuestion(input);
        if (!parsed.ok) return failure(parsed.error);
        // Claimed before any await, so a second call in the same step is refused.
        asked = true;
        closeText();
        const block: QuestionBlock = { kind: "question", id: randomUUID(), ...parsed.question };
        blocks.push(block);
        await persist();
        publishBlock(block);
        return {
          parts: [
            {
              type: "text",
              text: "Your question is on screen. End your reply now; your owner's answer arrives as their next message.",
            },
          ],
        };
      }
      if (!(isComputerToolName(name) || name === ASK_OWNER_TOOL)) {
        return failure(`Unknown tool: ${name}`);
      }
      if (name === ASK_OWNER_TOOL && scheduled) {
        return failure("The owner isn't watching this scheduled run. Decide on your own or stop.");
      }
      // ask_owner and the shell/file tools are always the bot's own computer;
      // only observe/act may be aimed at the owner's machine.
      const surface: ComputerSurface =
        name === "computer_observe" || name === "computer_act" ? computerToolTarget(input) : "own";

      if (surface === "local") {
        if (!localComputer) return failure("Your owner's computer isn't connected.");
        // Non-blocking, unlike the bot's own desktop: the bot drives the
        // owner's machine only during the window they handed it that surface.
        if (deps.control.snapshot(botId, "local").holder !== "bot") {
          return failure(
            "You don't have control of your owner's computer. Ask them in chat to hand it to you.",
          );
        }
        const generation = deps.control.generation(botId, "local");
        try {
          await requireEntitlement(deps, bot.userId, { kind: "start_computer" });
          await localComputer.ensureRunning();
          if (!desktopCurrent("local", generation)) return desktopChanged();
          if (
            name === "computer_act" &&
            observedGeneration.local !== deps.control.generation(botId, "local")
          ) {
            return failure(
              "Your owner used their computer since you last looked. Observe it before acting.",
            );
          }
          // Only observe/act set surface "local", so name is one of those two.
          const result = await executeComputerTool(
            localComputer,
            name as "computer_observe" | "computer_act",
            input,
            sessions.local,
          );
          return await acceptComputerResult(name, input, result, "local", generation);
        } catch (error) {
          return failure(errorText(error));
        }
      }

      if (!own || !ownComputer) return failure("Your own computer isn't connected.");
      if (scheduled) {
        // Nobody hands the desktop back to an unattended run, so it never waits.
        if (deps.control.snapshot(botId, "own").holder !== "bot") {
          return failure("The owner is using the computer right now.");
        }
      } else if (!(await waitForDesktop())) {
        return stopped();
      }
      if (name === ASK_OWNER_TOOL) return askOwner(own, input);
      const generation = deps.control.generation(botId, "own");
      const unbooted = await bootFailure(own);
      if (unbooted) return unbooted;
      if (!desktopCurrent("own", generation)) return desktopChanged();
      try {
        if (
          name === "computer_act" &&
          observedGeneration.own !== deps.control.generation(botId, "own")
        ) {
          return failure(
            "Your owner used the desktop since you last looked. Observe the screen before acting.",
          );
        }
        const result = await executeComputerTool(ownComputer, name, input, sessions.own);
        return await acceptComputerResult(name, input, result, "own", generation);
      } catch (error) {
        // Only a computer that went away is worth checking on again; a failed
        // command leaves the boot as it is.
        if (isComputerGone(error)) boot = null;
        return failure(errorText(error));
      }
    };

    // The reply grows in `blocks`, shared by the stored message and the live
    // copy: prose streams into an open text block, closed at the next tool
    // call or step; tool calls are blocks of their own. The stored copy is
    // written at those boundaries only; deltas go out live and are never
    // written anywhere.
    const blocks = reply.blocks;
    live.message.blocks = blocks;
    const publishBlock = (block: MessageBlock): void => {
      deps.events.publishLive(botId, {
        type: "block.updated",
        runId: run.id,
        messageId: reply.id,
        block: structuredClone(block),
      });
    };
    const persist = async (): Promise<void> => {
      // Recorded as written; never inferred later from current config.
      reply.inference = runtime.inference;
      live.message.inference = runtime.inference;
      await deps.repos.messages.update(reply);
    };

    let current: (TextBlock & { id: string }) | null = null;
    // Prose the model sent that nobody has seen yet. The live block holds only
    // what was fanned out, so any snapshot of it plus the deltas published
    // after it adds up to the block exactly, never to more.
    let pendingDelta = "";
    let lastFlush = 0;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flushDelta = (): void => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      if (!current || pendingDelta.length === 0) return;
      const delta = pendingDelta;
      pendingDelta = "";
      lastFlush = Date.now();
      current.text += delta;
      deps.events.publishLive(botId, {
        type: "block.delta",
        runId: run.id,
        messageId: reply.id,
        blockId: current.id,
        delta,
      });
    };
    const appendText = (delta: string): void => {
      pendingDelta += delta;
      if (!current) {
        // Opened on the first visible character: a newline before a tool
        // call would otherwise leave an empty block that nothing closes.
        if (pendingDelta.trim().length === 0) return;
        pendingDelta = pendingDelta.trimStart();
        current = { kind: "text", id: randomUUID(), text: "", status: "streaming" };
        blocks.push(current);
        publishBlock(current);
      }
      const elapsed = Date.now() - lastFlush;
      if (lastFlush !== 0 && elapsed < flushMs) {
        flushTimer ??= setTimeout(flushDelta, flushMs - elapsed);
        return;
      }
      flushDelta();
    };
    /**
     * Finishes the open text block, folding in the delta never sent: the
     * closing `block.updated` carries all of it. True when there was one;
     * whitespace that opened nothing is dropped.
     */
    const closeText = (): boolean => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      const block = current;
      const unsent = pendingDelta;
      current = null;
      pendingDelta = "";
      if (!block) return false;
      block.text = (block.text + unsent).trim();
      block.status = "done";
      publishBlock(block);
      return true;
    };

    const runtimeCallIds = new Map<string, string>();
    const callIdFor = (id: string): string => {
      const known = runtimeCallIds.get(id);
      if (known) return known;
      const opaque = /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : randomUUID();
      runtimeCallIds.set(id, opaque);
      return opaque;
    };
    const toolBlocks = (): ToolBlock[] =>
      blocks.filter((block): block is ToolBlock => block.kind === "tool");

    // Single-shot: a repo failure during one finalize path must never let the
    // catch run a second one (duplicate terminals or contradictory messages).
    let finalized = false;
    const finalize = async (status: Run["status"], doneText = "", error?: string) => {
      if (finalized) return;
      finalized = true;
      closeText();
      for (const block of toolBlocks()) {
        if (block.status !== "running") continue;
        block.status = "stopped";
        publishBlock(block);
      }
      if (status === "done" && !blocks.some((block) => block.kind === "text")) {
        // A runtime that streamed nothing hands its reply over whole.
        const text = doneText.trim();
        if (text.length > 0) blocks.push({ kind: "text", id: randomUUID(), text, status: "done" });
      }
      blocks.push(...imageBlocks);
      // A question ends the reply, after anything else the reply holds.
      const question = blocks.findIndex((block) => block.kind === "question");
      if (question >= 0) blocks.push(...blocks.splice(question, 1));
      if (status === "done" && blocks.length === 0) {
        blocks.push({ kind: "text", id: randomUUID(), text: "Done.", status: "done" });
      }
      // A sub task still working for a run that is over has nobody to report to.
      await stopChildren(run.id);
      children.delete(run.id);
      // Transient events go before the terminal event, so a client resuming
      // after it never replays a settled run's desktop actions.
      await deps.events.pruneTransient(botId, run.id);
      await persist();
      await appendEvent(botId, (seq) => ({
        type: "message.updated",
        seq,
        message: wireMessage(reply),
      }));
      run.status = status;
      run.finishedAt = deps.now();
      if (error) run.error = error;
      await deps.repos.runs.update(run);
      await appendEvent(botId, (seq) =>
        status === "done"
          ? { type: "run.completed", seq, runId: run.id }
          : status === "cancelled"
            ? { type: "run.cancelled", seq, runId: run.id }
            : { type: "run.failed", seq, runId: run.id, error: error ?? "Something went wrong." },
      );
    };

    /** Waits the retry delay, or until the run is stopped. */
    const backOff = (attempt: number): Promise<void> => {
      const base = retryBaseMs * 2 ** (attempt - 1);
      const delay = Math.ceil(base + base * RETRY_JITTER * Math.random());
      deps.events.publishLive(botId, {
        type: "run.retry",
        runId: run.id,
        attempt,
        nextAt: new Date(deps.now().getTime() + delay).toISOString(),
      });
      return new Promise((resolve) => {
        if (signal.aborted) return resolve();
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, delay);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
    };

    // A live run is using its own computer: it is never stopped as idle
    // meanwhile. The host (local) computer is never in the boot registry.
    const release = own ? deps.boots.hold(botId, own) : undefined;
    try {
      // A queued run can outlive its plan before an executor claims it.
      await requireEntitlement(deps, bot.userId, { kind: "send" });
      await appendEvent(botId, (seq) => ({ type: "run.started", seq, runId: run.id }));
      const request = {
        runId: run.id,
        system: agentInstructions(bot, {
          computer: ownComputer !== null,
          local: localComputer !== null,
          skills,
          rules: rules.map(({ action, policy }) => ({ action, policy })),
          mail: Boolean(deps.mailProvider),
          delegate: delegation,
          ask: asking,
          ...(opening ? { opening } : {}),
        }),
        history,
        prompt,
        tools: [
          ...spaceToolDefs(),
          ...skillToolDefs(skills),
          ...(deps.mailProvider ? mailToolDefs() : []),
          ...(delegation ? delegateToolDefs(bot) : []),
          ...questionToolDefs({ enabled: asking }),
          ...(ownComputer || localComputer
            ? computerToolDefs({ local: localComputer !== null })
            : []),
        ],
        ...(options ? { maxSteps: SCHEDULE_EFFORT_STEPS[options.effort] } : {}),
        executeTool,
        signal,
      };
      let doneText = "";
      let attempt = 0;
      // A model call that fails before any block exists is tried again; one
      // that failed mid-reply is not, its partial blocks stay.
      while (!signal.aborted) {
        let retry = false;
        for await (const event of runtime.run(request)) {
          if (signal.aborted) break;
          switch (event.type) {
            case "text":
              appendText(event.delta);
              break;
            case "tool.called": {
              closeText();
              const callId = event.callId ? callIdFor(event.callId) : randomUUID();
              const block: ToolBlock = {
                kind: "tool",
                id: randomUUID(),
                name: event.name,
                callId,
                status: "running",
              };
              blocks.push(block);
              await persist();
              publishBlock(block);
              break;
            }
            case "tool.completed": {
              closeText();
              const suppliedId = event.callId ? callIdFor(event.callId) : undefined;
              const running = toolBlocks().find(
                (candidate) =>
                  candidate.status === "running" &&
                  (suppliedId ? candidate.callId === suppliedId : candidate.name === event.name),
              );
              const status = event.outcome === "error" ? "error" : "complete";
              let block = running;
              if (block) {
                block.status = status;
                block.durationMs = event.durationMs;
              } else {
                block = {
                  kind: "tool",
                  id: randomUUID(),
                  name: event.name,
                  callId: suppliedId ?? randomUUID(),
                  status,
                  durationMs: event.durationMs,
                };
                blocks.push(block);
              }
              await persist();
              publishBlock(block);
              break;
            }
            case "step.finished":
              if (closeText()) await persist();
              break;
            case "done":
              doneText = event.text;
              break;
            case "error":
              if (event.retryable && blocks.length === 0 && attempt < RETRY_ATTEMPTS) {
                retry = true;
                break;
              }
              throw new Error(event.message);
          }
          if (retry) break;
        }
        if (!retry) break;
        attempt += 1;
        await backOff(attempt);
      }
      await finalize(signal.aborted ? "cancelled" : "done", doneText);
    } catch (error) {
      if (signal.aborted) {
        await finalize("cancelled");
        return;
      }
      await finalize("failed", "", errorText(error));
    } finally {
      clearTimeout(flushTimer);
      // Whatever finalize managed, nothing live outlives the run.
      deps.liveRuns.delete(botId);
      release?.();
    }
  };

  const stop = async (botId: string): Promise<boolean> => {
    // Decide under the lock so a claim in flight cannot resurrect the run.
    const aborted = await deps.locks.withLock(botId, async (): Promise<ActiveRun | boolean> => {
      const entry = active.get(botId);
      if (entry) {
        entry.controller.abort();
        return entry;
      }
      // An active run with no live driver (e.g. after a restart) closes out.
      const run = await deps.repos.runs.findActiveByBot(botId);
      if (!run) return false;
      await deps.events.pruneTransient(botId, run.id);
      run.status = "cancelled";
      run.finishedAt = deps.now();
      await deps.repos.runs.update(run);
      await deps.events.append(botId, (seq) => ({
        type: "run.cancelled",
        seq,
        runId: run.id,
      }));
      return true;
    });
    if (typeof aborted === "boolean") return aborted;
    await stopChildren(aborted.runId);
    // Bounded: an in-flight tool call can take a while to notice the abort;
    // the run still finalizes as cancelled once it returns.
    await Promise.race([
      finishedByRun.get(aborted.runId) ?? aborted.finished,
      new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS)),
    ]);
    return true;
  };

  const wait = async (runId: string): Promise<void> => {
    await (finishedByRun.get(runId) ?? Promise.resolve());
  };

  return { start, stop, wait };
}

type ActionEvent = Omit<
  Extract<BotEvent, { type: "computer.action" }>,
  "seq" | "runId" | "surface"
>;

/** Where the bot pointed, never what it typed; waits are not shown. */
function actionEvent(action: ComputerAction): ActionEvent | null {
  switch (action.type) {
    case "move":
    case "click":
    case "scroll":
      return { type: "computer.action", kind: action.type, x: action.x, y: action.y };
    case "type":
    case "key":
      return { type: "computer.action", kind: action.type };
    case "wait":
      return null;
  }
}
