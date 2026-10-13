import type {
  CmoResults,
  MarketingFeed,
  MarketingItemChannel,
  PlanChannel,
  ResultsDay,
  ResultsWeek,
  ReviewChannel,
  WeeklyPlan,
  WeeklyReview,
} from "@hush/contracts";
import {
  isValidTimeZone,
  localDateKey,
  PLAN_CHANNEL_NAMES,
  PLAN_CHANNELS,
  RESULTS_SERIES_DAYS,
  VERDICT_WORDS,
  WeeklyPlanSchema,
  WeeklyReviewSchema,
} from "@hush/contracts";
import type { Accessor } from "solid-js";
import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { channelName } from "./item-urls";
import { rpc } from "./rpc";
import { deviceTimeZone } from "./schedule-format";
import { createEventListener } from "./solid";

/*
 * The CMO's week and its Results as the owner reads them: the weekly review
 * and the plan it set (This week, in the Feed and atop Space › Results), and
 * the twelve weeks of what went out, what worked and the owner's own search
 * and visit totals over 90 days. Every figure shown is one the server
 * measured: a number nobody read stays absent ("—", a break in a line),
 * never a zero.
 */

const DAY_MS = 86_400_000;
type Locale = string | undefined;

/** A day key ("2026-10-05") as midnight UTC: calendar arithmetic, no zone shifts. */
function keyDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

/** The day key `days` after `key` (negative for before). */
export function addDays(key: string, days: number): string {
  return new Date(keyDate(key).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** A day as the reader writes it: "Oct 5" (en-US) or "5 Oct" (en-GB). */
export function dayLabel(key: string, locale?: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).format(keyDate(key));
}

/** A Monday-start week as a range: "Oct 5 – 11" (en-US) or "5–11 Oct" (en-GB). */
export function weekRange(weekOf: string, locale?: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).formatRange(keyDate(weekOf), keyDate(addDays(weekOf, 6)));
}

/** "4,210" in the reader's digits. */
export function countLabel(value: number, locale?: Locale): string {
  return new Intl.NumberFormat(locale).format(value);
}

/** An axis tick: "1.2K" past a thousand. */
export function tickLabel(value: number, locale?: Locale): string {
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(
    value,
  );
}

