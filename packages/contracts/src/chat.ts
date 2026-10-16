import * as z from "zod";
import { AppAnswerSchema, AppReceiptSchema, AppRequestBlockSchema } from "./app-requests.js";
import { ComputerAppIdSchema } from "./computer-apps.js";
import { ConnectionProviderSchema } from "./connections.js";
import { BotSchema, Id, IsoDate } from "./domain.js";
import { ScheduleEffortSchema } from "./effort.js";
import {
  MarketingAnswerSchema,
  MarketingBlockSchema,
  MarketingReceiptSchema,
} from "./marketing.js";
import { normalizeProductUrl, PRODUCT_URL_MAX_LENGTH } from "./product-url.js";

export const MESSAGE_TEXT_MAX_LENGTH = 4000;
export const RUN_ERROR_MAX_LENGTH = 300;

/** A setup preference, never permission to publish or connect an account. */
export const CmoSetupIntentSchema = z.enum(["review", "autopilot"]);
export type CmoSetupIntent = z.infer<typeof CmoSetupIntentSchema>;

export function cmoSetupInstruction(intent: CmoSetupIntent): string {
  return intent === "autopilot"
    ? "Research my product, save and use the brief, and start recurring marketing work from a suitable plan. Do not wait for me to review the initial brief or plan; keep them editable in Spaces. Before anything publishes, let me confirm the destination and publishing limits."
    : "Prepare my product brief and an ongoing marketing plan for review. Keep preparing useful work once I confirm the plan, and ask me before publishing anything.";
}

/**
 * Identifies a block within its message, so live updates can address it.
 * Messages written before blocks had ids carry none.
 */
export const BlockId = z.string().min(1).max(64);

/**
 * A bot reply is an ordered list of blocks written as the model works: prose
 * and tool calls in the order they happened, then any shared screenshots.
 * A block's `status` is "streaming" only on the in-memory copy of a running
 * reply; the stored copy is written at block boundaries, finished. An open
 * text block carries no words yet: a reply's prose goes out whole, when the
 * block closes, so a reader sees that the bot is typing and not what.
 */
export const BlockStatusSchema = z.enum(["streaming", "done"]);
export type BlockStatus = z.infer<typeof BlockStatusSchema>;

/** Durable prose. */
export const TextBlockSchema = z.object({
  kind: z.literal("text"),
  id: BlockId.optional(),
  text: z.string(),
  status: BlockStatusSchema.optional(),
  /** Server-only durable review receipt; client send inputs cannot set it. */
  marketingReceipt: MarketingReceiptSchema.optional(),
  /** Server-only durable response to a contextual browser app request. */
  appReceipt: AppReceiptSchema.optional(),
  /** Server-written setup choice, retained when the owner returns to this conversation. */
  cmoSetupIntent: CmoSetupIntentSchema.optional(),
});

export const TOOL_STATUSES = ["running", "complete", "error", "stopped"] as const;
export const ToolStatusSchema = z.enum(TOOL_STATUSES);
export type ToolStatus = z.infer<typeof ToolStatusSchema>;

/**
 * One tool call, in the position it happened: its name, outcome and timing
 * only. Never arguments or results (privacy invariant #3).
 */
export const ToolBlockSchema = z.object({
  kind: z.literal("tool"),
  id: BlockId,
  name: z.string().min(1).max(64),
  callId: Id,
  status: ToolStatusSchema,
  durationMs: z.number().int().min(0).optional(),
});

/**
 * Audit-only tool activity, never tool arguments or results. Written by
 * earlier versions, which summarized a reply's tool calls in one block; new
 * replies record each call as a `tool` block where it happened.
 */
export const StepsBlockSchema = z.object({
  kind: z.literal("steps"),
  steps: z.array(
    z.object({
      label: z.string(),
      count: z.number().int().min(1),
      callId: Id.optional(),
      status: z.enum(["running", "complete", "error", "stopped"]).optional(),
      durationMs: z.number().int().min(0).optional(),
    }),
  ),
  durationMs: z.number().int().min(0).optional(),
});

/** An owner-requested capture; bytes are served separately behind session/ownership checks. */
export const ImageBlockSchema = z.object({
  kind: z.literal("image"),
  id: BlockId.optional(),
  imageId: z.string().uuid(),
  width: z.number().int().min(1).max(16384),
  height: z.number().int().min(1).max(16384),
  mediaType: z.enum(["image/png", "image/jpeg"]),
  alt: z.literal("Computer screenshot"),
  surface: z.enum(["own", "local"]).optional(),
});

export const QUESTION_TEXT_MAX_LENGTH = 300;
export const QUESTION_LABEL_MAX_LENGTH = 60;
export const QUESTION_DESCRIPTION_MAX_LENGTH = 160;
export const QUESTION_OPTIONS_MIN = 2;
/** A question with a field already offers one way to answer, so one option beside it is enough. */
export const QUESTION_FIELD_OPTIONS_MIN = 1;
export const QUESTION_OPTIONS_MAX = 4;
export const QUESTION_FIELD_PLACEHOLDER_MAX_LENGTH = 40;

