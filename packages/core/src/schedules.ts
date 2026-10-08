import { randomUUID } from "node:crypto";
import type {
  CreateScheduleInput as ScheduleCreationInput,
  ScheduleDay,
  ScheduleOutcome,
  UpdateScheduleInput as ScheduleUpdateInput,
} from "@hush/contracts";
import {
  CreateScheduleInput,
  SCHEDULE_DAYS,
  SCHEDULES_PER_BOT_MAX,
  UpdateScheduleInput,
} from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { enqueueUserMessage, RunActiveError, requireBot } from "./chat.js";
import type { Schedule } from "./domain.js";
import { requireEntitlement, SubscriptionRequiredError } from "./entitlements.js";
import { LimitReachedError } from "./errors.js";
import type { RunExecutor } from "./executor.js";

/** An occurrence this late (the server was down, say) is recorded missed, not run. */
export const MISSED_GRACE_MS = 60 * 60_000;
/** How long a due occurrence waits for its busy bot before it is skipped. */
export const BUSY_RETRY_MS = 10 * 60_000;
/** Due schedules handled per tick; any others wait for the next one. */
const DUE_BATCH_SIZE = 50;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** Thrown when the schedule does not exist or belongs to another bot. */
export class ScheduleNotFoundError extends Error {
  constructor() {
    super("Schedule not found");
    this.name = "ScheduleNotFoundError";
  }
}

/** What decides when a schedule fires. */
export interface ScheduleRule {
  days: readonly ScheduleDay[];
  /** Local wall time, "HH:MM". */
  time: string;
  /** A valid IANA zone. */
  timeZone: string;
}

/**
 * The first instant strictly after `after` whose wall time in the rule's zone
 * is `time` on one of `days`. Pure, built on Intl alone. Around DST, a time a
 * spring-forward gap skips fires at the first instant after the gap (02:30
 * becomes 03:00), and a time a fall-back overlap repeats fires once, at its
 * first occurrence.
 */
