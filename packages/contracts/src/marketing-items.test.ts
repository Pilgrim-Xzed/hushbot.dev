import { describe, expect, it } from "vitest";
import type * as z from "zod";
import { MARKETING_FIX_KINDS as CARD_FIX_KINDS } from "./marketing.js";
import type { MarketingItem } from "./marketing-items.js";
import {
  ApproveMarketingItemInput,
  DELIVERY_FAILURES,
  DESTINATION_ID_MAX_LENGTH,
  DismissMarketingItemInput,
  deliveryFailureLabel,
  EditMarketingItemInput,
  isOwnSiteChannel,
  isSocialChannel,
  ListMarketingItemsInput,
  MARKETING_FEED_SHIPPED_MAX,
  MARKETING_FIX_KINDS,
  MARKETING_FIX_VALUE_MAX_LENGTH,
  MARKETING_FIX_WHY_MAX_LENGTH,
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_CHANNELS,
  MARKETING_ITEM_KINDS,
  MARKETING_ITEM_PATHS,
  MARKETING_ITEM_REMOTE_ID_MAX_LENGTH,
  MARKETING_ITEM_STATUSES,
  MARKETING_ITEMS_LIST_MAX,
  MARKETING_RUNS_CAP,
  MarketingFeedBrandSchema,
  MarketingFeedSchema,
  MarketingItemFixSchema,
  MarketingItemSchema,
  MarkMarketingItemPostedInput,
  marketingItemUrl,
  PostNowMarketingItemInput,
  parseMarketingItemUrl,
  REDDIT_COMMUNITY,
  RetryMarketingItemInput,
  SOCIAL_CHANNELS,
  StopMarketingItemInput,
  TAKE_DOWN_FAILURES,
  TakeDownMarketingItemInput,
  takeDownErrors,
} from "./marketing-items.js";
import { ITEM_NEEDS } from "./marketing-needs.js";
import type { WeeklyPlan, WeeklyReview } from "./marketing-plan.js";
import { appContract } from "./rpc.js";

function inputOf(procedure: unknown) {
  return (procedure as { "~orpc": { inputSchema: z.ZodType } })["~orpc"].inputSchema;
}
function outputOf(procedure: unknown) {
  return (procedure as { "~orpc": { outputSchema: z.ZodType } })["~orpc"].outputSchema;
}
function errorsOf(procedure: unknown) {
  return (procedure as { "~orpc": { errorMap: Record<string, unknown> } })["~orpc"].errorMap;
}

const HASH = "a".repeat(64);
const item: MarketingItem = {
  id: "item-1",
  botId: "bot-1",
  kind: "post",
  channel: "x",
  status: "waiting",
  path: "handoff",
  title: "Launch note",
  body: "Plan the week together.",
  bodyHash: HASH,
  blockId: "card-1",
  checks: [],
  metrics: [],
  version: 1,
  createdAt: "2026-10-11T07:00:00.000Z",
  updatedAt: "2026-10-11T07:00:00.000Z",
};