const OptionIndex = z
  .number()
  .int()
  .min(0)
  .max(QUESTION_OPTIONS_MAX - 1);

export const QuestionOptionSchema = z.object({
  label: z.string().min(1).max(QUESTION_LABEL_MAX_LENGTH),
  description: z.string().max(QUESTION_DESCRIPTION_MAX_LENGTH).optional(),
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

/**
 * A typed input the question's first row offers instead of free words; the
 * answer goes out as the owner's message text. Server-written only: the ask
 * tool never offers one.
 */
export const QuestionFieldSchema = z.object({
  kind: z.literal("url"),
  placeholder: z.string().max(QUESTION_FIELD_PLACEHOLDER_MAX_LENGTH),
});
export type QuestionField = z.infer<typeof QuestionFieldSchema>;

/**
 * A question the bot put to its owner, ending its reply. The owner's next
 * message answers it; `answer` records which options they picked (empty when
 * they answered in their own words or in the field). No answer yet means
 * still open.
 */
export const QuestionBlockSchema = z
  .object({
    kind: z.literal("question"),
    id: BlockId,
    question: z.string().min(1).max(QUESTION_TEXT_MAX_LENGTH),
    field: QuestionFieldSchema.optional(),
    options: z
      .array(QuestionOptionSchema)
      .min(QUESTION_FIELD_OPTIONS_MIN)
      .max(QUESTION_OPTIONS_MAX),
    multiple: z.boolean().optional(),
    recommended: OptionIndex.optional(),
    answer: z.object({ selected: z.array(OptionIndex).max(QUESTION_OPTIONS_MAX) }).optional(),
  })
  .refine(
    (block) =>
      block.options.length >= (block.field ? QUESTION_FIELD_OPTIONS_MIN : QUESTION_OPTIONS_MIN),
    { message: "A question needs at least two options", path: ["options"] },
  );
export type QuestionBlock = z.infer<typeof QuestionBlockSchema>;

/**
 * The website the owner handed their bot, as their message: the transcript
 * keeps the address, never the instruction the server builds from it. Always
 * the canonical form `normalizeProductUrl` returns.
 */
export const SiteBlockSchema = z.object({
  kind: z.literal("site"),
  id: BlockId.optional(),
  url: z
    .string()
    .max(PRODUCT_URL_MAX_LENGTH)
    .refine((url) => normalizeProductUrl(url) === url, "Use a public website address."),
});
export type SiteBlock = z.infer<typeof SiteBlockSchema>;

export const WORKFLOW_PHASES_MAX = 8;
export const WORKFLOW_STEPS_MAX = 40;
export const WORKFLOW_ID_MAX_LENGTH = 32;
export const WORKFLOW_LABEL_MAX_LENGTH = 80;
export const WORKFLOW_PHASE_TITLE_MAX_LENGTH = 40;

export const WORKFLOW_STATUSES = ["running", "done", "failed", "stopped"] as const;
export const WorkflowStatusSchema = z.enum(WORKFLOW_STATUSES);
export type WorkflowStatus = z.infer<typeof WorkflowStatusSchema>;

export const WORKFLOW_PHASE_STATUSES = ["pending", "running", "done", "failed"] as const;
export const WorkflowPhaseStatusSchema = z.enum(WORKFLOW_PHASE_STATUSES);
export type WorkflowPhaseStatus = z.infer<typeof WorkflowPhaseStatusSchema>;

export const WORKFLOW_STEP_STATUSES = ["pending", "running", "done", "error"] as const;
export const WorkflowStepStatusSchema = z.enum(WORKFLOW_STEP_STATUSES);
export type WorkflowStepStatus = z.infer<typeof WorkflowStepStatusSchema>;

/** The research workflow's fixed phases and its first step; summaries count pages by them. */
export const WORKFLOW_SITE_PHASE = { id: "site", title: "Site" } as const;
export const WORKFLOW_BRIEF_PHASE = { id: "brief", title: "Brief" } as const;
export const WORKFLOW_SITEMAP_STEP = { id: "sitemap", label: "Sitemap" } as const;

const WorkflowId = z.string().min(1).max(WORKFLOW_ID_MAX_LENGTH);
const DurationMs = z.number().int().min(0);

/** The most calls one merged step counts. */
export const WORKFLOW_STEP_COUNT_MAX = 999;

/**
 * One unit of a workflow's work: a public page path of the owner's own site
 * with its title, or a tool's label. Never a tool's arguments or results,
 * never page text, never a reason for an error.
 */
export const WorkflowStepSchema = z.object({
  id: WorkflowId,
  label: z.string().min(1).max(WORKFLOW_LABEL_MAX_LENGTH),
  detail: z.string().max(WORKFLOW_LABEL_MAX_LENGTH).optional(),
  status: WorkflowStepStatusSchema,
  durationMs: DurationMs.optional(),
  /** Repeated calls with one label fold into one step; absent means one. */
  count: z.number().int().min(2).max(WORKFLOW_STEP_COUNT_MAX).optional(),
});
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

export const WorkflowPhaseSchema = z.object({
  id: WorkflowId,
  title: z.string().min(1).max(WORKFLOW_PHASE_TITLE_MAX_LENGTH),
  status: WorkflowPhaseStatusSchema,
  durationMs: DurationMs.optional(),
  steps: z.array(WorkflowStepSchema).max(WORKFLOW_STEPS_MAX),
});
export type WorkflowPhase = z.infer<typeof WorkflowPhaseSchema>;

/**
 * Work the server did around a reply, as phases of steps: written by the
 * executor at step boundaries, never by the model. Opens the reply to a site
 * message (the research run) and settles with the run. `title` names the
 * work's subject, the site as `productSiteHost` names it ("acme.example"), so a
 * preview that sees only this message can still say what was read.
 */
export const WorkflowBlockSchema = z.object({
  kind: z.literal("workflow"),
  id: BlockId,
  title: z.string().min(1).max(WORKFLOW_LABEL_MAX_LENGTH),
  status: WorkflowStatusSchema,
  phases: z.array(WorkflowPhaseSchema).max(WORKFLOW_PHASES_MAX),
  durationMs: DurationMs.optional(),
});
export type WorkflowBlock = z.infer<typeof WorkflowBlockSchema>;

/** A pointer to server-owned repository work; approval and status never come from model text. */
export const SeoBlockSchema = z.object({
  kind: z.literal("seo"),
  id: BlockId,
  purpose: z.enum(["connect", "review", "status"]),
  changeId: Id.optional(),
});
export type SeoBlock = z.infer<typeof SeoBlockSchema>;

export const CodingBlockSchema = z.object({ kind: z.literal("coding"), id: BlockId, taskId: Id });
export type CodingBlock = z.infer<typeof CodingBlockSchema>;

export const MessageBlockSchema = z.discriminatedUnion("kind", [
  TextBlockSchema,
  ToolBlockSchema,
  StepsBlockSchema,
  ImageBlockSchema,
  QuestionBlockSchema,
  MarketingBlockSchema,
  AppRequestBlockSchema,
  SiteBlockSchema,
  WorkflowBlockSchema,
  SeoBlockSchema,
  CodingBlockSchema,
]);
export type MessageBlock = z.infer<typeof MessageBlockSchema>;

/** Tools that hand a reply to the owner; the words before them remain its lead-in. */
const INTERACTION_TOOLS = new Set([
  "ask",
  "present_marketing",
  "request_app",
  "present_seo",
  "present_coding",
]);

/** A call that does the bot's own work, not one that hands the reply to its owner. */
export function isWorkingTool(block: MessageBlock): block is ToolBlock {
  return block.kind === "tool" && !INTERACTION_TOOLS.has(block.name);
}

/** Last working tool call: earlier prose is narration, later prose is the visible answer. */
export function narrationBoundary(blocks: readonly MessageBlock[]): number {
  return blocks.findLastIndex(isWorkingTool);
}
export type TextBlock = z.infer<typeof TextBlockSchema>;
export type ToolBlock = z.infer<typeof ToolBlockSchema>;

/** A duration as the chat shows it: "0.8s", "12s", "1m 12s", "2m". */
export function formatDuration(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const tenths = Math.round(safe / 100);
  if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`;
  const seconds = Math.round(safe / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/** Page steps that finished in the Site phase; null when the workflow never had that phase. */
function pagesRead(block: Pick<WorkflowBlock, "phases">): number | null {
  const site = block.phases.find((phase) => phase.id === WORKFLOW_SITE_PHASE.id);
  if (!site) return null;
  return site.steps.filter((step) => step.id !== WORKFLOW_SITEMAP_STEP.id && step.status === "done")
    .length;
}

/**
 * A workflow in one line, for its folded card and for previews: what was read
 * from the site, how many pages, how long. `host` is the site as
 * `productSiteHost` names it; the block's title when left out. Counts only
 * pages that completed.
 */
export function workflowSummary(
  block: Pick<WorkflowBlock, "title" | "status" | "phases" | "durationMs">,
  host: string = block.title,
): string {
  switch (block.status) {
    case "running":
      return `Reading ${host}…`;
    case "failed":
      return "Stopped before the brief";
    case "stopped":
      return "Stopped";
    case "done": {
      const pages = pagesRead(block);
      const duration = block.durationMs === undefined ? [] : [formatDuration(block.durationMs)];
      if (pages === 0) return [`Couldn't read ${host}`, ...duration].join(" · ");
      const count = pages === null ? [] : [`${pages} ${pages === 1 ? "page" : "pages"}`];
      return [`Read ${host}`, ...count, ...duration].join(" · ");
    }
  }
}

