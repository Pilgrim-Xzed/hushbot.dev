import type { MarketingFeed, MarketingItem, SlotRun } from "@hush/contracts";
import { isValidTimeZone, localDateKey } from "@hush/contracts";
import { itemEntryKey } from "./cmo-space-view";
import { goesOutAt, goingOutOf, needsYouOf, shippedOf } from "./feed";
import { deviceTimeZone } from "./schedule-format";

/*
 * The CMO Space's Calendar as data: weeks that start on Monday in the
 * reader's zone, what the ledger put on each day (posted at, going out at,
 * planned for) and the slot runs ahead. Pure. Days are calendar days ("YYYY-
 * MM-DD") counted on the civil calendar, so a week is seven days whatever
 * the zone's clocks do in it.
 */

/** How far the Calendar reaches: the client holds the newest shipped rows and two weeks of runs. */
export const CALENDAR_WEEKS_BACK = 1;
export const CALENDAR_WEEKS_AHEAD = 2;

const DAY_MS = 86_400_000;

const zoneOf = (timeZone: string) => (isValidTimeZone(timeZone) ? timeZone : deviceTimeZone());

/** A day key's date as UTC midnight: day arithmetic and labels free of any zone's clock changes. */
function civil(day: string): Date {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

const keyOf = (date: Date) => date.toISOString().slice(0, 10);

/** The day `days` after `day` (before, when negative). */
export function addDays(day: string, days: number): string {
  return keyOf(new Date(civil(day).getTime() + days * DAY_MS));
}

/** The reader's day an instant falls on. */
export function dayOf(at: Date | string, timeZone: string): string {
  return localDateKey(at, zoneOf(timeZone));
}

/** The Monday that starts the reader's week holding `at`. */
export function weekStart(at: Date | string, timeZone: string): string {
  const day = dayOf(at, timeZone);
  return addDays(day, -((civil(day).getUTCDay() + 6) % 7));
}

/** The seven days of the week that starts on `start`, Monday first. */
export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** Where an item stands on the Calendar: gone out, going out, or waiting on the owner. */
export type CalendarState = "shipped" | "going" | "needs";

type Placed = { at: string; day: string };
/** A ledger row at its time; `key` opens its entry in the item pane. */
export type CalendarItem = Placed & {
  kind: "item";
  key: string;
  state: CalendarState;
  item: MarketingItem;
};
/** A slot run still ahead. */
export type CalendarRun = Placed & { kind: "run"; key: string; run: SlotRun };
export type CalendarEntry = CalendarItem | CalendarRun;

/**
 * Everything the Calendar can place, in time order: shipped rows at when they
 * went out (a failed one when it failed), rows going out at their time (now,
 * once sending), rows waiting on the owner at the time they carry, and the
 * runs still ahead. Needs you, Going out and Shipped are the Feed's own
 * sections, so the Calendar shows what the Feed and the Library show.
 */
export function calendarEntries(
  feed: MarketingFeed,
  runs: readonly SlotRun[],
  options: { now: Date; timeZone: string },
): CalendarEntry[] {
  const seen = new Set<string>();
  const entries: CalendarEntry[] = [];
  const place = (item: MarketingItem, state: CalendarState, at: string | undefined) => {
    if (!at || seen.has(item.id)) return;
    seen.add(item.id);
    entries.push({
      kind: "item",
      key: itemEntryKey(item),
      state,
      item,
      at,
      day: dayOf(at, options.timeZone),
    });
  };
  for (const item of needsYouOf(feed)) place(item, "needs", item.scheduledFor);
  for (const item of goingOutOf(feed))
    place(item, "going", goesOutAt(item, options.now) ?? options.now.toISOString());
  for (const item of shippedOf(feed)) place(item, "shipped", item.publishedAt ?? item.updatedAt);
  for (const run of runs) {
    if (Date.parse(run.at) <= options.now.getTime()) continue;
    entries.push({
      kind: "run",
      key: `run:${run.slot}:${run.at}`,
      run,
      at: run.at,
      day: dayOf(run.at, options.timeZone),
    });
  }
  return entries.sort(
    (a, b) =>
      Date.parse(a.at) - Date.parse(b.at) ||
      (a.kind === b.kind ? 0 : a.kind === "item" ? -1 : 1) ||
      a.key.localeCompare(b.key),
  );
}

/**
 * How many of the Library's Needs you entries no week of the Calendar shows:
 * proposals and handoffs without a time (a post autopilot handed back on a
 * pause among them), and any whose time falls outside the weeks it reaches.
 * A page's fixes count once, as the Library lists them.
 */
export function unplacedCount(
  feed: MarketingFeed,
  options: { now: Date; timeZone: string },
): number {
  const first = addDays(weekStart(options.now, options.timeZone), -7 * CALENDAR_WEEKS_BACK);
  const last = addDays(first, 7 * (CALENDAR_WEEKS_BACK + CALENDAR_WEEKS_AHEAD + 1) - 1);
  const unplaced = needsYouOf(feed).filter((item) => {
    if (!item.scheduledFor) return true;
    const day = dayOf(item.scheduledFor, options.timeZone);
    return day < first || day > last;
  });
  return new Set(unplaced.map(itemEntryKey)).size;
}

/** "8:37 AM": a time on the reader's 12-hour clock; the day it falls on says the date. */
export function timeLabel(
  at: string,
  options: { timeZone: string; locale?: string | undefined },
): string {
  return new Intl.DateTimeFormat(options.locale, {
    timeZone: zoneOf(options.timeZone),
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(at));
}

/** "Mon 12": a day's heading. */
export function dayLabel(day: string, locale?: string): string {
  const parts = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
  }).formatToParts(civil(day));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")}`;
}

/** A day in full ("Monday, October 12" in English), for a screen reader. */
export function dayName(day: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(civil(day));
}

/** "Oct 12 – 18, 2026" as the reader's locale writes a range; the year only when it isn't this one. */
export function weekRangeLabel(
  start: string,
  options: { now: Date; timeZone: string; locale?: string | undefined },
): string {
  const end = addDays(start, 6);
  const thisYear = dayOf(options.now, options.timeZone).slice(0, 4);
  const otherYear = start.slice(0, 4) !== thisYear || end.slice(0, 4) !== thisYear;
  const format = new Intl.DateTimeFormat(options.locale, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(otherYear ? { year: "numeric" } : {}),
  });
  return format.formatRange(civil(start), civil(end));
}
