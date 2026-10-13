import { describe, expect, it } from "vitest";
import type * as z from "zod";
import type { MarketingItem } from "./marketing-items.js";
import type { CmoResults, MarketingSpace } from "./marketing-space.js";
import {
  ARTICLE_OPENING_MAX_LENGTH,
  CmoResultsInput,
  CmoResultsSchema,
  MARKETING_SPACE_ARCHIVED_MAX,
  MARKETING_SPACE_ARTICLES_MAX,
  MARKETING_SPACE_DRAFTS_MAX,
  MARKETING_SPACE_RUN_DAYS,
  MARKETING_SPACE_RUNS_MAX,
  MarketingSpaceSchema,
  RESULTS_SERIES_DAYS,
  RESULTS_TOP_MAX,
  RESULTS_WEEKS,
} from "./marketing-space.js";
import { appContract } from "./rpc.js";

function inputOf(procedure: unknown) {
  return (procedure as { "~orpc": { inputSchema: z.ZodType } })["~orpc"].inputSchema;
}
function outputOf(procedure: unknown) {
  return (procedure as { "~orpc": { outputSchema: z.ZodType } })["~orpc"].outputSchema;
}

const AT = "2026-10-12T09:00:00.000Z";
const PAGE = "f".repeat(64);
const skipped: MarketingItem = {
  id: "item-1",
  botId: "bot-1",
  kind: "post",
  channel: "x",
  status: "skipped",
  path: "api",
  destinationId: "conn-x:x",
  title: "Launch note",
  body: "Plan the week together.",
  bodyHash: "a".repeat(64),
  proposedHash: "a".repeat(64),
  checks: [],
  metrics: [],
  version: 2,
  createdAt: AT,
  updatedAt: AT,
};
const space: MarketingSpace = {
  spaceId: "space-1",
  drafts: [
    {
      id: `${PAGE}:0123456789abcdef`,
      pageId: PAGE,
      pageTitle: "Campaign",
      channel: "x",
      title: "Launch week, day 1",
      body: "We shipped offline sync today.",
      approved: true,
      updatedAt: AT,
    },
    {
      id: `${PAGE}:1`,
      pageId: PAGE,
      pageTitle: "Campaign",
      channel: "reddit",
      title: "Weekly thread",
      body: "I work on Example Co.",
      community: "r/SaaS",
      approved: false,
      updatedAt: AT,
    },
  ],
  articles: [
    {
      pageId: "page-2",
      title: "How offline sync works",
      kind: "article",
      opening: "Offline sync keeps your notes on every device.",
      revision: 3,
      updatedBy: "bot",
      updatedAt: AT,
    },
    {
      pageId: "page-3",
      title: "A day with Example Co",
      kind: "video",
      opening: "",
      revision: 1,
      updatedBy: "owner",
      updatedAt: AT,
    },
  ],
  archived: [skipped, { ...skipped, id: "item-2", status: "stale", needs: "paused" }],
  runs: [
    { slot: "social", name: "Social", at: "2026-10-12T14:37:00.000Z" },
    { slot: "weekly_review", name: "Weekly review", at: "2026-10-19T07:05:00.000Z" },
  ],
  runsBlocked: "needs_plan",
};

describe("marketing space", () => {
  it("names its caps", () => {
    expect([
      MARKETING_SPACE_DRAFTS_MAX,
      MARKETING_SPACE_ARTICLES_MAX,
      MARKETING_SPACE_ARCHIVED_MAX,
      MARKETING_SPACE_RUNS_MAX,
      MARKETING_SPACE_RUN_DAYS,
      ARTICLE_OPENING_MAX_LENGTH,
    ]).toEqual([100, 100, 50, 120, 14, 1500]);
  });

  it("parses drafts, articles, the archive and the runs ahead", () => {
    expect(MarketingSpaceSchema.parse(space)).toEqual(space);
    const { runsBlocked: _blocked, ...open } = space;
    expect(MarketingSpaceSchema.parse(open)).toEqual(open);
    const empty = { spaceId: "space-1", drafts: [], articles: [], archived: [], runs: [] };
    expect(MarketingSpaceSchema.parse(empty)).toEqual(empty);
  });

  it("bounds every list and field", () => {
    const many = <T>(entry: T, length: number) => Array.from({ length }, () => entry);
    const [draft] = space.drafts;
    const [article] = space.articles;
    const [run] = space.runs;
    for (const bad of [
      { drafts: many(draft, MARKETING_SPACE_DRAFTS_MAX + 1) },
      { articles: many(article, MARKETING_SPACE_ARTICLES_MAX + 1) },
      { archived: many(skipped, MARKETING_SPACE_ARCHIVED_MAX + 1) },
      { runs: many(run, MARKETING_SPACE_RUNS_MAX + 1) },
      { runsBlocked: "busy" },
      { spaceId: "" },
      { drafts: [{ ...draft, id: "d".repeat(101) }] },
      { drafts: [{ ...draft, body: "" }] },
      { drafts: [{ ...draft, community: "SaaS" }] },
      { drafts: [{ ...draft, approved: undefined }] },
      { articles: [{ ...article, kind: "podcast" }] },
      { articles: [{ ...article, opening: "o".repeat(ARTICLE_OPENING_MAX_LENGTH + 1) }] },
      { articles: [{ ...article, revision: 0 }] },
      { articles: [{ ...article, updatedBy: "someone" }] },
      { runs: [{ ...run, slot: "s".repeat(33) }] },
      { runs: [{ ...run, at: "soon" }] },
    ]) {
      expect(
        MarketingSpaceSchema.safeParse({ ...space, ...bad }).success,
        JSON.stringify(bad).slice(0, 80),
      ).toBe(false);
    }
  });

  it("is read through marketingSpace.get by bot", () => {
    expect(inputOf(appContract.marketingSpace.get).parse({ botId: "bot-1", extra: 1 })).toEqual({
      botId: "bot-1",
    });
    expect(outputOf(appContract.marketingSpace.get).parse(space)).toEqual(space);
  });
});