/**
 * A stopped reply's tool calls: those that returned before the run ended
 * (complete or error) and those still running when it did (stopped).
 */
export function toolCallTally(blocks: readonly MessageBlock[]): {
  finished: number;
  interrupted: number;
} {
  let finished = 0;
  let interrupted = 0;
  for (const block of blocks) {
    if (block.kind !== "tool") continue;
    if (block.status === "stopped") interrupted += 1;
    else if (block.status !== "running") finished += 1;
  }
  return { finished, interrupted };
}

export const MessageRoleSchema = z.enum(["user", "bot"]);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

/**
 * How a model runs inference. "confidential" means the provider runs it
 * inside hardware enclaves (TEEs); a property of the provider, not a
 * verification result.
 */
export const InferenceSchema = z.enum(["confidential", "standard"]);
export type Inference = z.infer<typeof InferenceSchema>;

/**
 * Why a scheduled occurrence stayed silent: nothing was due, recurring work
 * was paused, the task changed since it fired, or an app request of its own
 * still waits on the owner. Recorded on both of its messages, the instruction
 * and the reply, in place of a bubble: such a reply has nothing to show.
 */
export const SILENT_OUTCOMES = ["nothing_due", "paused", "changed", "waiting_app"] as const;
export type SilentOutcome = (typeof SILENT_OUTCOMES)[number];
export const SilentOutcomeSchema = z.enum(SILENT_OUTCOMES);

