import { describe, expect, it } from "vitest";
import type { WeeklyPlan, WeeklyReview } from "./marketing-plan.js";
import {
  EXPERIMENT_MIN_POSTS,
  EXPERIMENT_THRESHOLD,
  EXPERIMENT_VERDICTS,
  ExperimentSchema,
  PLAN_CHANNEL_NAMES,
  PLAN_CHANNELS,
  PLAN_TOPICS_MAX,
  ReviewChannelSchema,
  VERDICT_WORDS,
  WeeklyPlanSchema,
  WeeklyReviewSchema,
} from "./marketing-plan.js";

const experiment = {
  channel: "x" as const,
  change: "Open each post with a question",
  startsOn: "2026-10-05",
  endsOn: "2026-10-11",
  baseline: 0.026,
};
const plan: WeeklyPlan = {
  weekOf: "2026-10-12",
  cadence: { x: 14, linkedin: 3, reddit: 2, cms: 2 },
  topics: ["setup in 5 minutes", "pricing clarity"],
  experiment: { ...experiment, startsOn: "2026-10-12", endsOn: "2026-10-18" },
};
const review: WeeklyReview = {
  weekOf: "2026-10-05",
  channels: [
    {
      channel: "x",
      out: 12,
      removed: 0,
      measured: 9,
      impressions: 4210,
      engagedRate: 0.029,
      visits: 31,
    },
    { channel: "linkedin", out: 3, removed: 0 },
    { channel: "reddit", out: 2, removed: 0 },
    { channel: "cms", out: 1, removed: 0, visits: 85 },
  ],
  tried: { ...experiment, verdict: "better", rate: 0.036, posts: 12 },
  learned: "Questions draw replies; links in the first post don't.",
  ownerAsk: "Turn on autopilot for articles.",
  pageId: "page-results",
};

describe("the weekly plan and review", () => {
  it("names the channels, the verdicts and their words, and the thresholds", () => {
    expect(PLAN_CHANNELS).toEqual(["x", "linkedin", "reddit", "cms"]);
    expect(PLAN_CHANNEL_NAMES).toEqual({
      x: "X",
      linkedin: "LinkedIn",
      reddit: "Reddit",
      cms: "Articles",
    });
    expect(EXPERIMENT_VERDICTS).toEqual(["better", "worse", "no_change", "too_few"]);
    expect(EXPERIMENT_VERDICTS.map((verdict) => VERDICT_WORDS[verdict])).toEqual([
      "better",
      "worse",
      "no clear change",
      "too few posts",
    ]);
    expect([EXPERIMENT_MIN_POSTS, EXPERIMENT_THRESHOLD, PLAN_TOPICS_MAX]).toEqual([4, 0.15, 5]);
  });

  it("parses a stored plan, with or without an experiment, and trims its text", () => {
    expect(WeeklyPlanSchema.parse(plan)).toEqual(plan);
    const { experiment: _experiment, ...none } = plan;
    expect(WeeklyPlanSchema.parse(none)).toEqual(none);
    expect(WeeklyPlanSchema.parse({ ...none, cadence: {} }).cadence).toEqual({});
    expect(WeeklyPlanSchema.parse({ ...none, topics: ["  pricing clarity "] }).topics).toEqual([
      "pricing clarity",
    ]);
    const { baseline: _baseline, ...unmeasured } = experiment;
    expect(ExperimentSchema.parse(unmeasured)).toEqual(unmeasured);
  });

  it("carries storage bounds only: a number past today's ceilings still parses", () => {
    // Core holds the weekly ceilings (X 7 × the daily limit, LinkedIn 7, Reddit 14); the row only stores.
    const busy = { ...plan, cadence: { x: 70, linkedin: 20, reddit: 30, cms: 21 } };
    expect(WeeklyPlanSchema.parse(busy)).toEqual(busy);
    // A rate is stored as measured, even past 1.
    const odd = { ...review, channels: [{ channel: "x", out: 1, removed: 0, engagedRate: 1.2 }] };
    expect(WeeklyReviewSchema.parse(odd)).toEqual(odd);
    // A channel a newer review plans for is dropped, never a failure.
    expect(WeeklyPlanSchema.parse({ ...plan, cadence: { x: 14, later: 3 } }).cadence).toEqual({
      x: 14,
    });
  });

  it("refuses a malformed plan, which core then treats as absent", () => {
    for (const bad of [
      { weekOf: "12 Oct" },
      { weekOf: undefined },
      { cadence: { x: -1 } },
      { cadence: { x: 1.5 } },
      { cadence: { x: 1001 } },
      { cadence: undefined },
      { topics: [] },
      { topics: ["a", "b", "c", "d", "e", "f"] },
      { topics: ["  "] },
      { topics: ["t".repeat(81)] },
      { experiment: { ...experiment, channel: "linkedin" } },
      { experiment: { ...experiment, change: "" } },
      { experiment: { ...experiment, change: "c".repeat(161) } },
      { experiment: { ...experiment, startsOn: "Monday" } },
      { experiment: { ...experiment, endsOn: undefined } },
      { experiment: { ...experiment, baseline: -0.1 } },
    ]) {
      expect(
        WeeklyPlanSchema.safeParse({ ...plan, ...bad }).success,
        JSON.stringify(bad).slice(0, 80),
      ).toBe(false);
    }
  });

  it("parses a stored review: numbers that were never measured are absent, never zero", () => {
    expect(WeeklyReviewSchema.parse(review)).toEqual(review);
    const linkedin = ReviewChannelSchema.parse({ channel: "linkedin", out: 3, removed: 0 });
    for (const field of ["measured", "impressions", "engagedRate", "visits"]) {
      expect(linkedin).not.toHaveProperty(field);
    }
    const { tried: _tried, ownerAsk: _ask, pageId: _page, ...first } = review;
    expect(WeeklyReviewSchema.parse({ ...first, channels: [] })).toEqual({
      ...first,
      channels: [],
    });
    for (const verdict of EXPERIMENT_VERDICTS) {
      const tried = { ...experiment, verdict, posts: 3 };
      expect(WeeklyReviewSchema.parse({ ...review, tried }).tried).toEqual(tried);
    }
  });

  it("refuses a malformed review, which core then treats as absent", () => {
    const [x] = review.channels;
    for (const bad of [
      { weekOf: "last week" },
      { channels: [...review.channels, x] },
      { channels: [{ ...x, channel: "hacker_news" }] },
      { channels: [{ ...x, out: -1 }] },
      { channels: [{ ...x, removed: undefined }] },
      { channels: [{ ...x, impressions: 1.5 }] },
      { channels: [{ ...x, engagedRate: -0.1 }] },
      { tried: { ...review.tried, verdict: "unclear" } },
      { tried: { ...review.tried, posts: undefined } },
      { tried: { ...review.tried, rate: -1 } },
      { learned: "" },
      { learned: "l".repeat(201) },
      { learned: undefined },
      { ownerAsk: "o".repeat(161) },
      { ownerAsk: "  " },
      { pageId: "" },
    ]) {
      expect(
        WeeklyReviewSchema.safeParse({ ...review, ...bad }).success,
        JSON.stringify(bad).slice(0, 80),
      ).toBe(false);
    }
  });
});