describe("CMO results", () => {
  // Mondays from 27 Jul to 12 Oct 2026, the current week last.
  const weeks = Array.from({ length: RESULTS_WEEKS }, (_, index) => ({
    start: new Date(Date.UTC(2026, 6, 27 + index * 7)).toISOString().slice(0, 10),
    out: index,
    byChannel: index === 0 ? {} : { x: index - 1, cms: 1 },
  }));
  const results: CmoResults = {
    weeks,
    live: 60,
    removed: 2,
    editFreeRate: 0.75,
    top: [
      {
        itemId: "item-1",
        title: "How offline sync works",
        channel: "cms",
        clicks: 12,
        sessions: 40,
      },
      { itemId: "item-2", title: "Launch note", channel: "x", clicks: 3, sessions: 9 },
    ],
    series: [
      { day: "2026-10-11", clicks: 4, impressions: 120, sessions: 9 },
      { day: "2026-10-12", clicks: 0, impressions: 0, sessions: 0 },
    ],
  };

  it("names its caps", () => {
    expect([RESULTS_WEEKS, RESULTS_TOP_MAX, RESULTS_SERIES_DAYS]).toEqual([12, 5, 90]);
    expect(weeks.at(-1)?.start).toBe("2026-10-12");
  });

  it("parses twelve weeks, live and removed, what worked and the optional series", () => {
    expect(CmoResultsSchema.parse(results)).toEqual(results);
    const { series: _series, ...withoutSeries } = results;
    expect(CmoResultsSchema.parse(withoutSeries)).toEqual(withoutSeries);
    const empty = { ...withoutSeries, live: 0, removed: 0, editFreeRate: null, top: [] };
    expect(CmoResultsSchema.parse(empty)).toEqual(empty);
  });

  it("carries a figure nobody read as null, never as 0 (R20)", () => {
    // Search Console alone reads no sessions; Analytics alone, no clicks or impressions.
    const unread = {
      ...results,
      top: [{ ...results.top[0]!, sessions: null }],
      series: [
        { day: "2026-10-11", clicks: 4, impressions: 120, sessions: null },
        { day: "2026-10-12", clicks: null, impressions: null, sessions: 9 },
      ],
    };
    expect(CmoResultsSchema.parse(unread)).toEqual(unread);
    for (const bad of [
      { series: [{ day: "2026-10-12", clicks: 4, impressions: 120 }] },
      { top: [{ ...results.top[0]!, clicks: undefined }] },
    ]) {
      expect(CmoResultsSchema.safeParse({ ...results, ...bad }).success).toBe(false);
    }
  });

  it("bounds every list and count", () => {
    const [week] = weeks;
    const [top] = results.top;
    const [day] = results.series!;
    for (const bad of [
      { weeks: weeks.slice(1) },
      { weeks: [...weeks, week] },
      { weeks: [{ ...week, start: "Oct 5" }, ...weeks.slice(1)] },
      { weeks: [{ ...week, out: -1 }, ...weeks.slice(1)] },
      { weeks: [{ ...week, byChannel: { mastodon: 1 } }, ...weeks.slice(1)] },
      { weeks: [{ ...week, byChannel: { x: 1.5 } }, ...weeks.slice(1)] },
      { live: -1 },
      { removed: 0.5 },
      { editFreeRate: 1.2 },
      { editFreeRate: undefined },
      { top: Array.from({ length: RESULTS_TOP_MAX + 1 }, () => top) },
      { top: [{ ...top, channel: "tiktok" }] },
      { top: [{ ...top, title: "t".repeat(121) }] },
      { top: [{ ...top, sessions: -1 }] },
      { series: Array.from({ length: RESULTS_SERIES_DAYS + 1 }, () => day) },
      { series: [{ ...day, day: "yesterday" }] },
      { series: [{ ...day, impressions: -3 }] },
    ]) {
      expect(
        CmoResultsSchema.safeParse({ ...results, ...bad }).success,
        JSON.stringify(bad).slice(0, 80),
      ).toBe(false);
    }
  });

  it("is read through marketingSpace.results by bot, the reader's zone only a fallback", () => {
    expect(inputOf(appContract.marketingSpace.results)).toBe(CmoResultsInput);
    expect(CmoResultsInput.parse({ botId: "bot-1" })).toEqual({ botId: "bot-1" });
    expect(CmoResultsInput.parse({ botId: "bot-1", timeZone: "America/New_York" })).toEqual({
      botId: "bot-1",
      timeZone: "America/New_York",
    });
    for (const bad of [
      { botId: "bot-1", timeZone: "Mars/Olympus" },
      { botId: "bot-1", timeZone: "" },
      { timeZone: "UTC" },
    ]) {
      expect(CmoResultsInput.safeParse(bad).success).toBe(false);
    }
    expect(outputOf(appContract.marketingSpace.results)).toBe(CmoResultsSchema);
    expect(outputOf(appContract.marketingSpace.results).parse(results)).toEqual(results);
  });
});
