import type { CmoResults, ResultsDay, ResultsTopItem, ResultsWeek } from "@hush/contracts";
import { localDateKey, RESULTS_SERIES_DAYS, RESULTS_TOP_MAX, RESULTS_WEEKS } from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { BotNotFoundError, requireBot } from "./chat.js";
import { cmoTimeZone } from "./cmo-slots.js";
import type { MarketingItem, MarketingMeasure } from "./domain.js";
import { ANALYTICS_METRICS_SOURCE } from "./jobs/analytics-pull.js";
import { MARKETING_SHIPPED_STATUSES, marketingFeed } from "./marketing-items.js";

/**
 * Space › Results (S§7 D1 and D2): what went out week by week, what is live,
 * what brought visits, and the owner's own daily search and visit totals.
 * Every figure is one the ledger or the owner's own analytics holds (R20): a
 * week counts the items that went out in it, "What worked" reads each item's
 * latest Google sample (cumulative, so never a sum of several), and the
 * series is the rows `analytics.pull` stored. Weeks are Monday to Sunday in
 * the CMO's one zone (R7), so they match the weekly review and This week;
 * the reader's zone is only the fallback. Reads only; never logs.
 */

const DAY_MS = 86_400_000;
/** How far back items are read: the twelve weeks, and three more for items created well before they went out. */
export const RESULTS_ITEMS_WINDOW_MS = 15 * 7 * DAY_MS;
/** The most ledger rows one Results read takes, newest first. */
export const RESULTS_ITEMS_MAX = 1000;

/** Statuses of an item that went out: published, or published and since removed. */
const OUT: ReadonlySet<MarketingItem["status"]> = new Set(["published", "removed"]);

