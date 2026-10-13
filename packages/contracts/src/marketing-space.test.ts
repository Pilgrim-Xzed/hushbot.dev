import { describe, expect, it } from "vitest";
import type * as z from "zod";
import type { MarketingItem } from "./marketing-items.js";
import type { MarketingSpace } from "./marketing-space.js";
import {
  ARTICLE_OPENING_MAX_LENGTH,
  MARKETING_SPACE_ARCHIVED_MAX,
  MARKETING_SPACE_ARTICLES_MAX,
  MARKETING_SPACE_DRAFTS_MAX,
  MARKETING_SPACE_RUN_DAYS,
  MARKETING_SPACE_RUNS_MAX,
  MarketingSpaceSchema,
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