describe("marketing item ledger", () => {
  it("lists the vocabulary the spec names, in order", () => {
    expect(MARKETING_ITEM_KINDS).toEqual([
      "post",
      "article",
      "comment",
      "fix",
      "pr",
      "video",
      "outreach",
      "reply",
    ]);
    expect(MARKETING_ITEM_CHANNELS).toEqual([
      "x",
      "linkedin",
      "reddit",
      "hacker_news",
      "site",
      "cms",
      "repo",
      "video",
      "mail",
    ]);
    expect(MARKETING_ITEM_STATUSES).toEqual([
      "proposed",
      "waiting",
      "authorized",
      "scheduled",
      "delivering",
      "published",
      "draft",
      "failed",
      "stale",
      "expired",
      "skipped",
      "removed",
    ]);
    expect(MARKETING_ITEM_PATHS).toEqual(["api", "browser", "handoff"]);
    expect([MARKETING_ITEMS_LIST_MAX, MARKETING_FEED_SHIPPED_MAX, MARKETING_RUNS_CAP]).toEqual([
      100, 50, 40,
    ]);
  });

  it("parses a wire item and strips anything beyond the schema", () => {
    expect(MarketingItemSchema.parse({ ...item, userId: "owner", note: "x" })).toEqual(item);
    const full = {
      ...item,
      channel: "site" as const,
      status: "published" as const,
      pageId: "page-1",
      revision: 3,
      rule: "No self-promotion on weekdays",
      scheduledFor: "2026-10-12T09:00:00.000Z",
      remoteId: "abc",
      url: "https://example.test/blog/launch",
      publishedAt: "2026-10-12T09:05:00.000Z",
      verifiedAt: "2026-10-13T09:05:00.000Z",
      checks: [{ at: "2026-10-13T09:05:00.000Z", state: "live" as const }],
      metrics: [{ at: "2026-10-13T09:05:00.000Z", source: "hn", values: { points: 12 } }],
      estimateCents: 0,
      chargedCents: 0,
    };
    expect(MarketingItemSchema.parse(full)).toEqual(full);
  });

  it("bounds body, hash, checks, metrics and version", () => {
    expect(
      MarketingItemSchema.safeParse({ ...item, body: "x".repeat(MARKETING_ITEM_BODY_MAX_LENGTH) })
        .success,
    ).toBe(true);
    for (const bad of [
      { body: "x".repeat(MARKETING_ITEM_BODY_MAX_LENGTH + 1) },
      { body: " " },
      { bodyHash: "A".repeat(64) },
      { bodyHash: "a".repeat(63) },
      { version: 0 },
      { version: 1.5 },
      { kind: "tweet" },
      { channel: "threads" },
      { status: "live" },
      { path: "email" },
      { checks: Array.from({ length: 11 }, () => ({ at: item.createdAt, state: "live" })) },
      {
        metrics: Array.from({ length: 11 }, () => ({
          at: item.createdAt,
          source: "hn",
          values: {},
        })),
      },
      { metrics: [{ at: item.createdAt, source: "hn", values: { points: "12" } }] },
      { estimateCents: -1 },
    ]) {
      expect(MarketingItemSchema.safeParse({ ...item, ...bad }).success).toBe(false);
    }
  });

  it("lets only the owner's own site carry a URL", () => {
    expect(isOwnSiteChannel("site")).toBe(true);
    expect(isOwnSiteChannel("cms")).toBe(true);
    expect(isOwnSiteChannel("x")).toBe(false);
    const url = "https://example.test/pricing";
    for (const channel of ["site", "cms"] as const) {
      expect(MarketingItemSchema.safeParse({ ...item, channel, url }).success).toBe(true);
    }
    for (const channel of [
      "x",
      "linkedin",
      "reddit",
      "hacker_news",
      "repo",
      "video",
      "mail",
    ] as const) {
      const result = MarketingItemSchema.safeParse({ ...item, channel, url });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path)).toEqual([["url"]]);
    }
    expect(
      MarketingItemSchema.safeParse({ ...item, channel: "site", url: "not a url" }).success,
    ).toBe(false);
  });
});