/** A share as a percentage with one decimal: 0.029 → "2.9%". */
export function percentLabel(value: number, locale?: Locale): string {
  return new Intl.NumberFormat(locale, {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value);
}

/** A ledger channel by the name the loop gives it: the CMS is "Articles". */
export function resultsChannelName(channel: MarketingItemChannel): string {
  return channel === "cms" ? PLAN_CHANNEL_NAMES.cms : channelName(channel);
}

/* ------------------------------------------------------------------------ */
/* This week: the weekly review and the plan it set                          */
/* ------------------------------------------------------------------------ */

/** One channel of the reviewed week: "12 out", then what was measured of it. */
export type WeekChannelLine = {
  channel: PlanChannel;
  name: string;
  out: string;
  /** "2.9% engaged", "4,210 views", "85 visits so far", "1 removed": only what was measured. */
  facts: string[];
};

/** The experiment the review judged, as one line: the change, the verdict, the rates. */
export type WeekTried = { change: string; verdict: string; rates: string | null };

/** What the This week card says, built only from a review and plan that parse. */
export type WeekStory = {
  /** True while the plan the review set is for the reader's current week. */
  current: boolean;
  /** "This week", or "Latest review" once that week has passed without a newer one. */
  title: string;
  /** The reviewed week: "Oct 5 – 11". */
  range: string;
  channels: WeekChannelLine[];
  tried: WeekTried | null;
  learned: string;
  /** This week's experiment while it runs: "Post at 8:30 AM instead of noon on X, until Oct 18". */
  running: string | null;
  /** "X 14 · LinkedIn 3 · Articles 2 · Topics: setup in 5 minutes, pricing clarity". */
  plan: string | null;
  /** What only the owner can change: a channel or a limit. */
  ask: string | null;
  /** The Results page the review was written to. */
  pageId: string | null;
};

/**
 * The stored review and plan as the card may read them: each parsed again,
 * so one an older or broken server sent counts as absent (the card hides),
 * as core treats an invalid row.
 */
export function weekOf(
  feed: Pick<MarketingFeed, "review" | "plan"> | null | undefined,
): { review: WeeklyReview; plan: WeeklyPlan | null } | null {
  const review = WeeklyReviewSchema.safeParse(feed?.review);
  if (!review.success) return null;
  const plan = feed?.plan === undefined ? null : WeeklyPlanSchema.safeParse(feed.plan);
  return { review: review.data, plan: plan?.success ? plan.data : null };
}

function channelLine(entry: ReviewChannel, locale: Locale): WeekChannelLine {
  const facts: string[] = [];
  if (entry.engagedRate !== undefined)
    facts.push(`${percentLabel(entry.engagedRate, locale)} engaged`);
  if (entry.impressions !== undefined) facts.push(`${countLabel(entry.impressions, locale)} views`);
  if (entry.visits !== undefined) facts.push(`${countLabel(entry.visits, locale)} visits so far`);
  if (entry.removed > 0) facts.push(`${countLabel(entry.removed, locale)} removed`);
  return {
    channel: entry.channel,
    name: PLAN_CHANNEL_NAMES[entry.channel],
    out: `${countLabel(entry.out, locale)} out`,
    facts,
  };
}

/** The plan as one line: posts a week by channel, then the topics. */
export function planLine(plan: WeeklyPlan, locale?: Locale): string {
  const parts = PLAN_CHANNELS.flatMap((channel) => {
    const posts = plan.cadence[channel];
    return posts === undefined
      ? []
      : [`${PLAN_CHANNEL_NAMES[channel]} ${countLabel(posts, locale)}`];
  });
  parts.push(`Topics: ${plan.topics.join(", ")}`);
  return parts.join(" · ");
}

/**
 * The This week card's words, or null when there is no review to show (none
 * yet, or the stored one does not parse). Times are the reader's: "today" is
 * their calendar day in `timeZone`.
 */
export function weekStory(
  feed: Pick<MarketingFeed, "review" | "plan"> | null | undefined,
  options: { now: Date; timeZone: string; locale?: Locale },
): WeekStory | null {
  const week = weekOf(feed);
  if (!week) return null;
  const { review, plan } = week;
  const locale = options.locale;
  const zone = isValidTimeZone(options.timeZone) ? options.timeZone : deviceTimeZone();
  const today = localDateKey(options.now, zone);
  // The review covers last week; the plan it set runs the seven days after.
  const current = today < addDays(review.weekOf, 14);
  const order = (entry: ReviewChannel) => PLAN_CHANNELS.indexOf(entry.channel);
  const tried = review.tried;
  const experiment = plan?.experiment;
  return {
    current,
    title: current ? "This week" : "Latest review",
    range: weekRange(review.weekOf, locale),
    channels: [...review.channels]
      .sort((a, b) => order(a) - order(b))
      .map((entry) => channelLine(entry, locale)),
    tried: tried
      ? {
          change: tried.change,
          verdict: VERDICT_WORDS[tried.verdict],
          rates:
            tried.verdict !== "too_few" && tried.rate !== undefined && tried.baseline !== undefined
              ? `${percentLabel(tried.rate, locale)} vs ${percentLabel(tried.baseline, locale)}`
              : null,
        }
      : null,
    learned: review.learned,
    running:
      experiment && experiment.endsOn >= today
        ? `${experiment.change} on X, until ${dayLabel(experiment.endsOn, locale)}`
        : null,
    plan: plan ? planLine(plan, locale) : null,
    ask: review.ownerAsk ?? null,
    pageId: review.pageId ?? null,
  };
}

/* ------------------------------------------------------------------------ */
/* Results: twelve weeks, what worked, search and visits                     */
/* ------------------------------------------------------------------------ */

/** A value axis: its top and its ticks, round numbers from 0. */
export type Scale = { max: number; ticks: number[] };

/**
 * A round axis over 0..`max`: at most `intervals` steps of 1, 2 or 5 times a
 * power of ten, whole numbers only (these are counts). An empty or all-zero
 * series gets an axis of 0..1 with its baseline alone labelled.
 */
export function niceScale(max: number, intervals = 4): Scale {
  if (!Number.isFinite(max) || max <= 0) return { max: 1, ticks: [0] };
  const raw = max / intervals;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const residual = raw / magnitude;
  const factor = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10;
  const step = Math.max(1, factor * magnitude);
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let tick = 0; tick <= top; tick += step) ticks.push(tick);
  return { max: top, ticks };
}

/** One week of a bar chart. */
export type WeekBar = {
  start: string;
  /** "Oct 5", under the bar. */
  label: string;
  value: number;
  /** The current week, drawn in the accent and labelled at its cap. */
  current: boolean;
};

/** Out per week: published and since-removed items by week, the current week last. */
export function outBars(weeks: readonly ResultsWeek[], locale?: Locale): WeekBar[] {
  return weeks.map((week, index) => ({
    start: week.start,
    label: dayLabel(week.start, locale),
    value: week.out,
    current: index === weeks.length - 1,
  }));
}

/** How many went out over the weeks shown. */
export function outTotal(weeks: readonly ResultsWeek[]): number {
  return weeks.reduce((sum, week) => sum + week.out, 0);
}

/** The same in words: "41 out in 12 weeks". */
export function outSummary(weeks: readonly ResultsWeek[], locale?: Locale): string {
  return `${countLabel(outTotal(weeks), locale)} out in ${weeks.length} weeks`;
}

