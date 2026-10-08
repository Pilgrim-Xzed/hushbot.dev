import { randomUUID } from "node:crypto";
import type {
  BotEvent,
  ComputerSurface,
  MessageBlock,
  ScheduleEffort,
  Skill,
} from "@hush/contracts";
import { SCHEDULE_OPTION_DEFAULTS, toolLabel } from "@hush/contracts";
import type { AgentHistoryMessage, AgentRuntime, AgentToolResult } from "./agent.js";
import type { AgentMailProvider } from "./agent-mail.js";
import { wireMessage } from "./chat.js";
import type { ChatImageStore } from "./chat-images.js";
import { CHAT_IMAGE_MAX_BYTES } from "./chat-images.js";
import type {
  BotComputer,
  ComputerAction,
  ComputerProvider,
  ComputerProviders,
} from "./computer.js";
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
import type { Bot, Message, Run } from "./domain.js";
import { requireEntitlement } from "./entitlements.js";
import type { BotEvents } from "./events.js";
import { agentInstructions } from "./instructions.js";
import { isLocalGrantActive } from "./local-grant.js";
import type { BotLocks } from "./locks.js";
import { executeMailTool, isMailToolName, mailToolDefs } from "./mail-tools.js";
import { clampRunError } from "./redact.js";
import type { Repos } from "./repos.js";
import { executeSkillTool, isSkillToolName, skillToolDefs } from "./skill-tools.js";
import { enabledSkills } from "./skills.js";
import type { SpaceToolRun } from "./space-tools.js";
import { executeSpaceTool, isSpaceToolName, spaceToolDefs } from "./space-tools.js";

const PROGRESS_FLUSH_MS = 50;
const MAX_SHARED_IMAGES_PER_RUN = 3;
const STOP_WAIT_MS = 5_000;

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
  /** The model every other bot runs on. */
  runtime: AgentRuntime;
  /** The model Confidential bots run on: private inference only, never `runtime`. */
  privateRuntime: AgentRuntime;
  computers: ComputerProviders | null;
  /**
   * The owner's own machine, resolved independently of computerType and gated
   * by a per-bot grant. Null when the host backend is off.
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
  progressFlushMs?: number;
  /** False for atomic-reply clients; the provider stream and final buffer still run normally. */
  emitTextProgress?: boolean;
  /** Explicit owner-requested captures only; never the routine model observations. */
  images?: ChatImageStore;
  /** Optional read-only shared inbox; provider responses remain transient tool data. */
  mailProvider?: AgentMailProvider | null;
}

export interface RunExecutor {
  /** Fire-and-forget; failures end up on the run record, never thrown. */
  start(runId: string): void;
  /** Aborts the bot's active run. True when there was one. */
  stop(botId: string): Promise<boolean>;
  /** Resolves when the given run has finished (for tests and shutdown). */
  wait(runId: string): Promise<void>;
}

interface ActiveRun {
  runId: string;
  controller: AbortController;
  finished: Promise<void>;
}

interface ToolStep {
  name: string;
  callId: string;
  label: string;
  count: number;
  status: "running" | "complete" | "error" | "stopped";
  durationMs?: number;
}

