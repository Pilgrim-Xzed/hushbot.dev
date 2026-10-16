import { randomUUID } from "node:crypto";
import type {
  AppRequestBlock,
  BotEvent,
  ComputerSurface,
  LiveRun,
  MarketingBlock,
  MarketingItemChannel,
  MessageBlock,
  QuestionBlock,
  ScheduleEffort,
  ScheduleOutcome,
  SeoBlock,
  SeoCheck,
  SilentOutcome,
  SiteBlock,
  Skill,
  StopState,
  TextBlock,
  ToolBlock,
  WorkflowBlock,
  WorkflowPhase,
} from "@hush/contracts";
import {
  CMO_BROWSER_CHANNELS,
  cmoSetupInstruction,
  destinationAcceptsChannel,
  findCmoSlot,
  isAutopilotScope,
  MARKETING_ITEM_CHANNELS,
  productSiteHost,
  SCHEDULE_OPTION_DEFAULTS,
  SCOPE_RULES,
  slotInstructionChannels,
  WORKFLOW_BRIEF_PHASE,
  WORKFLOW_SITE_PHASE,
  WORKFLOW_STEPS_MAX,
  WorkflowBlockSchema,
} from "@hush/contracts";
import type {
  AgentHistoryMessage,
  AgentRuntime,
  AgentRuntimeEvent,
  AgentToolResult,
  DoneReason,
} from "./agent.js";
import type { AgentMailProvider } from "./agent-mail.js";
import { appRequestTask, pendingAppRequestForSchedule, storedAppAnswer } from "./app-answer.js";
import { appRequestToolDefs, normalizeAppRequest, REQUEST_APP_TOOL } from "./app-request-tool.js";
import type { AutopilotDeps } from "./autopilot-service.js";
import { autopilotSettings, autopilotView, regateReturned } from "./autopilot-service.js";
import type { BotTemplateContext } from "./bot-templates.js";
import { botTemplateContext, isBriefUnset } from "./bot-templates.js";
import { threadContext } from "./bot-threads.js";
import type { BrowserActivityRun } from "./browser-activity.js";
import {
  browserActivityToolDefs,
  executeBrowserActivityTool,
  isBrowserActivityToolName,
} from "./browser-activity.js";
import { closeStrandedRun, messageText, modelHistoryText, wireMessage } from "./chat.js";
import type { ChatImageStore } from "./chat-images.js";
import { CHAT_IMAGE_MAX_BYTES } from "./chat-images.js";
import { cmoAutopilotSetup, savedSetupPage } from "./cmo-autopilot-setup.js";
import type { DigestAutopilot } from "./cmo-digest.js";
import { slotWork } from "./cmo-digest.js";
import { cmoTimeZone, ensureCmoSlots, planChannelSkills } from "./cmo-slots.js";
import {
  CodingWorkflowError,
  cancelCodingTask,
  getCodingTask,
  getCodingWorkspace,
  startCodingTask,
} from "./coding.js";
import type { CodingRunner } from "./coding-runner.js";
import {
  CODE_TASK_TOOL,
  CodeCancelInput,
  CodeStatusInput,
  CodeTaskInput,
  codingTaskReceipt,
  codingToolDefs,
} from "./coding-tools.js";
import type { BotComputer, ComputerAction, ComputerProvider } from "./computer.js";
import { botComputerFor, isComputerGone, localComputerFor } from "./computer.js";
import type { ComputerBoots } from "./computer-boot.js";
import type { ComputerControl } from "./computer-control.js";
import {
  ComputerSignInRequiredError,
  effectiveComputerControl,
  finishComputerSignIn,
  PRIVATE_SIGN_IN_NOTICE,
  withComputerAccess,
} from "./computer-signin.js";
import type { ComputerToolSession } from "./computer-tools.js";
import {
  ASK_OWNER_TOOL,
  AskOwnerDuringChallengeInput,
  AskOwnerInput,
  ComputerObserveInput,
  computerToolDefs,
  computerToolTarget,
  createComputerToolSession,
  executeComputerTool,
  HANDS_OFF_ACT_REFUSAL,
  HUMAN_CHECK_EXHAUSTED,
  HUMAN_CHECK_HANDOFF_LIMIT,
  HUMAN_CHECK_REASON,
  HUMAN_CHECK_TIMEOUT,
  isComputerToolName,
  OBSERVE_BEFORE_ACTING,
} from "./computer-tools.js";
import type { ConnectionDeps } from "./connections.js";
import { listConnections } from "./connections.js";
import type { Critic } from "./critic.js";
import { voiceLearnedLines } from "./critic.js";
import type { DelegateRun } from "./delegate-tool.js";
import {
  delegateToolDefs,
  executeDelegateTool,
  isDelegateToolName,
  SCHEDULED_DELEGATES_MAX,
  scheduledChildBudget,
} from "./delegate-tool.js";
import type { Bot, Message, OwnerRule, Run } from "./domain.js";
import type { DraftLintBrand } from "./draft-lint.js";
import { requireEntitlement, SubscriptionRequiredError } from "./entitlements.js";
import type { BotEvents } from "./events.js";
import { GATHER_TASK, isGatherSession } from "./gather-identity.js";
import { growthDigest } from "./growth-digest.js";
import type { AutopilotOn } from "./instructions.js";
import { agentInstructions, autopilotSummary } from "./instructions.js";
import type { SiteSnapshotQueue } from "./item-tools.js";
import {
  draftGrantDestinations,
  executeItemTool,
  isItemToolName,
  itemToolDefs,
} from "./item-tools.js";
import { siteSnapshotJob } from "./jobs/site-snapshot.js";
import type { LiveRuns } from "./live-runs.js";
import { isLocalGrantActive } from "./local-grant.js";
import type { BotLocks } from "./locks.js";
import { createBotLocks } from "./locks.js";
import { executeMailTool, isMailToolName, mailToolDefs } from "./mail-tools.js";
import { activeStandingGrants, brandFromMessages } from "./marketing-items.js";
import { isMarketingToolName, marketingToolDefs, normalizeMarketing } from "./marketing-tool.js";
import type { ProposalReviewContext, PublishCard } from "./proposal-review.js";
import { createCriticMemory, reviewPublishCopy } from "./proposal-review.js";
import { isQuestionToolName, normalizeQuestion, questionToolDefs } from "./question-tool.js";
import { clampRunError } from "./redact.js";
import type { Repos } from "./repos.js";
import type { BriefMirror, ResearchPage } from "./research.js";
import {
  crawlForBrief,
  createBriefMirror,
  researchPrompt,
  sanitizeWorkflow,
  settleWorkflow,
} from "./research.js";
import type {
  FailureClass,
  RunConclusionEvidence,
  RunInteraction,
  StopCause,
} from "./run-outcome.js";
import { deriveOutcome } from "./run-outcome.js";
import type { SafeFetch } from "./safe-fetch.js";
import { MISSED_GRACE_MS, previousOccurrence } from "./schedules.js";
import { seoScheduleId } from "./seo-schedule.js";
import {
  executeSeoTool,
  isSeoToolName,
  PRESENT_SEO_TOOL,
  PresentSeoInput,
  seoToolDefs,
} from "./seo-tools.js";
import { executeSkillTool, isSkillToolName, skillToolDefs } from "./skill-tools.js";
import { enabledSkills } from "./skills.js";
import type { SpaceToolRun } from "./space-tools.js";
import { executeSpaceTool, isSpaceToolName, spaceToolDefs } from "./space-tools.js";

const MAX_SHARED_IMAGES_PER_RUN = 3;
const STOP_WAIT_MS = 5_000;
/** Model calls that failed before any output are retried this many times, backing off. */
export const RETRY_ATTEMPTS = 3;
const RETRY_BASE_MS = 1_000;
const RETRY_JITTER = 0.25;
/** No model holds two billion tokens: a count past this is nonsense, never stored. */
const CONTEXT_TOKENS_MAX = 2 ** 31 - 1;
/** The SEO checks the server runs before a change is presented: scope, size, and syntax or metadata. */
const SEO_STRUCTURAL_CHECKS: ReadonlySet<SeoCheck["id"]> = new Set([
  "scope",
  "size",
  "json",
  "html",
  "xml",
]);

/**
 * Leads a scheduled run's prompt. Volatile, so it sits in the prompt rather
 * than the system instructions, which stay stable for prompt caching.
 */
export const SCHEDULED_PROMPT_PREFIX =
  "Scheduled task (runs on its own; the owner isn't watching). Instruction:\n";

/**
 * A client from before silent outcomes shows a silent reply as a bot bubble
 * with this sentence, so the sentence stays in the reply for one release; a
 * current client hides any reply that carries an outcome, words or not.
 * Switch off with the release after this one ships.
 */
export const LEGACY_SILENT_TEXT = true;
export const SILENT_SENTENCES: Readonly<Record<SilentOutcome, string>> = {
  nothing_due: "Nothing due. No model or computer used.",
  paused: "Recurring work is paused. Nothing ran.",
  changed: "This scheduled task changed. No model or computer used.",
  waiting_app: "Waiting for your app request. No model or computer used.",
};

/**
 * What a run's end writes on its schedule: a silent outcome, a stop on the
 * computer, else "failed" for a run that failed, else nothing (the firing's
 * "ran" stands). A function, so the union is not narrowed by what the
 * closures above assign out of the type checker's sight.
 */
function scheduleOutcomeOf(
  silent: SilentOutcome | null,
  blocked: "human_check" | "needs_owner" | "runtime_outdated" | null,
  failed: boolean,
): ScheduleOutcome | null {
  return silent ?? blocked ?? (failed ? "failed" : null);
}

