import * as z from "zod";

/** How much a run may do: low, medium or high sets its step budget and reasoning. */
export const SCHEDULE_EFFORTS = ["low", "medium", "high"] as const;
export type ScheduleEffort = (typeof SCHEDULE_EFFORTS)[number];
export const ScheduleEffortSchema = z.enum(SCHEDULE_EFFORTS);

/**
 * From this many model steps before a run's budget ends, the runtime tells
 * the model on every step how many are left, so it finishes or records what
 * it started and saves its checkpoint instead of being cut off mid-action.
 */
export const STEP_BUDGET_NOTICE = 6;