describe("marketing item URLs", () => {
  it("derives a public URL from the channel and remote id", () => {
    expect(marketingItemUrl({ channel: "x", remoteId: "1234567890" })).toBe(
      "https://x.com/i/status/1234567890",
    );
    expect(marketingItemUrl({ channel: "linkedin", remoteId: "urn:li:activity:7245" })).toBe(
      "https://www.linkedin.com/feed/update/urn:li:activity:7245",
    );
    expect(marketingItemUrl({ channel: "reddit", remoteId: "abc123" })).toBe(
      "https://www.reddit.com/comments/abc123",
    );
    expect(marketingItemUrl({ channel: "reddit", remoteId: "abc123/def456" })).toBe(
      "https://www.reddit.com/comments/abc123/_/def456",
    );
    expect(marketingItemUrl({ channel: "hacker_news", remoteId: "41000000" })).toBe(
      "https://news.ycombinator.com/item?id=41000000",
    );
    expect(marketingItemUrl({ channel: "repo", remoteId: "octo/site#123" })).toBe(
      "https://github.com/octo/site/pull/123",
    );
    const url = "https://example.test/blog/launch";
    expect(marketingItemUrl({ channel: "site", url })).toBe(url);
    expect(marketingItemUrl({ channel: "cms", url, remoteId: "post-9" })).toBe(url);
    expect(marketingItemUrl({ channel: "cms" })).toBeNull();
    expect(marketingItemUrl({ channel: "video", remoteId: "abc" })).toBeNull();
    expect(marketingItemUrl({ channel: "mail", remoteId: "abc" })).toBeNull();
    expect(marketingItemUrl(item)).toBeNull();
  });

  it("never builds a URL from a remote id of the wrong shape", () => {
    for (const [channel, remoteId] of [
      ["x", "12/../evil"],
      ["x", "abc"],
      ["linkedin", "7245"],
      ["linkedin", "urn:li:activity:7245?x=1"],
      ["reddit", "abc123/def456/ghi"],
      ["reddit", "abc_123"],
      ["reddit", "../etc"],
      ["hacker_news", "41000000&x=1"],
      ["repo", "octo/site/123"],
      ["repo", "octo/site#abc"],
      ["repo", "octo/site#123/../x"],
    ] as const) {
      expect(marketingItemUrl({ channel, remoteId })).toBeNull();
    }
  });

  it("parses a pasted link back to the remote id and drops any handle", () => {
    expect(parseMarketingItemUrl("x", "https://x.com/someone/status/1234567890?s=20")).toBe(
      "1234567890",
    );
    expect(parseMarketingItemUrl("x", "https://twitter.com/i/status/1234567890")).toBe(
      "1234567890",
    );
    expect(parseMarketingItemUrl("x", " https://x.com/i/status/1234567890 ")).toBe("1234567890");
    expect(
      parseMarketingItemUrl(
        "linkedin",
        "https://www.linkedin.com/feed/update/urn:li:activity:7245/",
      ),
    ).toBe("urn:li:activity:7245");
    expect(
      parseMarketingItemUrl(
        "linkedin",
        "https://www.linkedin.com/posts/someone_topic-activity-7245-abcd",
      ),
    ).toBe("urn:li:activity:7245");
    expect(
      parseMarketingItemUrl("reddit", "https://www.reddit.com/r/startups/comments/abc123/title/"),
    ).toBe("abc123");
    expect(
      parseMarketingItemUrl(
        "reddit",
        "https://old.reddit.com/r/startups/comments/abc123/title/def456/",
      ),
    ).toBe("abc123/def456");
    expect(
      parseMarketingItemUrl(
        "reddit",
        "https://www.reddit.com/r/startups/comments/abc123/title/comment/def456/",
      ),
    ).toBe("abc123/def456");
    expect(parseMarketingItemUrl("reddit", "https://www.reddit.com/comments/abc123/_/def456")).toBe(
      "abc123/def456",
    );
    expect(parseMarketingItemUrl("reddit", "https://redd.it/abc123")).toBe("abc123");
    expect(
      parseMarketingItemUrl("hacker_news", "https://news.ycombinator.com/item?id=41000000"),
    ).toBe("41000000");
    expect(parseMarketingItemUrl("repo", "https://github.com/octo/site/pull/123")).toBe(
      "octo/site#123",
    );
    const own = "https://example.test/blog/launch";
    expect(parseMarketingItemUrl("site", own)).toBe(own);
    expect(parseMarketingItemUrl("cms", `  ${own}  `)).toBe(own);
  });

  it("round-trips every derivable URL", () => {
    for (const [channel, remoteId] of [
      ["x", "1234567890"],
      ["linkedin", "urn:li:share:99"],
      ["reddit", "abc123"],
      ["reddit", "abc123/def456"],
      ["hacker_news", "41000000"],
      ["repo", "octo/site#123"],
    ] as const) {
      const url = marketingItemUrl({ channel, remoteId })!;
      expect(parseMarketingItemUrl(channel, url)).toBe(remoteId);
    }
  });

  it("refuses links that are not the channel's, not https, or carry credentials", () => {
    for (const [channel, url] of [
      ["x", "https://example.test/i/status/1"],
      ["x", "http://x.com/i/status/1"],
      ["x", "https://user:pass@x.com/i/status/1"],
      ["x", "https://x.com/someone"],
      ["x", "not a url"],
      ["linkedin", "https://x.com/i/status/1"],
      ["linkedin", "https://www.linkedin.com/in/someone/"],
      ["reddit", "https://www.reddit.com/r/startups/"],
      ["reddit", "https://notreddit.com/comments/abc123"],
      ["reddit", "https://www.reddit.com/r/s/comments/abc123/t/not_an_id!/"],
      ["hacker_news", "https://news.ycombinator.com/user?id=someone"],
      ["hacker_news", "https://news.ycombinator.com/item?id=abc"],
      ["repo", "https://github.com/octo/site/issues/123"],
      ["repo", "https://gitlab.com/octo/site/pull/123"],
      ["site", "http://example.test/"],
      ["site", "https://user:pass@example.test/"],
      ["site", `https://example.test/${"x".repeat(500)}`],
      ["video", "https://www.youtube.com/watch?v=abc"],
      ["mail", "https://example.test/"],
    ] as const) {
      expect(parseMarketingItemUrl(channel, url)).toBeNull();
    }
  });
});

