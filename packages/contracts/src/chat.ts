import * as z from "zod";
import { Id, IsoDate } from "./domain.js";

export const MESSAGE_TEXT_MAX_LENGTH = 4000;
export const RUN_ERROR_MAX_LENGTH = 300;

/** Durable prose. */
export const TextBlockSchema = z.object({
  kind: z.literal("text"),
  text: z.string(),
});

/**
 * Audit-only tool activity, never tool arguments or results. Older messages
 * can contain aggregated counts; new entries identify each call and outcome.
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
  imageId: z.string().uuid(),
  width: z.number().int().min(1).max(16384),
  height: z.number().int().min(1).max(16384),
  mediaType: z.enum(["image/png", "image/jpeg"]),
  alt: z.literal("Computer screenshot"),
  surface: z.enum(["own", "local"]).optional(),
});

export const MessageBlockSchema = z.discriminatedUnion("kind", [
  TextBlockSchema,
  StepsBlockSchema,
  ImageBlockSchema,
]);
export type MessageBlock = z.infer<typeof MessageBlockSchema>;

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
 * Which computer a request or event targets. "own" is the bot's sandboxed
 * computer (selected by its computerType); "local" is the owner's own machine,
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
 * Per-bot event stream. `seq` is monotonic per bot; clients resume from the
 * highest seq they have seen. `heartbeat` is liveness-only (seq 0, never
 * stored). Tool events carry names only — never arguments or results.
 */
export const BotEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heartbeat"), seq: z.literal(0) }),
  z.object({ type: z.literal("run.started"), seq, runId: Id }),
  z.object({ type: z.literal("message.created"), seq, message: MessageSchema }),
  z.object({ type: z.literal("progress"), seq, runId: Id, delta: z.string() }),
  z.object({
    type: z.literal("tool.called"),
    seq,
    runId: Id,
    name: z.string(),
    callId: Id.optional(),
  }),
  z.object({
    type: z.literal("tool.completed"),
    seq,
    runId: Id,
    name: z.string(),
    callId: Id.optional(),
    outcome: z.enum(["ok", "error"]),
    durationMs: z.number().int().min(0),
  }),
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
]);
export type BotEvent = z.infer<typeof BotEventSchema>;

/** Run-scoped events that only matter live; dropped once the run has settled. */
export const TRANSIENT_EVENT_TYPES: ReadonlySet<BotEvent["type"]> = new Set([
  "progress",
  "computer.action",
]);

export const SendMessageInput = z.object({
  botId: Id,
  text: z.string().trim().min(1).max(MESSAGE_TEXT_MAX_LENGTH),
  /** Client-generated idempotency key; retried sends return the same run. */
  clientNonce: z.string().min(1).max(64),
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
  spaces_list: "List spaces",
  pages_search: "Search pages",
  page_read: "Read page",
  mailbox_info: "Check mailbox",
  mail_threads: "Browse mail",
  mail_thread: "Read mail",
  page_write: "Write page",
  space_create: "Create space",
  skill_read: "Read skill",
};

/** Human label for a tool name, shared by server (steps blocks) and UI. */
export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name.replaceAll("_", " ");
}

const CloudBackendSchema = z.enum(["e2b", "daytona", "none"]);

export const SystemStatusSchema = z.object({
  modelConnected: z.boolean(),
  /** The private model Confidential bots run on; they never fall back to the one above. */
  privateModelConnected: z.boolean(),
  /** Catalog id such as "anthropic/claude-sonnet-4.5"; null when no model. */
  model: z.string().nullable(),
  computers: z.object({
    /**
     * The cloud backend each Confidential bot gets a machine of its own from;
     * "none" without both a cloud backend and a private model.
     */
    confidential: CloudBackendSchema,
    cloud: CloudBackendSchema,
    container: z.enum(["docker", "microsandbox", "none"]),
    /** The owner's own machine ("your computer"), additive to the sandbox above. */
    host: z.enum(["macos", "none"]),
  }),
});
export type SystemStatus = z.infer<typeof SystemStatusSchema>;
