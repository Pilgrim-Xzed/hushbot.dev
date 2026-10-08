import * as z from "zod";
import { MESSAGE_TEXT_MAX_LENGTH } from "./chat.js";
import { Id, IsoDate } from "./domain.js";

export const SCHEDULES_PER_BOT_MAX = 10;
/** A fired instruction becomes the run's user message, so it shares the message cap. */
export const SCHEDULE_INSTRUCTION_MAX_LENGTH = MESSAGE_TEXT_MAX_LENGTH;

export const SCHEDULE_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type ScheduleDay = (typeof SCHEDULE_DAYS)[number];
export const ScheduleDaySchema = z.enum(SCHEDULE_DAYS);

/** Local wall time, "HH:MM" on a 24-hour clock. */
export const TimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Whether the runtime knows this IANA time zone. */
export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The owner's IANA time zone, stored per schedule only. Coarse location data:
 * never logged.
 */
export const TimeZoneSchema = z.string().min(1).max(64).refine(isValidTimeZone);

/** How the latest due occurrence went; "missed" means it was too late to run. */
export const SCHEDULE_OUTCOMES = ["ran", "busy", "needs_plan", "missed"] as const;
export type ScheduleOutcome = (typeof SCHEDULE_OUTCOMES)[number];
export const ScheduleOutcomeSchema = z.enum(SCHEDULE_OUTCOMES);

/** How much a scheduled run may do: low, medium or high sets its step budget. */
export const SCHEDULE_EFFORTS = ["low", "medium", "high"] as const;
export type ScheduleEffort = (typeof SCHEDULE_EFFORTS)[number];
export const ScheduleEffortSchema = z.enum(SCHEDULE_EFFORTS);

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
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type Schedule = z.infer<typeof ScheduleSchema>;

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
});
export type CreateScheduleInput = z.input<typeof CreateScheduleInput>;

/** Absent fields stay as they are. */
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
});
export type UpdateScheduleInput = z.input<typeof UpdateScheduleInput>;
