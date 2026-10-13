import type {
  CmoSlotId,
  Experiment,
  ExperimentVerdict,
  PlanChannel,
  ReviewChannel,
  ScheduleDay,
  SkillId,
  TriedExperiment,
  WeeklyPlan,
  WeeklyReview,
} from "@hush/contracts";
import {
  CMO_REVIEW_HEADINGS,
  EXPERIMENT_MIN_POSTS,
  EXPERIMENT_THRESHOLD,
  findCmoSlot,
  localDateKey,
  PLAN_CHANNEL_NAMES,
  PLAN_CHANNELS,
  SCHEDULE_DAYS,
  VERDICT_WORDS,
  WeeklyPlanSchema,
  WeeklyReviewSchema,
} from "@hush/contracts";
import { autopilotLockKey, autopilotSettings } from "./autopilot-service.js";
import type { ChatDeps } from "./chat.js";
import { ensureCmoStructure, findCmoPage } from "./cmo-space.js";
import type { MarketingAutopilot, MarketingItem, Page, Schedule } from "./domain.js";
import { MarketingAutopilotConflictError } from "./errors.js";
import { ANALYTICS_METRICS_SOURCE } from "./jobs/analytics-pull.js";
import { rewritePage } from "./jobs/page-sections.js";
import type { BotLocks } from "./locks.js";
import { activeStandingGrants } from "./marketing-items.js";
import { localWeekStart, shiftDayKey } from "./marketing-results.js";
import { enabledSkills } from "./skills.js";
import { announceSpaceChange } from "./spaces.js";

/**
 * The CMO's growth loop (A§4, R11): every week a Measure run reviews the week
 * before in numbers code computes from the ledger, judges last week's X
 * experiment, and records the plan for the week ahead (posts per channel,
 * topics, one X experiment) within the owner's limits. The stored plan and
 * review on the bot's autopilot row are the record; Results, Experiments and
 * Campaign › This week are renderings code rewrites at each review, so an
 * edit to them lasts until the next one, and nothing reads them back. Weeks
 * run Monday to Sunday in the CMO's one zone (R7), the same weeks Results
 * charts. Never logs; plan and review text goes only to the pages and the
 * model.
 */

/** Results keeps this many "### Week of" entries, and Experiments this many under Done. */
export const REVIEW_ENTRIES_MAX = 12;
/** An experiment is judged against X's engaged rate over this many days before it starts. */
export const EXPERIMENT_BASELINE_DAYS = 14;
/** The most ledger rows one review reads, newest first. */
export const GROWTH_ITEMS_MAX = 1000;
/**
 * How much earlier than a window's first day its items may have been
 * created: an article waits up to a week, and a zone is up to a day off UTC.
 */
const READ_SLACK_DAYS = 9;
const DAY_MS = 86_400_000;
/** Lift within this of the threshold counts as at it: 0.15 is better whatever the rounding. */
const LIFT_EPSILON = 1e-9;

/** The slot whose days a plan channel's posts are proposed on. */
export const PLAN_CHANNEL_SLOTS: Readonly<Record<PlanChannel, CmoSlotId>> = {
  x: "social",
  linkedin: "social",
  reddit: "communities",
  cms: "content",
};

/** The skill that puts a channel in the owner's plan. */
export const PLAN_CHANNEL_SKILLS: Readonly<Record<PlanChannel, SkillId>> = {
  x: "x",
  linkedin: "linkedin",
  reddit: "reddit",
  cms: "articles",
};

/** The autopilot scopes' channels, whose mandate cap is the owner's daily limit there. */
type AutopilotChannel = Extract<PlanChannel, "x" | "cms">;
export type AutopilotCaps = Partial<Record<AutopilotChannel, number>>;

// ---------------------------------------------------------------------------
// Weeks

/** The days a review reads and writes, as "YYYY-MM-DD" keys in the CMO's zone. */
export interface ReviewWindow {
  today: string;
  /** This week's Monday: the plan the review sets is for this week. */
  thisMonday: string;
  thisSunday: string;
  /** The reviewed week: last Monday to last Sunday. */
  lastMonday: string;
  lastSunday: string;
}

/** The review's days at `now` in `timeZone` (an unknown zone counts in UTC). */
export function reviewWindow(now: Date, timeZone: string): ReviewWindow {
  const today = localDateKey(now, timeZone);
  // Results' own week, so the review, This week and the Results bars agree (X8).
  const thisMonday = localWeekStart(now, timeZone);
  return {
    today,
    thisMonday,
    thisSunday: shiftDayKey(thisMonday, 6),
    lastMonday: shiftDayKey(thisMonday, -7),
    lastSunday: shiftDayKey(thisMonday, -1),
  };
}