/** Wire message — never carries userId. */
export const MessageSchema = z.object({
  id: Id,
  seq: z.number().int().min(1),
  role: MessageRoleSchema,
  blocks: z.array(MessageBlockSchema),
  runId: Id.optional(),
  /** Set only on the user message a schedule fired; the owner did not send it. */
  scheduleId: Id.optional(),
  /** Set on a silent scheduled occurrence's instruction and reply: why nothing was said. */
  outcome: SilentOutcomeSchema.optional(),
  /** Set on bot messages: whether the model that wrote it ran confidentially. */
  inference: InferenceSchema.optional(),
  /**
   * Set on bot messages: tokens in the model's context at the end of the
   * reply (its last call's input and output), for the composer's context ring.
   */
  contextTokens: z.number().int().nonnegative().optional(),
  createdAt: IsoDate,
});
export type Message = z.infer<typeof MessageSchema>;

export const RUN_ACTIVE_STATUSES = ["queued", "running"] as const;
export const RunStatusSchema = z.enum(["queued", "running", "done", "failed", "cancelled"]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

/** What `chat.stop` found: nothing active, a run (or a sub task) still settling, or a run that settled within the wait. */
export const STOP_STATES = ["idle", "stopping", "stopped"] as const;
export const StopStateSchema = z.enum(STOP_STATES);
export type StopState = z.infer<typeof StopStateSchema>;

/**
 * How a run concluded, beside how it ended: written by the server from what it
 * holds (blocks, checks, the runtime's done reason, the stop cause, the error
 * class), never from the model's words. Absent on runs from before outcomes:
 * unknown, never achieved.
 */
export const RUN_OUTCOMES = [
  "achieved",
  "awaiting_input",
  "incomplete",
  "stopped",
  "failed",
] as const;
export const RunOutcomeSchema = z.enum(RUN_OUTCOMES);
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;
/**
 * One closed list across outcomes: reply|check|silent (achieved);
 * question|review|app_request|human_check (awaiting_input);
 * budget_exhausted|empty_answer|unverified|process_restart (incomplete);
 * owner_stop|parent_stop|paused|runtime_outdated (stopped);
 * provider|tool|entitlement|internal (failed). runtime_outdated: a browser
 * slot's computer runs an image from before full browser access and refused
 * its input, so the harness ended the run.
 */
export const RUN_REASONS = [
  "reply",
  "check",
  "silent",
  "question",
  "review",
  "app_request",
  "human_check",
  "budget_exhausted",
  "empty_answer",
  "unverified",
  "process_restart",
  "owner_stop",
  "parent_stop",
  "paused",
  "runtime_outdated",
  "provider",
  "tool",
  "entitlement",
  "internal",
] as const;
export const RunReasonSchema = z.enum(RUN_REASONS);
export type RunReason = z.infer<typeof RunReasonSchema>;
/** Optional on a run and on its terminal events; absent from an older server. */
const RunConclusionFields = {
  outcome: RunOutcomeSchema.optional(),
  reason: RunReasonSchema.optional(),
};

/** Metering, set when the run settles: tool calls plus model turns, and tokens used. */
const RunMetering = {
  steps: z.number().int().min(0).optional(),
  tokens: z.number().int().min(0).optional(),
};

export const RunSchema = z.object({
  id: Id,
  status: RunStatusSchema,
  /** Clamped and secret-sanitized before it ever reaches the wire. */
  error: z.string().max(RUN_ERROR_MAX_LENGTH).optional(),
  ...RunMetering,
  ...RunConclusionFields,
  /** When its owner asked it to stop: set while the run still settles, kept once it has. Absent from an older server. */
  stopRequestedAt: IsoDate.optional(),
  createdAt: IsoDate,
});
export type Run = z.infer<typeof RunSchema>;

/** "Stopped", with the reply's tool calls when they were counted. */
function stoppedLabel(counts?: { finished: number; interrupted: number }): string {
  const parts = [
    ...(counts && counts.finished > 0 ? [`${counts.finished} finished`] : []),
    ...(counts && counts.interrupted > 0 ? [`${counts.interrupted} interrupted`] : []),
  ];
  return parts.length > 0 ? `Stopped · ${parts.join(", ")}` : "Stopped";
}

/**
 * A settled run in one line, from its outcome: nothing for a result that
 * speaks for itself (achieved), the owner's turn, why it fell short, or how it
 * stopped. `stopped` counts come from the reply's tool blocks (`toolCallTally`).
 * A run from before outcomes says only how it ended; an active run says nothing.
 */
export function runOutcomeLabel(
  run: Pick<Run, "status" | "outcome" | "reason">,
  stopped?: { finished: number; interrupted: number },
): string {
  switch (run.outcome) {
    case "achieved":
      return "";
    case "awaiting_input":
      return "Waiting for you";
    case "incomplete":
      return run.reason === "budget_exhausted"
        ? "Step limit reached"
        : run.reason === "empty_answer"
          ? "Ended without a reply"
          : run.reason === "process_restart"
            ? "Interrupted by a restart"
            : "Not verified";
    case "stopped":
      return stoppedLabel(stopped);
    case "failed":
      return "Something went wrong";
    default:
      return run.status === "cancelled"
        ? "Stopped"
        : run.status === "failed"
          ? "Something went wrong"
          : "";
  }
}

export const COMPUTER_HANDOFF_REASON_MAX_LENGTH = 200;

/**
 * Who drives the desktop. The owner takes over explicitly and hands it back;
 * while they hold it the bot pauses and sees nothing. `request` is set when
 * the bot asked its owner to step in (a sign-in, a code) and cleared once
 * the owner takes over.
 */
export const ComputerHolderSchema = z.enum(["bot", "owner"]);
export type ComputerHolder = z.infer<typeof ComputerHolderSchema>;

export const ComputerSignInStateSchema = z.object({
  id: Id,
  botId: Id,
  appId: ComputerAppIdSchema,
  requestBlockId: BlockId.optional(),
  startedAt: IsoDate,
});
export type ComputerSignInState = z.infer<typeof ComputerSignInStateSchema>;

export const ComputerControlSchema = z.object({
  /** Durable owner-wide privacy hold; only an exact explicit finish releases it. */
  signIn: ComputerSignInStateSchema.optional(),
  holder: ComputerHolderSchema,
  request: z
    .object({
      reason: z.string().max(COMPUTER_HANDOFF_REASON_MAX_LENGTH),
      /** A human check on the bot's screen: the site's ask, not the bot's. */
      kind: z.literal("human-check").optional(),
    })
    .nullable(),
  /** Why the hold looks the way it does: the owner has been away, or it ended for that reason. */
  notice: z.enum(["sign-in-idle", "sign-in-ended"]).optional(),
});
export type ComputerControl = z.infer<typeof ComputerControlSchema>;

export const BOT_CONTROL: ComputerControl = { holder: "bot", request: null };

/**
 * One persisted message, current run and desktop control per owned bot,
 * archived task sessions excepted; no conversation history.
 */
export const ChatPreviewSchema = z.object({
  botId: Id,
  /** The latest message that said something; a silent occurrence's pair is passed over. */
  message: MessageSchema.nullable(),
  /**
   * The chat's latest seq, silent messages included, so a client can tell
   * them read. Absent from an empty chat, and from an older server.
   */
  seq: z.number().int().min(1).optional(),
  run: RunSchema.nullable(),
  control: ComputerControlSchema,
});
export type ChatPreview = z.infer<typeof ChatPreviewSchema>;

export const ComputerStateSchema = z.enum(["unavailable", "off", "starting", "running", "error"]);
export type ComputerState = z.infer<typeof ComputerStateSchema>;

/**
 * Which computer a request or event targets. "own" is the bot's screen on
 * its owner's Confidential machine; "local" is the owner's own machine,
 * available only after an explicit grant. Absent on the wire means "own", so
 * older clients and stored events stay valid.
 */
export const ComputerSurfaceSchema = z.enum(["own", "local"]);
export type ComputerSurface = z.infer<typeof ComputerSurfaceSchema>;
export const COMPUTER_SURFACE_DEFAULT: ComputerSurface = "own";

/**
 * The local ("your computer") grant as the owner sees it. Carries no device id
 * or hostname — the client already knows its own device, and a hostname is
 * name-like and never crosses the wire (privacy invariant #1).
 */
export const LocalGrantStateSchema = z.object({
  connected: z.boolean(),
  since: IsoDate.nullable(),
});
export type LocalGrantState = z.infer<typeof LocalGrantStateSchema>;

/**
 * Whether a bot's browser leaves the internet from its owner's own Mac
 * ("Through your Mac"). Carries no device id, address or link credential;
 * whether that Mac is connected right now is known only to the Mac itself.
 */
export const EgressStateSchema = z.object({
  /** Absent on older per-bot grants. Workspace choices cover current and future bots. */
  scope: z.enum(["bot", "workspace"]).optional(),
  on: z.boolean(),
  since: IsoDate.nullable(),
});
export type EgressState = z.infer<typeof EgressStateSchema>;

/**
 * Boot steps a provider can report, in boot order. Labels live in the web;
 * no provider text ever crosses the wire.
 */
export const BOOT_STEP_IDS = ["reserve", "boot", "pull", "start", "verify"] as const;
export const BootStepIdSchema = z.enum(BOOT_STEP_IDS);
export type BootStepId = z.infer<typeof BootStepIdSchema>;

export const BootProgressSchema = z.object({
  /** Ordered steps this provider reports; weights sum to ~100, expectedMs drives in-step easing. */
  steps: z
    .array(
      z.object({
        id: BootStepIdSchema,
        weight: z.number().positive(),
        expectedMs: z.number().int().positive(),
      }),
    )
    .min(1),
  /** Index into steps of the step in progress. */
  active: z.number().int().min(0),
  /** When the active step was first observed (server clock). */
  stepStartedAt: IsoDate,
  /** When this boot (deployment) started. */
  startedAt: IsoDate,
});
export type BootProgress = z.infer<typeof BootProgressSchema>;

export const ComputerStatusSchema = z.object({
  state: ComputerStateSchema,
  /** Only meaningful while state is "starting"; absent when the provider can't tell. */
  progress: BootProgressSchema.optional(),
});
export type ComputerStatus = z.infer<typeof ComputerStatusSchema>;

const coordinate = z.number().int().min(0).max(4096);

/** One desktop action; the bot's tools and the owner's own input share it. */
/**
 * An http(s) address a bot may open: no credentials, at most 2048 characters,
 * and nothing the computer's own check refuses (control.py parse_url): no
 * whitespace, control, format or separator character anywhere.
 */
export const BrowserUrl = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => {
    if (/[\s\p{C}\p{Z}]/u.test(value)) return false;
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
      );
    } catch {
      return false;
    }
  }, "An http or https address without credentials");

