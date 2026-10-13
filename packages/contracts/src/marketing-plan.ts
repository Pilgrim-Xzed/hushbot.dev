import * as z from "zod";
import { Id } from "./domain.js";
import { DayKeySchema } from "./time-zone.js";

/**
 * The CMO's weekly growth loop, as stored on its autopilot row: the plan the
 * last weekly review set (posts per channel, topics, one X experiment) and the
 * review itself (last week's numbers, what was tried and what was learned).
 * Code writes both; core reads them with `safeParse`, and an invalid row
 * counts as absent. Storage bounds only: the review's ceilings live in core,
 * so a newer limit never fails an older reader.
 */

/** The channels a plan sets a weekly number for; "cms" is articles. */
export const PLAN_CHANNELS = ["x", "linkedin", "reddit", "cms"] as const;
export const PlanChannelSchema = z.enum(PLAN_CHANNELS);
export type PlanChannel = z.infer<typeof PlanChannelSchema>;
/** Each plan channel's name wherever the loop shows it: the digest, the pages and the Feed. */
export const PLAN_CHANNEL_NAMES: Readonly<Record<PlanChannel, string>> = {
  x: "X",
  linkedin: "LinkedIn",
  reddit: "Reddit",
  cms: "Articles",
};

/** The most topics one plan carries. */
export const PLAN_TOPICS_MAX = 5;
export const PLAN_TOPIC_MAX_LENGTH = 80;
export const EXPERIMENT_CHANGE_MAX_LENGTH = 160;
export const REVIEW_LEARNED_MAX_LENGTH = 200;
export const REVIEW_OWNER_ASK_MAX_LENGTH = 160;
/** An experiment's verdict needs this many measured posts on each side. */
export const EXPERIMENT_MIN_POSTS = 4;
/** The relative change in X's engaged rate that counts as better or worse. */
export const EXPERIMENT_THRESHOLD = 0.15;

const text = (max: number) => z.string().trim().min(1).max(max);
const count = z.number().int().min(0);
/** A share such as an engaged rate: never negative, otherwise as measured. */
const rate = z.number().min(0);
/** Posts per week on one channel: a storage bound, far above any ceiling core sets. */
const weekly = count.max(1000);

/** One change tried on X for a week, against X's engaged rate over the 14 days before `startsOn`. */
export const ExperimentSchema = z.object({
  channel: z.literal("x"),
  change: text(EXPERIMENT_CHANGE_MAX_LENGTH),
  /** The owner's local days the experiment runs, inclusive. */
  startsOn: DayKeySchema,
  endsOn: DayKeySchema,
  baseline: rate.optional(),
});
export type Experiment = z.infer<typeof ExperimentSchema>;

/** The plan a weekly review sets for the week starting `weekOf` (the owner's local Monday). */
export const WeeklyPlanSchema = z.object({
  weekOf: DayKeySchema,
  /** Posts per week by channel, merged across reviews; a channel without one has none set. */
  cadence: z.object({ x: weekly, linkedin: weekly, reddit: weekly, cms: weekly }).partial(),
  topics: z.array(text(PLAN_TOPIC_MAX_LENGTH)).min(1).max(PLAN_TOPICS_MAX),
  experiment: ExperimentSchema.optional(),
});
export type WeeklyPlan = z.infer<typeof WeeklyPlanSchema>;

/**
 * One channel's numbers for the reviewed week. `out` counts published plus
 * removed; `measured` counts items with an X sample. Views and the engaged
 * rate come only from X samples, and visits from each item's latest Google
 * sample: a number that was never measured is absent, never zero.
 */
export const ReviewChannelSchema = z.object({
  channel: PlanChannelSchema,
  out: count,
  removed: count,
  measured: count.optional(),
  impressions: count.optional(),
  engagedRate: rate.optional(),
  visits: count.optional(),
});
export type ReviewChannel = z.infer<typeof ReviewChannelSchema>;

export const EXPERIMENT_VERDICTS = ["better", "worse", "no_change", "too_few"] as const;
export const ExperimentVerdictSchema = z.enum(EXPERIMENT_VERDICTS);
export type ExperimentVerdict = z.infer<typeof ExperimentVerdictSchema>;
/** The verdict as the owner reads it. */
export const VERDICT_WORDS: Readonly<Record<ExperimentVerdict, string>> = {
  better: "better",
  worse: "worse",
  no_change: "no clear change",
  too_few: "too few posts",
};

/** The experiment a review judged: its engaged `rate` over `posts` measured posts, against `baseline`. */
export const TriedExperimentSchema = ExperimentSchema.extend({
  verdict: ExperimentVerdictSchema,
  rate: rate.optional(),
  posts: count,
});
export type TriedExperiment = z.infer<typeof TriedExperimentSchema>;

/** The weekly review of the week starting `weekOf` (the owner's local Monday before the plan's). */
export const WeeklyReviewSchema = z.object({
  weekOf: DayKeySchema,
  channels: z.array(ReviewChannelSchema).max(PLAN_CHANNELS.length),
  tried: TriedExperimentSchema.optional(),
  learned: text(REVIEW_LEARNED_MAX_LENGTH),
  /** What the review would change that only the owner can: a channel, a limit. */
  ownerAsk: text(REVIEW_OWNER_ASK_MAX_LENGTH).optional(),
  /** The Results page it was written to. */
  pageId: Id.optional(),
});
export type WeeklyReview = z.infer<typeof WeeklyReviewSchema>;