/**
 * A run's step budget per effort: a scheduled run's own, or the one its owner
 * picked for a reply. Owner runs without one use the runtime's default.
 */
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
  /** The default model: scheduled runs, sub tasks, and owner runs that pick none. */
  runtime: AgentRuntime;
  /**
   * The runtime for a model an owner picked; undefined for one not on offer,
   * which then runs on the default.
   */
  runtimeFor?: (model: string) => AgentRuntime | undefined;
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
  /** The first retry's delay; test seam. */
  retryBaseMs?: number;
  /** Explicit owner-requested captures only; never the routine model observations. */
  images?: ChatImageStore;
  /** Optional read-only shared inbox; provider responses remain transient tool data. */
  mailProvider?: AgentMailProvider | null;
  /** Takes the jobs a CMO run asks for; absent, site_snapshot says it is unavailable. */
  jobs?: SiteSnapshotQueue | null;
  /**
   * Reads a publish card's copy before the owner does, in attended runs;
   * absent or null, the deterministic lint is the only check.
   */
  critic?: Critic | null;
  /**
   * Reads the owner's site ahead of a research run (the SSRF-guarded fetch);
   * absent or null, the workflow has only its Brief phase and the bot reads
   * the site with its own computer.
   */
  fetch?: SafeFetch | null;
  /** The connections hub, for the autopilot gate; absent or null where none runs. */
  connections?: ConnectionDeps | null;
  codingRunner?: CodingRunner | null;
}

/** A server-captured mandate passed from a scheduled parent to its child. */
export interface ScheduledRunScope {
  scheduleId: string;
  instruction: string;
  useComputer: boolean;
}

/**
 * What the client that sent a run's prompt can show, and what its owner
 * chose for the reply; only the sender knows.
 */
export interface RunStartOptions {
  /** Internal caller requests an isolated prompt; never inferred from client content. */
  freshStart?: boolean;
  /**
   * It shows the bot's questions, so the bot may ask one. Off unless said:
   * a client from before questions would drop the question and leave the
   * reply waiting on an answer nobody can see.
   */
  questions?: boolean;
  /** This client can render native product-marketing review cards. */
  marketingCards?: boolean;
  /** Client can render contextual browser app requests and respond durably. */
  appRequests?: boolean;
  /** The model the owner picked for this reply; the default when absent or not on offer. */
  model?: string;
  /** The owner's effort for this reply: its step budget and reasoning. Absent keeps the runtime's. */
  effort?: ScheduleEffort;
  /**
   * The owner isn't waiting to review: no question or marketing card, the
   * bot decides those itself. Sign-ins, passwords, codes and human checks
   * still go to the owner.
   */
  autoApprove?: boolean;
  /**
   * A scheduled sub task's share of its parent's step budget, set by the
   * delegate tool; ignored for any other run.
   */
  maxSteps?: number;
  /**
   * Server-only snapshot from the delegate tool, never model or client input.
   * Scheduled CMO children without it (including restart recovery) fail closed.
   */
  scheduleScope?: ScheduledRunScope;
}

/**
 * What a stop found. "stopped": the run and every sub task it delegated
 * settled within the wait, and the run's row is closed. "stopping": the abort
 * is delivered and durable, but a tool call (the run's or a sub task's) is
 * still settling; `run.cancelled` follows once it returns. "idle": nothing was active.
 */
export interface StopResult {
  state: StopState;
  runId?: string;
}

export interface RunExecutor {
  /** Fire-and-forget; failures end up on the run record, never thrown. */
  start(runId: string, options?: RunStartOptions): void;
  /**
   * Aborts the bot's active run and the sub tasks it delegated, waiting a
   * bounded time for them to settle. Idempotent. `cause`: who stopped it, the
   * owner unless a parent did.
   */
  stop(
    botId: string,
    cause?: Exclude<StopCause, "paused" | "runtime_outdated">,
  ): Promise<StopResult>;
  /** Resolves when the given run has finished (for tests and shutdown). */
  wait(runId: string): Promise<void>;
}

interface ActiveRun {
  runId: string;
  /** The claimed row, the same object the driver writes, so a stop request and the terminal write land on one record. */
  run: Run;
  controller: AbortController;
  finished: Promise<void>;
  /** The stop request's write (stopRequestedAt, run.stopping); never rejects. Finalize lets it land before its own writes. */
  stopping?: Promise<void>;
  /** Why it was aborted, set before the abort; absent means the owner stopped it. */
  cause?: StopCause;
}