export const ComputerActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    x: coordinate,
    y: coordinate,
    button: z.enum(["left", "right", "middle"]).default("left"),
    double: z.boolean().default(false),
  }),
  z.object({ type: z.literal("move"), x: coordinate, y: coordinate }),
  z.object({ type: z.literal("type"), text: z.string().max(4000) }),
  /** xdotool key syntax, e.g. "Return", "ctrl+l", "alt+Tab". */
  z.object({ type: z.literal("key"), keys: z.string().min(1).max(64) }),
  z.object({
    type: z.literal("scroll"),
    x: coordinate,
    y: coordinate,
    direction: z.enum(["up", "down"]),
    amount: z.number().int().min(1).max(10).default(3),
  }),
  z.object({ type: z.literal("wait"), ms: z.number().int().min(1).max(5000) }),
  /**
   * Navigate the screen's browser to a web address (the current tab, or a
   * new one), instead of typing into the address bar; the computer's own
   * runtime performs it through the hush extension, never through DevTools.
   */
  z.object({
    type: z.literal("open"),
    url: BrowserUrl,
    newTab: z.boolean().default(false),
  }),
]);
export type ComputerAction = z.infer<typeof ComputerActionSchema>;
export type ComputerActionInput = z.input<typeof ComputerActionSchema>;