export function nextOccurrence(rule: ScheduleRule, after: Date): Date {
  const zone = new Intl.DateTimeFormat("en-US", {
    timeZone: rule.timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  const time = Number(rule.time.slice(0, 2)) * HOUR_MS + Number(rule.time.slice(3, 5)) * MINUTE_MS;
  // Local calendar days as UTC midnights, starting from the day `after` falls on.
  const today = Math.floor(wallClock(zone, after.getTime()) / DAY_MS) * DAY_MS;
  // Eight days: today's slot may have passed, and its weekday may be the only one.
  for (let offset = 0; offset <= 7; offset += 1) {
    const date = today + offset * DAY_MS;
    const day = SCHEDULE_DAYS[(new Date(date).getUTCDay() + 6) % 7];
    if (!day || !rule.days.includes(day)) continue;
    const instant = firstInstant(zone, date + time);
    if (instant > after.getTime()) return new Date(instant);
  }
  throw new Error("A schedule needs at least one day");
}

/** The wall-clock reading at `instant` in the formatter's zone, as if it were UTC. */
function wallClock(zone: Intl.DateTimeFormat, instant: number): number {
  const parts = zone.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((candidate) => candidate.type === type)?.value);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
}

/** The zone's UTC offset at `instant`, in whole seconds (Intl reports no milliseconds). */
function offsetAt(zone: Intl.DateTimeFormat, instant: number): number {
  const second = Math.floor(instant / 1000) * 1000;
  return wallClock(zone, second) - second;
}

/**
 * The first instant whose wall clock reads `wall`, or, when a gap skips that
 * reading, the first instant after the gap. Offsets a day either side bracket
 * any transition that can affect it.
 */
function firstInstant(zone: Intl.DateTimeFormat, wall: number): number {
  const before = offsetAt(zone, wall - DAY_MS);
  const after = offsetAt(zone, wall + DAY_MS);
  const matches = [wall - before, wall - after].filter(
    (instant) => instant + offsetAt(zone, instant) === wall,
  );
  if (matches.length > 0) return Math.min(...matches);
  // In a gap: the transition lies in (wall - after, wall - before]. Find its
  // first second, where the new offset begins.
  let low = wall - after;
  let high = wall - before;
  while (high - low > 1000) {
    const middle = low + Math.floor((high - low) / 2000) * 1000;
    if (offsetAt(zone, middle) === after) high = middle;
    else low = middle;
  }
  return high;
}

/** The runtime's canonical spelling of a valid zone ("utc" becomes "UTC"). */
function canonicalTimeZone(timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
}

function orderDays(days: readonly ScheduleDay[]): ScheduleDay[] {
  return SCHEDULE_DAYS.filter((day) => days.includes(day));
}

/**
 * Schedule writes for a bot hold this key, never the bare bot id: that one is
 * the run lock, which firing takes afterwards.
 */
function scheduleLock(botId: string): string {
  return `schedules:${botId}`;
}

export type ScheduleDeps = Pick<ChatDeps, "repos" | "now" | "locks">;

export async function listSchedules(
  deps: Pick<ScheduleDeps, "repos">,
  input: { userId: string; botId: string },
): Promise<Schedule[]> {
  await requireBot(deps, input.userId, input.botId);
  return deps.repos.schedules.listByBot(input.botId);
}

/**
 * Creates a schedule, gated like a send since every occurrence is a run.
 * Throws BotNotFoundError, SubscriptionRequiredError or LimitReachedError.
 */
export async function createSchedule(
  deps: ScheduleDeps,
  input: { userId: string } & ScheduleCreationInput,
): Promise<Schedule> {
  const bot = await requireBot(deps, input.userId, input.botId);
  const parsed = CreateScheduleInput.safeParse(input);
  if (!parsed.success) throw new Error("Invalid schedule");
  // Counted and inserted in one step, so concurrent creates cannot pass the cap.
  return deps.locks.withLock(scheduleLock(bot.id), async () => {
    await requireEntitlement(deps, input.userId, { kind: "send", computerType: bot.computerType });
    const existing = await deps.repos.schedules.listByBot(bot.id);
    if (existing.length >= SCHEDULES_PER_BOT_MAX) throw new LimitReachedError("schedules");
    // Absent run options already hold their defaults (SCHEDULE_OPTION_DEFAULTS).
    const { instruction, days, time, timeZone, enabled, useComputer, freshStart, effort } =
      parsed.data;
    const now = deps.now();
    const rule = { days: orderDays(days), time, timeZone: canonicalTimeZone(timeZone) };
    const schedule: Schedule = {
      id: randomUUID(),
      botId: bot.id,
      instruction,
      ...rule,
      enabled,
      nextRunAt: enabled ? nextOccurrence(rule, now) : null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer,
      freshStart,
      effort,
      createdAt: now,
      updatedAt: now,
    };
    await deps.repos.schedules.create(schedule);
    return schedule;
  });
}

/**
 * Applies the given fields; absent ones stay. The next occurrence is
 * recomputed from now when the days, time, zone or switch change, and cleared
 * while the schedule is off. Gated like a send whenever the result is on.
 * Throws BotNotFoundError, ScheduleNotFoundError or SubscriptionRequiredError.
 */
export async function updateSchedule(
  deps: ScheduleDeps,
  input: { userId: string } & ScheduleUpdateInput,
): Promise<Schedule> {
  const bot = await requireBot(deps, input.userId, input.botId);
  const parsed = UpdateScheduleInput.safeParse(input);
  if (!parsed.success) throw new Error("Invalid schedule");
  const {
    scheduleId,
    instruction,
    days,
    time,
    timeZone,
    enabled,
    useComputer,
    freshStart,
    effort,
  } = parsed.data;
  return deps.locks.withLock(scheduleLock(bot.id), async () => {
    const current = await deps.repos.schedules.findById(bot.id, scheduleId);
    if (!current) throw new ScheduleNotFoundError();
    const now = deps.now();
    const next: Schedule = {
      ...current,
      instruction: instruction ?? current.instruction,
      days: days ? orderDays(days) : current.days,
      time: time ?? current.time,
      timeZone: timeZone ? canonicalTimeZone(timeZone) : current.timeZone,
      enabled: enabled ?? current.enabled,
      useComputer: useComputer ?? current.useComputer,
      freshStart: freshStart ?? current.freshStart,
      effort: effort ?? current.effort,
      updatedAt: now,
    };
    if (next.enabled) {
      await requireEntitlement(deps, input.userId, {
        kind: "send",
        computerType: bot.computerType,
      });
    }
    const rescheduled =
      next.days.join() !== current.days.join() ||
      next.time !== current.time ||
      next.timeZone !== current.timeZone ||
      next.enabled !== current.enabled;
    if (!next.enabled) next.nextRunAt = null;
    else if (rescheduled) next.nextRunAt = nextOccurrence(next, now);
    await deps.repos.schedules.update(next);
    return next;
  });
}

/** A no-op for a missing schedule or another bot's. Throws BotNotFoundError. */
export async function deleteSchedule(
  deps: Pick<ScheduleDeps, "repos">,
  input: { userId: string; botId: string; scheduleId: string },
): Promise<void> {
  await requireBot(deps, input.userId, input.botId);
  await deps.repos.schedules.delete(input.botId, input.scheduleId);
}

/**
 * Fires every due schedule's occurrence at most once: it is claimed (a
 * compare-and-set that advances nextRunAt from now, so downtime never causes
 * a burst) before its instruction is sent as the bot owner. A too-late
 * occurrence is recorded "missed"; a busy bot gets BUSY_RETRY_MS before it is
 * "busy"; a lapsed plan is "needs_plan". Never logs anything.
 */
export async function fireDueSchedules(
  deps: ChatDeps & { executor: Pick<RunExecutor, "start"> },
  options: { limit?: number } = {},
): Promise<void> {
  const now = deps.now();
  for (const due of await deps.repos.schedules.listDue(now, options.limit ?? DUE_BATCH_SIZE)) {
    // One schedule's failure never holds up the rest.
    await fireSchedule(deps, due, now).catch(() => {});
  }
}

async function fireSchedule(
  deps: ChatDeps & { executor: Pick<RunExecutor, "start"> },
  due: Schedule,
  now: Date,
): Promise<void> {
  const dueAt = due.nextRunAt;
  if (!dueAt) return;
  const late = now.getTime() - dueAt.getTime();
  // The schedules lock keeps an owner's edit from interleaving, and the fresh
  // read sends their latest instruction; the claim's compare-and-set keeps
  // another process from firing the same occurrence.
  const claimed = await deps.locks.withLock(scheduleLock(due.botId), async () => {
    const schedule = await deps.repos.schedules.findById(due.botId, due.id);
    if (!schedule?.enabled || schedule.nextRunAt?.getTime() !== dueAt.getTime()) return null;
    let outcome: ScheduleOutcome | null = null;
    if (late > MISSED_GRACE_MS) {
      outcome = "missed";
    } else if (await deps.repos.runs.findActiveByBot(schedule.botId)) {
      // Left due: the next tick retries until the window closes.
      if (late <= BUSY_RETRY_MS) return null;
      outcome = "busy";
    }
    const won = await deps.repos.schedules.claim(schedule.id, dueAt, {
      nextRunAt: nextOccurrence(schedule, now),
      lastRunAt: now,
      lastOutcome: outcome,
      updatedAt: now,
    });
    return won && outcome === null ? schedule : null;
  });
  if (!claimed) return;
  // A bot deleted since is simply skipped.
  const bot = await deps.repos.bots.findById(claimed.botId);
  if (!bot) return;
  let outcome: ScheduleOutcome = "ran";
  try {
    const { runId } = await enqueueUserMessage(deps, {
      bot,
      text: claimed.instruction,
      // Deterministic, so a repeated fire of this occurrence replays instead of duplicating.
      clientNonce: `sched:${claimed.id}:${dueAt.getTime()}`,
      scheduleId: claimed.id,
    });
    deps.executor.start(runId);
  } catch (error) {
    if (error instanceof SubscriptionRequiredError) outcome = "needs_plan";
    else if (error instanceof RunActiveError) outcome = "busy";
    else throw error;
  }
  await deps.repos.schedules.setOutcome(claimed.id, outcome, deps.now());
}