/**
 * Whether this week's review is still to be recorded: on any day of the
 * week, until a plan for this week's Monday is stored. A missed Monday
 * catches up later in the week.
 */
export function isReviewDue(
  plan: Pick<WeeklyPlan, "weekOf"> | undefined,
  window: Pick<ReviewWindow, "thisMonday">,
): boolean {
  return !plan || plan.weekOf < window.thisMonday;
}

/**
 * The stored plan while it still drives the daily work: this week's, or
 * last week's until this week's review records. An older one (the reviews
 * stopped) is undefined, so the owner's own limits stand alone rather than
 * a week long gone throttling a channel indefinitely.
 */
export function planInForce<T extends Pick<WeeklyPlan, "weekOf">>(
  plan: T | undefined,
  window: Pick<ReviewWindow, "lastMonday">,
): T | undefined {
  return plan && plan.weekOf >= window.lastMonday ? plan : undefined;
}

/** The slot days a channel's posts are proposed on: its slot schedule's, else the template's. */
export function planSlotDays(
  schedules: readonly Pick<Schedule, "slot" | "days">[],
  channel: PlanChannel,
): readonly ScheduleDay[] {
  const slot = PLAN_CHANNEL_SLOTS[channel];
  return (
    schedules.find((schedule) => schedule.slot === slot)?.days ?? findCmoSlot(slot)?.days ?? []
  );
}

/** How many of `days` fall from `today` to Sunday, today included. */
export function daysLeftInWeek(days: readonly ScheduleDay[], today: string): number {
  // 0 is Monday, as SCHEDULE_DAYS starts.
  const weekday = (new Date(`${today}T00:00:00.000Z`).getUTCDay() + 6) % 7;
  return days.filter((day) => SCHEDULE_DAYS.indexOf(day) >= weekday).length;
}

// ---------------------------------------------------------------------------
// Numbers

type Sample = MarketingItem["metrics"][number];

/** The item's newest sample from `source`, or null before its first. */
export function latestSample(item: Pick<MarketingItem, "metrics">, source: string): Sample | null {
  let latest: Sample | null = null;
  for (const entry of item.metrics) {
    if (entry.source !== source) continue;
    if (!latest || entry.at.getTime() >= latest.at.getTime()) latest = entry;
  }
  return latest;
}

/** A sample's figure as a count: finite and never negative, or null. */
function figure(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : null;
}

/** An item that went out (published, or published and since removed) on a day in [from, to]. */
function wentOut(item: MarketingItem, from: string, to: string, timeZone: string): boolean {
  if ((item.status !== "published" && item.status !== "removed") || !item.publishedAt) return false;
  const day = localDateKey(item.publishedAt, timeZone);
  return day >= from && day <= to;
}

/** Only autopilot's X posts are read through X's API, so only their samples count (R20). */
function isMandatePost(item: MarketingItem): boolean {
  return item.channel === "x" && item.grantId !== undefined && item.approvedAt === undefined;
}

/** X posts that went out on days [from, to] with views and engagements on their latest X sample. */
export interface RateSide {
  posts: number;
  impressions: number;
  engagements: number;
}

/** The X posts of [from, to] that read as a rate: each one's latest X sample, never a sum of several. */
export function xRateSide(
  items: readonly MarketingItem[],
  from: string,
  to: string,
  timeZone: string,
): RateSide {
  const side: RateSide = { posts: 0, impressions: 0, engagements: 0 };
  for (const item of items) {
    if (!isMandatePost(item) || !wentOut(item, from, to, timeZone)) continue;
    const sample = latestSample(item, "x");
    const impressions = figure(sample?.values.impressions);
    const engagements = figure(sample?.values.engagements);
    if (impressions === null || engagements === null) continue;
    side.posts += 1;
    side.impressions += impressions;
    side.engagements += engagements;
  }
  return side;
}

/**
 * The reviewed week in counts, one entry per channel in the owner's plan
 * (and any other that had something go out): `out` published plus removed,
 * by `publishedAt` on days [from, to]; on X, `measured` posts with an X
 * sample, views and the engaged rate (Σ engagements / Σ views) from each
 * one's latest X sample; `visits` the sum of each item's latest Google
 * sample. A number nobody measured is left out, never written as 0.
 */