describe("item and feed procedures", () => {
  it("lists a bot's items, optionally by status", () => {
    expect(inputOf(appContract.items.list)).toBe(ListMarketingItemsInput);
    expect(ListMarketingItemsInput.parse({ botId: "b1" })).toEqual({ botId: "b1" });
    expect(
      ListMarketingItemsInput.parse({ botId: "b1", status: ["waiting", "published"] }),
    ).toEqual({
      botId: "b1",
      status: ["waiting", "published"],
    });
    for (const status of [[], ["live"], ["waiting", "waiting"]]) {
      expect(ListMarketingItemsInput.safeParse({ botId: "b1", status }).success).toBe(false);
    }
    const output = outputOf(appContract.items.list);
    expect(output.parse({ items: [item] })).toEqual({ items: [item] });
    expect(
      output.safeParse({ items: Array.from({ length: MARKETING_ITEMS_LIST_MAX + 1 }, () => item) })
        .success,
    ).toBe(false);
  });

  it("marks an item posted from a URL and dismisses one, both by version", () => {
    expect(inputOf(appContract.items.markPosted)).toBe(MarkMarketingItemPostedInput);
    const posted = { botId: "b1", id: "item-1", url: "https://x.com/i/status/1", version: 2 };
    expect(MarkMarketingItemPostedInput.parse({ ...posted, url: ` ${posted.url} ` })).toEqual(
      posted,
    );
    for (const bad of [
      { url: "" },
      { url: "x".repeat(501) },
      { version: 0 },
      { version: undefined },
      { id: "" },
      { botId: undefined },
    ]) {
      expect(MarkMarketingItemPostedInput.safeParse({ ...posted, ...bad }).success).toBe(false);
    }
    expect(inputOf(appContract.items.dismiss)).toBe(DismissMarketingItemInput);
    const dismiss = { botId: "b1", id: "item-1", version: 2 };
    expect(DismissMarketingItemInput.parse({ ...dismiss, url: "ignored" })).toEqual(dismiss);
    expect(DismissMarketingItemInput.safeParse({ botId: "b1", id: "item-1" }).success).toBe(false);
    for (const procedure of [appContract.items.markPosted, appContract.items.dismiss]) {
      expect(outputOf(procedure).parse({ item })).toEqual({ item });
    }
  });

  it("returns the feed: waiting, shipped, today's runs against the cap, and the edit-free rate", () => {
    expect(inputOf(appContract.feed.get).parse({ botId: "b1" })).toEqual({ botId: "b1" });
    expect(outputOf(appContract.feed.get)).toBe(MarketingFeedSchema);
    const feed = {
      waiting: [item],
      shipped: [{ ...item, status: "published" }],
      runsToday: 3,
      runsCap: MARKETING_RUNS_CAP,
      editFreeRate: null,
    };
    expect(MarketingFeedSchema.parse(feed)).toEqual(feed);
    expect(MarketingFeedSchema.parse({ ...feed, editFreeRate: 0.5 }).editFreeRate).toBe(0.5);
    for (const bad of [
      { editFreeRate: 1.5 },
      { editFreeRate: undefined },
      { runsToday: -1 },
      { runsCap: 0 },
      { shipped: Array.from({ length: MARKETING_FEED_SHIPPED_MAX + 1 }, () => item) },
    ]) {
      expect(MarketingFeedSchema.safeParse({ ...feed, ...bad }).success).toBe(false);
    }
  });
});

describe("delivery through a connected destination", () => {
  it("names fixed failure codes with fixed owner-facing text", () => {
    expect(DELIVERY_FAILURES).toEqual(["auth", "rate_limit", "provider", "network"]);
    const labels = DELIVERY_FAILURES.map(deliveryFailureLabel);
    expect(new Set(labels).size).toBe(DELIVERY_FAILURES.length);
    expect(labels.every((label) => label.length > 0 && label.length < 40)).toBe(true);
    expect(deliveryFailureLabel("auth")).toBe("Reconnect needed");
  });

  it("carries the destination an api item goes to and why its last delivery failed", () => {
    const api = {
      ...item,
      path: "api" as const,
      status: "failed" as const,
      destinationId: "conn-1:blog",
      failure: "rate_limit" as const,
    };
    expect(MarketingItemSchema.parse(api)).toEqual(api);
    const { failure: _cleared, ...published } = { ...api, status: "published" as const };
    expect(MarketingItemSchema.parse(published)).toEqual(published);
    expect(MarketingItemSchema.parse(published)).not.toHaveProperty("failure");
    for (const bad of [
      { destinationId: "" },
      { destinationId: "x".repeat(DESTINATION_ID_MAX_LENGTH + 1) },
      { failure: "Invalid token: abc" },
      { failure: "" },
    ]) {
      expect(MarketingItemSchema.safeParse({ ...api, ...bad }).success).toBe(false);
    }
  });

  it("retries a failed item by version", () => {
    expect(inputOf(appContract.items.retry)).toBe(RetryMarketingItemInput);
    const retry = { botId: "b1", id: "item-1", version: 3 };
    expect(RetryMarketingItemInput.parse({ ...retry, url: "ignored" })).toEqual(retry);
    for (const bad of [{ version: 0 }, { version: undefined }, { id: "" }]) {
      expect(RetryMarketingItemInput.safeParse({ ...retry, ...bad }).success).toBe(false);
    }
    expect(outputOf(appContract.items.retry).parse({ item })).toEqual({ item });
  });
});

