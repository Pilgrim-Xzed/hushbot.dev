import type {
  Bot,
  CmoResults,
  Destination,
  MarketingFeed,
  MarketingSpace,
  PageSummary,
  ResultsDay,
  WeeklyPlan,
  WeeklyReview,
} from "@hush/contracts";

/*
 * Fictional figures for the weekly review and Space › Results tests: Example
 * Co on example.com, fixed days only. `NOW` is a Tuesday every test pins,
 * read in UTC; the reviewed week is the one before, the plan this one.
 */

export const NOW = new Date("2026-10-13T12:00:00.000Z");
export const LAST_MONDAY = "2026-10-05";
export const THIS_MONDAY = "2026-10-12";

export const BOT: Bot = {
  id: "test-cmo",
  name: "CMO",
  description: "Runs marketing.",
  character: "hush",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "test-cmo-space",
  createdAt: "2026-01-01T00:00:00.000Z",
};

/** A week A§2.8 describes: X measured, LinkedIn with no numbers, articles with visits. */
export const REVIEW: WeeklyReview = {
  weekOf: LAST_MONDAY,
  channels: [
    { channel: "cms", out: 1, removed: 0, visits: 85 },
    { channel: "x", out: 12, removed: 0, measured: 9, impressions: 4210, engagedRate: 0.029 },
    { channel: "linkedin", out: 3, removed: 0 },
  ],
  tried: {
    channel: "x",
    change: "Open each post with a question",
    startsOn: LAST_MONDAY,
    endsOn: "2026-10-11",
    baseline: 0.026,
    verdict: "better",
    rate: 0.036,
    posts: 12,
  },
  learned: "Questions draw replies; links in the first post don't.",
  ownerAsk: "Allow 3 X posts a day.",
  pageId: "page-results",
};

export const PLAN: WeeklyPlan = {
  weekOf: THIS_MONDAY,
  cadence: { cms: 2, x: 14, linkedin: 3 },
  topics: ["setup in 5 minutes", "pricing clarity"],
  experiment: {
    channel: "x",
    change: "Post at 8:30 AM instead of noon",
    startsOn: THIS_MONDAY,
    endsOn: "2026-10-18",
    baseline: 0.031,
  },
};

/** A ledger read with nothing in it but the review and the plan. */
export function weeklyFeed(overrides: Partial<MarketingFeed> = {}): MarketingFeed {
  return structuredClone({
    waiting: [],
    shipped: [],
    needsYou: [],
    goingOut: [],
    runsToday: 2,
    runsCap: 40,
    editFreeRate: 0.75,
    brand: { product: "Example Co", siteUrl: "https://example.com" },
    review: REVIEW,
    plan: PLAN,
    ...overrides,
  });
}

/** Twelve Monday-start weeks ending with this one, out per week as given. */
export function resultsWeeks(out: readonly number[]): CmoResults["weeks"] {
  return out.map((count, index) => {
    const start = new Date(
      Date.parse(`${THIS_MONDAY}T00:00:00.000Z`) - (11 - index) * 7 * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    const x = Math.ceil(count / 2);
    return {
      start,
      out: count,
      byChannel: count === 0 ? {} : { x, ...(count - x > 0 ? { cms: count - x } : {}) },
    };
  });
}

/** Out per week: 41 in all, 3 this week, 9 the week of Oct 5. */
export const OUT = [0, 1, 2, 3, 2, 4, 3, 5, 4, 5, 9, 3] as const;

/**
 * Readings (each the 7 days to its day) on two days of the week of Sep 28,
 * one of Oct 5 and two of this week; none before. Never to be summed.
 */
export const SERIES: ResultsDay[] = [
  { day: "2026-09-29", clicks: 80, impressions: 3000, sessions: 200 },
  { day: "2026-10-04", clicks: 90, impressions: 3400, sessions: 220 },
  { day: "2026-10-11", clicks: 100, impressions: 4000, sessions: 250 },
  { day: "2026-10-12", clicks: 104, impressions: 4100, sessions: 255 },
  { day: "2026-10-13", clicks: 120, impressions: 4500, sessions: 260 },
];

export function results(overrides: Partial<CmoResults> = {}): CmoResults {
  return structuredClone({
    weeks: resultsWeeks(OUT),
    live: 38,
    removed: 1,
    editFreeRate: 0.75,
    top: [
      {
        itemId: "item-article",
        title: "How we plan a launch week",
        channel: "cms",
        clicks: 12,
        sessions: 40,
      },
      {
        itemId: "item-gone",
        title: "Three launch lessons",
        channel: "x",
        clicks: 18,
        sessions: 20,
      },
    ],
    series: SERIES,
    ...overrides,
  });
}

export const SPACE: MarketingSpace = {
  spaceId: "test-cmo-space",
  drafts: [],
  articles: [],
  archived: [],
  runs: [],
};

export const ROLE_PAGES: PageSummary[] = [
  {
    id: "page-measure",
    spaceId: "test-cmo-space",
    parentId: null,
    title: "Measure",
    position: 3,
    revision: 1,
    updatedBy: "bot",
    updatedAt: "2026-10-12T08:00:00.000Z",
    role: "measure",
  },
  {
    id: "page-results",
    spaceId: "test-cmo-space",
    parentId: "page-measure",
    title: "Results",
    position: 0,
    revision: 3,
    updatedBy: "bot",
    updatedAt: "2026-10-12T08:00:00.000Z",
    role: "results",
  },
  {
    id: "page-experiments",
    spaceId: "test-cmo-space",
    parentId: "page-measure",
    title: "Experiments",
    position: 2,
    revision: 2,
    updatedBy: "bot",
    updatedAt: "2026-10-12T08:00:00.000Z",
    role: "experiments",
  },
];

export const PAGE_BODIES: Record<string, string> = {
  "page-results": "## Aggregate results\n\n### Week of Oct 5\n- X: 12 out · 4,210 views",
  "page-experiments": "## Running\n\nPost at 8:30 AM instead of noon (X)\n\n## Done\n\nNone yet.",
};

export const GOOGLE: Destination = {
  id: "conn-g:sc-domain:example.com",
  connectionId: "conn-g",
  provider: "google",
  kind: "analytics",
  name: "example.com",
};