export function createRunExecutor(deps: ExecutorDeps): RunExecutor {
  const active = new Map<string, ActiveRun>();
  // One computer task per bot at a time, as one screen takes one driver. A
  // bot's run lives in this one process (`active`), so an in-process lock is
  // the whole truth; the owner's key in `deps.locks` spans processes.
  const computerTurns = createBotLocks();
  const finishedByRun = new Map<string, Promise<void>>();
  /** Sub tasks each run delegated and still waits on, by run id, so stops cascade. */
  const children = new Map<string, Set<string>>();
  const retryBaseMs = deps.retryBaseMs ?? RETRY_BASE_MS;

  const start = (runId: string, options: RunStartOptions = {}): void => {
    // One driver per run: a second start (a replayed send, a boot replay, a recovered
    // chat) must not replace the promise stop() and wait() track.
    if (finishedByRun.has(runId)) return;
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
      // A shelved task runs nothing; a stray queued run stays visible until stopped or reconciled.
      if (!bot || bot.archivedAt) return null;
      run.status = "running";
      await deps.repos.runs.update(run);
      // A scheduled run uses its schedule's model (the owner set it there, not
      // on a reply); the prompt is the latest message while the run is queued.
      // A scheduled sub task follows its root bot's schedule.
      const prompt = await deps.repos.messages.findLatestByBot(bot.id).catch(() => null);
      const scheduleId = prompt?.runId === runId ? prompt.scheduleId : undefined;
      const model = scheduleId
        ? (
            await deps.repos.schedules
              .findById(bot.parentBotId ?? bot.id, scheduleId)
              .catch(() => null)
          )?.model
        : options.model;
      const runtime = (model ? deps.runtimeFor?.(model) : undefined) ?? deps.runtime;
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
        run,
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
      // A driver a stop ended without its terminal write (a repo failure in finalize, or a throw
      // before its try) leaves the row active with nobody to drive it: closed out as the stop's,
      // whenever the driver ends, inside a Stop's wait or long after it.
      const cause = claimed.entry.cause;
      if (cause) await closeOutStopped(claimed.run.botId, runId, cause).catch(() => {});
    }
  };

  /** Closes out a stopped run whose driver has ended, if its row is still active. */
  const closeOutStopped = (botId: string, runId: string, cause: StopCause): Promise<void> =>
    deps.locks.withLock(botId, async () => {
      if (active.get(botId)?.runId === runId) return;
      const row = await deps.repos.runs.findById(runId);
      if (row?.status === "queued" || row?.status === "running")
        await closeStrandedRun(deps, row, cause);
    });

  /**
   * Stops every sub task `runId` still waits on; each stop is idempotent. Returns the runs still
   * settling when their stops answered: a child's run id, or null for a stop that failed.
   */
  const stopChildren = async (runId: string): Promise<(string | null)[]> => {
    const settling: (string | null)[] = [];
    for (const childBotId of [...(children.get(runId) ?? [])]) {
      const result = await stop(childBotId, "parent_stop").catch(
        (): StopResult => ({ state: "stopping" }),
      );
      if (result.state === "stopping") settling.push(result.runId ?? null);
    }
    return settling;
  };

  const appendEvent = deps.events.append.bind(deps.events);

  const drive = async (
    claimed: {
      run: Run;
      bot: Bot;
      runtime: AgentRuntime;
      reply: Message;
      live: LiveRun;
      entry: ActiveRun;
    },
    signal: AbortSignal,
    started: RunStartOptions,
  ): Promise<void> => {
    const { run, bot, runtime, reply, live, entry } = claimed;
    const botId = bot.id;

    const all = await deps.repos.messages.listByBot(botId).catch(() => [] as Message[]);
    const promptIndex = all.findLastIndex((m) => m.role === "user" && m.runId === run.id);
    const promptMessage = promptIndex >= 0 ? (all[promptIndex] as Message) : undefined;
    const scheduleId = promptMessage?.scheduleId;
    // A schedule fired this run on its own: nobody is there to watch or answer.
    const scheduled = scheduleId !== undefined;
    const autopilotSetup = !scheduled && cmoAutopilotSetup(all, bot);
    let setupComplete = false;
    let presentingMarketing = false;
    const seoScheduled = scheduled && scheduleId === seoScheduleId(bot.parentBotId ?? botId);
    // The schedule's run options as they stand now (scoped to the root bot,
    // whose schedule a sub task inherits); the defaults when it was deleted
    // since it fired. Null for the owner's runs.
    const options = scheduled
      ? ((await deps.repos.schedules
          .findById(bot.parentBotId ?? botId, scheduleId)
          .catch(() => null)) ?? SCHEDULE_OPTION_DEFAULTS)
      : null;
    const scheduleScope: ScheduledRunScope | undefined = !scheduled
      ? undefined
      : bot.parentBotId
        ? started.scheduleScope && { ...started.scheduleScope }
        : options && "id" in options
          ? {
              scheduleId: options.id,
              instruction: options.instruction,
              useComputer: options.useComputer,
            }
          : undefined;
    const scheduleScopeCurrent = async (): Promise<boolean> => {
      if (!scheduleScope || scheduleScope.scheduleId !== scheduleId) return false;
      const current = await deps.repos.schedules.findById(
        bot.parentBotId ?? botId,
        scheduleScope.scheduleId,
      );
      return Boolean(
        current?.enabled &&
          current.instruction === scheduleScope.instruction &&
          current.useComputer === scheduleScope.useComputer,
      );
    };
    const instruction = promptMessage ? messageText(promptMessage) : "";
    const prompt = scheduled ? `${SCHEDULED_PROMPT_PREFIX}${instruction}` : instruction;
    // A research run: the owner handed their root CMO bot a website. The
    // reply opens on a workflow block the server keeps, and the model's
    // prompt carries what the server read.
    const siteBlock = promptMessage?.blocks.find(
      (block): block is SiteBlock => block.kind === "site",
    );
    const researchUrl =
      siteBlock && !scheduled && bot.templateId === "cmo" && !bot.parentBotId
        ? siteBlock.url
        : null;
    // A fresh start still posts into the bot's one chat; the model just sees none of it.
    // A silent occurrence said nothing, so the model never reads one.
    const gatherSession = isGatherSession(bot);
    const freshStart = gatherSession || started.freshStart === true || options?.freshStart === true;
    const thread = freshStart
      ? {
          identity: gatherSession ? { ...bot, name: "Gather", task: GATHER_TASK } : bot,
          history: [],
        }
      : await threadContext(deps, bot);
    const turns: AgentHistoryMessage[] = freshStart
      ? []
      : [
          ...thread.history,
          ...all
            .slice(0, promptIndex >= 0 ? promptIndex : all.length)
            .filter((message) => message.outcome === undefined)
            .map((message) => ({
              role: message.role === "user" ? ("user" as const) : ("assistant" as const),
              text: modelHistoryText(message),
            }))
            .filter((m) => m.text.length > 0),
        ];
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
    const own =
      seoScheduled || options?.useComputer === false ? null : botComputerFor(deps.computers, bot);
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
    let template: BotTemplateContext | undefined;
    // The CMO bot's ledger tools, decided once the template is known (below):
    // reading and the snapshot on every CMO run; a receipt only where the bot
    // posts itself, so an unattended run without a browser never writes one.
    let ledger = false;
    let receipts = false;
    // The CMS destinations a scheduled root run may draft at under a grant, by name.
    let drafts: string[] = [];
    // A scheduled root CMO run cannot show a card: it proposes into the owner's Feed.
    let propose = false;
    // The owner's zone the propose tools count their days in; UTC when none is known.
    let proposeZone: string | undefined;
    // Connected destinations an attended run may name on a publish card, with their channels.
    let destinations: { id: string; name: string; channels: MarketingItemChannel[] }[] = [];
    const spaceRun: SpaceToolRun = {
      botId,
      runId: run.id,
      writes: 0,
      savedPages: new Map(),
    };
    // Loaded once: a skill turned on or off mid-run takes effect from the next run.
    const skills = await enabledSkills(deps, botId).catch(() => [] as Skill[]);
    // The owner's rules, every bot's including a task session's; likewise loaded once.
    const rules = await deps.repos.rules.listByUser(bot.userId).catch(() => [] as OwnerRule[]);
    // Only a root bot delegates: a sub task of a sub task is refused anyway.
    // A scheduled run's children inherit its schedule, so they run unattended
    // too, on a share of its budget, at most SCHEDULED_DELEGATES_MAX of them.
    const delegation = !bot.parentBotId && !seoScheduled;
    // An owner who chose not to wait gets neither a question nor a review:
    // the bot decides those itself. Sign-ins still go to them.
    const autoApprove = !scheduled && started.autoApprove === true;
    // Only an owner who is watching can answer: never a scheduled run, and
    // never a sub task, whose owner reads only what it hands back. Only on a
    // client that shows the question, too.
    const asking = !bot.parentBotId && !scheduled && started.questions === true && !autoApprove;
    const appRequests =
      !bot.parentBotId &&
      ownComputer !== null &&
      ((!scheduled && started.appRequests === true) ||
        (scheduled &&
          bot.templateId === "cmo" &&
          options !== null &&
          "id" in options &&
          options.enabled));
    const marketing =
      !bot.parentBotId &&
      !scheduled &&
      !autoApprove &&
      started.marketingCards === true &&
      skills.some((skill) => skill.id === "product_marketing");
    const seo = !bot.parentBotId && bot.templateId === "cmo";
    const seoPresent = seo && (started.marketingCards === true || Boolean(scheduled));
    // A scheduled run's own effort; otherwise the owner's pick for this reply, if any.
    const effort = options ? options.effort : started.effort;
    // The step budget: a scheduled sub task's share from its parent, else the effort's.
    const budget =
      scheduled && bot.parentBotId && started.maxSteps
        ? started.maxSteps
        : effort
          ? SCHEDULE_EFFORT_STEPS[effort]
          : undefined;
    let scheduledChildren = 0;
    // Who the owner's posts speak for, from the chat as it stands: Reddit copy must say so.
    const brand = brandFromMessages(all);
    // The journal's pacing context (zone, quiet hours, lint), built on the first journal call.
    let browserRun: Pick<BrowserActivityRun, "timeZone" | "quiet" | "lint"> | undefined;
    const lintBrand: DraftLintBrand = {
      ...(brand.product ? { product: brand.product } : {}),
      ...(brand.siteUrl ? { host: new URL(brand.siteUrl).hostname.replace(/^www\./, "") } : {}),
    };
    // A slot's schedule as it stands: the owner's zone counts the propose tools' days.
    const slotSchedule = options && "slot" in options && options.slot ? options : null;
    const templateSlot = slotSchedule?.slot ? findCmoSlot(slotSchedule.slot) : null;
    const feedPreparation = Boolean(templateSlot && !templateSlot.browserExecution);
    // A question or marketing card is the one terminal interaction for this reply.
    let interaction: RunInteraction | null = null;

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
    let computerEventSeq = 0;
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
    // Preserve run context on the wire; it no longer disables browser input.
    sessions.own.unattended = scheduled || autoApprove;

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

    // Human checks the run has handed to its owner: past the limit, the task ends.
    let humanCheckHandoffs = 0;
    // What stopped a scheduled run for its owner, written on its schedule once the run is over.
    let blocked: "human_check" | "needs_owner" | "runtime_outdated" | null = null;
    // The run itself failed (a model or computer error): its schedule says so.
    let failed = false;
    // Why a scheduled run had nothing to say; recorded, never spoken.
    let silent: SilentOutcome | null = null;
    // Why the runtime said it was done; null until it does.
    let doneReason: DoneReason | null = null;
    // What the card the run ended on vouches for (present_seo: its change's structural checks).
    let verdict: "check" | null = null;
    // A scheduled run's computer call was refused for a sign-in (one the site requires, or the
    // owner's private one in progress) and no call has been let through since: only the owner
    // can clear it. Unlike `blocked` (the schedule row's word), a plain ask_owner refusal, an app
    // request or an SEO connect card never sets it.
    let signInBlocked = false;
    // A sub task this run delegated settled short of achieved: the run's own words cannot vouch for it.
    let delegateShort = false;
    // The error the runtime itself threw, so the failure says so.
    let runtimeThrow: { error: unknown } | null = null;
    // An error one of this run's own tool handlers threw: a runtime that passes it on did not cause it.
    let toolThrow: { error: unknown } | null = null;
    const failureClass = (error: unknown): FailureClass =>
      error instanceof SubscriptionRequiredError
        ? "entitlement"
        : runtimeThrow?.error === error && toolThrow?.error !== error
          ? "provider"
          : "internal";
    /**
     * Ends the run from inside a tool, with the harness's own cause: recurring
     * work was paused or switched off, or the computer's runtime refused the
     * slot's input. Never the owner's Stop, which the run did not get.
     */
    const abortWith = (cause: "paused" | "runtime_outdated"): void => {
      const entry = active.get(botId);
      if (!entry) return;
      entry.cause ??= cause;
      entry.controller.abort();
    };
    const abortPaused = (): void => abortWith("paused");
    // What the critic said this run, by copy: each is judged once, and only a PASS vouches.
    const criticMemory = createCriticMemory();
    /** The lint and the critic over publish copy, the same for a card and a proposal. */
    const reviewCopy = (card: PublishCard, again: ProposalReviewContext["again"]) =>
      reviewPublishCopy(
        { critic: deps.critic ?? null },
        {
          voice: { neverSay: template?.neverSay ?? [] },
          ...(template?.facts ? { facts: template.facts } : {}),
          brand: lintBrand,
          ...(template?.brief ? { brief: template.brief } : {}),
          learned: () => voiceLearnedLines(deps, bot),
          again,
          signal,
        },
        card,
        criticMemory,
      );
    const computerAccess = async (
      work: () => Promise<AgentToolResult>,
    ): Promise<AgentToolResult> => {
      let addedImages: typeof imageBlocks = [];
      try {
        // One computer task per bot at a time, inside the owner's shared key:
        // other bots' tasks run alongside; a private sign-in drains them all.
        return await computerTurns.withLock(botId, () =>
          withComputerAccess(deps, bot.userId, async () => {
            // No sign-in holds the computer now: an earlier refusal no longer waits on the owner.
            // A hold begins only once this shared side drains, so a later refusal sets it again.
            signInBlocked = false;
            // A private hold may have begun and ended in other API processes
            // between tools. Its persisted event invalidates old screenshots even
            // after the live hold row is gone; read only the new event suffix.
            const events = await deps.events.listSince(botId, computerEventSeq);
            for (const event of events) {
              computerEventSeq = Math.max(computerEventSeq, event.seq);
              if (event.type === "computer.control" && event.control.signIn) {
                observedGeneration.own = -1;
                observedGeneration.local = -1;
              }
              // A machine any process announced off or starting (a restart,
              // a reset, an idle stop) shows nothing the bot has seen; a bot
              // that has looked at nothing yet has no view to lose.
              if (
                event.type === "computer.status" &&
                event.surface === "own" &&
                event.status.state !== "running" &&
                sessions.own.observed
              ) {
                observedGeneration.own = -1;
              }
            }
            const before = new Set(imageBlocks.map((image) => image.id));
            try {
              return await work();
            } finally {
              addedImages = imageBlocks.filter((image) => !before.has(image.id));
            }
          }),
        );
      } catch (error) {
        // A failed durable post-check rejects the whole observation, including
        // an explicit screenshot provisionally attached inside the operation.
        for (const image of addedImages) {
          const index = imageBlocks.findIndex((block) => block.id === image.id);
          if (index >= 0) imageBlocks.splice(index, 1);
          sharedImageCount = Math.max(0, sharedImageCount - 1);
          await deps.images?.delete(botId, image.imageId).catch(() => {});
        }
        if (error instanceof ComputerSignInRequiredError && scheduled) {
          blocked = "needs_owner";
          signInBlocked = true;
        }
        return failure(errorText(error));
      }
    };
    const askOwner = async (target: BotComputer, input: unknown): Promise<AgentToolResult> => {
      // A human check on the bot's screen is the owner's to pass: the request
      // says so, and the model need not find words for it.
      const challenge = sessions.own.challenge;
      const invalid = (error: { issues: { message: string }[] }): AgentToolResult =>
        failure(`Invalid ${ASK_OWNER_TOOL} input: ${error.issues[0]?.message ?? "bad shape"}`);
      let reason: string;
      if (challenge) {
        const parsed = AskOwnerDuringChallengeInput.safeParse(input ?? {});
        if (!parsed.success) return invalid(parsed.error);
        reason = parsed.data.reason || HUMAN_CHECK_REASON;
        if (humanCheckHandoffs >= HUMAN_CHECK_HANDOFF_LIMIT) return failure(HUMAN_CHECK_EXHAUSTED);
        humanCheckHandoffs += 1;
      } else {
        const parsed = AskOwnerInput.safeParse(input ?? {});
        if (!parsed.success) return invalid(parsed.error);
        reason = parsed.data.reason;
      }
      // The boot runs outside the lock; asking observes nothing, so one hold
      // check after it stands in for the access boundary.
      const unbooted = await bootFailure(target);
      if (unbooted) return unbooted;
      if (
        (await effectiveComputerControl(deps, { userId: bot.userId, botId, surface: "own" })).signIn
      ) {
        return failure(PRIVATE_SIGN_IN_NOTICE);
      }
      try {
        const outcome = await deps.control.requestOwner(
          botId,
          reason,
          signal,
          undefined,
          challenge ? "human-check" : undefined,
        );
        if (outcome === "aborted") return stopped();
        if (outcome === "timeout") {
          return failure(
            challenge
              ? HUMAN_CHECK_TIMEOUT
              : "Your owner did not take over. Continue without it or try again later.",
          );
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
      if (
        seoScheduled &&
        (!(await deps.repos.seo.binding(bot.parentBotId ?? botId))?.data.autopilot.enabled ||
          !(await deps.repos.schedules.findById(bot.parentBotId ?? botId, scheduleId))?.enabled)
      ) {
        abortPaused();
        return stopped();
      }
      if (ledger && scheduled) {
        const paused = await deps.repos.marketingAutopilot.find(bot.parentBotId ?? botId);
        // Paused work stops every scheduled run; paused publishing stops a
        // browser slot too, which publishes as it goes, not at its start only.
        if (paused?.workPausedAt || (templateSlot?.browserExecution && paused?.pausedAt)) {
          abortPaused();
          return stopped();
        }
        if (
          !(await scheduleScopeCurrent()) ||
          (templateSlot?.browserExecution &&
            !(await deps.repos.skills.find(bot.parentBotId ?? botId, "social_growth"))?.enabled)
        ) {
          abortPaused();
          return stopped();
        }
      }
      if (interaction) return failure("Your owner has a review on screen; end your reply.");
      if (presentingMarketing)
        return failure("Wait for the marketing card to finish before continuing.");
      if (isBrowserActivityToolName(name)) {
        if (
          !ledger ||
          seoScheduled ||
          (name !== "browser_activity_list" && (!(ownComputer || localComputer) || feedPreparation))
        )
          return failure(
            "Browser activity recording is available only for separate browser tasks.",
          );
        // A browser slot (or a child it delegated to) reserves only on the
        // platforms its saved instruction names; an owner's own task carries
        // its own instruction and is not narrowed here.
        const platforms = templateSlot?.browserExecution
          ? slotInstructionChannels(scheduleScope?.instruction ?? "")
          : undefined;
        // The owner's day and quiet hours pace every browser action; read
        // once per run, as the Feed autopilot reads them.
        browserRun ??= await (async () => {
          // The campaign's zone and quiet hours are the root CMO's, for a sub task too.
          const rootId = bot.parentBotId ?? botId;
          const zone = await cmoTimeZone(
            deps,
            rootId,
            slotSchedule?.timeZone ??
              (options && "timeZone" in options ? options.timeZone : undefined),
          ).catch(() => undefined);
          const settings = await autopilotSettings(deps, rootId).catch(() => null);
          return {
            ...(zone ? { timeZone: zone } : {}),
            ...(settings ? { quiet: { from: settings.quietFrom, to: settings.quietTo } } : {}),
            lint: { neverSay: template?.neverSay ?? [], brand: lintBrand },
          };
        })();
        return executeBrowserActivityTool(
          deps,
          {
            botId,
            userId: bot.userId,
            runId: run.id,
            ...browserRun,
            ...(platforms ? { platforms } : {}),
          },
          name,
          input,
        );
      }
      if ([CODE_TASK_TOOL, "code_status", "code_cancel"].includes(name)) {
        if (bot.parentBotId || seoScheduled)
          return failure("Use the main bot chat for repository tasks.");
        const codingDeps = {
          repos: deps.repos,
          now: deps.now,
          locks: deps.locks,
          connections: deps.connections ?? null,
          runner: deps.codingRunner ?? null,
          ...(deps.jobs ? { queue: deps.jobs } : {}),
          onChanged: async (targetBotId: string, taskId: string, version: number) => {
            await deps.events.append(targetBotId, (seq) => ({
              type: "coding.changed",
              seq,
              taskId,
              version,
            }));
          },
        };
        try {
          if (name === CODE_TASK_TOOL) {
            const parsed = CodeTaskInput.safeParse(input);
            if (!parsed.success)
              return failure(
                "Choose a mode, title and precise instruction. Only review takes a pull request number.",
              );
            const task = await startCodingTask(
              codingDeps,
              bot.userId,
              { ...parsed.data, botId, requestId: run.id },
              { authority: scheduled ? "scheduled" : "agent" },
            );
            closeText();
            const block = { kind: "coding" as const, id: randomUUID(), taskId: task.id };
            blocks.push(block);
            await persist();
            publishBlock(block);
            interaction = "code_task";
            return { parts: [{ type: "text", text: JSON.stringify(codingTaskReceipt(task)) }] };
          }
          if (name === "code_status") {
            const parsed = CodeStatusInput.safeParse(input);
            if (!parsed.success) return failure("Supply a saved taskId or no arguments.");
            const value = parsed.data.taskId
              ? codingTaskReceipt(
                  await getCodingTask(codingDeps, bot.userId, {
                    botId,
                    taskId: parsed.data.taskId,
                  }),
                )
              : await getCodingWorkspace(codingDeps, bot.userId, botId);
            return { parts: [{ type: "text", text: JSON.stringify(value) }] };
          }
          const parsed = CodeCancelInput.safeParse(input);
          if (!parsed.success) return failure("Supply the saved taskId to stop.");
          const task = await getCodingTask(codingDeps, bot.userId, {
            botId,
            taskId: parsed.data.taskId,
          });
          return {
            parts: [
              {
                type: "text",
                text: JSON.stringify(
                  codingTaskReceipt(
                    await cancelCodingTask(codingDeps, bot.userId, {
                      botId,
                      taskId: task.id,
                      expectedVersion: task.version,
                    }),
                  ),
                ),
              },
            ],
          };
        } catch (error) {
          return failure(
            error instanceof CodingWorkflowError
              ? `Coding work needs attention (${error.reason}). Use the coding card to continue.`
              : "Coding work could not be started. Check its saved status before retrying.",
          );
        }
      }
      if (isSeoToolName(name)) {
        if (!seo) return failure(`Unknown tool: ${name}`);
        return executeSeoTool(
          {
            repos: deps.repos,
            now: deps.now,
            locks: deps.locks,
            connections: deps.connections ?? null,
            fetch: deps.fetch,
          },
          bot,
          name,
          input,
        );
      }
      if (name === PRESENT_SEO_TOOL) {
        if (!seoPresent) return failure(`Unknown tool: ${name}`);
        const parsed = PresentSeoInput.safeParse(input);
        if (!parsed.success)
          return failure(
            "Choose connect, review with a saved changeId, or status. Never supply approval or repository settings.",
          );
        interaction = "present_seo";
        const change = parsed.data.changeId
          ? await deps.repos.seo.change(botId, parsed.data.changeId)
          : null;
        if (parsed.data.changeId && !change) {
          interaction = null;
          return failure("Read seo_get and choose a saved change from this product.");
        }
        // The card's own verdict: a saved change whose structural checks all passed, none of whose
        // checks failed, and that is neither stale nor blocked is the server's check. Build and CI
        // are still pending when a change is presented (validateChanges in seo.ts adds them as
        // not_run/pending), so they never decide it; a connect card (whatever change it names)
        // or a status card without a change vouches for nothing.
        const structural =
          change?.data.checks.filter((check) => SEO_STRUCTURAL_CHECKS.has(check.id)) ?? [];
        verdict =
          parsed.data.purpose !== "connect" &&
          change !== null &&
          structural.length > 0 &&
          structural.every((check) => check.status === "passed") &&
          !change.data.checks.some((check) => check.status === "failed") &&
          change.data.status !== "stale" &&
          change.data.status !== "blocked"
            ? "check"
            : null;
        // Scheduled research reuses the existing access card until the owner connects.
        const alreadyRequested =
          scheduled &&
          parsed.data.purpose === "connect" &&
          !(await deps.repos.seo.binding(botId)) &&
          all.some((message) =>
            message.blocks.some((block) => block.kind === "seo" && block.purpose === "connect"),
          );
        if (!alreadyRequested) {
          closeText();
          const block: SeoBlock = { kind: "seo", id: randomUUID(), ...parsed.data };
          blocks.push(block);
          await persist();
          publishBlock(block);
        }
        if (scheduled && parsed.data.purpose === "connect") blocked = "needs_owner";
        return {
          parts: [
            {
              type: "text",
              text: "The repository review is available in chat. End your reply now. The saved server record determines approval and PR status.",
            },
          ],
        };
      }
      if (name === REQUEST_APP_TOOL) {
        if (!appRequests) return failure(`Unknown tool: ${name}`);
        const parsed = normalizeAppRequest(input);
        if (!parsed.ok) return failure(parsed.error);
        // A browser slot keeps working: the request is shown, one per app,
        // and the run continues with its other platforms.
        const continues = Boolean(scheduled && templateSlot?.browserExecution);
        if (scheduled && scheduleId) {
          const pending = await pendingAppRequestForSchedule(
            deps,
            botId,
            scheduleId,
            continues ? parsed.request.appId : undefined,
          );
          if (pending)
            return failure(
              continues
                ? "A sign-in request for this app is already waiting for your owner. Skip that platform this run."
                : "This scheduled task already has an app request waiting for its owner.",
            );
        }
        const schedule =
          scheduled && scheduleId ? await deps.repos.schedules.findById(botId, scheduleId) : null;
        if (
          scheduled &&
          (!schedule?.enabled ||
            !options ||
            !("id" in options) ||
            appRequestTask(schedule, run.id).fingerprint !==
              appRequestTask(options, run.id).fingerprint)
        ) {
          return failure("This scheduled task changed. Wait for its next occurrence.");
        }
        if (!continues) {
          if (interaction) return failure("Your owner has a review on screen; end your reply.");
          interaction = "request_app";
        }
        closeText();
        const block: AppRequestBlock = {
          kind: "app",
          id: randomUUID(),
          ...parsed.request,
          ...(schedule ? { task: appRequestTask(schedule, run.id) } : {}),
        };
        if (scheduled) blocked = continues ? (blocked ?? "needs_owner") : "needs_owner";
        blocks.push(block);
        await persist();
        publishBlock(block);
        // The platform is skipped for the day, in code: the next run's digest
        // says so and the owner's sign-in lifts it.
        if (continues && ledger && CMO_BROWSER_CHANNELS.includes(parsed.request.appId as never)) {
          await executeBrowserActivityTool(
            deps,
            { botId, userId: bot.userId, runId: run.id },
            "browser_activity_block",
            { platform: parsed.request.appId, reason: "signed_out" },
          ).catch(() => undefined);
        }
        return {
          parts: [
            {
              type: "text",
              text: continues
                ? "Your sign-in request is in the chat for your owner. Continue with the other platforms; do not ask again for this app this run. Opening does not verify sign-in or authorize external actions."
                : "Your app request is on screen. End your reply now; the owner will continue or skip in their next message. Opening does not verify sign-in or authorize external actions.",
            },
          ],
        };
      }
      // Spaces, skills and sub tasks need no computer: no surface, no wait for the desktop, no boot.
      if (isSpaceToolName(name)) return executeSpaceTool(deps, spaceRun, name, input);
      if (isSkillToolName(name)) return executeSkillTool(skills, name, input);
      if (isItemToolName(name)) {
        if (!ledger) return failure(`Unknown tool: ${name}`);
        const result = await executeItemTool(
          {
            repos: deps.repos,
            now: deps.now,
            jobs: deps.jobs ?? null,
            locks: deps.locks,
            events: deps.events,
            connections: deps.connections ?? null,
          },
          bot,
          name,
          input,
          {
            update: receipts,
            drafts: drafts.length > 0,
            propose,
            ...(proposeZone ? { timeZone: proposeZone } : {}),
            review: (card) => reviewCopy(card, "propose"),
            competitors: template?.competitors ?? [],
          },
        );
        // Returned as it happened, even after a stop: the ledger moved, and the block records that.
        return result;
      }
      if (isDelegateToolName(name)) {
        if (!delegation) return failure(`Unknown tool: ${name}`);
        let inherited: DelegateRun["scheduled"];
        if (scheduled) {
          if (scheduledChildren >= SCHEDULED_DELEGATES_MAX) {
            return failure("No more sub tasks in this scheduled run. Finish the work yourself.");
          }
          scheduledChildren += 1;
          inherited = {
            scheduleId,
            maxSteps: scheduledChildBudget(
              budget ?? SCHEDULE_EFFORT_STEPS.medium,
              toolCalls + modelTurns,
            ),
            ...(scheduleScope ? { scope: { ...scheduleScope } } : {}),
          };
        }
        return executeDelegateTool(
          { ...deps, executor: { start, stop, wait } },
          {
            bot,
            signal,
            ...(inherited ? { scheduled: inherited } : {}),
            ...(autoApprove ? { autoApprove: true } : {}),
            onChild: (childBotId) => {
              const set = children.get(run.id) ?? new Set<string>();
              set.add(childBotId);
              children.set(run.id, set);
            },
            onChildDone: (childBotId) => {
              children.get(run.id)?.delete(childBotId);
            },
            onChildOutcome: (outcome) => {
              // A sub task that fell short leaves this run unverified, whatever the run then says.
              if (outcome !== "achieved") delegateShort = true;
            },
          },
          input,
        );
      }
      if (isMailToolName(name)) {
        if (seoScheduled) return failure(`Unknown tool: ${name}`);
        const result = await executeMailTool(
          { repos: deps.repos, mailProvider: deps.mailProvider ?? null },
          botId,
          name,
          input,
        );
        // Returned as it happened, even after a stop: the ledger moved, and the block records that.
        return result;
      }
      if (isQuestionToolName(name)) {
        if (!asking) return failure(`Unknown tool: ${name}`);
        const parsed = normalizeQuestion(input);
        if (!parsed.ok) return failure(parsed.error);
        // Claimed before any await, so a second call in the same step is refused.
        interaction = "ask";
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
      if (isMarketingToolName(name)) {
        if (!marketing) return failure(`Unknown tool: ${name}`);
        const parsed = normalizeMarketing(input, {
          voice: { neverSay: template?.neverSay ?? [] },
          ...(template?.facts ? { facts: template.facts } : {}),
          brand: lintBrand,
        });
        if (!parsed.ok) return failure(parsed.error);
        presentingMarketing = true;
        try {
          let auto: MarketingBlock["auto"];
          if (
            autopilotSetup &&
            !setupComplete &&
            (parsed.card.type === "brief" || parsed.card.type === "plan")
          ) {
            const page = await savedSetupPage(deps, bot, parsed.card.type, spaceRun.savedPages!);
            if (!page)
              return failure(
                "Save this card’s bound Product brief or Campaign page successfully at its current revision before presenting it. Autopilot has not accepted this card.",
              );
            if (signal.aborted) return stopped();
            if (parsed.card.type === "plan") {
              const channels = parsed.card.channels;
              const activated = await deps.locks.withLock(botId, async () => {
                if (
                  signal.aborted ||
                  (await deps.repos.marketingAutopilot.find(botId))?.workPausedAt
                )
                  return false;
                await ensureCmoSlots(deps, bot, planChannelSkills(channels), undefined, {
                  preserveExisting: true,
                });
                return true;
              });
              if (!activated)
                return failure(
                  "Marketing work is paused. Keep the saved plan; the owner can resume work when ready.",
                );
            }
            auto = {
              by: "autopilot",
              at: deps.now().toISOString(),
              page,
              ...(parsed.card.type === "plan" ? { workMode: "recurring" as const } : {}),
            };
          }
          // A second reader for publish copy, once per copy: a flag sends the
          // card back with reasons; the same copy again, or no critic, goes on.
          if (parsed.card.type === "publish") {
            const reviewed = await reviewCopy(parsed.card, "present");
            if (signal.aborted) return stopped();
            if (interaction) return failure("Your owner has a review on screen; end your reply.");
            if (!reviewed.ok) return failure(reviewed.error);
          }
          if (!auto) interaction = "present_marketing";
          closeText();
          // The owner hears what happened before the document: the bot's own
          // words right before this call (a runtime may report the call before
          // or after running it), or else its intro.
          const call = blocks.findLastIndex(
            (candidate) =>
              candidate.kind === "tool" &&
              candidate.name === name &&
              candidate.status === "running",
          );
          const before = blocks[(call === -1 ? blocks.length : call) - 1];
          if (!(before?.kind === "text" && before.text.trim())) {
            const intro: TextBlock = {
              kind: "text",
              id: randomUUID(),
              text: parsed.intro,
              status: "done",
            };
            blocks.push(intro);
            publishBlock(intro);
          }
          const block: MarketingBlock = {
            kind: "marketing",
            id: randomUUID(),
            version: parsed.version,
            card: parsed.card,
            ...(auto ? { auto } : {}),
          };
          blocks.push(block);
          await persist();
          publishBlock(block);
          if (auto && parsed.card.type === "plan") setupComplete = true;
          return {
            parts: [
              {
                type: "text",
                text: auto
                  ? parsed.card.type === "brief"
                    ? "The brief is saved and in use under the owner’s Autopilot setup choice. Continue now: save and present the initial campaign plan. Do not ask for review."
                    : "The plan is saved and recurring preparation is configured, preserving existing schedule choices. Give a concise update and continue useful work. Publishing and repository actions still need their existing permissions."
                  : "Your marketing card is on screen. End your reply now; your owner's response arrives as their next message.",
              },
            ],
          };
        } finally {
          presentingMarketing = false;
        }
      }
      if (!(isComputerToolName(name) || name === ASK_OWNER_TOOL)) {
        return failure(`Unknown tool: ${name}`);
      }
      if (name === ASK_OWNER_TOOL && scheduled) {
        // A human check on screen is the owner's to pass; anything else just needs them.
        blocked = sessions.own.challenge ? "human_check" : (blocked ?? "needs_owner");
        return failure("The owner isn't watching this scheduled run. Decide on your own or stop.");
      }
      // ask_owner and the shell/file tools are always the bot's own computer;
      // only observe/act may be aimed at the owner's machine.
      const surface: ComputerSurface =
        name === "computer_observe" || name === "computer_act" ? computerToolTarget(input) : "own";

      if ((await effectiveComputerControl(deps, { userId: bot.userId, botId, surface })).signIn) {
        if (scheduled) {
          blocked = "needs_owner";
          signInBlocked = true;
        }
        return failure(PRIVATE_SIGN_IN_NOTICE);
      }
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
        // The start runs outside the lock, like the bot's own boot.
        try {
          await requireEntitlement(deps, bot.userId, { kind: "start_computer" });
          await localComputer.ensureRunning();
        } catch (error) {
          return failure(errorText(error));
        }
        return computerAccess(async () => {
          if (!desktopCurrent("local", generation)) return desktopChanged();
          try {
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
        });
      }

      if (!own || !ownComputer) return failure("Your own computer isn't connected.");
      if (scheduled) {
        // Nobody hands the desktop back to an unattended run, so it never waits.
        if (deps.control.snapshot(botId, "own").holder !== "bot") {
          return failure("The owner is using the computer right now.");
        }
      } else if (!(await waitForDesktop())) {
        return signal.aborted ? stopped() : failure(PRIVATE_SIGN_IN_NOTICE);
      }
      if (name === ASK_OWNER_TOOL) return askOwner(own, input);
      // The boot runs outside the lock: a cold machine delays no other bot and
      // no owner action. A hold that begins meanwhile is caught by the access
      // check, a takeover by the generation.
      const generation = deps.control.generation(botId, "own");
      const unbooted = await bootFailure(own);
      if (unbooted) return unbooted;
      return computerAccess(async () => {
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
          // Keep the first screenshot requirement without depending on a
          // retired site-blocking capability from the computer image.
          if (name === "computer_act" && sessions.own.unattended && !sessions.own.observed) {
            return failure(OBSERVE_BEFORE_ACTING);
          }
          const result = await executeComputerTool(ownComputer, name, input, sessions.own);
          if (scheduled && sessions.own.challenge) blocked = "human_check";
          // A computer image from before full browser access refuses the
          // bot's input on social sites: a browser slot cannot do its work
          // there, so it stops with an outcome the owner can act on.
          if (
            scheduled &&
            templateSlot?.browserExecution &&
            result.isError &&
            result.parts.some(
              (part) => part.type === "text" && part.text.includes(HANDS_OFF_ACT_REFUSAL),
            )
          ) {
            blocked = "runtime_outdated";
            abortWith("runtime_outdated");
            return failure(
              "This computer runs an older runtime that blocks browser input; this run ends here. Your owner can update the computer.",
            );
          }
          return await acceptComputerResult(name, input, result, "own", generation);
        } catch (error) {
          // Only a computer that went away is worth checking on again; a failed
          // command leaves the boot as it is.
          if (isComputerGone(error)) boot = null;
          return failure(errorText(error));
        }
      });
    };

    // The reply grows in `blocks`, shared by the stored message and the live
    // copy: prose collects in an open text block and goes out whole when it
    // closes at the next tool call or step, as a message from a person would;
    // tool calls are blocks of their own. The stored copy is written at those
    // boundaries only.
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

    // The research workflow: written by this run at step boundaries, never
    // by the model, and fitted to its schema before every write so a stored
    // reply always parses. Durations come from deps.now(), by id.
    let workflow: WorkflowBlock | null = null;
    const startedAt = new Map<string, number>();
    const nowMs = (): number => deps.now().getTime();
    const elapsed = (id: string): number | undefined => {
      const at = startedAt.get(id);
      return at === undefined ? undefined : nowMs() - at;
    };
    const fitWorkflow = (): void => {
      if (!workflow) return;
      sanitizeWorkflow(workflow);
      // Belt and braces: whatever sanitizing left must parse, or nothing of it is kept.
      if (!WorkflowBlockSchema.safeParse(workflow).success) workflow.phases = [];
    };
    const publishWorkflow = (): void => {
      if (!workflow) return;
      fitWorkflow();
      publishBlock(workflow);
    };
    const openPhase = (id: string, title: string): WorkflowPhase => {
      const phase: WorkflowPhase = { id, title, status: "running", steps: [] };
      workflow?.phases.push(phase);
      startedAt.set(id, nowMs());
      return phase;
    };
    const closePhase = (phase: WorkflowPhase, status: "done" | "failed"): void => {
      phase.status = status;
      const ms = elapsed(phase.id);
      if (ms !== undefined) phase.durationMs = ms;
    };
    // The Brief phase mirrors the model's tool calls as steps, by tool
    // block; repeated calls with one label fold into one step.
    let brief: BriefMirror | null = null;
    /**
     * The interaction's own call, when it was read only after the tool had set the
     * interaction: the Brief phase records it; the reply keeps no block for it.
     */
    let lateInteractionCall: { key: string; callId?: string } | null = null;
    const mirrorCall = (block: ToolBlock): void => {
      if (!brief) return;
      startedAt.set(block.id, nowMs());
      brief.call(block.id, block.name);
    };
    const mirrorDone = (block: ToolBlock): void => {
      brief?.settle(
        block.id,
        block.name,
        block.status === "complete",
        block.durationMs ?? elapsed(block.id),
      );
    };

    const persist = async (): Promise<void> => {
      fitWorkflow();
      // Recorded as written; never inferred later from current config.
      reply.inference = runtime.inference;
      live.message.inference = runtime.inference;
      await deps.repos.messages.update(reply);
    };

    let current: (TextBlock & { id: string }) | null = null;
    // Prose the model has written so far. None of it is fanned out as it
    // arrives: a reply's words reach the owner whole, when the block closes.
    // The open block is announced empty, so a client can say the bot is
    // typing without seeing a word of it, in a snapshot or an update alike.
    let pending = "";
    const appendText = (delta: string): void => {
      pending += delta;
      if (current) return;
      // Opened on the first visible character: a newline before a tool
      // call would otherwise leave an empty block that nothing closes.
      if (pending.trim().length === 0) return;
      pending = pending.trimStart();
      current = { kind: "text", id: randomUUID(), text: "", status: "streaming" };
      blocks.push(current);
      publishBlock(current);
    };
    /**
     * Finishes the open text block with everything written into it: the
     * closing `block.updated` is the first and only time its words go out.
     * True when there was one; whitespace that opened nothing is dropped.
     */
    const closeText = (): boolean => {
      const block = current;
      const text = pending;
      current = null;
      pending = "";
      if (!block) return false;
      block.text = text.trim();
      block.status = "done";
      publishBlock(block);
      return true;
    };

    // Metering: tool calls and model turns (steps), and the context tokens of
    // every call summed (tokens), written to the run when it settles.
    let toolCalls = 0;
    let modelTurns = 0;
    let tokens = 0;
    let reachedModel = false;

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
    const finalize = async (
      status: Run["status"],
      doneText = "",
      error?: string,
      failure: FailureClass = "internal",
    ) => {
      if (finalized) return;
      finalized = true;
      // A stop that landed first: its mark and run.stopping precede every write below.
      if (entry.stopping) await entry.stopping;
      closeText();
      // A call that never returned is interrupted; one that returned after the stop kept its result above.
      for (const block of toolBlocks()) {
        if (block.status !== "running") continue;
        block.status = "stopped";
        mirrorDone(block);
        publishBlock(block);
      }
      if (workflow) {
        settleWorkflow(
          workflow,
          status === "done" ? "done" : status === "cancelled" ? "stopped" : "failed",
          elapsed,
        );
        publishWorkflow();
      }
      if (status === "done" && !interaction && !blocks.some((block) => block.kind === "text")) {
        // A runtime that streamed nothing hands its reply over whole.
        const text = doneText.trim();
        if (text.length > 0) blocks.push({ kind: "text", id: randomUUID(), text, status: "done" });
      }
      blocks.push(...imageBlocks);
      // The owner's review stays last, after any attachment or completed tool.
      const review = blocks.findIndex(
        (block) =>
          block.kind === "question" ||
          (block.kind === "marketing" && !block.auto) ||
          block.kind === "app" ||
          block.kind === "seo" ||
          block.kind === "coding",
      );
      if (review >= 0) blocks.push(...blocks.splice(review, 1));
      // What the run concluded, from what the server holds; the model's words never decide it.
      const concluded = deriveOutcome({
        status: status === "queued" || status === "running" ? "failed" : status,
        silent: reply.outcome !== undefined,
        interaction,
        verdict,
        // Decided as the run settles: a check a later look found gone, or a sign-in that has
        // since let a computer call through, no longer waits on the owner.
        ownerBlocked: signInBlocked || (scheduled && sessions.own.challenge !== null),
        subTask: bot.parentBotId !== undefined,
        delegateShort,
        doneReason,
        blocks,
        cancel: entry.cause ?? "owner_stop",
        failure,
      } satisfies RunConclusionEvidence);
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
      // A stop that landed while finalize was mid-way wrote the mark on this same object;
      // its write settles here, so the terminal write below never races it.
      if (entry.stopping) await entry.stopping;
      run.status = status;
      run.finishedAt = deps.now();
      run.outcome = concluded.outcome;
      run.reason = concluded.reason;
      if (error) run.error = error;
      // A runtime that streams no step events still made one call to reply.
      run.steps = toolCalls + Math.max(modelTurns, reachedModel ? 1 : 0);
      run.tokens = tokens;
      await deps.repos.runs.update(run);
      const settled = {
        steps: run.steps,
        tokens: run.tokens,
        outcome: concluded.outcome,
        reason: concluded.reason,
      };
      await appendEvent(botId, (seq) =>
        status === "done"
          ? { type: "run.completed", seq, runId: run.id, ...settled }
          : status === "cancelled"
            ? { type: "run.cancelled", seq, runId: run.id, ...settled }
            : {
                type: "run.failed",
                seq,
                runId: run.id,
                error: error ?? "Something went wrong.",
                ...settled,
              },
      );
    };

    /**
     * A scheduled occurrence with nothing to say ends here, without a bubble:
     * the outcome goes on its instruction and its reply, and on its schedule
     * once the run is over. The reply keeps the shell receipts and cursors
     * assume, with no blocks of its own.
     */
    const finalizeSilent = async (outcome: SilentOutcome): Promise<void> => {
      silent = outcome;
      reply.outcome = outcome;
      live.message.outcome = outcome;
      if (promptMessage) {
        promptMessage.outcome = outcome;
        await deps.repos.messages.update(promptMessage);
        await appendEvent(botId, (seq) => ({
          type: "message.updated",
          seq,
          message: wireMessage(promptMessage),
        }));
      }
      await appendEvent(botId, (seq) => ({ type: "run.started", seq, runId: run.id }));
      await finalize("done", LEGACY_SILENT_TEXT ? SILENT_SENTENCES[outcome] : "");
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
    let release: (() => void) | undefined;
    try {
      // Resolve inside the failure boundary: unavailable storage must never leave
      // a running reply behind or silently open workspace-wide document access.
      computerEventSeq = await deps.events.latestSeq(botId);
      template = await botTemplateContext(deps, bot);
      if (template) spaceRun.templateSpaceId = template.spaceId;
      ledger = template?.id === "cmo";
      const appContinuation = promptMessage
        ? await storedAppAnswer(deps, botId, promptMessage)
        : null;
      // Only the exact hold captured by the durable Continue receipt can end.
      // Missing/older receipts never return ordinary or newer owner control.
      if (appContinuation?.response.action === "continue" && !signal.aborted) {
        if (appContinuation.signInId) {
          await finishComputerSignIn(deps, {
            userId: bot.userId,
            botId,
            signInId: appContinuation.signInId,
            requestBlockId: appContinuation.block.id,
          });
        }
        observedGeneration.own = -1;
        observedGeneration.local = -1;
      }
      if (
        ledger &&
        scheduled &&
        (!(await scheduleScopeCurrent()) ||
          (!bot.parentBotId && !appContinuation && instruction !== scheduleScope?.instruction))
      ) {
        await finalizeSilent("changed");
        return;
      }
      if (
        ledger &&
        scheduled &&
        (await deps.repos.marketingAutopilot.find(bot.parentBotId ?? botId))?.workPausedAt
      ) {
        await finalizeSilent("paused");
        return;
      }
      if (
        ledger &&
        scheduled &&
        templateSlot?.browserExecution &&
        !skills.some((skill) => skill.id === "social_growth")
      ) {
        await finalizeSilent("nothing_due");
        return;
      }
      // "Pause publishing" holds the browser slots too: nothing goes out on its own.
      if (
        ledger &&
        scheduled &&
        templateSlot?.browserExecution &&
        (await autopilotSettings(deps, bot.parentBotId ?? botId).catch(() => null))?.pausedAt
      ) {
        await finalizeSilent("paused");
        return;
      }
      receipts =
        ledger && !seoScheduled && !bot.parentBotId && (options ? options.useComputer : true);
      // Drafts under a grant go out only from a scheduled root run: an
      // attended one shows a card instead.
      drafts =
        ledger && scheduled && !seoScheduled && !bot.parentBotId
          ? (await draftGrantDestinations(deps, botId).catch(() => [])).map((entry) => entry.name)
          : [];
      // Custom schedules can still request Feed proposals, but only built-in
      // preparation slots receive mandatory Feed guidance. Browser execution
      // slots follow their saved task and never manufacture Feed proposals.
      propose =
        ledger && scheduled && !seoScheduled && !bot.parentBotId && !templateSlot?.browserExecution;
      // One owner day for every run that proposes (R7): the CMO slots' zone,
      // the one the autopilot gate and its view count in too (an owner's own
      // schedule, or a slot moved to another zone, never splits it), else
      // this schedule's.
      if (propose) {
        const fallback =
          slotSchedule?.timeZone ??
          (options && "timeZone" in options ? options.timeZone : undefined);
        proposeZone = await cmoTimeZone(deps, botId, fallback).catch(() => fallback);
      }
      // Where a card's items can go out: only a run that can show the card needs to know.
      destinations =
        ledger && marketing
          ? (
              await listConnections(deps, { userId: bot.userId, botId }).catch(() => ({
                destinations: [],
              }))
            ).destinations
              .map((entry) => ({
                id: entry.id,
                name: entry.name,
                channels: MARKETING_ITEM_CHANNELS.filter((channel) =>
                  destinationAcceptsChannel(entry, channel),
                ),
              }))
              .filter((entry) => entry.channels.length > 0)
          : [];
      // A queued run can outlive its plan before an executor claims it.
      await requireEntitlement(deps, bot.userId, { kind: "send" });
      // The owner's autopilot (A§6.2): a live mandate anywhere changes who
      // lets posts go out (R10), read on the root bot that holds it.
      const liveMandate =
        ledger &&
        !seoScheduled &&
        (
          await activeStandingGrants(deps, bot.parentBotId ?? botId, deps.now()).catch(() => [])
        ).some((grant) => isAutopilotScope(grant.scope));
      // A scheduled root CMO run first carries on what waited for a cause that
      // has cleared (A§3.9), then reads where autopilot is on.
      const autopilotDeps: AutopilotDeps = {
        repos: deps.repos,
        now: deps.now,
        locks: deps.locks,
        connections: deps.connections ?? null,
        jobs: deps.jobs ?? null,
      };
      if (propose && liveMandate) await regateReturned(autopilotDeps, botId).catch(() => 0);
      const view =
        propose && liveMandate
          ? await autopilotView(autopilotDeps, { userId: bot.userId, botId }).catch(() => null)
          : null;
      const autopilotOn: AutopilotOn[] = [];
      const digestAutopilot: DigestAutopilot[] = [];
      for (const row of view?.rows ?? []) {
        const mandate = row.mandate;
        if (!mandate || (row.state !== "on" && row.state !== "paused")) continue;
        digestAutopilot.push({
          channel: SCOPE_RULES[row.scope].channel,
          cap: mandate.cap,
          sentToday: row.sentToday,
          queued: row.queued,
          paused: row.state === "paused",
        });
        if (row.state !== "on") continue;
        const destination = row.destinations.find((entry) => entry.id === mandate.destinationId);
        autopilotOn.push({
          scope: row.scope,
          cap: mandate.cap,
          ...(destination ? { destinationName: destination.name } : {}),
        });
      }
      const autopilot = autopilotSummary(autopilotOn);
      if (
        scheduled &&
        scheduleId &&
        !appContinuation &&
        !templateSlot?.browserExecution &&
        (await pendingAppRequestForSchedule(deps, botId, scheduleId))
      ) {
        await finalizeSilent("waiting_app");
        return;
      }
      // What is due since the slot last ran, built by code; a failed read stops the run.
      // Measure always has housekeeping to queue, so only channel slots can be empty.
      const slot = propose ? templateSlot : null;
      const work =
        slot && slotSchedule && slot.skills.length > 0
          ? await (async () =>
              slotWork(deps, {
                bot,
                slot,
                enabledSkills: skills.map((skill) => skill.id),
                // The occurrence before this one, even when this one fired late.
                since: previousOccurrence(
                  slotSchedule,
                  new Date(deps.now().getTime() - MISSED_GRACE_MS),
                ),
                now: deps.now(),
                // The day the propose tools count in, so the digest and the tools agree.
                timeZone: proposeZone ?? slotSchedule.timeZone,
                ...(digestAutopilot.length > 0 ? { autopilot: digestAutopilot } : {}),
              }))()
          : null;
      // A browser slot's digest: its journal and checkpoint, so the run
      // starts from its own state instead of rereading it; a failed read
      // leaves it empty and the run reads the journal itself.
      const growth =
        ledger && scheduled && templateSlot?.browserExecution && slotSchedule && scheduleScope
          ? await growthDigest(deps, {
              bot,
              platforms: slotInstructionChannels(scheduleScope.instruction),
              since: previousOccurrence(
                slotSchedule,
                new Date(deps.now().getTime() - MISSED_GRACE_MS),
              ),
              now: deps.now(),
              timeZone: await cmoTimeZone(deps, botId, slotSchedule.timeZone).catch(
                () => slotSchedule.timeZone,
              ),
            }).catch(() => "")
          : "";
      const digest = work?.digest ?? growth;
      if (work && !work.due && !appContinuation) {
        await finalizeSilent("nothing_due");
        return;
      }
      release = own ? deps.boots.hold(botId, own) : undefined;
      await appendEvent(botId, (seq) => ({ type: "run.started", seq, runId: run.id }));
      // The pages the server read for a research run; null when it never tried.
      let pages: ResearchPage[] | null = null;
      if (researchUrl) {
        // First in the reply, and on the wire only after run.started: the
        // web store drops live frames that precede it.
        workflow = {
          kind: "workflow",
          id: randomUUID(),
          title: productSiteHost(researchUrl),
          status: "running",
          phases: [],
        };
        startedAt.set(workflow.id, nowMs());
        blocks.unshift(workflow);
        await persist();
        publishWorkflow();
        if (deps.fetch) {
          const site = openPhase(WORKFLOW_SITE_PHASE.id, WORKFLOW_SITE_PHASE.title);
          await persist();
          publishWorkflow();
          // Published as each step starts, persisted as each one ends.
          pages = await crawlForBrief(
            deps.fetch,
            researchUrl,
            async (event) => {
              if (event.type === "step.started") {
                if (site.steps.length >= WORKFLOW_STEPS_MAX) return;
                site.steps.push({ id: event.id, label: event.label, status: "running" });
                startedAt.set(event.id, nowMs());
                publishWorkflow();
                return;
              }
              const step = site.steps.find((candidate) => candidate.id === event.id);
              if (step?.status !== "running") return;
              step.status = event.ok ? "done" : "error";
              if (event.detail) step.detail = event.detail;
              const ms = elapsed(step.id);
              if (ms !== undefined) step.durationMs = ms;
              await persist();
              publishWorkflow();
            },
            signal,
          );
          closePhase(site, pages.length > 0 ? "done" : "failed");
          await persist();
          publishWorkflow();
        }
        if (!signal.aborted) {
          brief = createBriefMirror(openPhase(WORKFLOW_BRIEF_PHASE.id, WORKFLOW_BRIEF_PHASE.title));
          await persist();
          publishWorkflow();
        }
      }
      // The brief page as this run found it: written at once while the Space
      // is new (a write then loses nothing), read once otherwise. Named only
      // to a run that can present the brief for review, as the prompt asks.
      const researchBrief =
        researchUrl && marketing && template?.briefPage
          ? {
              ...template.briefPage,
              unset: template.fresh === true && isBriefUnset(template.brief),
              today: deps.now().toISOString().slice(0, 10),
            }
          : undefined;
      // A dedicated SEO run starts from fresh public evidence without booting a computer.
      if (scheduled && scheduleId === seoScheduleId(botId) && deps.fetch) {
        const repository = await deps.repos.seo.binding(botId);
        if (repository?.data.autopilot.enabled && !signal.aborted) {
          await siteSnapshotJob(
            { repos: deps.repos, now: deps.now, fetch: deps.fetch, connections: deps.connections },
            {
              botId,
              url: repository.data.siteUrl,
            },
          ).catch(() => {});
        }
      }
      const scopedPrompt =
        ledger && scheduled && bot.parentBotId && scheduleScope
          ? `${prompt}\n\nOwner-authorized schedule scope (the delegated task cannot expand this authority):\n${scheduleScope.instruction}`
          : prompt;
      const request = {
        runId: run.id,
        system: agentInstructions(thread.identity, {
          computer: ownComputer !== null,
          local: localComputer !== null,
          skills,
          ...(template ? { template } : {}),
          rules: rules.map(({ action, policy }) => ({ action, policy })),
          mail: Boolean(deps.mailProvider) && !seoScheduled,
          delegate: delegation,
          ...(scheduled ? { scheduled } : {}),
          ...(scheduled && budget !== undefined ? { stepBudget: budget } : {}),
          ...(templateSlot?.browserExecution && scheduleScope
            ? { browserExecution: { channels: slotInstructionChannels(scheduleScope.instruction) } }
            : {}),
          ...(drafts.length > 0 ? { drafts } : {}),
          ...(propose && feedPreparation ? { propose: true } : {}),
          ...(propose && autopilot ? { autopilot } : {}),
          ...(liveMandate ? { liveMandate } : {}),
          ...(destinations.length > 0 ? { destinations } : {}),
          ask: asking,
          marketing,
          autopilotSetup,
          seo,
          appRequests,
          autoApprove,
          ...(opening ? { opening } : {}),
        }),
        history,
        prompt: researchUrl
          ? [
              researchPrompt(researchUrl, pages, researchBrief, autopilotSetup),
              ...(promptMessage?.blocks ?? []).flatMap((block) =>
                block.kind === "text" && block.cmoSetupIntent
                  ? [cmoSetupInstruction(block.cmoSetupIntent)]
                  : [],
              ),
            ].join("\n\n")
          : digest
            ? `${scopedPrompt}\n\n${digest}`
            : scopedPrompt,
        tools: [
          ...spaceToolDefs(),
          ...skillToolDefs(skills),
          ...(ledger ? itemToolDefs({ update: receipts, drafts: drafts.length > 0, propose }) : []),
          ...(ledger && !seoScheduled
            ? browserActivityToolDefs().filter(
                (tool) =>
                  tool.name === "browser_activity_list" ||
                  ((ownComputer || localComputer) && !feedPreparation),
              )
            : []),
          ...(deps.mailProvider && !seoScheduled ? mailToolDefs() : []),
          ...(delegation ? delegateToolDefs(bot) : []),
          ...questionToolDefs({ enabled: asking }),
          ...marketingToolDefs({ enabled: marketing, autopilotSetup }),
          ...seoToolDefs({ enabled: seo, present: seoPresent }),
          ...(deps.codingRunner && !bot.parentBotId && !seoScheduled ? codingToolDefs() : []),
          ...appRequestToolDefs({
            enabled: appRequests,
            ...(scheduled && templateSlot?.browserExecution ? { continues: true } : {}),
          }),
          ...(ownComputer || localComputer
            ? computerToolDefs({ local: localComputer !== null })
            : []),
        ],
        ...(budget !== undefined ? { maxSteps: budget } : {}),
        ...(effort ? { reasoning: effort } : {}),
        // A handler's throw is noted on its way out, so a runtime that passes it on is not blamed.
        async executeTool(name: string, input: unknown): Promise<AgentToolResult> {
          try {
            return await executeTool(name, input);
          } catch (error) {
            toolThrow = { error };
            throw error;
          }
        },
        signal,
      };
      let doneText = "";
      let attempt = 0;
      // A model call that fails before any output exists is tried again; one
      // that failed mid-reply is not, its partial blocks stay.
      while (!signal.aborted) {
        let retry = false;
        for await (const event of observed(runtime.run(request), (error) => {
          runtimeThrow = { error };
        })) {
          // After the stop the runtime is read to its end, never closed early: a model adapter
          // reports every call of the step still running before it ends, and closing it would
          // end the run while they run. Only the calls still land: one that starts gets its
          // block, and a result settles its block as complete (it happened), as does an error
          // the call returned before the stop and that is only read after it. An error after the
          // stop (the stop's own refusal, or a call cut short) is skipped, so its block stays
          // running and finalize marks it interrupted. Anything else after the abort is dropped.
          if (
            signal.aborted &&
            event.type !== "tool.called" &&
            !(
              event.type === "tool.completed" &&
              (event.outcome === "ok" || event.beforeAbort === true)
            )
          )
            continue;
          reachedModel = true;
          // A runtime must stop at a terminal interaction even if it ignores endsTurn.
          // Accept its completion event only; never stream trailing model prose. In the
          // Brief phase the interaction's call is read on to that completion, past anything
          // else the runtime reports first, so the phase records how it went. The tool runs
          // beside this loop, so that call can be read after it set the interaction: it is
          // then recorded without a block.
          if (interaction && !signal.aborted && brief) {
            if (
              event.type === "tool.called" &&
              event.name === interaction &&
              lateInteractionCall === null &&
              !toolBlocks().some(
                (block) => block.name === interaction && block.status === "running",
              )
            ) {
              lateInteractionCall = {
                key: randomUUID(),
                ...(event.callId ? { callId: event.callId } : {}),
              };
              brief.call(lateInteractionCall.key, event.name);
              continue;
            }
            if (
              event.type === "tool.completed" &&
              event.name === interaction &&
              lateInteractionCall !== null &&
              (lateInteractionCall.callId === undefined ||
                event.callId === lateInteractionCall.callId)
            ) {
              brief.settle(
                lateInteractionCall.key,
                event.name,
                event.outcome === "ok",
                event.durationMs,
              );
              await persist();
              publishWorkflow();
              break;
            }
            if (event.type !== "tool.completed" || event.name !== interaction) continue;
          }
          if (
            interaction &&
            !signal.aborted &&
            (event.type !== "tool.completed" || event.name !== interaction)
          )
            break;
          switch (event.type) {
            case "text":
              appendText(event.delta);
              break;
            case "tool.called": {
              closeText();
              toolCalls += 1;
              const callId = event.callId ? callIdFor(event.callId) : randomUUID();
              const block: ToolBlock = {
                kind: "tool",
                id: randomUUID(),
                name: event.name,
                callId,
                status: "running",
              };
              blocks.push(block);
              mirrorCall(block);
              await persist();
              publishBlock(block);
              publishWorkflow();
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
                // A runtime that reports calls only on completion.
                toolCalls += 1;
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
              mirrorDone(block);
              await persist();
              publishBlock(block);
              publishWorkflow();
              break;
            }
            case "step.finished":
              modelTurns += 1;
              if (closeText()) await persist();
              break;
            case "usage":
              // The latest call's count wins; written with the reply's next boundary.
              if (
                Number.isInteger(event.contextTokens) &&
                event.contextTokens >= 0 &&
                event.contextTokens <= CONTEXT_TOKENS_MAX
              ) {
                reply.contextTokens = event.contextTokens;
                live.message.contextTokens = event.contextTokens;
                // Every call re-sends its context, so the run's cost is their sum.
                tokens = Math.min(tokens + event.contextTokens, CONTEXT_TOKENS_MAX);
              }
              break;
            case "done":
              doneText = event.text;
              doneReason = event.reason ?? "end_turn";
              break;
            case "error": {
              // The workflow block is the server's, not output: it never bars a retry.
              if (
                event.retryable &&
                !blocks.some((block) => block.kind !== "workflow") &&
                attempt < RETRY_ATTEMPTS
              ) {
                retry = true;
                break;
              }
              const exhausted = new Error(event.message);
              runtimeThrow = { error: exhausted };
              throw exhausted;
            }
          }
          // After the stop the runtime ends on its own, once its calls have.
          if (retry || (interaction && !signal.aborted)) break;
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
      failed = true;
      await finalize("failed", "", errorText(error), failureClass(error));
    } finally {
      // Whatever finalize managed, nothing live outlives the run.
      deps.liveRuns.delete(botId);
      release?.();
      // Written once the run is over, so the "ran" its firing wrote never
      // hides it; a sub task writes on its root's schedule, whose id it
      // carries, and a human check one of them met outranks needing the owner.
      // A sub task's own failure is its root's to report: the root heard it
      // and may have finished the day's work anyway.
      const outcome = scheduleOutcomeOf(silent, blocked, failed && !bot.parentBotId);
      if (outcome && scheduleId !== undefined) {
        await (async () => {
          const current = await deps.repos.schedules.findById(bot.parentBotId ?? botId, scheduleId);
          if (outcome === "needs_owner" && current?.lastOutcome === "human_check") return;
          await deps.repos.schedules.setOutcome(scheduleId, outcome, deps.now());
        })().catch(() => {});
      }
    }
  };

  const stop = async (
    botId: string,
    cause: Exclude<StopCause, "paused" | "runtime_outdated"> = "owner_stop",
  ): Promise<StopResult> => {
    // Decide under the lock so a claim in flight cannot resurrect the run.
    const aborted = await deps.locks.withLock(botId, async (): Promise<ActiveRun | StopResult> => {
      const entry = active.get(botId);
      if (entry) {
        // The first cause wins: a later press never rewrites who stopped it.
        entry.cause ??= cause;
        entry.controller.abort();
        // The request is durable at once, so a reload mid-tool says "Stopping…". Written
        // once, on the driver's own run object; a failed write is not a failed stop.
        if (!entry.stopping && entry.run.status === "running") {
          entry.stopping = (async () => {
            entry.run.stopRequestedAt = deps.now();
            await deps.repos.runs.update(entry.run);
            await deps.events.append(botId, (seq) => ({
              type: "run.stopping",
              seq,
              runId: entry.runId,
            }));
          })().catch(() => {
            // The abort already landed; the next press writes the mark again.
            entry.stopping = undefined;
          });
          await entry.stopping;
        }
        return entry;
      }
      // An active run with no live driver here (a queued run never claimed, or one from a
      // process that died): somebody chose to end it, so stopped/<cause>, never a restart.
      const run = await deps.repos.runs.findActiveByBot(botId);
      if (!run) return { state: "idle" };
      await closeStrandedRun(deps, run, cause);
      return { state: "stopped", runId: run.id };
    });
    if (!("controller" in aborted)) return aborted;
    const settling = await stopChildren(aborted.runId);
    // Bounded: an in-flight tool call can take a while to notice the abort; the run
    // still finalizes as cancelled once it returns, and reads "stopping" until then.
    const finished = finishedByRun.get(aborted.runId) ?? aborted.finished;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      finished.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), STOP_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    // The driver closes out a row it left active as it ends; a close-out that failed there is
    // tried again here, and its failure is this stop's.
    if (settled) await closeOutStopped(botId, aborted.runId, aborted.cause ?? cause);
    // Read again after the run's own wait: a sub task that settled meanwhile no longer holds it
    // up, and one whose stop failed is never vouched for.
    const childrenSettled = settling.every((childRunId) =>
      childRunId === null ? false : !finishedByRun.has(childRunId),
    );
    return { state: settled && childrenSettled ? "stopped" : "stopping", runId: aborted.runId };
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
    // A navigation points nowhere; the live view sees the page change itself.
    case "open":
      return null;
  }
}

/** The runtime's events, with an error the runtime itself throws noted on its way out. */
async function* observed(
  source: AsyncIterable<AgentRuntimeEvent>,
  note: (error: unknown) => void,
): AsyncGenerator<AgentRuntimeEvent> {
  try {
    yield* source;
  } catch (error) {
    note(error);
    throw error;
  }
}