export function weekNumbers(
  items: readonly MarketingItem[],
  input: { from: string; to: string; timeZone: string; channels: readonly PlanChannel[] },
): ReviewChannel[] {
  return PLAN_CHANNELS.flatMap((channel) => {
    const out = items.filter(
      (item) => item.channel === channel && wentOut(item, input.from, input.to, input.timeZone),
    );
    if (out.length === 0 && !input.channels.includes(channel)) return [];
    const entry: ReviewChannel = {
      channel,
      out: out.length,
      removed: out.filter((item) => item.status === "removed").length,
    };
    if (channel === "x") {
      const measured = out.filter((item) => isMandatePost(item) && latestSample(item, "x"));
      entry.measured = measured.length;
      let views: number | null = null;
      for (const item of measured) {
        const impressions = figure(latestSample(item, "x")?.values.impressions);
        if (impressions !== null) views = (views ?? 0) + impressions;
      }
      if (views !== null) entry.impressions = Math.round(views);
      const side = xRateSide(out, input.from, input.to, input.timeZone);
      if (side.impressions > 0) entry.engagedRate = side.engagements / side.impressions;
    }
    let visits: number | null = null;
    for (const item of out) {
      const sessions = figure(latestSample(item, ANALYTICS_METRICS_SOURCE)?.values.sessions);
      if (sessions !== null) visits = (visits ?? 0) + sessions;
    }
    if (visits !== null) entry.visits = Math.round(visits);
    return [entry];
  });
}

/**
 * An experiment's verdict from X's engaged rate over its posts against the
 * baseline's: too few posts when either side has fewer than
 * EXPERIMENT_MIN_POSTS measured posts or no views; otherwise better or worse
 * at a relative change of EXPERIMENT_THRESHOLD or more, else no clear change.
 */
export function experimentVerdict(
  trial: RateSide,
  baseline: RateSide,
): { verdict: ExperimentVerdict; rate?: number; baseline?: number } {
  const rates = {
    ...(trial.impressions > 0 ? { rate: trial.engagements / trial.impressions } : {}),
    ...(baseline.impressions > 0 ? { baseline: baseline.engagements / baseline.impressions } : {}),
  };
  if (
    trial.posts < EXPERIMENT_MIN_POSTS ||
    baseline.posts < EXPERIMENT_MIN_POSTS ||
    rates.rate === undefined ||
    rates.baseline === undefined
  ) {
    return { verdict: "too_few", ...rates };
  }
  if (rates.baseline === 0) {
    return { verdict: rates.rate > 0 ? "better" : "no_change", ...rates };
  }
  const lift = (rates.rate - rates.baseline) / rates.baseline;
  if (lift >= EXPERIMENT_THRESHOLD - LIFT_EPSILON) return { verdict: "better", ...rates };
  if (lift <= -EXPERIMENT_THRESHOLD + LIFT_EPSILON) return { verdict: "worse", ...rates };
  return { verdict: "no_change", ...rates };
}

/**
 * The stored plan's experiment judged at this review: its posts from
 * `startsOn` to its end (or last Sunday, when it runs on) against the
 * EXPERIMENT_BASELINE_DAYS before it. Absent when the plan has none, or it
 * has not started by last Sunday.
 */
export function triedExperiment(
  items: readonly MarketingItem[],
  experiment: Experiment | undefined,
  window: Pick<ReviewWindow, "lastSunday">,
  timeZone: string,
): TriedExperiment | undefined {
  if (!experiment || experiment.startsOn > window.lastSunday) return undefined;
  const endsOn = experiment.endsOn < window.lastSunday ? experiment.endsOn : window.lastSunday;
  const trial = xRateSide(items, experiment.startsOn, endsOn, timeZone);
  const judged = experimentVerdict(trial, baselineSide(items, experiment.startsOn, timeZone));
  return {
    channel: "x",
    change: experiment.change,
    startsOn: experiment.startsOn,
    endsOn,
    verdict: judged.verdict,
    ...(judged.rate !== undefined ? { rate: judged.rate } : {}),
    ...(judged.baseline !== undefined ? { baseline: judged.baseline } : {}),
    posts: trial.posts,
  };
}

function baselineSide(items: readonly MarketingItem[], startsOn: string, timeZone: string) {
  return xRateSide(
    items,
    shiftDayKey(startsOn, -EXPERIMENT_BASELINE_DAYS),
    shiftDayKey(startsOn, -1),
    timeZone,
  );
}

// ---------------------------------------------------------------------------
// Limits

/**
 * Today's allowance on a channel under the plan (A§4.3): what is left of the
 * week's `target` after the `done` proposals before today, spread over the
 * `daysLeft` slot days from today to Sunday, never below 0 nor above the
 * channel's `dailyMax`. A day past the week's last slot day takes what is
 * left, within `dailyMax`.
 */