/** Midnight UTC of a "YYYY-MM-DD" day key: calendar arithmetic only, with no zone and no DST. */
function dayKeyTime(key: string): number {
  const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

/** The day key `days` calendar days after `key` (before it when negative). */
export function shiftDayKey(key: string, days: number): string {
  return new Date(dayKeyTime(key) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The Monday of the week holding the day `key`. */
export function weekStartOfDay(key: string): string {
  const weekday = new Date(dayKeyTime(key)).getUTCDay(); // 0 is Sunday
  return shiftDayKey(key, -((weekday + 6) % 7));
}

/**
 * The Monday, as a day key, of the week holding `at` in `timeZone`: Sunday
 * 23:30 in New York belongs to the week before Monday 03:30 UTC. An unknown
 * zone counts in UTC.
 */
export function localWeekStart(at: Date, timeZone: string): string {
  return weekStartOfDay(localDateKey(at, timeZone));
}

/** The figure as a stored count: a whole number never below 0, or null when it is no count at all. */
function countOf(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

interface Bucketed {
  weeks: ResultsWeek[];
  live: number;
  removed: number;
  /** The items that went out within the weeks. */
  out: MarketingItem[];
}

/**
 * The RESULTS_WEEKS Monday-start weeks up to the one holding `now` (last), in
 * `timeZone`, each counting the items published in it that are published or
 * since removed, in total and by channel; `live` and `removed` count the
 * same items by where they stand now.
 */
export function bucketResultsWeeks(
  items: readonly MarketingItem[],
  now: Date,
  timeZone: string,
): Bucketed {
  const current = localWeekStart(now, timeZone);
  const weeks: ResultsWeek[] = Array.from({ length: RESULTS_WEEKS }, (_, index) => ({
    start: shiftDayKey(current, (index - (RESULTS_WEEKS - 1)) * 7),
    out: 0,
    byChannel: {},
  }));
  const byStart = new Map(weeks.map((week) => [week.start, week]));
  const out: MarketingItem[] = [];
  let live = 0;
  let removed = 0;
  for (const item of items) {
    if (!OUT.has(item.status) || !item.publishedAt) continue;
    const week = byStart.get(localWeekStart(item.publishedAt, timeZone));
    if (!week) continue;
    week.out += 1;
    week.byChannel[item.channel] = (week.byChannel[item.channel] ?? 0) + 1;
    out.push(item);
    if (item.status === "published") live += 1;
    else removed += 1;
  }
  return { weeks, live, removed, out };
}

/** The item's newest Google sample, or null before its first read. */
function latestGoogleSample(item: Pick<MarketingItem, "metrics">) {
  let latest: MarketingItem["metrics"][number] | null = null;
  for (const entry of item.metrics) {
    if (entry.source !== ANALYTICS_METRICS_SOURCE) continue;
    if (!latest || entry.at.getTime() >= latest.at.getTime()) latest = entry;
  }
  return latest;
}

/**
 * "What worked": items that went out with visits or clicks on their latest
 * Google sample, most visits first, then clicks, then the newest; at most
 * RESULTS_TOP_MAX. A sample is cumulative, so only the latest counts, and an
 * item without one (or whose figures are no counts) is left out rather than
 * shown as nothing. A figure the sample lacks (sessions without Analytics,
 * clicks without Search Console) is null, never 0 (R20).
 */
export function resultsTop(items: readonly MarketingItem[]): ResultsTopItem[] {
  const ranked: (ResultsTopItem & { publishedAt: number })[] = [];
  for (const item of items) {
    const sample = latestGoogleSample(item);
    if (!sample) continue;
    const { clicks: clicksRead, sessions: sessionsRead } = sample.values;
    const clicks = clicksRead === undefined ? null : countOf(clicksRead);
    const sessions = sessionsRead === undefined ? null : countOf(sessionsRead);
    // A figure read that is no count leaves the item out.
    if (
      (clicksRead !== undefined && clicks === null) ||
      (sessionsRead !== undefined && sessions === null)
    )
      continue;
    if ((clicks ?? 0) + (sessions ?? 0) === 0) continue;
    ranked.push({
      itemId: item.id,
      title: item.title,
      channel: item.channel,
      clicks,
      sessions,
      publishedAt: item.publishedAt?.getTime() ?? 0,
    });
  }
  return ranked
    .sort(
      (a, b) =>
        (b.sessions ?? -1) - (a.sessions ?? -1) ||
        (b.clicks ?? -1) - (a.clicks ?? -1) ||
        b.publishedAt - a.publishedAt ||
        a.itemId.localeCompare(b.itemId),
    )
    .slice(0, RESULTS_TOP_MAX)
    .map(({ publishedAt: _publishedAt, ...top }) => top);
}

/** The stored daily rows (newest first, as the repo lists them) as the charts read them: oldest first. */
function seriesOf(measures: readonly MarketingMeasure[]): ResultsDay[] {
  return measures
    .slice(0, RESULTS_SERIES_DAYS)
    .reverse()
    .map(({ day, clicks, impressions, sessions }) => ({ day, clicks, impressions, sessions }));
}

/**
 * The bot's Results. A task session reads its parent's. Throws
 * BotNotFoundError for another owner's bot and for a bot that is not a CMO.
 * `timeZone` is the reader's, used only when the CMO has no slots yet.
 */
export async function marketingResults(
  deps: Pick<ChatDeps, "repos" | "now">,
  input: { userId: string; botId: string; timeZone?: string },
): Promise<CmoResults> {
  const asked = await requireBot(deps, input.userId, input.botId);
  const root = asked.parentBotId ? await deps.repos.bots.findById(asked.parentBotId) : asked;
  if (!root || root.userId !== input.userId || root.parentBotId || root.templateId !== "cmo") {
    throw new BotNotFoundError();
  }
  const now = deps.now();
  const [timeZone, items, measures, feed] = await Promise.all([
    cmoTimeZone(deps, root.id, input.timeZone),
    deps.repos.marketingItems.listByBot(
      root.id,
      {
        status: MARKETING_SHIPPED_STATUSES,
        createdSince: new Date(now.getTime() - RESULTS_ITEMS_WINDOW_MS),
      },
      RESULTS_ITEMS_MAX,
    ),
    deps.repos.marketingMeasures.list(root.id, RESULTS_SERIES_DAYS),
    // The Feed's own figure, so the Edit-free tile and the Feed always agree.
    marketingFeed(deps, { userId: input.userId, botId: root.id }),
  ]);
  const { weeks, live, removed, out } = bucketResultsWeeks(items, now, timeZone);
  return {
    weeks,
    live,
    removed,
    editFreeRate: feed.editFreeRate,
    top: resultsTop(out),
    ...(measures.length > 0 ? { series: seriesOf(measures) } : {}),
  };
}
