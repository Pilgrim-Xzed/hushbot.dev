import * as z from "zod";

/** How much a run may do: low, medium or high sets its step budget and reasoning. */
export const SCHEDULE_EFFORTS = ["low", "medium", "high"] as const;
export type ScheduleEffort = (typeof SCHEDULE_EFFORTS)[number];
export const ScheduleEffortSchema = z.enum(SCHEDULE_EFFORTS);