export function planQuota(input: {
  target: number;
  done: number;
  daysLeft: number;
  dailyMax: number;
}): number {
  const spread = Math.ceil((input.target - input.done) / Math.max(input.daysLeft, 1));
  return Math.min(Math.max(spread, 0), Math.max(input.dailyMax, 0));
}

/**
 * The most posts a week a review may plan on a channel within the owner's
 * limits: `perDay` (under the owner's autopilot its mandate's daily cap,
 * otherwise the channel's own daily proposal limit) on every day for social
 * channels, and on the Content slot's days for articles. Never above a
 * mandate: a plan only ever spends what the owner allowed.
 */
export function planCeiling(
  channel: PlanChannel,
  input: { perDay: number; contentDays: number },
): number {
  return (channel === "cms" ? input.contentDays : 7) * input.perDay;
}

// ---------------------------------------------------------------------------
// Facts

/** Everything a review reads, once: for the digest, the tool's checks and the record. */
export interface ReviewFacts {
  timeZone: string;
  window: ReviewWindow;
  /** The bot's autopilot row as stored, or its defaults at version 0. */
  row: MarketingAutopilot;
  due: boolean;
  /** The channels in the owner's plan: those whose skill is on. */
  channels: PlanChannel[];
  /** The most a week each planned channel may take within the owner's limits. */
  ceilings: Partial<Record<PlanChannel, number>>;
  /** The daily caps of the owner's live autopilot mandates. */
  autopilot: AutopilotCaps;
  /** Last week in counts. */
  numbers: ReviewChannel[];
  /** The stored plan's experiment, judged. */
  tried?: TriedExperiment;
  /** The ledger rows read, newest first: from well before the baseline's first day. */
  items: MarketingItem[];
}

/**
 * Reads what a review needs for the root CMO `botId` at `deps.now()` in
 * `timeZone` (the CMO's one zone): its row, the owner's channels and limits
 * (`daily`, each channel's own daily proposal limit, under the owner's
 * mandates where they have one), the ledger, last week's numbers and the
 * judged experiment. Reads only; a failed read throws, so no review is
 * offered or recorded on numbers or channels it could not read.
 */
export async function reviewFacts(
  deps: Pick<ChatDeps, "repos" | "now">,
  input: { botId: string; timeZone: string; daily: Readonly<Record<PlanChannel, number>> },
): Promise<ReviewFacts> {
  const now = deps.now();
  const { botId, timeZone } = input;
  const window = reviewWindow(now, timeZone);
  const row = await autopilotSettings(deps, botId);
  const experiment = row.plan?.experiment;
  const earliest = [
    window.lastMonday,
    shiftDayKey(window.today, -EXPERIMENT_BASELINE_DAYS),
    ...(experiment ? [shiftDayKey(experiment.startsOn, -EXPERIMENT_BASELINE_DAYS)] : []),
  ].sort()[0] as string;
  const createdSince = new Date(Date.parse(`${earliest}T00:00:00.000Z`) - READ_SLACK_DAYS * DAY_MS);
  const [skills, grants, schedules, items] = await Promise.all([
    // Never read as none: a plan recorded on no channels would hold for the week.
    enabledSkills(deps, botId),
    activeStandingGrants(deps, botId, now),
    deps.repos.schedules.listByBot(botId),
    deps.repos.marketingItems.listByBot(botId, { createdSince }, GROWTH_ITEMS_MAX),
  ]);
  const on = new Set(skills.map((skill) => skill.id));
  const channels = PLAN_CHANNELS.filter((channel) => on.has(PLAN_CHANNEL_SKILLS[channel]));
  const autopilot: AutopilotCaps = {};
  for (const grant of grants) {
    if (grant.scope === "x_posts") autopilot.x = grant.cap;
    if (grant.scope === "cms_publish") autopilot.cms = grant.cap;
  }
  const contentDays = planSlotDays(schedules, "cms").length;
  const ceilings: Partial<Record<PlanChannel, number>> = {};
  for (const channel of channels) {
    const cap = channel === "x" || channel === "cms" ? autopilot[channel] : undefined;
    ceilings[channel] = planCeiling(channel, {
      perDay: cap ?? input.daily[channel],
      contentDays,
    });
  }
  const tried = triedExperiment(items, experiment, window, timeZone);
  return {
    timeZone,
    window,
    row,
    due: isReviewDue(row.plan, window),
    channels,
    ceilings,
    autopilot,
    numbers: weekNumbers(items, {
      from: window.lastMonday,
      to: window.lastSunday,
      timeZone,
      channels,
    }),
    ...(tried ? { tried } : {}),
    items,
  };
}