export function createRunExecutor(deps: ExecutorDeps): RunExecutor {
  const active = new Map<string, ActiveRun>();
  const finishedByRun = new Map<string, Promise<void>>();
  const flushMs = deps.progressFlushMs ?? PROGRESS_FLUSH_MS;

  const start = (runId: string): void => {
    const finished = execute(runId).catch(() => {
      // execute() already recorded the failure on the run.
    });
    const tracked = finished.finally(() => {
      if (finishedByRun.get(runId) === tracked) finishedByRun.delete(runId);
    });
    finishedByRun.set(runId, tracked);
  };

  const execute = async (runId: string): Promise<void> => {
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
      const controller = new AbortController();
      const entry: ActiveRun = {
        runId,
        controller,
        finished: finishedByRun.get(runId) ?? Promise.resolve(),
      };
      active.set(run.botId, entry);
      return { run, bot, entry, controller };
    });
    if (!claimed) return;
    try {
      await drive(claimed.run, claimed.bot, claimed.controller.signal);
    } finally {
      if (active.get(claimed.run.botId) === claimed.entry) active.delete(claimed.run.botId);
    }
  };

  const appendEvent = deps.events.append.bind(deps.events);

  const drive = async (run: Run, bot: Bot, signal: AbortSignal): Promise<void> => {
    const botId = bot.id;
    // Resolved once, so the inference recorded below is the model that ran.
    const runtime = bot.computerType === "confidential" ? deps.privateRuntime : deps.runtime;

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
    const history: AgentHistoryMessage[] = options?.freshStart
      ? []
      : all
          .slice(0, promptIndex >= 0 ? promptIndex : all.length)
          .map((message) => ({
            role: message.role === "user" ? ("user" as const) : ("assistant" as const),
            text: messageText(message),
          }))
          .filter((m) => m.text.length > 0);

    // A scheduled run told to leave the computer alone never sees or boots it.
    // The bot's own screen, on the machine it may share with its owner's other bots.
    const own = options?.useComputer === false ? null : botComputerFor(deps.computers, bot);
    const ownComputer = own?.computer ?? null;
    // Resolved independently of computerType: the owner's own machine, gated by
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

    // Concurrent tool calls share one boot of the bot's own machine, and join a
    // boot another bot on it began. A failed boot is retried once per run;
    // after that every tool call fails fast with its error. The host (local)
    // computer is never booted or idle-swept.
    let boot: Promise<void> | null = null;
    let bootFailures = 0;
    const ensureComputer = async (target: BotComputer): Promise<void> => {
      await requireEntitlement(deps, bot.userId, {
        kind: "start_computer",
        computerType: bot.computerType,
      });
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
      // Spaces and skills need no computer: no surface, no wait for the desktop, no boot.
      if (isSpaceToolName(name)) return executeSpaceTool(deps, spaceRun, name, input);
      if (isSkillToolName(name)) return executeSkillTool(skills, name, input);
      if (isMailToolName(name)) {
        const result = await executeMailTool(
          { repos: deps.repos, mailProvider: deps.mailProvider ?? null },
          botId,
          name,
          input,
        );
        return signal.aborted ? stopped() : result;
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
          await requireEntitlement(deps, bot.userId, {
            kind: "start_computer",
            computerType: bot.computerType,
          });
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

    let buffer = "";
    let pendingDelta = "";
    let lastFlush = 0;
    let progressTimer: ReturnType<typeof setTimeout> | undefined;
    let progressWrites = Promise.resolve();
    let progressFailure: unknown;
    let progressClosed = false;
    const steps: ToolStep[] = [];
    const runtimeCallIds = new Map<string, string>();
    let toolMs = 0;

    const callIdFor = (id: string): string => {
      const known = runtimeCallIds.get(id);
      if (known) return known;
      const opaque = /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : randomUUID();
      runtimeCallIds.set(id, opaque);
      return opaque;
    };

    const enqueueProgress = (): void => {
      if (progressClosed || signal.aborted || pendingDelta.length === 0) return;
      const delta = pendingDelta;
      pendingDelta = "";
      lastFlush = Date.now();
      progressWrites = progressWrites
        .then(async () => {
          if (progressClosed || signal.aborted || progressFailure) return;
          await appendEvent(botId, (seq) => ({ type: "progress", seq, runId: run.id, delta }));
        })
        .catch((error: unknown) => {
          progressFailure = error;
        });
    };

    const flushProgress = async (force: boolean): Promise<void> => {
      if (progressFailure) throw progressFailure;
      if (progressClosed) return;
      const elapsed = Date.now() - lastFlush;
      if (!force && lastFlush !== 0 && elapsed < flushMs) {
        if (pendingDelta.length > 0 && progressTimer === undefined) {
          progressTimer = setTimeout(() => {
            progressTimer = undefined;
            enqueueProgress();
          }, flushMs - elapsed);
        }
        return;
      }
      clearTimeout(progressTimer);
      progressTimer = undefined;
      enqueueProgress();
      await progressWrites;
      if (progressFailure) throw progressFailure;
    };

    const closeProgress = async (): Promise<void> => {
      progressClosed = true;
      clearTimeout(progressTimer);
      progressTimer = undefined;
      pendingDelta = "";
      // An append already in flight finishes before pruning or terminal events.
      await progressWrites;
    };

    // Single-shot: a repo failure during one finalize path must never let the
    // catch run a second one (duplicate message or contradictory terminals).
    let finalized = false;
    const finalize = async (blocks: MessageBlock[], status: Run["status"], error?: string) => {
      if (finalized) return;
      finalized = true;
      await closeProgress();
      if (progressFailure && status === "done") {
        status = "failed";
        error = errorText(progressFailure);
      }
      await deps.events.pruneTransient(botId, run.id);
      if (blocks.length > 0) {
        const message = await deps.repos.messages.append(botId, (seq) => ({
          id: randomUUID(),
          botId,
          seq,
          role: "bot" as const,
          blocks,
          runId: run.id,
          // Recorded as written; never inferred later from current config.
          inference: runtime.inference,
          createdAt: deps.now(),
        }));
        await appendEvent(botId, (seq) => ({
          type: "message.created",
          seq,
          message: wireMessage(message),
        }));
      }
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

    const builtBlocks = (finalText: string): MessageBlock[] => {
      const blocks: MessageBlock[] = [];
      if (steps.length > 0) {
        blocks.push({
          kind: "steps",
          steps: steps.map(({ name: _name, ...step }) => ({
            ...step,
            status: step.status === "running" ? "stopped" : step.status,
          })),
          ...(toolMs > 0 ? { durationMs: toolMs } : {}),
        });
      }
      const text = finalText.trim();
      if (text.length > 0) blocks.push({ kind: "text", text });
      blocks.push(...imageBlocks);
      return blocks;
    };

    // A live run is using its own computer: it is never stopped as idle
    // meanwhile. The host (local) computer is never in the boot registry.
    const release = own ? deps.boots.hold(botId, own) : undefined;
    try {
      // A queued run can outlive its plan before an executor claims it.
      await requireEntitlement(deps, bot.userId, { kind: "send", computerType: bot.computerType });
      await appendEvent(botId, (seq) => ({ type: "run.started", seq, runId: run.id }));
      let finalText = "";
      for await (const event of runtime.run({
        runId: run.id,
        system: agentInstructions(bot, {
          computer: ownComputer !== null,
          local: localComputer !== null,
          skills,
          mail: Boolean(deps.mailProvider),
        }),
        history,
        prompt,
        tools: [
          ...spaceToolDefs(),
          ...skillToolDefs(skills),
          ...(deps.mailProvider ? mailToolDefs() : []),
          ...(ownComputer || localComputer
            ? computerToolDefs({ local: localComputer !== null })
            : []),
        ],
        ...(options ? { maxSteps: SCHEDULE_EFFORT_STEPS[options.effort] } : {}),
        executeTool,
        signal,
      })) {
        if (signal.aborted) break;
        if (progressFailure) throw progressFailure;
        switch (event.type) {
          case "text":
            buffer += event.delta;
            if (deps.emitTextProgress !== false) {
              pendingDelta += event.delta;
              await flushProgress(false);
            }
            break;
          case "tool.called": {
            await flushProgress(true);
            const label = toolLabel(event.name);
            const callId = event.callId ? callIdFor(event.callId) : randomUUID();
            steps.push({ name: event.name, label, count: 1, callId, status: "running" });
            await appendEvent(botId, (seq) => ({
              type: "tool.called",
              seq,
              runId: run.id,
              name: event.name,
              callId,
            }));
            break;
          }
          case "tool.completed": {
            await flushProgress(true);
            const suppliedId = event.callId ? callIdFor(event.callId) : undefined;
            const step = steps.find(
              (candidate) =>
                candidate.status === "running" &&
                (suppliedId ? candidate.callId === suppliedId : candidate.name === event.name),
            );
            const callId = suppliedId ?? step?.callId ?? randomUUID();
            const status = event.outcome === "error" ? "error" : "complete";
            if (step) {
              step.status = status;
              step.durationMs = event.durationMs;
            } else {
              steps.push({
                name: event.name,
                label: toolLabel(event.name),
                count: 1,
                callId,
                status,
                durationMs: event.durationMs,
              });
            }
            toolMs += event.durationMs;
            await appendEvent(botId, (seq) => ({
              type: "tool.completed",
              seq,
              runId: run.id,
              name: event.name,
              callId,
              outcome: event.outcome,
              durationMs: event.durationMs,
            }));
            break;
          }
          case "done":
            finalText = event.text;
            break;
          case "error":
            throw new Error(event.message);
        }
      }
      if (signal.aborted) {
        await finalize(builtBlocks(buffer), "cancelled");
        return;
      }
      await finalize(builtBlocks(finalText || buffer || "Done."), "done");
    } catch (error) {
      if (signal.aborted) {
        await finalize(builtBlocks(buffer), "cancelled");
        return;
      }
      await finalize(builtBlocks(buffer), "failed", errorText(error));
    } finally {
      await closeProgress();
      release?.();
    }
  };

  return {
    start,
    async stop(botId) {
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
      // Bounded: an in-flight tool call can take a while to notice the abort;
      // the run still finalizes as cancelled once it returns.
      await Promise.race([
        finishedByRun.get(aborted.runId) ?? aborted.finished,
        new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS)),
      ]);
      return true;
    },
    async wait(runId) {
      await (finishedByRun.get(runId) ?? Promise.resolve());
    },
  };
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

function messageText(message: Message): string {
  return message.blocks
    .filter((block): block is Extract<MessageBlock, { kind: "text" }> => block.kind === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}