export const COMPUTER_INPUT_MAX_ACTIONS = 16;

export const ComputerInputInput = z.object({
  botId: Id,
  surface: ComputerSurfaceSchema.default(COMPUTER_SURFACE_DEFAULT),
  actions: z.array(ComputerActionSchema).min(1).max(COMPUTER_INPUT_MAX_ACTIONS),
});

const seq = z.number().int().min(1);

/**
 * A bot's durable events. `seq` is monotonic per bot and allocated without
 * gaps; clients resume from the highest seq they have seen and the server
 * replays everything after it. Every event is stored, so none carries prose
 * in flight: the running reply streams through `LiveEventSchema` instead.
 * Tool events carry names only — never arguments or results.
 */
export const BotEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("run.started"), seq, runId: Id }),
  /** A user message, or the bot's reply when its run claims it (blocks still empty). */
  z.object({ type: z.literal("message.created"), seq, message: MessageSchema }),
  /** The bot's reply as settled: every block finished, in order. */
  z.object({ type: z.literal("message.updated"), seq, message: MessageSchema }),
  /** The run's terminal events carry its metering, so an open chat shows it without a reload. */
  z.object({
    type: z.literal("run.completed"),
    seq,
    runId: Id,
    ...RunMetering,
    ...RunConclusionFields,
  }),
  z.object({
    type: z.literal("run.failed"),
    seq,
    runId: Id,
    error: z.string().max(RUN_ERROR_MAX_LENGTH),
    ...RunMetering,
    ...RunConclusionFields,
  }),
  z.object({
    type: z.literal("run.cancelled"),
    seq,
    runId: Id,
    ...RunMetering,
    ...RunConclusionFields,
  }),
  /** Its owner asked the running reply to stop; a tool call may still be settling. `run.cancelled` follows once it has. */
  z.object({ type: z.literal("run.stopping"), seq, runId: Id }),
  z.object({
    type: z.literal("computer.status"),
    seq,
    surface: ComputerSurfaceSchema.default(COMPUTER_SURFACE_DEFAULT),
    status: ComputerStatusSchema,
  }),
  z.object({
    type: z.literal("computer.control"),
    seq,
    surface: ComputerSurfaceSchema.default(COMPUTER_SURFACE_DEFAULT),
    control: ComputerControlSchema,
  }),
  /**
   * One desktop action the bot performed, for the live cursor only: where it
   * pointed, never what it typed. Pruned with the run's progress.
   */
  z.object({
    type: z.literal("computer.action"),
    seq,
    runId: Id,
    surface: ComputerSurfaceSchema.default(COMPUTER_SURFACE_DEFAULT),
    kind: z.enum(["move", "click", "scroll", "type", "key"]),
    x: coordinate.optional(),
    y: coordinate.optional(),
  }),
  /**
   * The bot changed a space or its pages during a run, so an open Spaces view
   * refetches. Ids only — never a name, title or page text.
   */
  z.object({ type: z.literal("space.changed"), seq, spaceId: Id }),
  z.object({
    type: z.literal("coding.changed"),
    seq,
    taskId: Id,
    version: z.number().int().positive(),
  }),
  /** The owner turned routing this bot's browser through their Mac on or off. */
  z.object({ type: z.literal("computer.egress"), seq, egress: EgressStateSchema }),
]);
export type BotEvent = z.infer<typeof BotEventSchema>;