/** Whether anything went out, or still counts as out, in the weeks shown. */
export function shippedAny(results: CmoResults): boolean {
  return (
    results.weeks.some((week) => week.out > 0) ||
    results.live > 0 ||
    results.removed > 0 ||
    results.top.length > 0
  );
}

/** "75%", or a dash before anything was authorized. */
export function editFreeLabel(rate: number | null, locale?: Locale): string {
  return rate === null
    ? "—"
    : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(rate);
}

/** One channel's share of what went out: this week, and over the weeks shown. */
export type ChannelTotal = {
  channel: MarketingItemChannel;
  name: string;
  week: number;
  total: number;
};

/** What went out by channel, busiest first; channels with nothing out are left off. */
export function channelTotals(weeks: readonly ResultsWeek[]): ChannelTotal[] {
  const totals = new Map<MarketingItemChannel, ChannelTotal>();
  const last = weeks.at(-1);
  for (const week of weeks) {
    for (const [key, count] of Object.entries(week.byChannel)) {
      if (!count) continue;
      const channel = key as MarketingItemChannel;
      const entry = totals.get(channel) ?? {
        channel,
        name: resultsChannelName(channel),
        week: 0,
        total: 0,
      };
      entry.total += count;
      if (week === last) entry.week += count;
      totals.set(channel, entry);
    }
  }
  return [...totals.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

/** The owner's own search and visit figures Results charts. */
export type SeriesMetric = "clicks" | "impressions" | "sessions";
export const SERIES_METRICS: readonly SeriesMetric[] = ["clicks", "impressions", "sessions"];
export const SERIES_NAMES: Record<SeriesMetric, string> = {
  clicks: "Clicks",
  impressions: "Impressions",
  sessions: "Visits",
};
/** The unit after a number: "120 clicks". */
export const SERIES_UNITS: Record<SeriesMetric, string> = {
  clicks: "clicks",
  impressions: "impressions",
  sessions: "visits",
};

/**
 * The days the Search and visits charts span: the RESULTS_SERIES_DAYS days to
 * the newest reading, so a short history shows as short rather than stretched.
 */
export type SeriesWindow = { start: string; end: string; days: number };

/** One reading on a chart: the 7 days to `day`, at `at` days into the window. */
export type SeriesPoint = { day: string; at: number; value: number };

/** Whole days from one day key to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((keyDate(to).getTime() - keyDate(from).getTime()) / DAY_MS);
}

/**
 * The readings oldest first, one per day: each row holds the owner's Search
 * Console and Analytics totals for the 7 days to its `day`, so a row is a
 * point of its own and rows are never summed.
 */
export function seriesDays(series: readonly ResultsDay[] | undefined): ResultsDay[] {
  const byDay = new Map<string, ResultsDay>();
  for (const row of series ?? []) byDay.set(row.day, row);
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/** The window ending on the newest reading; null before the first one. */
export function seriesWindow(days: readonly ResultsDay[]): SeriesWindow | null {
  const end = days.at(-1)?.day;
  if (!end) return null;
  return { start: addDays(end, -(RESULTS_SERIES_DAYS - 1)), end, days: RESULTS_SERIES_DAYS };
}

/**
 * One metric's readings in the window, as points along it. A day whose
 * figure nobody read (null: no property of its kind is connected) is no
 * point, so the line breaks there rather than drawing a 0.
 */
export function seriesPoints(
  days: readonly ResultsDay[],
  metric: SeriesMetric,
  window: SeriesWindow,
): SeriesPoint[] {
  const points: SeriesPoint[] = [];
  for (const row of days) {
    const value = row[metric];
    if (value === null || row.day < window.start || row.day > window.end) continue;
    points.push({ day: row.day, at: daysBetween(window.start, row.day), value });
  }
  return points;
}

/** The newest reading that holds the metric's figure; null when nobody read it. */
export function latestReading(
  days: readonly ResultsDay[],
  metric: SeriesMetric,
): ResultsDay | null {
  for (let index = days.length - 1; index >= 0; index -= 1) {
    const row = days[index];
    if (row && row[metric] !== null) return row;
  }
  return null;
}

/**
 * The points as unbroken runs of consecutive days: a day nobody read breaks
 * the line, so no stretch of it stands for a number that was never measured.
 */
export function seriesRuns(points: readonly SeriesPoint[]): SeriesPoint[][] {
  const runs: SeriesPoint[][] = [];
  for (const point of points) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (run && last && point.at - last.at === 1) run.push(point);
    else runs.push([point]);
  }
  return runs;
}

/** A point's height in a 0..100 box, 100 at the bottom (SVG's y runs down), to a hundredth. */
function lineY(value: number, scale: Scale): number {
  return Math.round((100 - (value / scale.max) * 100) * 100) / 100;
}

/** A run as an SVG path over a box `days - 1` wide and 100 tall. */
export function linePath(run: readonly SeriesPoint[], scale: Scale): string {
  return run
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.at} ${lineY(point.value, scale)}`)
    .join(" ");
}

/** The days the time axis names: Mondays four weeks apart, counted back from the newest one. */
export function seriesTicks(
  window: SeriesWindow,
  locale?: Locale,
): { day: string; at: number; label: string }[] {
  const weekday = keyDate(window.end).getUTCDay();
  const monday = addDays(window.end, -((weekday + 6) % 7));
  const ticks: { day: string; at: number; label: string }[] = [];
  for (let day = monday; day >= window.start; day = addDays(day, -28)) {
    ticks.unshift({ day, at: daysBetween(window.start, day), label: dayLabel(day, locale) });
  }
  return ticks;
}

/** A reading in words, for a screen reader and the chart's hover card: "7 days to Oct 13: 120 clicks". */
export function pointText(point: SeriesPoint, unit: string, locale?: Locale): string {
  return `7 days to ${dayLabel(point.day, locale)}: ${countLabel(point.value, locale)} ${unit}`;
}

/**
 * How a 7-day total moved since the 7 days before it: the reading dated a
 * week earlier, so the two windows never overlap. Null without that
 * reading, when either figure was never read, or when the earlier one was 0
 * (no share of nothing).
 */
export function weekOnWeek(
  series: readonly ResultsDay[],
  latest: ResultsDay,
  metric: SeriesMetric,
): number | null {
  const now = latest[metric];
  const then = series.find((row) => row.day === addDays(latest.day, -7))?.[metric];
  if (now === null || then === null || then === undefined || then === 0) return null;
  return (now - then) / then;
}

/** A change as a signed share: "+12.5%", "−3.0%", "No change". */
export function changeLabel(change: number, locale?: Locale): string {
  if (Math.abs(change) < 0.0005) return "No change";
  return `${change > 0 ? "+" : "−"}${percentLabel(Math.abs(change), locale)}`;
}

/** A bar's line for a screen reader and its tooltip: "Week of Oct 5: 9 out". */
export function barText(bar: WeekBar, unit: string, locale?: Locale): string {
  return `Week of ${bar.label}${bar.current ? " (this week)" : ""}: ${countLabel(bar.value, locale)} ${unit}`;
}

/* ------------------------------------------------------------------------ */
/* The store                                                                 */
/* ------------------------------------------------------------------------ */

export type ResultsState = "loading" | "ready" | "failed";

export type CmoResultsStore = {
  results: Accessor<CmoResults | null>;
  /** Loading until the first read lands; failed when it never did. A later failure keeps the last. */
  state: Accessor<ResultsState>;
  reload: () => void;
};

/**
 * Space › Results' read (`marketingSpace.results`) for `botId`, the root
 * CMO, in the reader's zone as a fallback only: the server buckets weeks in
 * the CMO's own zone, as the weekly review does. It reads again whenever
 * `reloadOn` changes (the ledger's own reads: a run's end, the window's
 * return, an action), or without it when the window comes back; a read
 * under way when another starts is dropped. Owned by the calling scope.
 */
export function createCmoResults(
  botId: Accessor<string>,
  options: { timeZone: Accessor<string>; reloadOn?: Accessor<unknown> | undefined },
): CmoResultsStore {
  const bot = createMemo(botId);
  const [results, setResults] = createSignal<CmoResults | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const reload = () => setAttempt((count) => count + 1);

  let shownFor: string | undefined;
  createEffect(
    on([bot, attempt], ([id]) => {
      let cancelled = false;
      // Another CMO's figures never show while this one's load.
      if (shownFor !== id) {
        shownFor = id;
        batch(() => {
          setResults(null);
          setFailed(false);
        });
      }
      const zone = options.timeZone();
      rpc.marketingSpace
        .results({ botId: id, ...(isValidTimeZone(zone) ? { timeZone: zone } : {}) })
        .then((loaded) => {
          if (cancelled) return;
          batch(() => {
            setResults(loaded);
            setFailed(false);
          });
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  // A change of what it follows reads again (its first value arriving is no change); that
  // read already follows the window's return. Followed by nothing, the window's return reads.
  const trigger = options.reloadOn;
  if (trigger) {
    createEffect(
      on(
        trigger,
        (_value, previous) => {
          if (previous !== null && previous !== undefined) reload();
        },
        { defer: true },
      ),
    );
  } else {
    const reloadIfVisible = () => {
      if (document.visibilityState !== "hidden") reload();
    };
    createEventListener(window, "focus", reloadIfVisible);
    createEventListener(document, "visibilitychange", reloadIfVisible);
  }

  const state = (): ResultsState => (results() ? "ready" : failed() ? "failed" : "loading");
  return { results, state, reload };
}
