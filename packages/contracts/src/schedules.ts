import * as z from "zod";
import { MESSAGE_TEXT_MAX_LENGTH, MODEL_ID_MAX_LENGTH, SILENT_OUTCOMES } from "./chat.js";
import { Id, IsoDate } from "./domain.js";
import type { ScheduleEffort } from "./effort.js";
import { ScheduleEffortSchema } from "./effort.js";
import { TimeZoneSchema } from "./time-zone.js";

export const SCHEDULES_PER_BOT_MAX = 10;
/** A fired instruction becomes the run's user message, so it shares the message cap. */
export const SCHEDULE_INSTRUCTION_MAX_LENGTH = MESSAGE_TEXT_MAX_LENGTH;
/** A slot id such as "measure"; set by a bot template, never by the owner. */
export const SCHEDULE_SLOT_MAX_LENGTH = 32;

export const SCHEDULE_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type ScheduleDay = (typeof SCHEDULE_DAYS)[number];
export const ScheduleDaySchema = z.enum(SCHEDULE_DAYS);

/** Local wall time, "HH:MM" on a 24-hour clock. */
export const TimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export { isValidTimeZone, localDateKey, TimeZoneSchema } from "./time-zone.js";

/**
 * How the latest due occurrence went; "missed" means it was too late to run.
 * "human_check" and "needs_owner" mean the run stopped on the computer: at a
 * human check, or at something only the owner can do. "failed" means the run
 * itself failed (a model or computer error), so "ran" never hides a lost
 * day. "runtime_outdated" means the bot's computer runs an image from before
 * full browser access and refused its input, so the run stopped early. The silent outcomes mean it ran and had nothing to say, so the chat
 * shows no bubble. An older web shows no label for a code it doesn't know.
 */
export const SCHEDULE_OUTCOMES = [
  "ran",
  "busy",
  "needs_plan",
  "missed",
  "human_check",
  "needs_owner",
  "failed",
  "runtime_outdated",
  ...SILENT_OUTCOMES,
] as const;
export type ScheduleOutcome = (typeof SCHEDULE_OUTCOMES)[number];
export const ScheduleOutcomeSchema = z.enum(SCHEDULE_OUTCOMES);

export type { ScheduleEffort } from "./effort.js";
export { SCHEDULE_EFFORTS, ScheduleEffortSchema, STEP_BUDGET_NOTICE } from "./effort.js";

/**
 * Per-schedule run options when none were chosen (and for a run whose schedule
 * is gone): the bot's own computer, the chat's history, medium effort.
 */
export const SCHEDULE_OPTION_DEFAULTS = {
  useComputer: true,
  freshStart: false,
  effort: "medium",
} as const satisfies { useComputer: boolean; freshStart: boolean; effort: ScheduleEffort };

/** Non-empty and unique; the server stores them in SCHEDULE_DAYS order. */
export const ScheduleDaysSchema = z
  .array(ScheduleDaySchema)
  .min(1)
  .max(SCHEDULE_DAYS.length)
  .refine((days) => new Set(days).size === days.length, "Days must be unique");

/** Raw instruction input; trimmed. Instructions are user content: never logged. */
export const ScheduleInstructionInput = z
  .string()
  .trim()
  .min(1)
  .max(SCHEDULE_INSTRUCTION_MAX_LENGTH);

/** One of SystemStatus.models; the server's default model when left out. */
export const ScheduleModelInput = z.string().trim().min(1).max(MODEL_ID_MAX_LENGTH);

/** Wire schedule — never carries botId or userId. Fires at most once a day. */
export const ScheduleSchema = z.object({
  id: Id,
  instruction: z.string(),
  days: z.array(ScheduleDaySchema),
  time: TimeOfDaySchema,
  timeZone: z.string(),
  enabled: z.boolean(),
  /** Null while disabled. */
  nextRunAt: IsoDate.nullable(),
  lastRunAt: IsoDate.nullable(),
  lastOutcome: ScheduleOutcomeSchema.nullable(),
  /** Off: the run gets no computer tools and never boots one. */
  useComputer: z.boolean(),
  /** On: the run starts without the chat's earlier history. */
  freshStart: z.boolean(),
  effort: ScheduleEffortSchema,
  /** Set when a bot template owns this schedule (a CMO slot); such schedules cannot be deleted. */
  slot: z.string().max(SCHEDULE_SLOT_MAX_LENGTH).optional(),
  /** The owner's model for these runs; the server's default when absent. */
  model: z.string().max(MODEL_ID_MAX_LENGTH).optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type Schedule = z.infer<typeof ScheduleSchema>;

/** `slot` is never accepted here: only a template's own setup assigns one. */
export const CreateScheduleInput = z.object({
  botId: Id,
  instruction: ScheduleInstructionInput,
  days: ScheduleDaysSchema,
  time: TimeOfDaySchema,
  timeZone: TimeZoneSchema,
  enabled: z.boolean().default(true),
  useComputer: z.boolean().default(SCHEDULE_OPTION_DEFAULTS.useComputer),
  freshStart: z.boolean().default(SCHEDULE_OPTION_DEFAULTS.freshStart),
  effort: ScheduleEffortSchema.default(SCHEDULE_OPTION_DEFAULTS.effort),
  model: ScheduleModelInput.optional(),
});
export type CreateScheduleInput = z.input<typeof CreateScheduleInput>;

/** Absent fields stay as they are; a null `model` returns to the server's default. */
export const UpdateScheduleInput = z.object({
  botId: Id,
  scheduleId: Id,
  instruction: ScheduleInstructionInput.optional(),
  days: ScheduleDaysSchema.optional(),
  time: TimeOfDaySchema.optional(),
  timeZone: TimeZoneSchema.optional(),
  enabled: z.boolean().optional(),
  useComputer: z.boolean().optional(),
  freshStart: z.boolean().optional(),
  effort: ScheduleEffortSchema.optional(),
  model: ScheduleModelInput.nullable().optional(),
});
export type UpdateScheduleInput = z.input<typeof UpdateScheduleInput>;