// ---------------------------------------------------------------------------
// Words

/** Month names as written, fixed so no runtime's locale data changes a page ("Sept"). */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A day key as the pages and the digest write it: "5 Oct". */
export function dayLabel(day: string): string {
  const [, month = 1, date = 1] = day.split("-").map(Number);
  return `${date} ${MONTHS[month - 1] ?? ""}`;
}

/** Two days as a range: "12–18 Oct", or "28 Sep–4 Oct" across a month. */
export function rangeLabel(from: string, to: string): string {
  const start = dayLabel(from);
  const end = dayLabel(to);
  const [startDay, startMonth] = start.split(" ");
  const [, endMonth] = end.split(" ");
  return startMonth === endMonth ? `${startDay}–${end}` : `${start}–${end}`;
}

const counts = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** A count as written: "4,210". */
export function countLabel(value: number): string {
  return counts.format(value);
}

/** A rate as written: "2.9%". */
export function percentLabel(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/**
 * One channel's counts on a line, without the channel's name: views,
 * engaged and visits only where measured. The digest adds what the model
 * weighs (removed and measured on X, that LinkedIn shares no numbers).
 */
export function channelFigures(entry: ReviewChannel, where: "page" | "digest"): string {
  const parts =
    entry.channel === "reddit"
      ? [`${countLabel(entry.out)} posted by your owner`]
      : [`${countLabel(entry.out)} out`];
  if (where === "digest" && entry.channel === "x") {
    parts.push(
      `${countLabel(entry.removed)} removed`,
      `${countLabel(entry.measured ?? 0)} measured`,
    );
  } else if (entry.removed > 0) {
    parts.push(`${countLabel(entry.removed)} removed`);
  }
  if (entry.impressions !== undefined) parts.push(`${countLabel(entry.impressions)} views`);
  if (entry.engagedRate !== undefined) parts.push(`${percentLabel(entry.engagedRate)} engaged`);
  if (entry.visits !== undefined) parts.push(`${countLabel(entry.visits)} visits so far`);
  else if (where === "digest" && entry.channel === "linkedin") {
    parts.push("LinkedIn shares no numbers");
  }
  return `${PLAN_CHANNEL_NAMES[entry.channel]}: ${parts.join(" · ")}`;
}

/** A judged experiment's outcome: "better, 3.6% vs 2.6% over 12 posts". */
export function verdictText(tried: TriedExperiment): string {
  const word = VERDICT_WORDS[tried.verdict];
  if (tried.rate === undefined || tried.baseline === undefined) {
    return `${word} (${countLabel(tried.posts)} measured)`;
  }
  return `${word}, ${percentLabel(tried.rate)} vs ${percentLabel(tried.baseline)} over ${countLabel(tried.posts)} ${plural(tried.posts, "post", "posts")}`;
}

/** Results' entry for the reviewed week, its "### Week of" heading first. */
export function renderReviewEntry(review: WeeklyReview): string[] {
  return [
    `### Week of ${dayLabel(review.weekOf)}`,
    ...review.channels.map((entry) => `- ${channelFigures(entry, "page")}`),
    ...(review.tried ? [`- Tried: ${review.tried.change} (X): ${verdictText(review.tried)}`] : []),
    `- Learned: ${review.learned}`,
  ];
}

/** Experiments' "## Running": the current experiment, or none. */
export function renderRunning(experiment: Experiment | undefined): string[] {
  if (!experiment) return ["None this week."];
  const before =
    experiment.baseline !== undefined
      ? ` · against ${percentLabel(experiment.baseline)} engaged before`
      : "";
  return [
    `- ${experiment.change} (X), ${rangeLabel(experiment.startsOn, experiment.endsOn)}${before}`,
  ];
}

/** An entry under Experiments' "## Done": the finished experiment and its verdict. */
export function renderDoneEntry(tried: TriedExperiment): string[] {
  return [
    `### ${tried.change} (X), ${rangeLabel(tried.startsOn, tried.endsOn)}`,
    `- ${verdictText(tried)}`,
  ];
}

/** What a week's number on a channel means for who sends it. */
function cadenceText(channel: PlanChannel, count: number, autopilot: AutopilotCaps): string {
  if (count === 0) return "none this week";
  if (channel === "cms") {
    return autopilot.cms !== undefined
      ? `${count} (autopilot, up to ${autopilot.cms} a day)`
      : String(count);
  }
  const posts = `${count} ${plural(count, "post", "posts")}`;
  if (channel === "x" && autopilot.x !== undefined) {
    return `${posts} (autopilot, up to ${autopilot.x} a day)`;
  }
  return channel === "reddit" ? `${posts} (your owner posts them)` : `${posts} (you tap Post)`;
}

/** Campaign's "## This week": the plan as the week's work. */
export function renderThisWeek(plan: WeeklyPlan, autopilot: AutopilotCaps): string[] {
  return [
    `Week of ${dayLabel(plan.weekOf)} · set by the weekly review`,
    ...PLAN_CHANNELS.flatMap((channel) => {
      const count = plan.cadence[channel];
      return count === undefined
        ? []
        : [`- ${PLAN_CHANNEL_NAMES[channel]}: ${cadenceText(channel, count, autopilot)}`];
    }),
    `- Topics: ${plan.topics.join("; ")}`,
    plan.experiment
      ? `- Experiment: ${plan.experiment.change} (X), until ${dayLabel(plan.experiment.endsOn)}`
      : "- Experiment: none this week",
  ];
}

// ---------------------------------------------------------------------------
// Pages

const ENTRY = /^###\s/;
const WEEK_ENTRY = /^### Week of /;
const isBlank = (row: string) => row.trim() === "";

function lines(body: string): string[] {
  return body.replace(/\r\n?/g, "\n").split("\n");
}

/** The H2 section under `heading`: the heading's row and the row the next H2 starts at (or the end). */
function sectionAt(
  rows: readonly string[],
  heading: string,
): { start: number; end: number } | null {
  const start = rows.findIndex((row) => row.trim() === heading);
  if (start < 0) return null;
  const next = rows.findIndex((row, index) => index > start && /^##\s/.test(row));
  return { start, end: next < 0 ? rows.length : next };
}

/**
 * The body with the section under `heading` holding `content`; a page
 * without one gets it right before the `before` heading, or at the end.
 * Every other section keeps its text exactly.
 */
export function setSection(
  body: string,
  heading: string,
  content: readonly string[],
  before?: string,
): string {
  const rows = lines(body);
  const block = [heading, "", ...content, ""];
  const found = sectionAt(rows, heading);
  if (found) {
    const rebuilt = [...rows.slice(0, found.start), ...block, ...rows.slice(found.end)];
    return `${rebuilt.join("\n").replace(/\n+$/, "")}\n`;
  }
  const at = before ? rows.findIndex((row) => row.trim() === before) : -1;
  if (at >= 0) {
    const head = rows.slice(0, at);
    const gap = head.length > 0 && !isBlank(head.at(-1) ?? "") ? [""] : [];
    return `${[...head, ...gap, ...block, ...rows.slice(at)].join("\n").replace(/\n+$/, "")}\n`;
  }
  const base = body.trimEnd();
  return `${base ? `${base}\n\n` : ""}${block.join("\n").trimEnd()}\n`;
}

/** Rows without the blank ones at either end. */
function trimRows(rows: readonly string[]): string[] {
  let start = 0;
  let end = rows.length;
  while (start < end && isBlank(rows[start] ?? "")) start += 1;
  while (end > start && isBlank(rows[end - 1] ?? "")) end -= 1;
  return rows.slice(start, end);
}

/**
 * The body with `entry` first among the section's entries (rows from one
 * `isEntry` heading to the next), an entry under the same heading replaced
 * rather than repeated, at most `max` kept. Text above the first entry
 * stays exactly; a page without the section gets it before `before`.
 */
export function withEntry(
  body: string,
  heading: string,
  entry: readonly string[],
  options: { isEntry: RegExp; max: number; before?: string },
): string {
  const rows = lines(body);
  const found = sectionAt(rows, heading);
  const content = found ? rows.slice(found.start + 1, found.end) : [];
  const first = content.findIndex((row) => options.isEntry.test(row));
  const preamble = trimRows(first < 0 ? content : content.slice(0, first));
  const entries: string[][] = [];
  if (first >= 0) {
    for (const row of content.slice(first)) {
      if (options.isEntry.test(row)) entries.push([row]);
      else entries.at(-1)?.push(row);
    }
  }
  const key = (entry[0] ?? "").trim();
  const kept = [
    [...entry],
    ...entries.map(trimRows).filter((rowsOf) => (rowsOf[0] ?? "").trim() !== key),
  ].slice(0, options.max);
  const next = [
    ...preamble,
    ...(preamble.length > 0 ? [""] : []),
    ...kept.flatMap((rowsOf, index) => (index > 0 ? ["", ...rowsOf] : rowsOf)),
  ];
  return setSection(body, heading, next, options.before);
}

/** The heading the Results kit puts after "## Aggregate results". */
const RESULTS_NEXT_HEADING = "## Interpretation";
/** The heading the Campaign kit puts after "## This week". */
const CAMPAIGN_NEXT_HEADING = "## Drafts and review";

/** Results with the week's entry first under "## Aggregate results" (R11). */
export function withReviewEntry(body: string, review: WeeklyReview): string {
  return withEntry(body, CMO_REVIEW_HEADINGS.results, renderReviewEntry(review), {
    isEntry: WEEK_ENTRY,
    max: REVIEW_ENTRIES_MAX,
    before: RESULTS_NEXT_HEADING,
  });
}

/**
 * Experiments rendered from the plan (R11): "## Running" holds the current
 * experiment or none; a finished one goes first under "## Done", newest
 * first, REVIEW_ENTRIES_MAX kept, the text above them as written.
 */
export function renderExperiments(
  body: string,
  running: Experiment | undefined,
  finished?: TriedExperiment,
): string {
  const done = CMO_REVIEW_HEADINGS.done;
  const withRunning = setSection(body, CMO_REVIEW_HEADINGS.running, renderRunning(running), done);
  const withDone = finished
    ? withEntry(withRunning, done, renderDoneEntry(finished), {
        isEntry: ENTRY,
        max: REVIEW_ENTRIES_MAX,
      })
    : withRunning;
  // A page the model emptied of "## Done" gets it back, empty.
  return sectionAt(lines(withDone), done) ? withDone : setSection(withDone, done, []);
}

/** Campaign with "## This week" set from the plan, put back where the kit has it when missing (R11). */
export function withThisWeek(body: string, plan: WeeklyPlan, autopilot: AutopilotCaps): string {
  return setSection(
    body,
    CMO_REVIEW_HEADINGS.thisWeek,
    renderThisWeek(plan, autopilot),
    CAMPAIGN_NEXT_HEADING,
  );
}

// ---------------------------------------------------------------------------
// Recording

export type GrowthDeps = Pick<ChatDeps, "repos" | "now"> & {
  locks: BotLocks;
  /** Announces the Space the review wrote; absent, the write goes unannounced. */
  events?: ChatDeps["events"];
};

/** What the model decided at a review (plan_review's input, read). */
export interface ReviewDecision {
  learned: string;
  /** This week's X experiment, or none. */
  experiment: { change: string } | null;
  /** Posts this week by channel; a channel left out keeps its number. */
  cadence: Partial<Record<PlanChannel, number>>;
  topics: readonly string[];
  ownerAsk?: string;
}

export type RecordedReview =
  | { recorded: false }
  | { recorded: true; plan: WeeklyPlan; review: WeeklyReview; pages: boolean };

/** Model text as one line: a page section never takes a heading or a break from it. */
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const sameChange = (a: string, b: string) => oneLine(a).toLowerCase() === oneLine(b).toLowerCase();

/** The plan's experiment: the same change as last week's runs on from its start, a new one from today. */
function nextExperiment(
  previous: Experiment | undefined,
  change: string,
  facts: ReviewFacts,
): Experiment {
  const { window } = facts;
  if (previous && sameChange(previous.change, change) && previous.endsOn >= window.lastMonday) {
    return { ...previous, endsOn: window.thisSunday };
  }
  const base = baselineSide(facts.items, window.today, facts.timeZone);
  return {
    channel: "x",
    change,
    startsOn: window.today,
    endsOn: window.thisSunday,
    ...(base.impressions > 0 ? { baseline: base.engagements / base.impressions } : {}),
  };
}

/**
 * The plan for this week: the decision's numbers merged over the stored
 * plan's, for the owner's channels only and never above their ceilings
 * (a lowered limit lowers a number kept from before).
 */
function nextPlan(
  previous: WeeklyPlan | undefined,
  decision: ReviewDecision,
  facts: ReviewFacts,
): WeeklyPlan {
  const cadence: WeeklyPlan["cadence"] = {};
  for (const channel of facts.channels) {
    const value = decision.cadence[channel] ?? previous?.cadence[channel];
    const ceiling = facts.ceilings[channel];
    if (value !== undefined && ceiling !== undefined) cadence[channel] = Math.min(value, ceiling);
  }
  const experiment = decision.experiment
    ? nextExperiment(previous?.experiment, oneLine(decision.experiment.change), facts)
    : undefined;
  return WeeklyPlanSchema.parse({
    weekOf: facts.window.thisMonday,
    cadence,
    topics: decision.topics.map(oneLine),
    ...(experiment ? { experiment } : {}),
  });
}

/**
 * Records this week's review for the root CMO `botId` (A§4.2, R11). Under
 * `autopilotLockKey(botId)`, from the row as it stands: nothing when this
 * week's is already recorded (so a second call in a week does nothing);
 * otherwise the plan (`weekOf` this Monday, the cadence merged, topics, the
 * experiment) and the review (`weekOf` last Monday, `facts`' numbers and
 * judged experiment, what was learned, the owner ask) are stored by
 * compare-and-set. Then, as the bot, Results gets the week's entry,
 * Experiments its Running and Done, and Campaign its "## This week", each
 * found by role (the Space heals first when one is missing, so the review
 * names the Results page it is written to) and rewritten from a fresh read.
 * `pages` is false when any of them could not be written, a failed write
 * included; the stored row is the record either way.
 */
export async function recordReview(
  deps: GrowthDeps,
  input: { botId: string; facts: ReviewFacts; decision: ReviewDecision },
): Promise<RecordedReview> {
  const { botId, facts, decision } = input;
  const pages = await reviewPages(deps, botId);
  const resultsPage = pages.results;
  const saved = await deps.locks.withLock(autopilotLockKey(botId), async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const row = await autopilotSettings(deps, botId);
      if (!isReviewDue(row.plan, facts.window)) return null;
      const plan = nextPlan(row.plan, decision, facts);
      const review = WeeklyReviewSchema.parse({
        weekOf: facts.window.lastMonday,
        channels: facts.numbers,
        ...(facts.tried ? { tried: facts.tried } : {}),
        learned: oneLine(decision.learned),
        ...(decision.ownerAsk ? { ownerAsk: oneLine(decision.ownerAsk) } : {}),
        ...(resultsPage ? { pageId: resultsPage.id } : {}),
      });
      try {
        await deps.repos.marketingAutopilot.save(
          { ...row, plan, review, updatedAt: deps.now() },
          row.version === 0 ? null : row.version,
        );
        return { plan, review };
      } catch (error) {
        if (!(error instanceof MarketingAutopilotConflictError)) throw error;
      }
    }
    throw new MarketingAutopilotConflictError();
  });
  if (!saved) return { recorded: false };
  // Finished: judged, and not the one that runs on this week (that one keeps its start).
  const finished =
    facts.tried && saved.plan.experiment?.startsOn !== facts.tried.startsOn
      ? facts.tried
      : undefined;
  const written = await writeReviewPages(deps, botId, pages, {
    review: saved.review,
    plan: saved.plan,
    autopilot: facts.autopilot,
    ...(finished ? { finished } : {}),
  });
  return { recorded: true, ...saved, pages: written };
}