/** Run-scoped events that only matter live; dropped once the run has settled. */
export const TRANSIENT_EVENT_TYPES: ReadonlySet<BotEvent["type"]> = new Set(["computer.action"]);

/** The in-memory copy of a running reply: its message with the blocks so far. */
export const LiveRunSchema = z.object({
  runId: Id,
  message: MessageSchema,
});
export type LiveRun = z.infer<typeof LiveRunSchema>;

/**
 * What a running reply says while it runs. Never stored, never sequenced:
 * a client that missed any of these is healed by the next `run.live`
 * snapshot (sent when it connects) or by the block's finished copy. Every
 * event names its run, message and block, so replies of different bots on
 * one stream can never mix.
 */
export const LiveEventSchema = z.discriminatedUnion("type", [
  /** The whole reply so far; sent to each new subscriber for each run in progress. */
  z.object({ type: z.literal("run.live"), runId: Id, message: MessageSchema }),
  /** A block created or finished: the full block, which replaces any streamed text. */
  z.object({
    type: z.literal("block.updated"),
    runId: Id,
    messageId: Id,
    block: MessageBlockSchema,
  }),
  /**
   * Legacy: text for an open block as it was written. No current server
   * sends it and clients ignore it; it stays so an older server's stream
   * still parses.
   */
  z.object({
    type: z.literal("block.delta"),
    runId: Id,
    messageId: Id,
    blockId: BlockId,
    delta: z.string(),
  }),
  /** The model call failed and will be retried; `nextAt` is when. */
  z.object({
    type: z.literal("run.retry"),
    runId: Id,
    attempt: z.number().int().min(1),
    nextAt: IsoDate,
  }),
]);
export type LiveEvent = z.infer<typeof LiveEventSchema>;

/** The most bots one stream subscription may resume at once. */
export const STREAM_CURSORS_MAX = 128;

/**
 * Where to resume each bot's durable events: the highest `seq` the client has
 * applied. A bot that is absent gets no replay (the client loads its history
 * with `chat.get`, which reads the cursor first).
 */
export const StreamCursorsInput = z
  .record(Id, z.number().int().min(0))
  .refine((cursors) => Object.keys(cursors).length <= STREAM_CURSORS_MAX, {
    message: "Too many cursors",
  });
export type StreamCursors = z.infer<typeof StreamCursorsInput>;

/**
 * One stream per account carries every bot the account owns, task sessions
 * included: durable events tagged with their bot and seq, live events that
 * are never stored, bots as they appear or change, and liveness frames.
 * `connected` is always first; `heartbeat` follows silence.
 */
export const StreamFrameSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("connected") }),
  z.object({ kind: z.literal("heartbeat") }),
  z.object({ kind: z.literal("event"), botId: Id, event: BotEventSchema }),
  z.object({ kind: z.literal("live"), botId: Id, event: LiveEventSchema }),
  /** A bot created, named or otherwise changed; the full wire bot. */
  z.object({ kind: z.literal("bot"), bot: BotSchema }),
]);
export type StreamFrame = z.infer<typeof StreamFrameSchema>;

/** Gateway ids such as "deepseek/deepseek-v4.1-flash" stay well under this. */
export const MODEL_ID_MAX_LENGTH = 120;

/** A model the owner may pick for a bot's replies. */
export const ModelOptionSchema = z.object({
  id: z.string().min(1).max(MODEL_ID_MAX_LENGTH),
  /** Display name such as "DeepSeek V4.1 Flash"; the id when unknown. */
  name: z.string().min(1).max(120),
  /** Tokens the model can hold; null when unknown. */
  contextWindow: z.number().int().positive().nullable(),
});
export type ModelOption = z.infer<typeof ModelOptionSchema>;

