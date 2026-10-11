import * as z from "zod";
import { BotSchema, Id, IsoDate } from "./domain.js";

export const MESSAGE_TEXT_MAX_LENGTH = 4000;
export const RUN_ERROR_MAX_LENGTH = 300;

/**
 * Identifies a block within its message, so live updates can address it.
 * Messages written before blocks had ids carry none.
 */
export const BlockId = z.string().min(1).max(64);

/**
 * A bot reply is an ordered list of blocks written as the model works: prose
 * and tool calls in the order they happened, then any shared screenshots.
 * A block's `status` is "streaming" only on the in-memory copy of a running
 * reply; the stored copy is written at block boundaries, finished.
 */
export const BlockStatusSchema = z.enum(["streaming", "done"]);
export type BlockStatus = z.infer<typeof BlockStatusSchema>;

/** Durable prose. */
export const TextBlockSchema = z.object({
  kind: z.literal("text"),
  id: BlockId.optional(),
  text: z.string(),
  status: BlockStatusSchema.optional(),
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
export const QUESTION_OPTIONS_MAX = 4;

const OptionIndex = z
  .number()
  .int()
  .min(0)
  .max(QUESTION_OPTIONS_MAX - 1);

export const QuestionOptionSchema = z.object({
  label: z.string().min(1).max(QUESTION_LABEL_MAX_LENGTH),
  description: z.string().max(QUESTION_DESCRIPTION_MAX_LENGTH).optional(),
});

/**
 * A question the bot put to its owner, ending its reply. The owner's next
 * message answers it; `answer` records which options they picked (empty when
 * they answered in their own words). No answer yet means still open.
 */
export const QuestionBlockSchema = z.object({
  kind: z.literal("question"),
  id: BlockId,
  question: z.string().min(1).max(QUESTION_TEXT_MAX_LENGTH),
  options: z.array(QuestionOptionSchema).min(QUESTION_OPTIONS_MIN).max(QUESTION_OPTIONS_MAX),
  multiple: z.boolean().optional(),
  recommended: OptionIndex.optional(),
  answer: z.object({ selected: z.array(OptionIndex).max(QUESTION_OPTIONS_MAX) }).optional(),
});
export type QuestionBlock = z.infer<typeof QuestionBlockSchema>;

export const MessageBlockSchema = z.discriminatedUnion("kind", [
  TextBlockSchema,
  ToolBlockSchema,
  StepsBlockSchema,
  ImageBlockSchema,
  QuestionBlockSchema,
]);
export type MessageBlock = z.infer<typeof MessageBlockSchema>;
export type TextBlock = z.infer<typeof TextBlockSchema>;
export type ToolBlock = z.infer<typeof ToolBlockSchema>;

export const MessageRoleSchema = z.enum(["user", "bot"]);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

/**
 * How a model runs inference. "confidential" means the provider runs it
 * inside hardware enclaves (TEEs); a property of the provider, not a
 * verification result.
 */
export const InferenceSchema = z.enum(["confidential", "standard"]);
export type Inference = z.infer<typeof InferenceSchema>;

/** Wire message — never carries userId. */
export const MessageSchema = z.object({
  id: Id,
  seq: z.number().int().min(1),
  role: MessageRoleSchema,
  blocks: z.array(MessageBlockSchema),
  runId: Id.optional(),
  /** Set only on the user message a schedule fired; the owner did not send it. */
  scheduleId: Id.optional(),
  /** Set on bot messages: whether the model that wrote it ran confidentially. */
  inference: InferenceSchema.optional(),
  createdAt: IsoDate,
});
export type Message = z.infer<typeof MessageSchema>;

export const RUN_ACTIVE_STATUSES = ["queued", "running"] as const;
export const RunStatusSchema = z.enum(["queued", "running", "done", "failed", "cancelled"]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RunSchema = z.object({
  id: Id,
  status: RunStatusSchema,
  /** Clamped and secret-sanitized before it ever reaches the wire. */
  error: z.string().max(RUN_ERROR_MAX_LENGTH).optional(),
  createdAt: IsoDate,
});
export type Run = z.infer<typeof RunSchema>;

export const COMPUTER_HANDOFF_REASON_MAX_LENGTH = 200;

/**
 * Who drives the desktop. The owner takes over explicitly and hands it back;
 * while they hold it the bot pauses and sees nothing. `request` is set when
 * the bot asked its owner to step in (a sign-in, a code) and cleared once
 * the owner takes over.
 */
export const ComputerHolderSchema = z.enum(["bot", "owner"]);
export type ComputerHolder = z.infer<typeof ComputerHolderSchema>;

export const ComputerControlSchema = z.object({
  holder: ComputerHolderSchema,
  request: z.object({ reason: z.string().max(COMPUTER_HANDOFF_REASON_MAX_LENGTH) }).nullable(),
});
export type ComputerControl = z.infer<typeof ComputerControlSchema>;

export const BOT_CONTROL: ComputerControl = { holder: "bot", request: null };

/**
 * One persisted message, current run and desktop control per owned bot; no
 * conversation history.
 */
export const ChatPreviewSchema = z.object({
  botId: Id,
  message: MessageSchema.nullable(),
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
  z.object({ type: z.literal("run.completed"), seq, runId: Id }),
  z.object({
    type: z.literal("run.failed"),
    seq,
    runId: Id,
    error: z.string().max(RUN_ERROR_MAX_LENGTH),
  }),
  z.object({ type: z.literal("run.cancelled"), seq, runId: Id }),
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
  /** More text for a streaming block, to append in order. */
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

export const SendMessageInput = z.object({
  botId: Id,
  text: z.string().trim().min(1).max(MESSAGE_TEXT_MAX_LENGTH),
  /** Client-generated idempotency key; retried sends return the same run. */
  clientNonce: z.string().min(1).max(64),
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
});
export type SendMessageInput = z.input<typeof SendMessageInput>;

const TOOL_LABELS: Record<string, string> = {
  shell: "Shell",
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
  /** The private model every bot runs on; there is no other. */
  modelConnected: z.boolean(),
  /** Catalog id such as "z-ai/glm-5.3-flash"; null when no model. */
  model: z.string().nullable(),
  computers: z.object({
    /** The cloud backend serving each owner's Confidential machine. */
    cloud: CloudBackendSchema,
    /** The owner's own machine ("your computer"), additive to the sandbox above. */
    host: z.enum(["macos", "none"]),
    /** Whether a bot's browser can be routed through its owner's Mac (a relay is configured). */
    egress: z.boolean(),
  }),
});
export type SystemStatus = z.infer<typeof SystemStatusSchema>;