describe("owner approval in the Feed", () => {
  const { blockId: _card, ...unbound } = item;
  const reddit: MarketingItem = {
    ...unbound,
    channel: "reddit",
    kind: "comment",
    rule: "Self-promotion only in the weekly thread",
    community: "r/SaaS",
    inReplyTo: "abc123",
  };

  it("parses the new optional fields, and an item without them as before", () => {
    const approved = {
      ...unbound,
      path: "api" as const,
      status: "authorized" as const,
      destinationId: "conn-1:main",
      approvedAt: "2026-10-12T09:12:00.000Z",
      proposedHash: "b".repeat(64),
    };
    expect(MarketingItemSchema.parse(approved)).toEqual(approved);
    const granted = { ...approved, approvedAt: undefined, grantId: "grant-1" };
    expect(MarketingItemSchema.parse(granted).grantId).toBe("grant-1");
    expect(MarketingItemSchema.parse(reddit)).toEqual(reddit);
    expect(MarketingItemSchema.parse({ ...reddit, inReplyTo: "abc123/def456" }).inReplyTo).toBe(
      "abc123/def456",
    );
    // Absent means not set: an item from before these fields still parses unchanged.
    const parsed = MarketingItemSchema.parse(item);
    for (const field of ["grantId", "approvedAt", "proposedHash", "community", "inReplyTo"]) {
      expect(parsed).not.toHaveProperty(field);
    }
  });

  it("bounds the hash, the approval time and the grant id", () => {
    for (const bad of [
      { proposedHash: "B".repeat(64) },
      { proposedHash: "b".repeat(63) },
      { approvedAt: "yesterday" },
      { grantId: "" },
    ]) {
      expect(MarketingItemSchema.safeParse({ ...item, ...bad }).success).toBe(false);
    }
  });

  it("names a community and answers a thread only on reddit, by a valid id", () => {
    expect(SOCIAL_CHANNELS).toEqual(["x", "linkedin", "reddit", "hacker_news"]);
    for (const channel of SOCIAL_CHANNELS) expect(isSocialChannel(channel)).toBe(true);
    for (const channel of ["site", "cms", "repo", "video", "mail", ""]) {
      expect(isSocialChannel(channel)).toBe(false);
    }
    for (const community of ["r/SaaS", "r/ab", `r/${"a".repeat(21)}`, "r/side_project"]) {
      expect(REDDIT_COMMUNITY.test(community)).toBe(true);
      expect(MarketingItemSchema.safeParse({ ...reddit, community }).success).toBe(true);
    }
    for (const community of ["SaaS", "r/a", `r/${"a".repeat(22)}`, "r/saas/", "/r/SaaS", "r/s-a"]) {
      expect(REDDIT_COMMUNITY.test(community)).toBe(false);
      expect(MarketingItemSchema.safeParse({ ...reddit, community }).success).toBe(false);
    }
    for (const channel of ["x", "linkedin", "hacker_news", "cms"] as const) {
      const community = MarketingItemSchema.safeParse({ ...item, channel, community: "r/SaaS" });
      expect(community.error?.issues.map((issue) => issue.path)).toEqual([["community"]]);
      const answer = MarketingItemSchema.safeParse({ ...item, channel, inReplyTo: "1234567890" });
      expect(answer.error?.issues.map((issue) => issue.path)).toEqual([["inReplyTo"]]);
    }
    for (const inReplyTo of [
      "abc_123",
      "abc123/def456/ghi",
      "../etc",
      "https://www.reddit.com/comments/abc123",
      "x".repeat(MARKETING_ITEM_REMOTE_ID_MAX_LENGTH + 1),
      " ",
    ]) {
      const result = MarketingItemSchema.safeParse({ ...reddit, inReplyTo });
      expect(result.success).toBe(false);
      expect(new Set(result.error?.issues.map((issue) => issue.path.join(".")))).toEqual(
        new Set(["inReplyTo"]),
      );
    }
  });

  it("approves and edits by version, the edit bounded like a body", () => {
    expect(inputOf(appContract.items.approve)).toBe(ApproveMarketingItemInput);
    expect(inputOf(appContract.items.edit)).toBe(EditMarketingItemInput);
    const approve = { botId: "b1", id: "item-1", version: 2 };
    expect(ApproveMarketingItemInput.parse({ ...approve, body: "ignored" })).toEqual(approve);
    for (const bad of [{ version: 0 }, { version: undefined }, { id: "" }, { botId: undefined }]) {
      expect(ApproveMarketingItemInput.safeParse({ ...approve, ...bad }).success).toBe(false);
    }
    const edit = { ...approve, body: "Plan the week together." };
    expect(EditMarketingItemInput.parse({ ...edit, body: `  ${edit.body}  ` })).toEqual(edit);
    expect(
      EditMarketingItemInput.safeParse({
        ...edit,
        body: "x".repeat(MARKETING_ITEM_BODY_MAX_LENGTH),
      }).success,
    ).toBe(true);
    for (const bad of [
      { body: "" },
      { body: "   " },
      { body: "x".repeat(MARKETING_ITEM_BODY_MAX_LENGTH + 1) },
      { body: undefined },
      { version: 1.5 },
    ]) {
      expect(EditMarketingItemInput.safeParse({ ...edit, ...bad }).success).toBe(false);
    }
    for (const procedure of [appContract.items.approve, appContract.items.edit]) {
      expect(outputOf(procedure).parse({ item })).toEqual({ item });
    }
  });

  it("keeps the old Feed shape valid and adds needs-you, going-out and the brand", () => {
    const old = {
      waiting: [item],
      shipped: [],
      runsToday: 1,
      runsCap: MARKETING_RUNS_CAP,
      editFreeRate: 0.8,
    };
    expect(MarketingFeedSchema.parse(old)).toEqual(old);
    const going = { ...item, path: "api" as const, status: "authorized" as const };
    const feed = {
      ...old,
      needsYou: [item, reddit],
      goingOut: [going],
      brand: { product: "Example Co", siteUrl: "https://example.com/" },
    };
    expect(MarketingFeedSchema.parse(feed)).toEqual(feed);
    expect(MarketingFeedSchema.parse({ ...old, brand: {} }).brand).toEqual({});
    for (const bad of [
      { needsYou: Array.from({ length: MARKETING_ITEMS_LIST_MAX + 1 }, () => item) },
      { goingOut: Array.from({ length: MARKETING_ITEMS_LIST_MAX + 1 }, () => item) },
      { needsYou: null },
      { brand: { siteUrl: "http://example.com/" } },
      { brand: { product: "x".repeat(121) } },
      { brand: { product: " " } },
    ]) {
      expect(MarketingFeedSchema.safeParse({ ...feed, ...bad }).success).toBe(false);
    }
    expect(MarketingFeedBrandSchema.parse({ product: " Example Co " })).toEqual({
      product: "Example Co",
    });
  });
});

