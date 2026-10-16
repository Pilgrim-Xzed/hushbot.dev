import type { Schedule, ScheduleDay, ScheduleOutcome } from "@hush/contracts";
import { isValidTimeZone, SCHEDULE_DAYS } from "@hush/contracts";

/** The dialog's Repeat choices, in menu order. */
export const REPEATS = ["daily", "weekdays", "weekly", "custom"] as const;
export type Repeat = (typeof REPEATS)[number];

export const REPEAT_NAMES: Record<Repeat, string> = {
  daily: "Daily",
  weekdays: "Weekdays",
  weekly: "Weekly",
  custom: "Custom",
};

const WEEKDAYS: readonly ScheduleDay[] = ["mon", "tue", "wed", "thu", "fri"];

/** Each day's toggle letter, list word and spoken name. */
export const DAY_NAMES: Record<ScheduleDay, { letter: string; short: string; name: string }> = {
  mon: { letter: "M", short: "Mon", name: "Monday" },
  tue: { letter: "T", short: "Tue", name: "Tuesday" },
  wed: { letter: "W", short: "Wed", name: "Wednesday" },
  thu: { letter: "T", short: "Thu", name: "Thursday" },
  fri: { letter: "F", short: "Fri", name: "Friday" },
  sat: { letter: "S", short: "Sat", name: "Saturday" },
  sun: { letter: "S", short: "Sun", name: "Sunday" },
};

/** Unique days in week order (Monday first), whatever order they came in. */
export function sortDays(days: readonly ScheduleDay[]): ScheduleDay[] {
  return SCHEDULE_DAYS.filter((day) => days.includes(day));
}

/** The Repeat choice a set of days reads as: all seven, Monday to Friday, one day, or any other set. */
export function repeatOf(days: readonly ScheduleDay[]): Repeat {
  const sorted = sortDays(days);
  if (sorted.length === SCHEDULE_DAYS.length) return "daily";
  if (sorted.length === WEEKDAYS.length && WEEKDAYS.every((day) => sorted.includes(day))) {
    return "weekdays";
  }
  if (sorted.length === 1) return "weekly";
  return "custom";
}

type DayPicks = {
  /** Weekly's one day. */
  day: ScheduleDay;
  /** Custom's own picks. */
  custom: readonly ScheduleDay[];
};

/** The days a Repeat choice stands for. */
export function daysFor(repeat: Repeat, { day, custom }: DayPicks): ScheduleDay[] {
  if (repeat === "daily") return [...SCHEDULE_DAYS];
  if (repeat === "weekdays") return [...WEEKDAYS];
  if (repeat === "weekly") return [day];
  return sortDays(custom);
}

/** A wall-clock "HH:MM" on the reader's 12-hour clock ("9:00 AM"). */
export function formatTimeOfDay(time: string, locale?: string): string {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(Date.UTC(2000, 0, 1, hours, minutes));
}

/** "Daily · 9:00 AM", "Weekdays · 9:00 AM", "Mondays · 7:30 AM" or "Mon, Wed, Fri · 7:30 AM". */
export function recurrenceLabel(
  schedule: Pick<Schedule, "days" | "time">,
  locale?: string,
): string {
  const repeat = repeatOf(schedule.days);
  const sorted = sortDays(schedule.days);
  const days =
    repeat === "daily" || repeat === "weekdays"
      ? REPEAT_NAMES[repeat]
      : repeat === "weekly" && sorted[0]
        ? `${DAY_NAMES[sorted[0]].name}s`
        : sorted.map((day) => DAY_NAMES[day].short).join(", ");
  return `${days} · ${formatTimeOfDay(schedule.time, locale)}`;
}

/** The CMO slots that publish and reply on the owner's signed-in browser. */
const BROWSER_SLOTS = ["growth", "engagement"];

/**
 * The last outcome worth a word; a task that ran says nothing, and so does a
 * code a newer server sends that this web doesn't know. A silent occurrence
 * says it here, never in the chat. A browser slot that needs the owner needs
 * a sign-in: its other channels went on without the one that stopped.
 */
export function outcomeLabel(outcome: ScheduleOutcome | null, slot?: string | null): string | null {
  if (outcome === "busy") return "Skipped: busy";
  if (outcome === "needs_plan") return "Needs a plan";
  if (outcome === "missed") return "Missed";
  if (outcome === "human_check") return "Stopped: a human check";
  if (outcome === "needs_owner")
    return slot && BROWSER_SLOTS.includes(slot)
      ? "Needs a sign-in on the computer; the other channels ran."
      : "Stopped: needs you on the computer";
  if (outcome === "failed") return "Failed. It runs again at the next time.";
  if (outcome === "runtime_outdated")
    return "Stopped: the bot's computer runs an older runtime. Reset it in Settings once the computer image is updated.";
  if (outcome === "nothing_due") return "Nothing due. No model or computer used.";
  if (outcome === "paused") return "Recurring work is paused. Nothing ran.";
  if (outcome === "changed") return "This task changed. No model or computer used.";
  if (outcome === "waiting_app") return "Waiting for your app request.";
  return null;
}

type NextRunOptions = {
  /** The task's own zone, so the time matches its repeat label. */
  timeZone: string;
  now: Date;
  locale?: string;
};

/** "Thu 8 Oct, 9:00 AM"; the year shows only when it isn't this year. */
export function formatNextRun(at: Date, { timeZone, now, locale }: NextRunOptions): string {
  // A zone this runtime doesn't know falls back to the device's rather than throwing.
  const zone = isValidTimeZone(timeZone) ? timeZone : undefined;
  const year = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric" });
  const otherYear = year.format(at) !== year.format(now);
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(otherYear ? { year: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(at);
}

/** The next run, `Off` while disabled, or null with no run ahead. */
export function nextRunLabel(
  schedule: Pick<Schedule, "enabled" | "nextRunAt" | "timeZone">,
  options: Omit<NextRunOptions, "timeZone">,
): string | null {
  if (!schedule.enabled) return "Off";
  if (schedule.nextRunAt === null) return null;
  return formatNextRun(new Date(schedule.nextRunAt), { ...options, timeZone: schedule.timeZone });
}

/**
 * This device's IANA zone, sent only with a task (never stored on the device or
 * logged). "UTC" when the runtime can't name a known zone.
 */
export function deviceTimeZone(
  resolved: string | undefined = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  return resolved && isValidTimeZone(resolved) ? resolved : "UTC";
}

/**
 * A zone's everyday name in the reader's language ("West Africa Time"), or the IANA id
 * when the runtime has no name for it. Shown only; never logged.
 */
export function zoneLabel(timeZone: string, locale?: string): string {
  try {
    const name = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "longGeneric" })
      .formatToParts(new Date())
      .find((part) => part.type === "timeZoneName")?.value;
    return name || timeZone;
  } catch {
    return timeZone;
  }
}