interface ReviewPages {
  results: Page | null;
  experiments: Page | null;
  campaign: Page | null;
}

/** The three pages the review renders, found by role; the Space heals once when one is missing. */
async function reviewPages(deps: GrowthDeps, botId: string): Promise<ReviewPages> {
  const find = async (): Promise<ReviewPages> => ({
    results: await findCmoPage(deps, botId, "results"),
    experiments: await findCmoPage(deps, botId, "experiments"),
    campaign: await findCmoPage(deps, botId, "campaign"),
  });
  const found = await find();
  if (found.results && found.experiments && found.campaign) return found;
  const bot = await deps.repos.bots.findById(botId);
  if (!bot || !(await ensureCmoStructure(deps, bot).catch(() => false))) return found;
  return find();
}

/**
 * Renders the stored record into the pages, each rewritten from a fresh
 * read. Best effort once the row is saved: a page that fails to write
 * reads as not written, never as a review that failed.
 */
async function writeReviewPages(
  deps: GrowthDeps,
  botId: string,
  pages: ReviewPages,
  record: {
    review: WeeklyReview;
    plan: WeeklyPlan;
    autopilot: AutopilotCaps;
    finished?: TriedExperiment;
  },
): Promise<boolean> {
  const write = (page: Page | null, transform: (body: string) => string) =>
    page ? rewritePage(deps, page, transform).catch(() => false) : Promise.resolve(false);
  const writes = await Promise.all([
    write(pages.results, (body) => withReviewEntry(body, record.review)),
    write(pages.experiments, (body) =>
      renderExperiments(body, record.plan.experiment, record.finished),
    ),
    write(pages.campaign, (body) => withThisWeek(body, record.plan, record.autopilot)),
  ]);
  const page = pages.results ?? pages.experiments ?? pages.campaign;
  if (page && deps.events && writes.some(Boolean)) {
    const events = deps.events;
    await (async () => {
      const bot = await deps.repos.bots.findById(botId);
      if (bot) await announceSpaceChange({ repos: deps.repos, events }, bot.userId, page.spaceId);
    })().catch(() => {});
  }
  return writes.every(Boolean);
}