describe("autopilot on the ledger", () => {
  const scheduled: MarketingItem = {
    ...item,
    blockId: undefined,
    status: "scheduled",
    path: "api",
    destinationId: "conn-x:x",
    grantId: "grant-x",
    proposedHash: HASH,
    scheduledFor: "2026-10-12T18:30:00.000Z",
  };
  const shipped: MarketingItem = {
    ...scheduled,
    status: "removed",
    remoteId: "1850000000000000001",
    remoteParts: ["1850000000000000002", "1850000000000000003"],
    publishedAt: "2026-10-12T18:30:05.000Z",
    takenDownAt: "2026-10-12T19:00:00.000Z",
    chargedMillicents: 4_500,
  };

  it("parses the new fields, and an item without them as before", () => {
    expect(MarketingItemSchema.parse(scheduled)).toEqual(scheduled);
    expect(MarketingItemSchema.parse(shipped)).toEqual(shipped);
    for (const needs of ITEM_NEEDS) {
      const held = {
        ...scheduled,
        status: "proposed" as const,
        needs,
        stoppedAt: shipped.takenDownAt,
      };
      expect(MarketingItemSchema.parse(held)).toEqual(held);
    }
    const parsed = MarketingItemSchema.parse(item);
    for (const field of ["needs", "stoppedAt", "takenDownAt", "chargedMillicents", "remoteParts"]) {
      expect(parsed).not.toHaveProperty(field);
    }
  });

  it("carries storage bounds only: a newer hold code, needs off proposed and parts off x still parse", () => {
    expect(MarketingItemSchema.safeParse({ ...scheduled, needs: "later_code" }).success).toBe(true);
    expect(MarketingItemSchema.safeParse({ ...scheduled, needs: "paused" }).success).toBe(true);
    expect(
      MarketingItemSchema.safeParse({ ...shipped, channel: "linkedin", remoteParts: ["1"] })
        .success,
    ).toBe(true);
    expect(MarketingItemSchema.safeParse({ ...shipped, remoteParts: [] }).success).toBe(true);
    for (const bad of [
      { needs: "First post" },
      { needs: "x".repeat(33) },
      { needs: "" },
      { stoppedAt: "today" },
      { takenDownAt: "today" },
      { chargedMillicents: -1 },
      { chargedMillicents: 1.5 },
      { remoteParts: ["1", "2", "3", "4", "5", "6"] },
      { remoteParts: [""] },
      { remoteParts: ["x".repeat(MARKETING_ITEM_REMOTE_ID_MAX_LENGTH + 1)] },
      { remoteParts: "1,2" },
    ]) {
      expect(
        MarketingItemSchema.safeParse({ ...shipped, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });

  it("keeps old Feed rows valid beside scheduled and held ones", () => {
    const feed = {
      waiting: [item],
      shipped: [shipped],
      runsToday: 2,
      runsCap: MARKETING_RUNS_CAP,
      editFreeRate: null,
      needsYou: [item, { ...scheduled, status: "proposed" as const, needs: "first_post" }],
      goingOut: [scheduled],
    };
    expect(MarketingFeedSchema.parse(feed)).toEqual(feed);
  });

  it("stops, posts now and takes down by version, each returning the item", () => {
    const target = { botId: "b1", id: "item-1", version: 3 };
    for (const [procedure, input] of [
      [appContract.items.stop, StopMarketingItemInput],
      [appContract.items.postNow, PostNowMarketingItemInput],
      [appContract.items.takeDown, TakeDownMarketingItemInput],
    ] as const) {
      expect(inputOf(procedure)).toBe(input);
      expect(input.parse({ ...target, body: "ignored" })).toEqual(target);
      for (const bad of [
        { version: 0 },
        { version: undefined },
        { id: "" },
        { botId: undefined },
      ]) {
        expect(input.safeParse({ ...target, ...bad }).success).toBe(false);
      }
      expect(outputOf(procedure).parse({ item: scheduled })).toEqual({ item: scheduled });
    }
    expect(Object.keys(errorsOf(appContract.items.stop))).toEqual([]);
    expect(Object.keys(errorsOf(appContract.items.postNow))).toEqual([]);
    expect(errorsOf(appContract.items.takeDown)).toEqual(takeDownErrors);
  });

  it("says why a take down failed by code only", () => {
    expect(TAKE_DOWN_FAILURES).toEqual(["auth", "provider"]);
    const failed = takeDownErrors.TAKE_DOWN_FAILED;
    expect([failed.status, failed.message]).toEqual([502, "Couldn’t take it down."]);
    expect(failed.data.parse({ reason: "auth", body: "secret" })).toEqual({ reason: "auth" });
    expect(failed.data.safeParse({ reason: "rate_limit" }).success).toBe(false);
  });
});

describe("site fixes on the ledger", () => {
  const fixItem: MarketingItem = {
    ...item,
    kind: "fix",
    channel: "site",
    status: "waiting",
    path: "handoff",
    title: "Pricing page title",
    body: "Change the title of https://example.com/pricing.",
    url: "https://example.com/pricing",
    fix: {
      kind: "title",
      before: "Pricing",
      after: "Pricing · Example Co",
      why: "Names the product in search results.",
    },
  };

  it("moves the fix kinds here and re-exports the same list for the fixes card", () => {
    expect(MARKETING_FIX_KINDS).toEqual([
      "title",
      "meta",
      "h1",
      "canonical",
      "schema",
      "alt",
      "link",
      "other",
    ]);
    expect(CARD_FIX_KINDS).toBe(MARKETING_FIX_KINDS);
    expect([MARKETING_FIX_VALUE_MAX_LENGTH, MARKETING_FIX_WHY_MAX_LENGTH]).toEqual([1000, 300]);
  });

  it("carries a fix row's change, with or without its reason, and old rows without one", () => {
    expect(MarketingItemSchema.parse(fixItem)).toEqual(fixItem);
    const { why: _why, ...bare } = fixItem.fix!;
    expect(MarketingItemSchema.parse({ ...fixItem, fix: bare }).fix).toEqual(bare);
    expect(MarketingItemSchema.parse(item)).not.toHaveProperty("fix");
    expect(MarketingItemFixSchema.parse({ kind: "meta", before: " Old ", after: " New " })).toEqual(
      { kind: "meta", before: "Old", after: "New" },
    );
    for (const kind of MARKETING_FIX_KINDS) {
      expect(MarketingItemFixSchema.safeParse({ ...bare, kind }).success).toBe(true);
    }
  });

  it("carries storage bounds only: a fix on another kind still parses (the server drops it)", () => {
    expect(MarketingItemSchema.safeParse({ ...item, fix: fixItem.fix }).success).toBe(true);
    for (const bad of [
      { kind: "slug" },
      { before: "" },
      { after: "  " },
      { before: "x".repeat(MARKETING_FIX_VALUE_MAX_LENGTH + 1) },
      { after: "x".repeat(MARKETING_FIX_VALUE_MAX_LENGTH + 1) },
      { why: "x".repeat(MARKETING_FIX_WHY_MAX_LENGTH + 1) },
      { why: "" },
    ]) {
      expect(
        MarketingItemSchema.safeParse({ ...fixItem, fix: { ...fixItem.fix, ...bad } }).success,
        JSON.stringify(bad).slice(0, 60),
      ).toBe(false);
    }
    expect(MarketingItemSchema.safeParse({ ...fixItem, fix: "title" }).success).toBe(false);
  });
});

describe("the weekly review on the Feed", () => {
  const old = {
    waiting: [],
    shipped: [],
    runsToday: 0,
    runsCap: MARKETING_RUNS_CAP,
    editFreeRate: null,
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
      { channel: "cms", out: 1, removed: 0, visits: 85 },
    ],
    tried: {
      channel: "x",
      change: "Open each post with a question",
      startsOn: "2026-10-05",
      endsOn: "2026-10-11",
      baseline: 0.026,
      verdict: "better",
      rate: 0.036,
      posts: 12,
    },
    learned: "Questions draw replies; links in the first post don't.",
    ownerAsk: "Turn on autopilot for articles.",
    pageId: "page-results",
  };
  const plan: WeeklyPlan = {
    weekOf: "2026-10-12",
    cadence: { x: 14, linkedin: 3, cms: 2 },
    topics: ["setup in 5 minutes", "pricing clarity"],
    experiment: {
      channel: "x",
      change: "Post at 8:30 AM instead of noon",
      startsOn: "2026-10-12",
      endsOn: "2026-10-18",
      baseline: 0.029,
    },
  };

  it("adds the last review and this week's plan, both optional, beside the old Feed", () => {
    expect(MarketingFeedSchema.parse(old)).toEqual(old);
    const feed = { ...old, review, plan };
    expect(MarketingFeedSchema.parse(feed)).toEqual(feed);
    expect(MarketingFeedSchema.parse({ ...old, review })).not.toHaveProperty("plan");
    expect(MarketingFeedSchema.parse({ ...old, plan })).not.toHaveProperty("review");
    expect(outputOf(appContract.feed.get).parse(feed)).toEqual(feed);
    // A channel a newer review plans for is dropped, never a failure.
    expect(
      MarketingFeedSchema.parse({ ...feed, plan: { ...plan, cadence: { x: 14, later: 3 } } }).plan
        ?.cadence,
    ).toEqual({ x: 14 });
  });

  it("refuses a malformed review or plan, which the server therefore leaves out", () => {
    for (const bad of [
      { review: { ...review, weekOf: "5 Oct" } },
      { review: { ...review, learned: "" } },
      { review: null },
      { plan: { ...plan, topics: [] } },
      { plan: { ...plan, cadence: { x: -1 } } },
      { plan: { ...plan, experiment: { ...plan.experiment, channel: "linkedin" } } },
    ]) {
      expect(
        MarketingFeedSchema.safeParse({ ...old, review, plan, ...bad }).success,
        JSON.stringify(bad).slice(0, 60),
      ).toBe(false);
    }
  });
});