export const SendMessageInput = z
  .object({
    botId: Id,
    text: z.string().trim().min(1).max(MESSAGE_TEXT_MAX_LENGTH),
    /** Client-generated idempotency key; retried sends return the same run. */
    clientNonce: z.string().min(1).max(64),
    /**
     * The owner hands their bot a website: the message is stored as a site
     * block, not as prose, and the server builds the research instruction
     * from it. `text` carries the same address in its canonical form. It may
     * answer an open question, in the field only: never with an option picked,
     * and never beside a card decision.
     */
    site: z.string().max(PRODUCT_URL_MAX_LENGTH).optional(),
    /** CMO creation preference. Core persists canonical text; this grants no publishing rights. */
    setupIntent: CmoSetupIntentSchema.optional(),
    /**
     * The open question this message answers (in the bot's latest message) and
     * the options picked; empty when answered in the owner's own words.
     */
    answering: z
      .object({ blockId: BlockId, selected: z.array(OptionIndex).max(QUESTION_OPTIONS_MAX) })
      .optional(),
    /**
     * The sending client shows the bot's questions, so the reply may ask one.
     * Clients from before questions leave it out and are never asked: they
     * would drop the question and wait on an answer nobody can see.
     */
    questions: z.boolean().optional(),
    /** An owner decision on one immutable marketing card; core supplies its canonical message text. */
    marketingAnswer: MarketingAnswerSchema.optional(),
    /** Only capable clients receive native marketing cards. Older clients receive text instead. */
    marketingCards: z.boolean().optional(),
    /** Owner continuation of one exact browser app request. */
    appAnswer: AppAnswerSchema.optional(),
    /** Only capable clients receive contextual browser app requests. */
    appRequests: z.boolean().optional(),
    /** One of SystemStatus.models; the server's default model when left out. */
    model: z.string().trim().min(1).max(MODEL_ID_MAX_LENGTH).optional(),
    /** Steps and reasoning for this reply, as scheduled tasks have; the runtime's default when left out. */
    effort: ScheduleEffortSchema.optional(),
    /**
     * The owner isn't waiting to review: the bot decides questions and reviews
     * itself. Passwords, codes, human checks, sign-ins and anything that
     * publishes, sends or pays still go to the owner.
     */
    autoApprove: z.boolean().optional(),
  })
  .refine((input) => input.site === undefined || normalizeProductUrl(input.site) === input.text, {
    message: "Use a public website address.",
    path: ["site"],
  })
  .refine(
    (input) =>
      input.site === undefined ||
      (input.marketingAnswer === undefined && input.appAnswer === undefined),
    { message: "A site message answers no card", path: ["site"] },
  )
  .refine((input) => input.site === undefined || !input.answering?.selected.length, {
    message: "A site message picks no option",
    path: ["site"],
  })
  .refine(
    (input) =>
      input.setupIntent === undefined ||
      (input.marketingAnswer === undefined &&
        input.appAnswer === undefined &&
        input.answering === undefined &&
        input.autoApprove !== true),
    { message: "A setup choice answers no card and grants no approval", path: ["setupIntent"] },
  );
export type SendMessageInput = z.input<typeof SendMessageInput>;

const TOOL_LABELS: Record<string, string> = {
  shell: "Shell",
  request_app: "Open app",
  computer_observe: "Look at screen",
  computer_act: "Use desktop",
  read_file: "Read file",
  write_file: "Write file",
  list_files: "List files",
  ask_owner: "Ask owner",
  ask: "Ask",
  spaces_list: "List spaces",
  pages_search: "Search pages",
  page_read: "Read page",
  item_get: "Read approved post",
  browser_activity_list: "Review activity",
  browser_activity_begin: "Prepare action",
  browser_activity_record: "Save outcome",
  mailbox_info: "Check mailbox",
  mail_threads: "Browse mail",
  mail_thread: "Read mail",
  page_write: "Write page",
  space_create: "Create space",
  skill_read: "Read skill",
  delegate: "Delegate",
};

/** Human label for a tool name, shared by server (steps blocks) and UI. */
export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name.replaceAll("_", " ");
}

const CloudBackendSchema = z.enum(["e2b", "daytona", "none"]);

export const SystemStatusSchema = z.object({
  /** The model every bot runs on; there is no other. */
  modelConnected: z.boolean(),
  /** The default model's gateway id, such as "xiaomi/mimo-v2.6-pro"; null when no model. */
  model: z.string().nullable(),
  /** The models an owner may pick, default first; empty when no model or from an older server. */
  models: z.array(ModelOptionSchema).default([]),
  computers: z.object({
    /** The cloud backend serving each owner's Confidential machine. */
    cloud: CloudBackendSchema,
    /** The owner's own machine ("your computer"), additive to the sandbox above. */
    host: z.enum(["macos", "none"]),
    /** Whether a bot's browser can be routed through its owner's Mac (a relay is configured). */
    egress: z.boolean(),
  }),
  connections: z
    .object({
      /** Providers this server can connect: those with client credentials, plus "fake" in development. */
      providers: z.array(ConnectionProviderSchema),
    })
    /** Empty from an older server. */
    .default({ providers: [] }),
});
export type SystemStatus = z.infer<typeof SystemStatusSchema>;
