import { randomUUID } from "node:crypto";
import type {
  CmoBrowserChannel,
  CreateScheduleInput as ScheduleCreationInput,
  ScheduleDay,
  ScheduleOutcome,
  UpdateScheduleInput as ScheduleUpdateInput,
  SkillId,
} from "@hush/contracts";
import {
  CMO_SLOTS,
  CreateScheduleInput,
  findCmoSlot,
  isValidTimeZone,
  priorBrowserSlotInstruction,
  SCHEDULE_DAYS,
  SCHEDULES_PER_BOT_MAX,
  slotInstruction,
  slotInstructionChannels,
  slotTime,
  UpdateScheduleInput,
} from "@hush/contracts";
import { pendingAppRequestForSchedule, pendingScheduledAppRequests } from "./app-answer.js";
import type { ChatDeps } from "./chat.js";
import { BotArchivedError, enqueueUserMessage, RunActiveError, requireBot } from "./chat.js";
import type { Schedule } from "./domain.js";
import { requireEntitlement, SubscriptionRequiredError } from "./entitlements.js";
import { LimitReachedError } from "./errors.js";
import type { RunExecutor } from "./executor.js";
import { seoScheduleId } from "./seo-schedule.js";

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

/** Thrown when the owner tries to delete a schedule a bot template owns (a slot). */
export class SlotScheduleError extends Error {
  constructor() {
    super("Template schedules cannot be deleted");
    this.name = "SlotScheduleError";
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

/**
 * The last instant strictly before `before` at which the rule fires, built
 * from `nextOccurrence` (so DST behaves the same): every day the rule names
 * comes round within a week, so stepping forward from eight days back finds it.
 */
export function previousOccurrence(rule: ScheduleRule, before: Date): Date {
  let at = nextOccurrence(rule, new Date(before.getTime() - 8 * DAY_MS));
  for (;;) {
    const next = nextOccurrence(rule, at);
    if (next.getTime() >= before.getTime()) return at;
    at = next;
  }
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
export function scheduleLock(botId: string): string {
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
    await requireEntitlement(deps, input.userId, { kind: "send" });
    const existing = await deps.repos.schedules.listByBot(bot.id);
    // The cap is the owner's: the CMO's slot schedules are the template's few.
    if (existing.filter((schedule) => !schedule.slot).length >= SCHEDULES_PER_BOT_MAX)
      throw new LimitReachedError("schedules");
    // Absent run options already hold their defaults (SCHEDULE_OPTION_DEFAULTS).
    const { instruction, days, time, timeZone, enabled, useComputer, freshStart, effort, model } =
      parsed.data;
    const now = deps.now();
    const rule = { days: orderDays(days), time, timeZone: canonicalTimeZone(timeZone) };
    // No slot: the owner's input never carries one (the schema strips it).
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
      ...(model ? { model } : {}),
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
    model,
  } = parsed.data;
  return deps.locks.withLock(scheduleLock(bot.id), async () => {
    const current = await deps.repos.schedules.findById(bot.id, scheduleId);
    if (!current) throw new ScheduleNotFoundError();
    // A browser slot's text is the owner's authority (its platforms) as the
    // plan confirmation wrote it; it changes through a new plan, not here.
    if (
      instruction !== undefined &&
      instruction !== current.instruction &&
      current.slot &&
      findCmoSlot(current.slot)?.browserExecution
    )
      throw new SlotScheduleError();
    const now = deps.now();
    // The slot, if any, stays: it is the template's, not the owner's to change.
    const { model: currentModel, ...rest } = current;
    const nextModel = model === undefined ? currentModel : (model ?? undefined);
    const next: Schedule = {
      ...rest,
      instruction: instruction ?? current.instruction,
      days: days ? orderDays(days) : current.days,
      time: time ?? current.time,
      timeZone: timeZone ? canonicalTimeZone(timeZone) : current.timeZone,
      enabled: enabled ?? current.enabled,
      useComputer: useComputer ?? current.useComputer,
      freshStart: freshStart ?? current.freshStart,
      effort: effort ?? current.effort,
      ...(nextModel ? { model: nextModel } : {}),
      updatedAt: now,
    };
    if (next.enabled) {
      await requireEntitlement(deps, input.userId, { kind: "send" });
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

/**
 * A no-op for a missing schedule or another bot's. Throws BotNotFoundError, or
 * SlotScheduleError for a template-owned slot, which only its template retires.
 */
export async function deleteSchedule(
  deps: Pick<ScheduleDeps, "repos" | "locks">,
  input: { userId: string; botId: string; scheduleId: string },
): Promise<void> {
  await requireBot(deps, input.userId, input.botId);
  await deps.locks.withLock(scheduleLock(input.botId), async () => {
    const current = await deps.repos.schedules.findById(input.botId, input.scheduleId);
    if (current?.slot) throw new SlotScheduleError();
    await deps.repos.schedules.delete(input.botId, input.scheduleId);
  });
}

/**
 * Creates or refreshes the CMO bot's slot schedules for the owner's confirmed
 * plan: a slot is on when one of its skills is among `enabledSkills` (Measure
 * always), off otherwise, so deselecting a channel later quiets its slot
 * without deleting it. The template owns slot, instruction, days, time and run
 * options; a model the owner set on a slot stays. Slots count toward the bot's
 * schedule cap. Throws BotNotFoundError, SubscriptionRequiredError (when any
 * slot is on) or LimitReachedError (when a new slot has no room).
 * preserveExisting is for delegated initial setup: only missing slots are
 * created, so a retry cannot overwrite later owner changes.
 */
export async function upsertCmoSlotSchedules(
  deps: ScheduleDeps,
  input: {
    userId: string;
    botId: string;
    enabledSkills: readonly SkillId[];
    timeZone?: string;
    preserveExisting?: boolean;
    browserChannels?: readonly CmoBrowserChannel[];
  },
): Promise<Schedule[]> {
  const bot = await requireBot(deps, input.userId, input.botId);
  const timeZone = canonicalTimeZone(
    input.timeZone && isValidTimeZone(input.timeZone) ? input.timeZone : "UTC",
  );
  return deps.locks.withLock(scheduleLock(bot.id), async () => {
    const existing = await deps.repos.schedules.listByBot(bot.id);
    const planned = CMO_SLOTS.filter(
      (slot) =>
        !slot.browserExecution ||
        input.browserChannels?.length ||
        existing.some((schedule) => schedule.slot === slot.id),
    ).map((slot) => ({
      slot,
      current: existing.find((schedule) => schedule.slot === slot.id) ?? null,
      enabled: slot.browserExecution
        ? Boolean(input.browserChannels?.length)
        : slot.skills.length === 0 ||
          slot.skills.some((skill) => input.enabledSkills.includes(skill)),
    }));
    if (planned.some((entry) => entry.enabled && (!input.preserveExisting || !entry.current))) {
      await requireEntitlement(deps, input.userId, { kind: "send" });
    }
    const now = deps.now();
    const result: Schedule[] = [];
    for (const { slot, current, enabled } of planned) {
      if (current && input.preserveExisting) {
        result.push(current);
        continue;
      }
      const rule = { days: [...slot.days], time: slotTime(slot, bot.userId), timeZone };
      const fields = {
        instruction: slotInstruction(slot, input.enabledSkills, input.browserChannels),
        ...rule,
        enabled,
        useComputer: slot.useComputer,
        freshStart: slot.freshStart,
        effort: slot.effort,
        slot: slot.id,
        updatedAt: now,
      };
      if (!current) {
        const schedule: Schedule = {
          id: randomUUID(),
          botId: bot.id,
          ...fields,
          nextRunAt: enabled ? nextOccurrence(rule, now) : null,
          lastRunAt: null,
          lastOutcome: null,
          createdAt: now,
        };
        await deps.repos.schedules.create(schedule);
        result.push(schedule);
        continue;
      }
      // A re-confirmed plan keeps the effort the owner chose for a slot written
      // since the digest era, as a slot refresh does; an older slot is upgraded.
      const digestEra = current.instruction.includes(
        slot.skills.length === 0 ? DIGEST_ERA_MEASURE_WORDS : DIGEST_ERA_SKILL_WORDS,
      );
      const next: Schedule = {
        ...current,
        ...fields,
        effort: digestEra ? current.effort : slot.effort,
      };
      const rescheduled =
        next.days.join() !== current.days.join() ||
        next.time !== current.time ||
        next.timeZone !== current.timeZone ||
        next.enabled !== current.enabled;
      if (!next.enabled) next.nextRunAt = null;
      else if (rescheduled || !next.nextRunAt) next.nextRunAt = nextOccurrence(next, now);
      await deps.repos.schedules.update(next);
      result.push(next);
    }
    return result;
  });
}

/** The skills an instruction's "for each of …" names, in any template version's wording. */
const SLOT_SKILLS = /for each of ([a-z_]+(?:, [a-z_]+)*) (?:in turn|the digest marks due)/;

/**
 * Words only the digest-era template wrote and every later one keeps: a
 * skill slot's "the digest marks due", Measure's site_snapshot. A slot that
 * already carries them was written with the template's current effort, so
 * any effort it has now is the owner's.
 */
const DIGEST_ERA_SKILL_WORDS = "the digest marks due";
const DIGEST_ERA_MEASURE_WORDS = "site_snapshot";

/**
 * A template slot's instruction and effort as the template now writes them,
 * when the stored ones were written by an older version: the skills the old
 * instruction named stay the plan's. Null when the slot is current, is not a
 * template slot, or its instruction cannot be read (an owner's own words are
 * never replaced). Only an instruction from before the digest era takes the
 * template's effort; a later one keeps its effort through a wording change,
 * so an owner's effort choice stands.
 */
export function refreshedSlotFields(
  schedule: Pick<Schedule, "slot" | "instruction" | "effort">,
): Pick<Schedule, "instruction" | "effort"> | null {
  const slot = schedule.slot ? findCmoSlot(schedule.slot) : null;
  if (!slot) return null;
  // These instructions carry the exact owner-selected platform scope. The
  // only rewrite is from the template's previous wording to its current one,
  // for the same platforms; an owner's edit, or any other text, stays.
  if (slot.browserExecution) {
    const channels = slotInstructionChannels(schedule.instruction);
    if (
      channels.length === 0 ||
      schedule.instruction !== priorBrowserSlotInstruction(slot, channels)
    )
      return null;
    return { instruction: slotInstruction(slot, [], channels), effort: schedule.effort };
  }
  let skills: SkillId[];
  if (slot.skills.length === 0) skills = [];
  else {
    const named = SLOT_SKILLS.exec(schedule.instruction)?.[1]?.split(", ");
    if (named) skills = slot.skills.filter((skill) => named.includes(skill));
    else if (schedule.instruction === slotInstruction(slot, [])) skills = [];
    else return null;
  }
  const instruction = slotInstruction(slot, skills);
  if (instruction === schedule.instruction) return null;
  const digestEra = schedule.instruction.includes(
    slot.skills.length === 0 ? DIGEST_ERA_MEASURE_WORDS : DIGEST_ERA_SKILL_WORDS,
  );
  return { instruction, effort: digestEra ? schedule.effort : slot.effort };
}

/**
 * Whether a pending app request parks a schedule: any request does for an
 * ordinary task, which cannot go on without its app; a browser slot parks
 * only when every platform its instruction names has a sign-in waiting,
 * since it skips a blocked platform and works the others.
 */
async function parkedOnSignIn(
  deps: Pick<ScheduleDeps, "repos">,
  schedule: Pick<Schedule, "id" | "botId" | "slot" | "instruction">,
): Promise<boolean> {
  const slot = schedule.slot ? findCmoSlot(schedule.slot) : null;
  if (!slot?.browserExecution) {
    return Boolean(await pendingAppRequestForSchedule(deps, schedule.botId, schedule.id));
  }
  const channels = slotInstructionChannels(schedule.instruction);
  if (channels.length === 0) return false;
  const pending = new Set(
    (await pendingScheduledAppRequests(deps, schedule.botId)).map(({ block }) => block.appId),
  );
  return channels.every((channel) => pending.has(channel));
}

/**
 * Brings a stale template slot up to date before it runs (see
 * `refreshedSlotFields`); the schedule as it now stands, or as given when it
 * was current or is gone. Call under the schedules lock.
 */
async function refreshSlot(deps: ScheduleDeps, schedule: Schedule, now: Date): Promise<Schedule> {
  const fresh = refreshedSlotFields(schedule);
  if (!fresh) return schedule;
  const stored = await deps.repos.schedules.findById(schedule.botId, schedule.id);
  if (!stored) return schedule;
  const next = { ...stored, ...fresh, updatedAt: now };
  await deps.repos.schedules.update(next);
  return { ...schedule, ...fresh };
}

/** What a claimed occurrence or a run-now starts with. */
export type ScheduledRunStart = { runId: string };

/**
 * Fires the schedule now, on the owner's request: its instruction goes into
 * the bot's chat as a scheduled message (so the run gets the schedule's run
 * options and model) and the queued run's id comes back for the executor to
 * start. Null while the bot is busy; the next occurrence is left as it is. An
 * off schedule can be run this way. Throws BotNotFoundError,
 * ScheduleNotFoundError, BotArchivedError or SubscriptionRequiredError.
 */
export async function claimForRunNow(
  deps: ChatDeps,
  input: { userId: string; botId: string; scheduleId: string },
): Promise<ScheduledRunStart | null> {
  const bot = await requireBot(deps, input.userId, input.botId);
  const found = await deps.repos.schedules.findById(bot.id, input.scheduleId);
  if (!found) throw new ScheduleNotFoundError();
  // A shelved task session runs nothing; the row is told so instead of "busy".
  if (bot.archivedAt) throw new BotArchivedError();
  if (bot.templateId === "cmo" && (await deps.repos.marketingAutopilot.find(bot.id))?.workPausedAt)
    return null;
  if (
    found.id === seoScheduleId(bot.id) &&
    !(await deps.repos.seo.binding(bot.id))?.data.autopilot.enabled
  )
    return null;
  const now = deps.now();
  const schedule = refreshedSlotFields(found)
    ? await deps.locks.withLock(scheduleLock(bot.id), () => refreshSlot(deps, found, now))
    : found;
  if (await parkedOnSignIn(deps, schedule)) {
    await deps.repos.schedules.setOutcome(schedule.id, "needs_owner", now);
    return null;
  }
  // Sent outside the schedules lock, like a due occurrence: the send holds the
  // run lock, and a plan confirmed under it upserts the slots with the
  // schedules lock, so nesting them the other way here could wait for good.
  if (await deps.repos.runs.findActiveByBot(bot.id)) return null;
  let runId: string;
  try {
    ({ runId } = await enqueueUserMessage(deps, {
      bot,
      text: schedule.instruction,
      // Unique per request: each "Run now" is its own occurrence.
      clientNonce: `sched:${schedule.id}:now:${now.getTime()}`,
      scheduleId: schedule.id,
    }));
  } catch (error) {
    if (error instanceof RunActiveError) return null;
    throw error;
  }
  // Recorded on the schedule as it stands now, so an edit meanwhile keeps its fields.
  await deps.locks.withLock(scheduleLock(bot.id), async () => {
    const current = await deps.repos.schedules.findById(bot.id, schedule.id);
    if (!current) return;
    await deps.repos.schedules.update({
      ...current,
      lastRunAt: now,
      lastOutcome: "ran",
      updatedAt: now,
    });
  });
  return { runId };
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
    // Keep enabled flags intact: resuming must not enable a slot the owner disabled.
    // Advance the occurrence without firing, so a long pause never catches up in a burst.
    const bot = await deps.repos.bots.findById(schedule.botId);
    // An archived task session is shelved like paused work: its occurrences advance without firing.
    if (
      bot?.archivedAt ||
      (bot?.templateId === "cmo" &&
        ((await deps.repos.marketingAutopilot.find(bot.id))?.workPausedAt ||
          (schedule.id === seoScheduleId(bot.id) &&
            !(await deps.repos.seo.binding(bot.id))?.data.autopilot.enabled)))
    ) {
      await deps.repos.schedules.claim(schedule.id, dueAt, {
        nextRunAt: nextOccurrence(schedule, now),
        lastRunAt: schedule.lastRunAt,
        lastOutcome: schedule.lastOutcome,
        updatedAt: now,
      });
      return null;
    }
    if (await parkedOnSignIn(deps, schedule)) {
      await deps.repos.schedules.claim(schedule.id, dueAt, {
        nextRunAt: nextOccurrence(schedule, now),
        lastRunAt: schedule.lastRunAt,
        lastOutcome: "needs_owner",
        updatedAt: now,
      });
      return null;
    }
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
    // A slot written by an older template runs as the template now writes it.
    return won && outcome === null ? refreshSlot(deps, schedule, now) : null;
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
    else if (error instanceof BotArchivedError) outcome = "paused";
    else throw error;
  }
  await deps.repos.schedules.setOutcome(claimed.id, outcome, deps.now());
}
