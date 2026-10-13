import type { MarketingBlock, MarketingResponse, WeeklyPlan, WeeklyReview } from "@hush/contracts";
import {
  CMO_PAGE_TITLES,
  destinationId,
  LINKEDIN_POST_MAX_LENGTH,
  MARKETING_ITEM_STATUSES,
  MARKETING_ITEMS_LIST_MAX,
  MarketingFeedBrandSchema,
  MarketingFeedSchema,
  MarketingItemSchema,
  QUIET_FROM_DEFAULT,
  QUIET_TO_DEFAULT,
  StandingGrantSchema,
  validateMarketingAnswer,
} from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { BotNotFoundError } from "./chat.js";
import type { Bot, MarketingAutopilot, MarketingItem, StandingGrant } from "./domain.js";
import { DeliveryError, TakeDownError } from "./errors.js";
import { createBotEvents } from "./events.js";
import { createFakeHub, createRecordingQueue, seedConnection } from "./jobs/test-support.js";
import { createBotLocks } from "./locks.js";
import {
  activeStandingGrants,
  approveMarketingItem,
  authorizedEditFreeRate,
  brandFromMessages,
  canMarketingItemTransition,
  canTakeDownMarketingItem,
  DELIVERY_STUCK_MS,
  deliversAsDraft,
  dismissMarketingItem,
  editMarketingItem,
  enqueueMarketingDelivery,
  expireMarketingItems,
  feedEditFreeRate,
  handoffMarketingItem,
  isGrantMarketingItem,
  isMarketingItemExpired,
  isStandingGrantActive,
  listMarketingItems,
  listStandingGrants,
  MARKETING_CHECK_DELAYS_MS,
  MARKETING_DELIVERY_RESCAN_MS,
  MARKETING_ITEM_EXPIRY_MS,
  MARKETING_POST_EXPIRY_MS,
  MarketingItemNotFoundError,
  MarketingItemTransitionError,
  MarketingItemUrlError,
  marketingBodyHash,
  marketingFeed,
  marketingItemExpiryMs,
  marketingItemId,
  marketingItemsFromResponse,
  markMarketingItemPosted,
  markMarketingItemsStale,
  nextMarketingCheckAt,
  nextMarketingScanAt,
  postNowMarketingItem,
  retryMarketingItem,
  returnMarketingItem,
  revokeStandingGrant,
  StandingGrantNotFoundError,
  standingGrantFromRequest,
  standingGrantId,
  stopMarketingItem,
  takeDownMarketingItem,
  transitionMarketingItem,
  wireMarketingItem,
  wireStandingGrant,
} from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import { MarketingItemConflictError } from "./repos.js";
import { createMemoryVault } from "./secret-vault.js";
import { createBot } from "./services.js";
import { seedEntitlement } from "./test-support.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const now = () => NOW;
const DAY = 86_400_000;

function item(overrides: Partial<MarketingItem> = {}): MarketingItem {
  const body = "Fictional launch copy.";
  return {
    id: "item-1",
    botId: "bot",
    kind: "post",
    channel: "x",
    status: "waiting",
    path: "handoff",
    title: "Launch note",
    body,
    bodyHash: marketingBodyHash(body),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const publishBlock: MarketingBlock = {
  kind: "marketing",
  id: "publish-card",
  version: 2,
  card: {
    type: "publish",
    objective: "Announce the fictional launch",
    items: [
      {
        id: "x-post",
        kind: "post",
        channel: "x",
        title: "Launch note",
        body: "Fictional launch copy for X.",
        path: "handoff",
      },
      {
        id: "reddit-reply",
        kind: "reply",
        channel: "reddit",
        title: "Useful reply",
        body: "A fictional reply.",
        path: "browser",
        rule: "No self-promotion on weekends",
        pageId: "page-1",
        revision: 3,
      },
      {
        id: "li-post",
        kind: "post",
        channel: "linkedin",
        title: "Founder note",
        body: "Fictional founder note.",
        path: "api",
        estimateCents: 0,
      },
    ],
  },
};

const fixesBlock: MarketingBlock = {
  kind: "marketing",
  id: "fixes-card",
  version: 1,
  card: {
    type: "fixes",
    objective: "Tidy titles",
    fixes: [
      {
        id: "f1",
        url: "https://example.com/pricing",
        kind: "title",
        before: "Pricing",
        after: "Pricing – Fictional Planner",
        why: "Names the product",
        path: "cms",
      },
      {
        id: "f2",
        url: "https://example.com/",
        kind: "h1",
        before: "Welcome",
        after: "Plan the week",
        why: "Says what it does",
        path: "manual",
      },
    ],
  },
};

const authorize = validateMarketingAnswer(publishBlock, {
  blockId: "publish-card",
  version: 2,
  action: "authorize",
  selectedIds: ["x-post", "reddit-reply", "li-post"],
  edits: [{ id: "x-post", body: "Fictional launch copy for X, edited." }],
})!;

async function setup() {
  const repos = createMemoryRepos();
  await repos.bots.create({
    id: "bot",
    userId: "owner",
    name: "CMO",
    description: "",
    character: "hush",
    createdAt: NOW,
  });
  await repos.bots.create({
    id: "other",
    userId: "someone-else",
    name: "Other",
    description: "",
    character: "hush",
    createdAt: NOW,
  });
  return { repos, deps: { repos, now } };
}

describe("marketing item state machine", () => {
  it("allows only the ledger's moves", () => {
    const allowed: [MarketingItem["status"], MarketingItem["status"]][] = [
      ["proposed", "waiting"],
      ["proposed", "authorized"],
      ["proposed", "scheduled"],
      ["scheduled", "delivering"],
      ["scheduled", "authorized"],
      ["scheduled", "proposed"],
      ["scheduled", "stale"],
      ["scheduled", "failed"],
      ["proposed", "skipped"],
      ["proposed", "expired"],
      ["proposed", "stale"],
      ["waiting", "published"],
      ["waiting", "skipped"],
      ["waiting", "expired"],
      ["waiting", "stale"],
      ["authorized", "delivering"],
      ["authorized", "published"],
      ["authorized", "failed"],
      ["authorized", "stale"],
      ["authorized", "skipped"],
      ["delivering", "published"],
      ["delivering", "draft"],
      ["delivering", "failed"],
      ["delivering", "stale"],
      ["published", "removed"],
      ["failed", "authorized"],
      ["failed", "skipped"],
    ];
    const table = new Set(allowed.map(([from, to]) => `${from}>${to}`));
    for (const from of MARKETING_ITEM_STATUSES) {
      for (const to of MARKETING_ITEM_STATUSES) {
        expect(canMarketingItemTransition(from, to), `${from} → ${to}`).toBe(
          table.has(`${from}>${to}`),
        );
      }
    }
  });

  it("moves a copy, stamping publishedAt on publish and applying only the patch keys given", () => {
    const original = item();
    const later = new Date(NOW.getTime() + 1000);
    const published = transitionMarketingItem(original, "published", later, {
      remoteId: "1234567890",
    });
    expect(published).toMatchObject({
      status: "published",
      remoteId: "1234567890",
      publishedAt: later,
      updatedAt: later,
      version: 1,
    });
    expect(original.status).toBe("waiting");
    expect(published).not.toHaveProperty("url");
    const explicit = transitionMarketingItem(original, "published", later, {
      publishedAt: NOW,
    });
    expect(explicit.publishedAt).toEqual(NOW);
    expect(() => transitionMarketingItem(original, "removed", later)).toThrow(
      MarketingItemTransitionError,
    );
    expect(() => transitionMarketingItem(item({ status: "skipped" }), "waiting", later)).toThrow(
      MarketingItemTransitionError,
    );
    // A count of deliveries that broke before the provider is per status: any move clears it.
    const counted = item({ status: "authorized", path: "api", deliveryAttempts: 2 });
    expect(transitionMarketingItem(counted, "delivering", later)).not.toHaveProperty(
      "deliveryAttempts",
    );
  });

  it("schedules three checks after publication, never two at once", () => {
    const publishedAt = NOW;
    const published = item({ status: "published", publishedAt });
    expect(nextMarketingCheckAt(published)).toEqual(new Date(NOW.getTime() + DAY));
    const once = {
      ...published,
      checks: [{ at: new Date(NOW.getTime() + DAY), state: "live" as const }],
    };
    expect(nextMarketingCheckAt(once)).toEqual(new Date(NOW.getTime() + 7 * DAY));
    // A first check that ran late pushes the second one at least an hour out.
    const late = {
      ...published,
      checks: [{ at: new Date(NOW.getTime() + 8 * DAY), state: "unknown" as const }],
    };
    expect(nextMarketingCheckAt(late)).toEqual(new Date(NOW.getTime() + 8 * DAY + 3_600_000));
    const done = {
      ...published,
      checks: MARKETING_CHECK_DELAYS_MS.map((delay) => ({
        at: new Date(NOW.getTime() + delay),
        state: "live" as const,
      })),
    };
    expect(nextMarketingCheckAt(done)).toBeNull();
    expect(nextMarketingCheckAt(item({ status: "waiting" }))).toBeNull();
    expect(nextMarketingCheckAt(item({ status: "published" }))).toBeNull();
  });

  it("expires open posts after three days and other open items after a week", () => {
    const article = { kind: "article" as const, channel: "cms" as const };
    const old = new Date(NOW.getTime() - MARKETING_ITEM_EXPIRY_MS);
    expect(isMarketingItemExpired(item({ ...article, createdAt: old }), NOW)).toBe(true);
    expect(
      isMarketingItemExpired(item({ ...article, status: "proposed", createdAt: old }), NOW),
    ).toBe(true);
    expect(
      isMarketingItemExpired(item({ ...article, status: "authorized", createdAt: old }), NOW),
    ).toBe(false);
    expect(
      isMarketingItemExpired(item({ ...article, createdAt: new Date(old.getTime() + 1) }), NOW),
    ).toBe(false);
    // A post, comment or reply on x, linkedin or reddit is news for three days.
    const threeDays = new Date(NOW.getTime() - MARKETING_POST_EXPIRY_MS);
    expect(marketingItemExpiryMs(item())).toBe(MARKETING_POST_EXPIRY_MS);
    expect(marketingItemExpiryMs(item({ kind: "comment", channel: "reddit" }))).toBe(
      MARKETING_POST_EXPIRY_MS,
    );
    expect(marketingItemExpiryMs(item({ kind: "post", channel: "hacker_news" }))).toBe(
      MARKETING_ITEM_EXPIRY_MS,
    );
    expect(marketingItemExpiryMs(item({ kind: "fix", channel: "site" }))).toBe(
      MARKETING_ITEM_EXPIRY_MS,
    );
    expect(isMarketingItemExpired(item({ createdAt: threeDays }), NOW)).toBe(true);
    expect(
      isMarketingItemExpired(item({ createdAt: new Date(threeDays.getTime() + 1) }), NOW),
    ).toBe(false);
  });
});

describe("items from an owner's decision", () => {
  it("creates one row per authorized publish item with the edited body and the handoff rewrite", () => {
    const items = marketingItemsFromResponse({
      botId: "bot",
      blockId: "publish-card",
      response: authorize,
      now: NOW,
    });
    expect(items.map((entry) => entry.id)).toEqual([
      marketingItemId("bot", "publish-card", "x-post"),
      marketingItemId("bot", "publish-card", "reddit-reply"),
      marketingItemId("bot", "publish-card", "li-post"),
    ]);
    expect(items[0]).toMatchObject({
      botId: "bot",
      blockId: "publish-card",
      kind: "post",
      channel: "x",
      status: "waiting",
      path: "handoff",
      title: "Launch note",
      body: "Fictional launch copy for X, edited.",
      bodyHash: marketingBodyHash("Fictional launch copy for X, edited."),
      version: 1,
      checks: [],
      metrics: [],
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(items[1]).toMatchObject({
      kind: "reply",
      channel: "reddit",
      status: "authorized",
      path: "browser",
      rule: "No self-promotion on weekends",
      pageId: "page-1",
      revision: 3,
    });
    // No adapter yet: an api item is handed to the owner instead.
    expect(items[2]).toMatchObject({ channel: "linkedin", status: "waiting", path: "handoff" });
    expect(items[2]).toMatchObject({ estimateCents: 0 });
    for (const entry of items) {
      expect(entry).not.toHaveProperty("url");
      expect(MarketingItemSchema.safeParse(wireMarketingItem(entry)).success).toBe(true);
    }
  });

  it("stores an item naming a section or fixed page unbound: no page, no revision", () => {
    const items = marketingItemsFromResponse({
      botId: "bot",
      blockId: "publish-card",
      response: authorize,
      now: NOW,
      fixedPageIds: new Set(["page-1"]),
    });
    expect(items[1]).toMatchObject({ channel: "reddit", rule: "No self-promotion on weekends" });
    expect(items[1]).not.toHaveProperty("pageId");
    expect(items[1]).not.toHaveProperty("revision");
    // Any other page stays bound.
    const bound = marketingItemsFromResponse({
      botId: "bot",
      blockId: "publish-card",
      response: authorize,
      now: NOW,
      fixedPageIds: new Set(["page-campaign"]),
    });
    expect(bound[1]).toMatchObject({ pageId: "page-1", revision: 3 });
  });

  it("creates a site fix per applied fix and nothing for other decisions", () => {
    const apply = validateMarketingAnswer(fixesBlock, {
      blockId: "fixes-card",
      version: 1,
      action: "apply",
      selectedIds: ["f1"],
    })!;
    const items = marketingItemsFromResponse({
      botId: "bot",
      blockId: "fixes-card",
      response: apply,
      now: NOW,
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: marketingItemId("bot", "fixes-card", "f1"),
      kind: "fix",
      channel: "site",
      status: "waiting",
      path: "handoff",
      title: "title on https://example.com/pricing",
      body: "title on https://example.com/pricing: Pricing → Pricing – Fictional Planner",
      url: "https://example.com/pricing",
    });
    expect(MarketingItemSchema.safeParse(wireMarketingItem(items[0]!)).success).toBe(true);
    const revise = validateMarketingAnswer(publishBlock, {
      blockId: "publish-card",
      version: 2,
      action: "revise",
      note: "Shorter.",
    })!;
    expect(
      marketingItemsFromResponse({
        botId: "bot",
        blockId: "publish-card",
        response: revise,
        now: NOW,
      }),
    ).toEqual([]);
  });
});

describe("memory marketing item repo", () => {
  it("lists a bot's items newest first, filtered and capped, as copies", async () => {
    const { repos } = await setup();
    for (let index = 0; index < 5; index += 1) {
      await repos.marketingItems.create(
        item({
          id: `i${index}`,
          status: index % 2 ? "published" : "waiting",
          createdAt: new Date(NOW.getTime() + index * 1000),
        }),
      );
    }
    await repos.marketingItems.create(item({ id: "elsewhere", botId: "other" }));
    expect((await repos.marketingItems.listByBot("bot")).map((entry) => entry.id)).toEqual([
      "i4",
      "i3",
      "i2",
      "i1",
      "i0",
    ]);
    expect(
      (await repos.marketingItems.listByBot("bot", { status: ["waiting"] })).map((e) => e.id),
    ).toEqual(["i4", "i2", "i0"]);
    expect((await repos.marketingItems.listByBot("bot", {}, 2)).map((e) => e.id)).toEqual([
      "i4",
      "i3",
    ]);
    const found = (await repos.marketingItems.findById("i0"))!;
    found.title = "tampered";
    found.checks.push({ at: NOW, state: "live" });
    expect(await repos.marketingItems.findById("i0")).toMatchObject({
      title: "Launch note",
      checks: [],
    });
    await expect(repos.marketingItems.create(item({ id: "i0" }))).rejects.toThrow();
  });

  it("updates only at the version seen, bumping it, and refuses stale or missing rows", async () => {
    const { repos } = await setup();
    await repos.marketingItems.create(item());
    const saved = await repos.marketingItems.update(
      transitionMarketingItem(item(), "skipped", NOW),
    );
    expect(saved).toMatchObject({ status: "skipped", version: 2 });
    expect(await repos.marketingItems.findById("item-1")).toMatchObject({ version: 2 });
    await expect(
      repos.marketingItems.update(transitionMarketingItem(item(), "skipped", NOW)),
    ).rejects.toBeInstanceOf(MarketingItemConflictError);
    await expect(repos.marketingItems.update(item({ id: "missing" }))).rejects.toBeInstanceOf(
      MarketingItemConflictError,
    );
    // Another bot's id at the right version is still not this bot's row.
    await expect(
      repos.marketingItems.update(item({ botId: "other", version: 2 })),
    ).rejects.toBeInstanceOf(MarketingItemConflictError);
    expect(await repos.marketingItems.findById("item-1")).toMatchObject({
      botId: "bot",
      version: 2,
    });
  });

  it("lists published items whose next check is due, earliest first", async () => {
    const { repos } = await setup();
    const publishedAt = new Date(NOW.getTime() - 2 * DAY);
    await repos.marketingItems.create(item({ id: "due", status: "published", publishedAt }));
    await repos.marketingItems.create(
      item({
        id: "sooner",
        status: "published",
        publishedAt: new Date(NOW.getTime() - 3 * DAY),
      }),
    );
    await repos.marketingItems.create(item({ id: "fresh", status: "published", publishedAt: NOW }));
    await repos.marketingItems.create(
      item({
        id: "checked",
        status: "published",
        publishedAt,
        checks: [{ at: new Date(NOW.getTime() - DAY), state: "live" }],
      }),
    );
    await repos.marketingItems.create(item({ id: "waiting" }));
    expect((await repos.marketingItems.listDue(NOW)).map((entry) => entry.id)).toEqual([
      "sooner",
      "due",
    ]);
    expect((await repos.marketingItems.listDue(NOW, 1)).map((entry) => entry.id)).toEqual([
      "sooner",
    ]);
  });
});

describe("owner item services", () => {
  it("lists the owner's items only", async () => {
    const { repos, deps } = await setup();
    await repos.marketingItems.create(item());
    await repos.marketingItems.create(item({ id: "elsewhere", botId: "other" }));
    expect(
      (await listMarketingItems(deps, { userId: "owner", botId: "bot" })).map((e) => e.id),
    ).toEqual(["item-1"]);
    expect(
      await listMarketingItems(deps, { userId: "owner", botId: "bot", status: ["published"] }),
    ).toEqual([]);
    await expect(
      listMarketingItems(deps, { userId: "owner", botId: "other" }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
  });

  it("publishes a handoff from the owner's link, keeping the channel's id and the version honest", async () => {
    const { repos, deps } = await setup();
    await repos.marketingItems.create(item());
    await repos.marketingItems.create(
      item({ id: "page", channel: "site", kind: "fix", status: "authorized" }),
    );
    const posted = await markMarketingItemPosted(deps, {
      userId: "owner",
      botId: "bot",
      id: "item-1",
      url: "https://x.com/someone/status/1234567890",
      version: 1,
    });
    expect(posted).toMatchObject({
      status: "published",
      remoteId: "1234567890",
      publishedAt: NOW,
      version: 2,
    });
    expect(posted).not.toHaveProperty("verifiedAt");
    expect(posted).not.toHaveProperty("url");
    const page = await markMarketingItemPosted(deps, {
      userId: "owner",
      botId: "bot",
      id: "page",
      url: "https://example.com/pricing",
      version: 1,
    });
    expect(page).toMatchObject({ status: "published", url: "https://example.com/pricing" });
    expect(page).not.toHaveProperty("remoteId");
    const again = { userId: "owner", botId: "bot", id: "item-1", version: 2 };
    await expect(
      markMarketingItemPosted(deps, { ...again, url: "https://x.com/i/status/1" }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    await expect(
      markMarketingItemPosted(deps, { ...again, version: 1, url: "https://x.com/i/status/1" }),
    ).rejects.toBeInstanceOf(MarketingItemConflictError);
  });

  it("refuses a link that is not the channel's, without echoing it", async () => {
    const { repos, deps } = await setup();
    await repos.marketingItems.create(item());
    const url = "https://www.reddit.com/comments/abc123";
    await expect(
      markMarketingItemPosted(deps, {
        userId: "owner",
        botId: "bot",
        id: "item-1",
        url,
        version: 1,
      }),
    ).rejects.toSatisfy(
      (error) => error instanceof MarketingItemUrlError && !error.message.includes(url),
    );
    expect(await repos.marketingItems.findById("item-1")).toMatchObject({
      status: "waiting",
      version: 1,
    });
  });

  it("keeps another owner's and another bot's items out of reach", async () => {
    const { repos, deps } = await setup();
    await repos.marketingItems.create(item({ id: "elsewhere", botId: "other" }));
    const input = { id: "elsewhere", url: "https://x.com/i/status/1", version: 1 };
    await expect(
      markMarketingItemPosted(deps, { ...input, userId: "owner", botId: "other" }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    await expect(
      markMarketingItemPosted(deps, { ...input, userId: "owner", botId: "bot" }),
    ).rejects.toBeInstanceOf(MarketingItemNotFoundError);
    await expect(
      dismissMarketingItem(deps, { userId: "owner", botId: "bot", id: "missing", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemNotFoundError);
  });

  it("dismisses waiting and proposed items only", async () => {
    const { repos, deps } = await setup();
    await repos.marketingItems.create(item());
    await repos.marketingItems.create(item({ id: "done", status: "published" }));
    expect(
      await dismissMarketingItem(deps, { userId: "owner", botId: "bot", id: "item-1", version: 1 }),
    ).toMatchObject({ status: "skipped", version: 2 });
    await expect(
      dismissMarketingItem(deps, { userId: "owner", botId: "bot", id: "done", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
  });

  it("marks open items from an older page revision stale and expires week-old handoffs", async () => {
    const { repos, deps } = await setup();
    await repos.marketingItems.create(item({ id: "old", pageId: "page-1", revision: 2 }));
    await repos.marketingItems.create(
      item({ id: "current", pageId: "page-1", revision: 3, status: "authorized" }),
    );
    await repos.marketingItems.create(
      item({ id: "shipped", pageId: "page-1", revision: 1, status: "published" }),
    );
    expect(
      await markMarketingItemsStale(deps, "bot", { id: "page-1", revision: 3, body: "Page v3." }),
    ).toBe(1);
    expect(await repos.marketingItems.findById("old")).toMatchObject({ status: "stale" });
    expect(await repos.marketingItems.findById("current")).toMatchObject({ status: "authorized" });
    expect(await repos.marketingItems.findById("shipped")).toMatchObject({ status: "published" });
    await repos.marketingItems.create(
      item({ id: "ancient", createdAt: new Date(NOW.getTime() - 8 * DAY) }),
    );
    expect(await expireMarketingItems(deps, "bot")).toBe(1);
    expect(await repos.marketingItems.findById("ancient")).toMatchObject({ status: "expired" });
    expect(await repos.marketingItems.findById("current")).toMatchObject({ status: "authorized" });
  });

  it("builds the feed: what waits, what shipped, today's runs and the edit-free rate", async () => {
    const { repos, deps } = await setup();
    await repos.marketingItems.create(item({ id: "w1" }));
    await repos.marketingItems.create(item({ id: "a1", status: "authorized" }));
    await repos.marketingItems.create(item({ id: "p1", status: "published" }));
    await repos.marketingItems.create(item({ id: "f1", status: "failed" }));
    await repos.marketingItems.create(item({ id: "s1", status: "skipped" }));
    // An adapter's items on their way ride in `waiting` for the Feed's Sending section;
    // a browser item the bot still has to post shows nowhere.
    const api = { path: "api" as const, destinationId: "conn-1:account" };
    await repos.marketingItems.create(item({ id: "q1", status: "authorized", ...api }));
    await repos.marketingItems.create(item({ id: "q2", status: "delivering", ...api }));
    await repos.marketingItems.create(item({ id: "q3", status: "scheduled", ...api }));
    await repos.marketingItems.create(item({ id: "b1", status: "authorized", path: "browser" }));
    await repos.runs.create({ id: "r1", botId: "bot", status: "done", createdAt: NOW });
    await repos.runs.create({
      id: "r2",
      botId: "bot",
      status: "done",
      createdAt: new Date("2026-10-11T00:00:00.000Z"),
    });
    await repos.runs.create({
      id: "r3",
      botId: "bot",
      status: "done",
      createdAt: new Date("2026-10-10T23:59:59.000Z"),
    });
    await repos.runs.create({ id: "r4", botId: "other", status: "done", createdAt: NOW });
    const empty = await marketingFeed(deps, { userId: "owner", botId: "bot" });
    expect(empty).toMatchObject({ runsToday: 2, runsCap: 40, editFreeRate: null });
    expect(empty.waiting.map((entry) => entry.id).sort()).toEqual(["q1", "q2", "q3", "w1"]);
    expect(empty.shipped.map((entry) => entry.id).sort()).toEqual(["f1", "p1"]);
    await repos.messages.append("bot", (seq) => ({
      id: "proposal",
      botId: "bot",
      seq,
      role: "bot",
      blocks: [{ ...structuredClone(publishBlock), response: authorize }],
      createdAt: NOW,
    }));
    expect((await marketingFeed(deps, { userId: "owner", botId: "bot" })).editFreeRate).toBeCloseTo(
      2 / 3,
    );
    await expect(marketingFeed(deps, { userId: "someone", botId: "bot" })).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
  });

  it("counts only authorize decisions toward the edit-free rate", () => {
    const unanswered = { blocks: [structuredClone(publishBlock)] };
    expect(authorizedEditFreeRate([unanswered])).toBeNull();
    const clean: MarketingResponse = { ...authorize, edits: undefined };
    const { edits: _edits, ...withoutEdits } = clean;
    expect(
      authorizedEditFreeRate([
        { blocks: [{ ...structuredClone(publishBlock), response: withoutEdits }] },
        { blocks: [{ kind: "text", text: "Ignored." }] },
      ]),
    ).toBe(1);
  });

  it("puts an item on the wire with dates as ISO strings and nothing null", () => {
    const wire = wireMarketingItem(
      item({
        status: "published",
        remoteId: "1234567890",
        publishedAt: NOW,
        checks: [{ at: NOW, state: "live" }],
        metrics: [{ at: NOW, source: "hn", values: { points: 3 } }],
      }),
    );
    expect(MarketingItemSchema.parse(wire)).toEqual(wire);
    expect(wire).toMatchObject({
      publishedAt: NOW.toISOString(),
      checks: [{ at: NOW.toISOString(), state: "live" }],
      metrics: [{ at: NOW.toISOString(), source: "hn", values: { points: 3 } }],
    });
    expect(Object.values(wire)).not.toContain(null);
    expect(Object.values(wire)).not.toContain(undefined);
  });
});

describe("delivery fields, retry and standing grants", () => {
  const api = () => item({ status: "authorized", path: "api", destinationId: "conn-1:account" });

  async function seed() {
    const repos = createMemoryRepos();
    await repos.bots.create({
      id: "bot",
      userId: "owner",
      name: "CMO",
      description: "",
      character: "hush",
      createdAt: NOW,
    });
    const queue = createRecordingQueue();
    return { repos, queue, deps: { repos, now, jobs: queue, locks: createBotLocks() } };
  }

  it("carries destinationId and failure on the wire, clearing the failure on any move but failed", () => {
    const failed = transitionMarketingItem(api(), "failed", NOW, { failure: "rate_limit" });
    expect(failed).toMatchObject({
      status: "failed",
      failure: "rate_limit",
      destinationId: "conn-1:account",
    });
    const wire = wireMarketingItem(failed);
    expect(wire).toMatchObject({ failure: "rate_limit", destinationId: "conn-1:account" });
    expect(MarketingItemSchema.safeParse(wire).success).toBe(true);
    const retried = transitionMarketingItem(failed, "authorized", NOW);
    expect(retried).not.toHaveProperty("failure");
    expect(wireMarketingItem(retried)).not.toHaveProperty("failure");
    const later = new Date(NOW.getTime() + 60_000);
    const draft = transitionMarketingItem(
      transitionMarketingItem(api(), "delivering", NOW),
      "draft",
      later,
      {
        remoteId: "post-1",
        url: "https://fake.invalid/launch-note",
      },
    );
    expect(draft).toMatchObject({ status: "draft", publishedAt: later, remoteId: "post-1" });
    // A grant item carries its grant; a card's or a Feed approval's carries none.
    expect(isGrantMarketingItem({ ...api(), grantId: "grant-1" })).toBe(true);
    expect(isGrantMarketingItem(api())).toBe(false);
    expect(isGrantMarketingItem(item({ ...api(), blockId: "card" }))).toBe(false);
    expect(isGrantMarketingItem(item({ path: "browser" }))).toBe(false);
    expect(handoffMarketingItem(api())).toMatchObject({ status: "waiting", path: "handoff" });
    expect(handoffMarketingItem(api())).not.toHaveProperty("destinationId");
  });

  it("retry re-authorizes a failed api item, clears its failure and queues its delivery", async () => {
    const { repos, queue, deps } = await seed();
    await repos.marketingItems.create(
      transitionMarketingItem(api(), "failed", NOW, { failure: "network" }),
    );
    const saved = await retryMarketingItem(deps, {
      userId: "owner",
      botId: "bot",
      id: "item-1",
      version: 1,
    });
    expect(saved).toMatchObject({ status: "authorized", version: 2 });
    expect(saved).not.toHaveProperty("failure");
    expect(queue.jobs).toEqual([
      { name: "publish.deliver", payload: { botId: "bot", itemId: "item-1" } },
    ]);
    await expect(
      retryMarketingItem(deps, { userId: "owner", botId: "bot", id: "item-1", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemConflictError);
    // Not failed, or not an api item: refused.
    await expect(
      retryMarketingItem(deps, { userId: "owner", botId: "bot", id: "item-1", version: 2 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    await repos.marketingItems.create(
      transitionMarketingItem(
        item({ id: "browser", status: "authorized", path: "browser" }),
        "failed",
        NOW,
      ),
    );
    await expect(
      retryMarketingItem(deps, { userId: "owner", botId: "bot", id: "browser", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    await expect(
      retryMarketingItem(deps, { userId: "someone", botId: "bot", id: "item-1", version: 2 }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    await expect(
      retryMarketingItem(deps, { userId: "owner", botId: "bot", id: "missing", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemNotFoundError);
    // A queue-less retry still re-authorizes; a future scheduledFor sets the job's time.
    const later = new Date(NOW.getTime() + 3_600_000);
    await enqueueMarketingDelivery(null, { id: "x", botId: "bot" }, NOW);
    await enqueueMarketingDelivery(queue, { id: "x", botId: "bot", scheduledFor: later }, NOW);
    expect(queue.jobs.at(-1)).toEqual({
      name: "publish.deliver",
      payload: { botId: "bot", itemId: "x" },
      runAt: later,
    });
  });

  it("makes api rows for picked destinations and hands off api items without one", () => {
    const block: MarketingBlock = {
      kind: "marketing",
      id: "card",
      version: 1,
      card: {
        type: "publish",
        objective: "Ship it",
        items: [
          {
            id: "a",
            kind: "post",
            channel: "x",
            title: "A",
            body: "Body a.",
            path: "api",
            destinationId: "c:account",
          },
          {
            id: "b",
            kind: "article",
            channel: "cms",
            title: "B",
            body: "Body b.",
            path: "handoff",
          },
          { id: "c", kind: "post", channel: "linkedin", title: "C", body: "Body c.", path: "api" },
        ],
      },
    };
    const response = validateMarketingAnswer(block, {
      blockId: "card",
      version: 1,
      action: "authorize",
      selectedIds: ["a", "b", "c"],
      destinations: [{ id: "b", destinationId: "c:blog" }],
    }) as MarketingResponse;
    const rows = marketingItemsFromResponse({ botId: "bot", blockId: "card", response, now: NOW });
    expect(rows.map((row) => [row.status, row.path, row.destinationId])).toEqual([
      ["authorized", "api", "c:account"],
      ["authorized", "api", "c:blog"],
      ["waiting", "handoff", undefined],
    ]);
  });

  it("builds a grant from the card's request, counts its use and revokes it once", async () => {
    const { repos, deps } = await seed();
    const request = {
      scope: "cms_drafts" as const,
      destinationId: "conn-1:blog",
      days: 10,
      cap: 3,
    };
    const grant = standingGrantFromRequest({ botId: "bot", blockId: "card", request, now: NOW });
    expect(grant).toEqual({
      id: standingGrantId("bot", "card"),
      botId: "bot",
      scope: "cms_drafts",
      destinationId: "conn-1:blog",
      cap: 3,
      expiresAt: new Date(NOW.getTime() + 10 * DAY),
      createdAt: NOW,
      revokedAt: null,
    });
    expect(standingGrantId("bot", "card")).toMatch(/^[0-9a-f]{64}$/);
    expect(isStandingGrantActive(grant, NOW)).toBe(true);
    expect(isStandingGrantActive(grant, grant.expiresAt)).toBe(false);
    expect(isStandingGrantActive({ ...grant, revokedAt: NOW }, NOW)).toBe(false);
    await repos.standingGrants.create(grant);
    // One grant item today, one card item and one yesterday: the use is one.
    await repos.marketingItems.create(
      item({
        id: "g1",
        status: "authorized",
        path: "api",
        destinationId: "conn-1:blog",
        grantId: grant.id,
      }),
    );
    // A Feed approval at the same destination spends no slot.
    await repos.marketingItems.create(
      item({
        id: "f1",
        status: "authorized",
        path: "api",
        destinationId: "conn-1:blog",
        approvedAt: NOW,
      }),
    );
    await repos.marketingItems.create(
      item({
        id: "c1",
        status: "authorized",
        path: "api",
        destinationId: "conn-1:blog",
        blockId: "card",
      }),
    );
    await repos.marketingItems.create(
      item({
        id: "g0",
        status: "draft",
        path: "api",
        destinationId: "conn-1:blog",
        grantId: grant.id,
        createdAt: new Date(NOW.getTime() - DAY),
      }),
    );
    const listed = await listStandingGrants(deps, { userId: "owner", botId: "bot" });
    expect(listed).toEqual([wireStandingGrant(grant, 1)]);
    expect(StandingGrantSchema.safeParse(listed[0]).success).toBe(true);
    expect(JSON.stringify(listed)).not.toContain("owner");
    expect(await activeStandingGrants(deps, "bot", NOW)).toEqual([grant]);
    const revoked = await revokeStandingGrant(deps, {
      userId: "owner",
      botId: "bot",
      id: grant.id,
    });
    expect(revoked).toEqual({ ...grant, revokedAt: NOW });
    expect(
      await revokeStandingGrant(deps, { userId: "owner", botId: "bot", id: grant.id }),
    ).toEqual(revoked);
    expect(await activeStandingGrants(deps, "bot", NOW)).toEqual([]);
    expect((await listStandingGrants(deps, { userId: "owner", botId: "bot" }))[0]?.revokedAt).toBe(
      NOW.toISOString(),
    );
    await expect(
      revokeStandingGrant(deps, { userId: "owner", botId: "bot", id: "missing" }),
    ).rejects.toBeInstanceOf(StandingGrantNotFoundError);
    await expect(
      listStandingGrants(deps, { userId: "someone", botId: "bot" }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
  });
});

describe("Feed approvals, edits and the new feed", () => {
  const SOCIAL = destinationId("conn-1", "account");
  const BLOG = destinationId("conn-1", "blog");

  /** A ready CMO bot of "owner" with its Space, a connected fake account and blog, and a queue. */
  async function cmo(options: { connected?: boolean } = {}) {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "owner");
    const events = createBotEvents(repos.events, repos.bots);
    const locks = createBotLocks();
    const created = await createBot(
      { repos, now, locks },
      { userId: "owner", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
    const bot = (await repos.bots.findById(created.id)) as Bot;
    if (options.connected !== false) {
      await seedConnection(repos, createMemoryVault(), NOW, { botId: bot.id, userId: "owner" });
    }
    const queue = createRecordingQueue();
    const deps = { repos, now, events, locks, jobs: queue };
    const own = (over: Partial<MarketingItem> = {}) =>
      item({ botId: bot.id, status: "proposed", path: "api", destinationId: SOCIAL, ...over });
    const voice = async () =>
      (await repos.pages.listBySpace(teamId, bot.templateSpaceId!)).find(
        (page) => page.title === CMO_PAGE_TITLES.voice,
      );
    return { repos, teamId, bot, queue, deps, own, voice };
  }

  it("approve: a proposed api item is authorized, stamped and queued", async () => {
    const t = await cmo();
    await t.repos.marketingItems.create(t.own());
    const input = { userId: "owner", botId: t.bot.id, id: "item-1", version: 1 };
    const saved = await approveMarketingItem(t.deps, input);
    expect(saved).toMatchObject({
      status: "authorized",
      path: "api",
      destinationId: SOCIAL,
      approvedAt: NOW,
      version: 2,
    });
    expect(saved).not.toHaveProperty("grantId");
    expect(t.queue.jobs).toEqual([
      { name: "publish.deliver", payload: { botId: t.bot.id, itemId: "item-1" } },
    ]);
    expect(wireMarketingItem(saved)).toMatchObject({ approvedAt: NOW.toISOString() });
    // Stale version; then the approved item can't be approved again.
    await expect(approveMarketingItem(t.deps, input)).rejects.toBeInstanceOf(
      MarketingItemConflictError,
    );
    await expect(approveMarketingItem(t.deps, { ...input, version: 2 })).rejects.toBeInstanceOf(
      MarketingItemTransitionError,
    );
    // Its time comes with it: the job waits for scheduledFor.
    const later = new Date(NOW.getTime() + 3_600_000);
    await t.repos.marketingItems.create(t.own({ id: "later", scheduledFor: later }));
    await approveMarketingItem(t.deps, { ...input, id: "later", version: 1 });
    expect(t.queue.jobs.at(-1)).toMatchObject({ payload: { itemId: "later" }, runAt: later });
  });

  it("approve: a destination no longer connected hands the item to the owner; a waiting item is refused", async () => {
    const t = await cmo({ connected: false });
    await t.repos.marketingItems.create(t.own());
    const handed = await approveMarketingItem(t.deps, {
      userId: "owner",
      botId: t.bot.id,
      id: "item-1",
      version: 1,
    });
    expect(handed).toMatchObject({ status: "waiting", path: "handoff", version: 2 });
    expect(handed).not.toHaveProperty("destinationId");
    expect(handed).not.toHaveProperty("approvedAt");
    expect(t.queue.jobs).toEqual([]);
    await expect(
      approveMarketingItem(t.deps, { userId: "owner", botId: t.bot.id, id: "item-1", version: 2 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    await expect(
      approveMarketingItem(t.deps, { userId: "owner", botId: t.bot.id, id: "missing", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemNotFoundError);
    await expect(
      approveMarketingItem(t.deps, { userId: "other", botId: t.bot.id, id: "item-1", version: 2 }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
  });

  it("approve: a page-bound proposal whose page moved on goes stale instead", async () => {
    const t = await cmo();
    const page = (await t.voice())!;
    await t.repos.marketingItems.create(
      t.own({
        kind: "article",
        channel: "cms",
        destinationId: BLOG,
        pageId: page.id,
        revision: page.revision + 1,
      }),
    );
    await expect(
      approveMarketingItem(t.deps, { userId: "owner", botId: t.bot.id, id: "item-1", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    expect(await t.repos.marketingItems.findById("item-1")).toMatchObject({ status: "stale" });
    // At the page's revision, it goes out: a Feed approval is no grant item, so it goes live.
    await t.repos.marketingItems.create(
      t.own({
        id: "current",
        kind: "article",
        channel: "cms",
        destinationId: BLOG,
        pageId: page.id,
        revision: page.revision,
      }),
    );
    const saved = await approveMarketingItem(t.deps, {
      userId: "owner",
      botId: t.bot.id,
      id: "current",
      version: 1,
    });
    expect(saved).toMatchObject({ status: "authorized", approvedAt: NOW });
    expect(isGrantMarketingItem(saved)).toBe(false);
  });

  it("approve: a page that moved on without its proposal makes it follow, shown before it can go", async () => {
    const t = await cmo();
    const page = (await t.voice())!;
    const bound = { kind: "article" as const, channel: "cms" as const, destinationId: BLOG };
    await t.repos.marketingItems.create(
      t.own({ ...bound, pageId: page.id, revision: page.revision }),
    );
    // A write that skipped markMarketingItemsStale: the item still names the old revision.
    const rewritten = { ...page, body: "The owner's rewrite.", revision: page.revision + 1 };
    await t.repos.pages.update({ ...rewritten, updatedBy: "owner" }, page.revision);
    const input = { userId: "owner", botId: t.bot.id, id: "item-1", version: 1 };
    await expect(approveMarketingItem(t.deps, input)).rejects.toBeInstanceOf(
      MarketingItemConflictError,
    );
    expect(await t.repos.marketingItems.findById("item-1")).toMatchObject({
      status: "proposed",
      body: "The owner's rewrite.",
      revision: page.revision + 1,
      proposedHash: marketingBodyHash("Fictional launch copy."),
      version: 2,
    });
    expect(t.queue.jobs).toEqual([]);
    // Seen at its new version, one tap sends it.
    expect(await approveMarketingItem(t.deps, { ...input, version: 2 })).toMatchObject({
      status: "authorized",
      approvedAt: NOW,
    });
    // A page emptied since has nothing to follow: stale.
    await t.repos.marketingItems.create(
      t.own({ ...bound, id: "emptied", pageId: page.id, revision: page.revision + 1 }),
    );
    await t.repos.pages.update(
      { ...rewritten, body: " ", revision: page.revision + 2 },
      page.revision + 1,
    );
    await expect(
      approveMarketingItem(t.deps, { ...input, id: "emptied", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    expect(await t.repos.marketingItems.findById("emptied")).toMatchObject({ status: "stale" });
  });

  it("approve: after a reconnect, goes to the one connected destination that carries it", async () => {
    const t = await cmo();
    // Made before the owner reconnected: its connection is gone, a new one took its place.
    const gone = (target: string) => destinationId("conn-old", target);
    await t.repos.marketingItems.create(t.own({ destinationId: gone("account") }));
    await t.repos.marketingItems.create(
      t.own({ id: "article", kind: "article", channel: "cms", destinationId: gone("blog") }),
    );
    const owner = { userId: "owner", botId: t.bot.id, version: 1 };
    expect(await approveMarketingItem(t.deps, { ...owner, id: "item-1" })).toMatchObject({
      status: "authorized",
      path: "api",
      destinationId: SOCIAL,
      approvedAt: NOW,
    });
    expect(await approveMarketingItem(t.deps, { ...owner, id: "article" })).toMatchObject({
      status: "authorized",
      destinationId: BLOG,
    });
    expect(t.queue.jobs.map((job) => job.payload.itemId)).toEqual(["item-1", "article"]);
    // Two accounts could carry it: which one is the owner's call, so they post it.
    await seedConnection(t.repos, createMemoryVault(), NOW, {
      id: "conn-2",
      botId: t.bot.id,
      userId: "owner",
      destinations: [{ target: "account", kind: "social" }],
    });
    await t.repos.marketingItems.create(t.own({ id: "two", destinationId: gone("account") }));
    expect(await approveMarketingItem(t.deps, { ...owner, id: "two" })).toMatchObject({
      status: "waiting",
      path: "handoff",
    });
    expect(t.queue.jobs).toHaveLength(2);
  });

  it("approve: a failed read of the connection is an error, never a handoff", async () => {
    const t = await cmo();
    await t.repos.marketingItems.create(t.own());
    t.repos.connections.findById = async () => {
      throw new Error("database unavailable");
    };
    await expect(
      approveMarketingItem(t.deps, { userId: "owner", botId: t.bot.id, id: "item-1", version: 1 }),
    ).rejects.toThrow("database unavailable");
    expect(await t.repos.marketingItems.findById("item-1")).toMatchObject({
      status: "proposed",
      path: "api",
      destinationId: SOCIAL,
      version: 1,
    });
    expect(t.queue.jobs).toEqual([]);
  });

  it("a proposal past its expiry is never sent or edited, and no longer needs the owner", async () => {
    const t = await cmo();
    const old = new Date(NOW.getTime() - MARKETING_POST_EXPIRY_MS);
    await t.repos.marketingItems.create(t.own({ id: "old", createdAt: old }));
    await t.repos.marketingItems.create(t.own({ id: "old-edit", createdAt: old }));
    await t.repos.marketingItems.create(
      t.own({ id: "fresh", createdAt: new Date(old.getTime() + 60_000) }),
    );
    await t.repos.marketingItems.create(
      t.own({ id: "old-handoff", status: "waiting", path: "handoff", createdAt: old }),
    );
    const owner = { userId: "owner", botId: t.bot.id };
    const feed = await marketingFeed(t.deps, owner);
    expect(feed.needsYou.map((entry) => entry.id)).toEqual(["fresh"]);
    // Older clients still read `waiting` exactly as before.
    expect(feed.waiting.map((entry) => entry.id)).toEqual(["old-handoff"]);
    await expect(
      approveMarketingItem(t.deps, { ...owner, id: "old", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    await expect(
      editMarketingItem(t.deps, { ...owner, id: "old-edit", version: 1, body: "New words." }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    expect(await t.repos.marketingItems.findById("old")).toMatchObject({ status: "expired" });
    expect(await t.repos.marketingItems.findById("old-edit")).toMatchObject({
      status: "expired",
      body: "Fictional launch copy.",
    });
    expect(t.queue.jobs).toEqual([]);
    expect(await approveMarketingItem(t.deps, { ...owner, id: "fresh", version: 1 })).toMatchObject(
      { status: "authorized" },
    );
  });

  it("edit: refuses a body its network would not take, as the Feed's editor does", async () => {
    const t = await cmo();
    await t.repos.marketingItems.create(t.own());
    await t.repos.marketingItems.create(t.own({ id: "li", channel: "linkedin" }));
    const owner = { userId: "owner", botId: t.bot.id, version: 1 };
    const paragraph = (index: number) =>
      `${index}. ${"Tide tables for harbours. ".repeat(10).trim()}`;
    const seven = Array.from({ length: 7 }, (_, index) => paragraph(index)).join("\n\n");
    const six = Array.from({ length: 6 }, (_, index) => paragraph(index)).join("\n\n");
    await expect(
      editMarketingItem(t.deps, { ...owner, id: "item-1", body: seven }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    expect(await editMarketingItem(t.deps, { ...owner, id: "item-1", body: six })).toMatchObject({
      body: six,
      version: 2,
    });
    // The limit the Feed's editor shows is the contract's, the one checked here.
    expect(LINKEDIN_POST_MAX_LENGTH).toBe(3000);
    await expect(
      editMarketingItem(t.deps, {
        ...owner,
        id: "li",
        body: "a".repeat(LINKEDIN_POST_MAX_LENGTH + 1),
      }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    expect(
      await editMarketingItem(t.deps, {
        ...owner,
        id: "li",
        body: "a".repeat(LINKEDIN_POST_MAX_LENGTH),
      }),
    ).toMatchObject({ version: 2 });
  });

  it("edit: a new body and hash, the bot's original kept, and a line on the Voice page", async () => {
    const t = await cmo();
    await t.repos.marketingItems.create(
      t.own({
        body: "Plans from nine dollars a month.",
        bodyHash: marketingBodyHash("Plans from nine dollars a month."),
        title: "Pricing note",
      }),
    );
    const original = marketingBodyHash("Plans from nine dollars a month.");
    const input = { userId: "owner", botId: t.bot.id, id: "item-1", version: 1 };
    const saved = await editMarketingItem(t.deps, {
      ...input,
      body: "  Plans from nine dollars.  ",
    });
    expect(saved).toMatchObject({
      status: "proposed",
      body: "Plans from nine dollars.",
      bodyHash: marketingBodyHash("Plans from nine dollars."),
      proposedHash: original,
      version: 2,
    });
    expect((await t.voice())?.body).toContain(
      `- 2026-10-11: x/Pricing note: -3 +1 words: "dollars a month." → "dollars."`,
    );
    // A second edit keeps the first original.
    const again = await editMarketingItem(t.deps, { ...input, version: 2, body: "Nine dollars." });
    expect(again).toMatchObject({ proposedHash: original, version: 3 });
    // The same body changes nothing; a stale version is refused.
    expect(
      await editMarketingItem(t.deps, { ...input, version: 3, body: "Nine dollars." }),
    ).toMatchObject({ version: 3 });
    await expect(
      editMarketingItem(t.deps, { ...input, version: 1, body: "Other." }),
    ).rejects.toBeInstanceOf(MarketingItemConflictError);
    // A waiting handoff can be edited; a bound, an authorized or an empty one can't.
    await t.repos.marketingItems.create(t.own({ id: "w", status: "waiting", path: "handoff" }));
    expect(
      await editMarketingItem(t.deps, { ...input, id: "w", body: "Edited handoff." }),
    ).toMatchObject({ body: "Edited handoff." });
    await t.repos.marketingItems.create(t.own({ id: "bound", pageId: "page", revision: 1 }));
    await t.repos.marketingItems.create(t.own({ id: "auth", status: "authorized" }));
    for (const id of ["bound", "auth"]) {
      await expect(
        editMarketingItem(t.deps, { ...input, id, body: "Changed." }),
      ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    }
    await expect(
      editMarketingItem(t.deps, { ...input, id: "w", version: 2, body: "   " }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
  });

  it("an edited Feed approval counts against the edit-free rate; an untouched one for it", async () => {
    const t = await cmo();
    await t.repos.marketingItems.create(
      t.own({ id: "edited", proposedHash: marketingBodyHash("Fictional launch copy.") }),
    );
    await t.repos.marketingItems.create(
      t.own({ id: "as-is", proposedHash: marketingBodyHash("Fictional launch copy.") }),
    );
    const owner = { userId: "owner", botId: t.bot.id };
    await editMarketingItem(t.deps, { ...owner, id: "edited", version: 1, body: "Owner's words." });
    await approveMarketingItem(t.deps, { ...owner, id: "edited", version: 2 });
    expect((await marketingFeed(t.deps, owner)).editFreeRate).toBe(0);
    await approveMarketingItem(t.deps, { ...owner, id: "as-is", version: 1 });
    const feed = await marketingFeed(t.deps, owner);
    expect(feed.editFreeRate).toBe(0.5);
    expect(feed.goingOut.map((entry) => entry.id).sort()).toEqual(["as-is", "edited"]);
    expect(feed.needsYou).toEqual([]);
  });

  it("edit: a bot without a Space still saves the edit", async () => {
    const { repos } = await setup();
    const deps = {
      repos,
      now,
      events: createBotEvents(repos.events, repos.bots),
      locks: createBotLocks(),
    };
    await repos.marketingItems.create(item({ status: "proposed" }));
    expect(
      await editMarketingItem(deps, {
        userId: "owner",
        botId: "bot",
        id: "item-1",
        version: 1,
        body: "Shorter.",
      }),
    ).toMatchObject({ body: "Shorter.", version: 2 });
  });

  it("a page write rebinds a proposed row to the page, and stales waiting and authorized ones", async () => {
    const { repos, deps } = await setup();
    const bound = {
      pageId: "page-1",
      revision: 2,
      kind: "article" as const,
      channel: "cms" as const,
    };
    await repos.marketingItems.create(item({ ...bound, id: "proposed", status: "proposed" }));
    await repos.marketingItems.create(item({ ...bound, id: "waiting", status: "waiting" }));
    await repos.marketingItems.create(item({ ...bound, id: "authorized", status: "authorized" }));
    const page = {
      id: "page-1",
      revision: 3,
      body: "The rewritten article.",
      updatedBy: "owner" as const,
    };
    expect(await markMarketingItemsStale(deps, "bot", page)).toBe(3);
    expect(await repos.marketingItems.findById("proposed")).toMatchObject({
      status: "proposed",
      body: "The rewritten article.",
      bodyHash: marketingBodyHash("The rewritten article."),
      revision: 3,
      // The owner's rewrite is an edit of what the bot proposed.
      proposedHash: marketingBodyHash("Fictional launch copy."),
    });
    expect(await repos.marketingItems.findById("waiting")).toMatchObject({ status: "stale" });
    expect(await repos.marketingItems.findById("authorized")).toMatchObject({ status: "stale" });
    // The bot's own rewrite is its proposal anew; an emptied page stales it.
    expect(
      await markMarketingItemsStale(deps, "bot", { ...page, revision: 4, updatedBy: "bot" }),
    ).toBe(1);
    expect(await repos.marketingItems.findById("proposed")).toMatchObject({
      revision: 4,
      proposedHash: marketingBodyHash("The rewritten article."),
    });
    expect(await markMarketingItemsStale(deps, "bot", { ...page, revision: 5, body: " " })).toBe(1);
    expect(await repos.marketingItems.findById("proposed")).toMatchObject({ status: "stale" });
  });

  it("a rebound proposal takes the page's new title when it was named after the page", async () => {
    const { repos, deps } = await setup();
    const bound = {
      pageId: "page-1",
      revision: 2,
      kind: "article" as const,
      channel: "cms" as const,
      status: "proposed" as const,
    };
    await repos.marketingItems.create(item({ ...bound, id: "named", title: "Tide tables" }));
    await repos.marketingItems.create(item({ ...bound, id: "chosen", title: "A title it chose" }));
    const renamed = {
      id: "page-1",
      revision: 3,
      title: "Tide tables for harbours",
      body: "The renamed article.",
      updatedBy: "owner" as const,
    };
    // The title before the write is known: a proposal named after the page follows the rename.
    expect(await markMarketingItemsStale(deps, "bot", renamed, "Tide tables")).toBe(2);
    expect(await repos.marketingItems.findById("named")).toMatchObject({
      title: "Tide tables for harbours",
      body: "The renamed article.",
      revision: 3,
    });
    expect(await repos.marketingItems.findById("chosen")).toMatchObject({
      title: "A title it chose",
      body: "The renamed article.",
    });
    // Without it, the title stays as it is.
    expect(
      await markMarketingItemsStale(deps, "bot", {
        ...renamed,
        revision: 4,
        title: "Another name",
      }),
    ).toBe(2);
    expect(await repos.marketingItems.findById("named")).toMatchObject({
      title: "Tide tables for harbours",
      revision: 4,
    });
  });

  it("never lets proposals crowd an item on its way out of goingOut or the legacy waiting", async () => {
    const { repos, deps } = await setup();
    const api = { path: "api" as const, destinationId: "conn-1:account" };
    const earlier = new Date(NOW.getTime() - 60_000);
    await repos.marketingItems.create(
      item({ id: "q1", status: "authorized", ...api, createdAt: earlier }),
    );
    await repos.marketingItems.create(
      item({ id: "q2", status: "delivering", ...api, createdAt: earlier }),
    );
    for (let index = 0; index < MARKETING_ITEMS_LIST_MAX; index += 1) {
      await repos.marketingItems.create(
        item({
          id: `p${index}`,
          status: "proposed",
          ...api,
          createdAt: new Date(NOW.getTime() + index),
        }),
      );
    }
    const feed = await marketingFeed(deps, { userId: "owner", botId: "bot" });
    expect(feed.goingOut.map((entry) => entry.id).sort()).toEqual(["q1", "q2"]);
    expect(feed.waiting.map((entry) => entry.id).sort()).toEqual(["q1", "q2"]);
    expect(feed.needsYou).toHaveLength(MARKETING_ITEMS_LIST_MAX);
  });

  it("builds needsYou, goingOut and the legacy waiting, with the brand and both edit-free sources", async () => {
    const { repos, deps } = await setup();
    const api = { path: "api" as const, destinationId: "conn-1:account" };
    await repos.marketingItems.create(item({ id: "p1", status: "proposed", ...api }));
    await repos.marketingItems.create(item({ id: "w1" }));
    await repos.marketingItems.create(item({ id: "q1", status: "authorized", ...api }));
    await repos.marketingItems.create(item({ id: "q2", status: "delivering", ...api }));
    await repos.marketingItems.create(item({ id: "b1", status: "authorized", path: "browser" }));
    // Two Feed approvals shipped: one as proposed, one edited.
    const hash = marketingBodyHash("Fictional launch copy.");
    await repos.marketingItems.create(
      item({ id: "s1", status: "published", approvedAt: NOW, proposedHash: hash }),
    );
    await repos.marketingItems.create(
      item({ id: "s2", status: "published", approvedAt: NOW, proposedHash: "b".repeat(64) }),
    );
    await repos.messages.append("bot", (seq) => ({
      id: "site",
      botId: "bot",
      seq,
      role: "user",
      blocks: [{ kind: "site", url: "https://example.com/" }],
      createdAt: NOW,
    }));
    await repos.messages.append("bot", (seq) => ({
      id: "brief",
      botId: "bot",
      seq,
      role: "bot",
      blocks: [
        {
          kind: "marketing",
          id: "brief-card",
          version: 1,
          card: {
            type: "brief",
            product: "Example Co",
            audience: "Harbour masters",
            promise: "Tide tables",
            facts: [],
            voice: "Plain",
            constraints: [],
            assumptions: [],
          },
        },
      ],
      createdAt: NOW,
    }));
    const feed = await marketingFeed(deps, { userId: "owner", botId: "bot" });
    expect(feed.needsYou.map((entry) => entry.id).sort()).toEqual(["p1", "w1"]);
    expect(feed.goingOut.map((entry) => entry.id).sort()).toEqual(["q1", "q2"]);
    // Older clients read `waiting` exactly as before: no proposals in it.
    expect(feed.waiting.map((entry) => entry.id).sort()).toEqual(["q1", "q2", "w1"]);
    expect(feed.brand).toEqual({ product: "Example Co", siteUrl: "https://example.com/" });
    expect(feed.editFreeRate).toBe(0.5);
    const wire = {
      ...feed,
      waiting: feed.waiting.map(wireMarketingItem),
      needsYou: feed.needsYou.map(wireMarketingItem),
      goingOut: feed.goingOut.map(wireMarketingItem),
      shipped: feed.shipped.map(wireMarketingItem),
    };
    expect(MarketingFeedSchema.safeParse(wire).success).toBe(true);
    // Card decisions and Feed approvals count together, each item once.
    expect(
      feedEditFreeRate(
        [{ blocks: [{ ...structuredClone(publishBlock), response: authorize }] }],
        [
          { id: "a", approvedAt: NOW, proposedHash: "c".repeat(64), bodyHash: "c".repeat(64) },
          { id: "a", approvedAt: NOW, proposedHash: "c".repeat(64), bodyHash: "c".repeat(64) },
          { id: "card", bodyHash: "d".repeat(64), proposedHash: "e".repeat(64) },
        ],
      ),
    ).toBe(3 / 4);
    expect(feedEditFreeRate([], [])).toBeNull();
  });

  it("reads the brand from the newest brief card and site, and nothing else", () => {
    const site = (seq: number, url: string) => ({
      seq,
      blocks: [{ kind: "site" as const, url }],
    });
    expect(brandFromMessages([])).toEqual({});
    expect(
      brandFromMessages([site(1, "https://old.example/"), site(2, "https://example.org/")]),
    ).toEqual({
      siteUrl: "https://example.org/",
    });
    // An http site is not the owner's https site: left out.
    expect(brandFromMessages([site(1, "http://example.com/")])).toEqual({});
    // Whatever a site block holds, the brand always passes the wire's schema.
    for (const url of [
      "HTTPS://EXAMPLE.COM/",
      "https://",
      `https://example.com/${"a".repeat(3000)}`,
    ]) {
      const brand = brandFromMessages([site(1, url)]);
      expect(MarketingFeedBrandSchema.safeParse(brand).success).toBe(true);
      expect(brand).toEqual({});
    }
  });

  it("puts the new fields on the wire, and Reddit's only on Reddit", () => {
    const reddit = item({
      channel: "reddit",
      kind: "comment",
      community: "r/SaaS",
      inReplyTo: "abc123/def456",
      grantId: "grant-1",
      approvedAt: NOW,
      proposedHash: "c".repeat(64),
    });
    const wire = wireMarketingItem(reddit);
    expect(wire).toMatchObject({
      community: "r/SaaS",
      inReplyTo: "abc123/def456",
      grantId: "grant-1",
      approvedAt: NOW.toISOString(),
      proposedHash: "c".repeat(64),
    });
    expect(MarketingItemSchema.safeParse(wire).success).toBe(true);
    // A stray community on X would break the wire parse: it never leaves.
    const x = wireMarketingItem(item({ community: "r/SaaS", inReplyTo: "abc123" }));
    expect(x).not.toHaveProperty("community");
    expect(x).not.toHaveProperty("inReplyTo");
    // Nor does a Reddit value out of its shape (a pasted link, say): the item still parses.
    const odd = wireMarketingItem(
      item({
        channel: "reddit",
        kind: "comment",
        community: "SaaS",
        inReplyTo: "https://www.reddit.com/r/SaaS/comments/abc123/",
      }),
    );
    expect(odd).not.toHaveProperty("community");
    expect(odd).not.toHaveProperty("inReplyTo");
    expect(MarketingItemSchema.safeParse(odd).success).toBe(true);
    expect(MarketingItemSchema.safeParse(x).success).toBe(true);
  });

  it("keeps the card's original body as proposedHash on authorized rows", () => {
    const rows = marketingItemsFromResponse({
      botId: "bot",
      blockId: "publish-card",
      response: authorize,
      now: NOW,
      card: publishBlock.card,
    });
    expect(rows[0]).toMatchObject({
      body: "Fictional launch copy for X, edited.",
      proposedHash: marketingBodyHash("Fictional launch copy for X."),
    });
    expect(rows[1]).toMatchObject({ proposedHash: rows[1]?.bodyHash });
    expect(rows.every((row) => row.blockId === "publish-card" && !row.approvedAt)).toBe(true);
  });

  it("scans authorized api items for delivery and published ones for checks", async () => {
    const { repos } = await setup();
    const api = { status: "authorized" as const, path: "api" as const, destinationId: "c:account" };
    const quiet = new Date(NOW.getTime() - MARKETING_DELIVERY_RESCAN_MS);
    await repos.marketingItems.create(item({ id: "forgotten", ...api, updatedAt: quiet }));
    await repos.marketingItems.create(
      item({ id: "recent", ...api, updatedAt: new Date(quiet.getTime() + 1) }),
    );
    await repos.marketingItems.create(
      item({ id: "due", ...api, scheduledFor: new Date(NOW.getTime() - 1) }),
    );
    await repos.marketingItems.create(
      item({ id: "ahead", ...api, scheduledFor: new Date(NOW.getTime() + 1) }),
    );
    await repos.marketingItems.create(
      item({ id: "browser", ...api, path: "browser", updatedAt: quiet }),
    );
    // A delivery a crash cut short is retried once it is presumed dead, not before.
    const delivering = { ...api, status: "delivering" as const };
    const dead = new Date(NOW.getTime() - DELIVERY_STUCK_MS);
    await repos.marketingItems.create(item({ id: "stuck", ...delivering, updatedAt: dead }));
    await repos.marketingItems.create(
      item({ id: "sending", ...delivering, updatedAt: new Date(dead.getTime() + 1) }),
    );
    await repos.marketingItems.create(
      item({ id: "nowhere", ...delivering, destinationId: undefined, updatedAt: dead }),
    );
    await repos.marketingItems.create(
      item({ id: "checked", status: "published", publishedAt: new Date(NOW.getTime() - 2 * DAY) }),
    );
    // Earliest due first: the check a day ago, the delivery a millisecond ago, the forgotten
    // and the stuck one now.
    expect((await repos.marketingItems.listDue(NOW)).map((entry) => entry.id)).toEqual([
      "checked",
      "due",
      "forgotten",
      "stuck",
    ]);
    expect(nextMarketingScanAt(item({ ...delivering, updatedAt: NOW }))).toEqual(
      new Date(NOW.getTime() + DELIVERY_STUCK_MS),
    );
    expect(nextMarketingScanAt(item({ ...api, updatedAt: NOW }))).toEqual(
      new Date(NOW.getTime() + MARKETING_DELIVERY_RESCAN_MS),
    );
    expect(nextMarketingScanAt(item({ status: "waiting" }))).toBeNull();
  });
});

describe("autopilot items in the ledger", () => {
  const SOCIAL = destinationId("conn-1", "account");
  const BLOG = destinationId("conn-1", "blog");

  const mandate = (over: Partial<StandingGrant> = {}): StandingGrant => ({
    id: "mandate-x",
    botId: "bot",
    scope: "x_posts",
    destinationId: SOCIAL,
    cap: 2,
    expiresAt: new Date(NOW.getTime() + 30 * DAY),
    createdAt: NOW,
    revokedAt: null,
    holdMinutes: 120,
    minGapMinutes: 180,
    feeCapMillicents: 500_000,
    consentVersion: 1,
    ...over,
  });

  /** An autopilot X post waiting in Going out. */
  const queued = (over: Partial<MarketingItem> = {}) =>
    item({
      status: "scheduled",
      path: "api",
      destinationId: SOCIAL,
      grantId: "mandate-x",
      scheduledFor: new Date(NOW.getTime() + 2 * 3_600_000),
      proposedHash: marketingBodyHash("Fictional launch copy."),
      ...over,
    });

  async function ledger() {
    const repos = createMemoryRepos();
    await repos.bots.create({
      id: "bot",
      userId: "owner",
      name: "CMO",
      description: "",
      character: "hush",
      createdAt: NOW,
    });
    const clock = { now: NOW };
    const at = () => clock.now;
    const locks = createBotLocks();
    const hub = createFakeHub(repos, at, { locks });
    const connection = await seedConnection(repos, hub.vault, NOW, {
      botId: "bot",
      userId: "owner",
    });
    const queue = createRecordingQueue();
    const events = createBotEvents(repos.events, repos.bots);
    const deps = { repos, now: at, locks, jobs: queue, connections: hub.deps, events };
    const stored = async (id = "item-1") =>
      (await repos.marketingItems.findById(id)) as MarketingItem;
    return { repos, clock, hub, connection, queue, deps, stored };
  }

  it("keeps a hold code only on a proposal: every move drops it, only a move to proposed sets it", () => {
    const held = item({ status: "proposed", path: "api", needs: "first_post" });
    expect(transitionMarketingItem(held, "authorized", NOW)).not.toHaveProperty("needs");
    expect(transitionMarketingItem(held, "skipped", NOW, { needs: "check" })).not.toHaveProperty(
      "needs",
    );
    const back = returnMarketingItem(queued(), NOW, "paused");
    expect(back).toMatchObject({ status: "proposed", needs: "paused", grantId: "mandate-x" });
    expect(back).not.toHaveProperty("scheduledFor");
    expect(returnMarketingItem(queued(), NOW)).not.toHaveProperty("needs");
    expect(() => returnMarketingItem(held, NOW)).toThrow(MarketingItemTransitionError);
    const handedOff = handoffMarketingItem({ ...held, stoppedAt: NOW });
    expect(handedOff).not.toHaveProperty("needs");
    expect(handedOff).not.toHaveProperty("stoppedAt");
    expect(handedOff).not.toHaveProperty("destinationId");
    // The patch takes the autopilot receipt fields.
    expect(
      transitionMarketingItem(queued({ status: "delivering" }), "published", NOW, {
        remoteId: "1700000000000000001",
        remoteParts: ["1700000000000000002"],
        chargedMillicents: 3_000,
      }),
    ).toMatchObject({ remoteParts: ["1700000000000000002"], chargedMillicents: 3_000 });
  });

  it("scans an autopilot item at its time, or a rescan after a broken attempt", () => {
    const due = new Date(NOW.getTime() + 60_000);
    expect(nextMarketingScanAt(queued({ scheduledFor: due }))).toEqual(due);
    expect(nextMarketingScanAt(queued({ scheduledFor: undefined }))).toEqual(
      new Date(NOW.getTime() + MARKETING_DELIVERY_RESCAN_MS),
    );
    expect(nextMarketingScanAt(queued({ scheduledFor: NOW, deliveryAttempts: 1 }))).toEqual(
      new Date(NOW.getTime() + MARKETING_DELIVERY_RESCAN_MS),
    );
  });

  it("sends an article live only under a live-articles mandate; any other grant drafts it", () => {
    expect(deliversAsDraft({}, null)).toBe(false);
    expect(deliversAsDraft({ grantId: "g" }, { scope: "cms_drafts" })).toBe(true);
    expect(deliversAsDraft({ grantId: "g" }, { scope: "cms_publish" })).toBe(false);
    // A grant that can't be read never makes an article live.
    expect(deliversAsDraft({ grantId: "g" }, null)).toBe(true);
    expect(isGrantMarketingItem({ grantId: "g" })).toBe(true);
  });

  it("puts autopilot fields on the wire only in their valid shapes", () => {
    const proposal = wireMarketingItem(
      item({
        status: "proposed",
        path: "api",
        needs: "budget",
        stoppedAt: NOW,
        chargedMillicents: 1_500,
      }),
    );
    expect(proposal).toMatchObject({
      needs: "budget",
      stoppedAt: NOW.toISOString(),
      chargedMillicents: 1_500,
    });
    expect(MarketingItemSchema.safeParse(proposal).success).toBe(true);
    // A hold code off proposed, a thread's ids off X or past five, never leave.
    const scheduled = wireMarketingItem(queued({ needs: "paused" }));
    expect(scheduled).not.toHaveProperty("needs");
    const thread = (remoteParts: string[], channel: MarketingItem["channel"] = "x") =>
      wireMarketingItem(
        item({
          status: "published",
          channel,
          remoteId: "1700000000000000001",
          remoteParts,
          takenDownAt: NOW,
        }),
      );
    expect(thread(["1", "2"])).toMatchObject({
      remoteParts: ["1", "2"],
      takenDownAt: NOW.toISOString(),
    });
    expect(thread([])).toMatchObject({ remoteParts: [] });
    expect(thread(["1", "2", "3", "4", "5", "6"])).not.toHaveProperty("remoteParts");
    expect(thread(["1", " "])).not.toHaveProperty("remoteParts");
    expect(thread(["1"], "linkedin")).not.toHaveProperty("remoteParts");
    for (const wire of [scheduled, thread(["1"]), thread([]), thread(["1"], "linkedin")]) {
      expect(MarketingItemSchema.safeParse(wire).success).toBe(true);
    }
  });

  it("stop: an autopilot item goes back to Needs you held stopped; only Going out can stop", async () => {
    const t = await ledger();
    await t.repos.standingGrants.create(mandate());
    await t.repos.marketingItems.create(queued());
    const input = { userId: "owner", botId: "bot", id: "item-1", version: 1 };
    const stopped = await stopMarketingItem(t.deps, input);
    expect(stopped).toMatchObject({
      status: "proposed",
      needs: "stopped",
      stoppedAt: NOW,
      grantId: "mandate-x",
      version: 2,
    });
    expect(stopped).not.toHaveProperty("scheduledFor");
    await expect(stopMarketingItem(t.deps, { ...input, version: 2 })).rejects.toBeInstanceOf(
      MarketingItemTransitionError,
    );
    await expect(stopMarketingItem(t.deps, input)).rejects.toBeInstanceOf(
      MarketingItemConflictError,
    );
    await expect(stopMarketingItem(t.deps, { ...input, userId: "someone" })).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
  });

  it("stop: the third under one mandate within a week sends X back to Ask; earlier ones don't count", async () => {
    const t = await ledger();
    const renewed = new Date(NOW.getTime() - DAY);
    await t.repos.standingGrants.create(mandate({ createdAt: renewed }));
    // Stopped before this mandate began: not counted.
    await t.repos.marketingItems.create(
      item({
        id: "old",
        status: "proposed",
        path: "api",
        stoppedAt: new Date(renewed.getTime() - 1),
      }),
    );
    for (const id of ["s1", "s2", "s3", "waiting"]) {
      await t.repos.marketingItems.create(queued({ id }));
    }
    const stop = (id: string) =>
      stopMarketingItem(t.deps, { userId: "owner", botId: "bot", id, version: 1 });
    await stop("s1");
    await stop("s2");
    expect((await t.repos.standingGrants.findById("bot", "mandate-x"))?.revokedAt).toBeNull();
    await stop("s3");
    expect(await t.repos.standingGrants.findById("bot", "mandate-x")).toMatchObject({
      revokedAt: NOW,
      pauseReason: "stops",
    });
    const rest = await t.stored("waiting");
    expect(rest.status).toBe("proposed");
    expect(rest.needs).toBeUndefined();
  });

  it("retry: a failed autopilot item goes again as the owner's tap; a drafts grant's stays its grant's", async () => {
    const t = await ledger();
    await t.repos.standingGrants.create(mandate());
    await t.repos.standingGrants.create({
      id: "drafts-1",
      botId: "bot",
      scope: "cms_drafts",
      destinationId: BLOG,
      cap: 3,
      expiresAt: new Date(NOW.getTime() + 7 * DAY),
      createdAt: NOW,
      revokedAt: null,
    });
    const failed = (id: string, over: Partial<MarketingItem>) =>
      transitionMarketingItem(queued({ id, status: "delivering", ...over }), "failed", NOW, {
        failure: "network",
      });
    await t.repos.marketingItems.create(failed("sent", {}));
    await t.repos.marketingItems.create(
      failed("draft", {
        kind: "article",
        channel: "cms",
        destinationId: BLOG,
        grantId: "drafts-1",
      }),
    );
    const later = new Date(NOW.getTime() + 60_000);
    t.clock.now = later;
    const retry = (id: string) =>
      retryMarketingItem(t.deps, { userId: "owner", botId: "bot", id, version: 1 });
    // It skips the gate's spacing and fee check, so it is the owner's send, never autopilot's.
    expect(await retry("sent")).toMatchObject({
      status: "authorized",
      grantId: "mandate-x",
      approvedAt: later,
    });
    const draft = await retry("draft");
    expect(draft).toMatchObject({ status: "authorized", grantId: "drafts-1" });
    expect(draft).not.toHaveProperty("approvedAt");
  });

  it("post now: an autopilot item goes at once as the owner's approval", async () => {
    const t = await ledger();
    await t.repos.standingGrants.create(mandate());
    await t.repos.marketingItems.create(queued());
    const sent = await postNowMarketingItem(t.deps, {
      userId: "owner",
      botId: "bot",
      id: "item-1",
      version: 1,
    });
    expect(sent).toMatchObject({ status: "authorized", approvedAt: NOW, grantId: "mandate-x" });
    expect(sent).not.toHaveProperty("scheduledFor");
    expect(t.queue.jobs).toEqual([
      { name: "publish.deliver", payload: { botId: "bot", itemId: "item-1" } },
    ]);
    await expect(
      postNowMarketingItem(t.deps, { userId: "owner", botId: "bot", id: "item-1", version: 2 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    // Sent by the owner, it now satisfies the first-post rule; an autopilot send never does.
    await t.repos.marketingItems.create(
      queued({ id: "auto", status: "published", publishedAt: NOW }),
    );
    expect(await t.repos.marketingItems.hasOwnerPublished("bot", "x")).toBe(false);
    await t.repos.marketingItems.update({ ...sent, status: "published", publishedAt: NOW });
    expect(await t.repos.marketingItems.hasOwnerPublished("bot", "x")).toBe(true);
  });

  it("edit: an autopilot item stays in Going out at its time, under its grant", async () => {
    const t = await ledger();
    const row = queued();
    await t.repos.marketingItems.create(row);
    const edited = await editMarketingItem(t.deps, {
      userId: "owner",
      botId: "bot",
      id: "item-1",
      version: 1,
      body: "Fictional launch copy, tightened.",
    });
    expect(edited).toMatchObject({
      status: "scheduled",
      scheduledFor: row.scheduledFor,
      grantId: "mandate-x",
      bodyHash: marketingBodyHash("Fictional launch copy, tightened."),
      proposedHash: marketingBodyHash("Fictional launch copy."),
    });
  });

  it("a page write: the owner's edit carries a queued article on at its time; the bot's makes it stale", async () => {
    const t = await ledger();
    const bound = {
      kind: "article" as const,
      channel: "cms" as const,
      destinationId: BLOG,
      grantId: "mandate-cms",
      pageId: "page-1",
      revision: 1,
    };
    await t.repos.marketingItems.create(queued({ ...bound, id: "owned" }));
    await t.repos.marketingItems.create(queued({ ...bound, id: "rewritten" }));
    const page = {
      id: "page-1",
      revision: 2,
      body: "The owner's article.",
      updatedBy: "owner" as const,
    };
    expect(await markMarketingItemsStale(t.deps, "bot", page)).toBe(2);
    expect(await t.stored("owned")).toMatchObject({
      status: "scheduled",
      body: "The owner's article.",
      revision: 2,
      proposedHash: marketingBodyHash("Fictional launch copy."),
    });
    await markMarketingItemsStale(t.deps, "bot", { ...page, revision: 3, updatedBy: "bot" });
    expect((await t.stored("owned")).status).toBe("stale");
    // A held proposal the bot rewrote can't lift on its own any more: its copy needs a check.
    await t.repos.marketingItems.create(
      item({
        ...bound,
        id: "held",
        status: "proposed",
        path: "api",
        revision: 3,
        needs: "first_post",
      }),
    );
    await markMarketingItemsStale(t.deps, "bot", { ...page, revision: 4, updatedBy: "bot" });
    expect(await t.stored("held")).toMatchObject({
      status: "proposed",
      needs: "check",
      revision: 4,
    });
    await markMarketingItemsStale(t.deps, "bot", { ...page, revision: 5, updatedBy: "owner" });
    expect(await t.stored("held")).toMatchObject({ needs: "check", revision: 5 });
  });

  it("take down: an X thread loses its replies from the last, then its head", async () => {
    const t = await ledger();
    const thread = item({
      status: "published",
      path: "api",
      destinationId: SOCIAL,
      body: `${"a".repeat(270)}.\n\n${"b".repeat(270)}.\n\n${"c".repeat(40)}.`,
      remoteId: "1700000000000000001",
      remoteParts: ["1700000000000000002", "1700000000000000003"],
      publishedAt: NOW,
    });
    await t.repos.marketingItems.create(thread);
    const down = await takeDownMarketingItem(t.deps, {
      userId: "owner",
      botId: "bot",
      id: "item-1",
      version: 1,
    });
    expect(t.hub.social.removed).toEqual([
      "1700000000000000003",
      "1700000000000000002",
      "1700000000000000001",
    ]);
    expect(down).toMatchObject({ status: "removed", takenDownAt: NOW });
    await expect(
      takeDownMarketingItem(t.deps, { userId: "owner", botId: "bot", id: "item-1", version: 2 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
  });

  it("take down: a live article goes back to draft; a thread without its ids, or a CMS that can't, is refused", async () => {
    const t = await ledger();
    await t.repos.marketingItems.create(
      item({
        status: "published",
        kind: "article",
        channel: "cms",
        path: "api",
        destinationId: BLOG,
        remoteId: "post-9",
        publishedAt: NOW,
      }),
    );
    expect(
      await takeDownMarketingItem(t.deps, {
        userId: "owner",
        botId: "bot",
        id: "item-1",
        version: 1,
      }),
    ).toMatchObject({ status: "removed", takenDownAt: NOW });
    expect(t.hub.cms.unpublished).toEqual(["blog:post-9"]);
    // A slice-1 thread: its replies' ids were never kept.
    await t.repos.marketingItems.create(
      item({
        id: "old-thread",
        status: "published",
        path: "api",
        destinationId: SOCIAL,
        body: `${"a".repeat(270)}.\n\n${"b".repeat(100)}.`,
        remoteId: "1700000000000000001",
      }),
    );
    expect(canTakeDownMarketingItem((await t.stored("old-thread"))!)).toBe(false);
    await expect(
      takeDownMarketingItem(t.deps, {
        userId: "owner",
        botId: "bot",
        id: "old-thread",
        version: 1,
      }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    // A Notion page can't be unpublished.
    await seedConnection(t.repos, t.hub.vault, NOW, {
      id: "conn-notion",
      botId: "bot",
      userId: "owner",
      provider: "notion",
      destinations: [{ target: "db", kind: "cms" }],
    });
    await t.repos.marketingItems.create(
      item({
        id: "notion",
        status: "published",
        kind: "article",
        channel: "cms",
        path: "api",
        destinationId: destinationId("conn-notion", "db"),
        remoteId: "page-1",
      }),
    );
    await expect(
      takeDownMarketingItem(t.deps, { userId: "owner", botId: "bot", id: "notion", version: 1 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
  });

  it("take down: fails with a reason only, reconnect for auth, provider for the rest", async () => {
    const cases: [Error | null, "auth" | "provider", boolean][] = [
      [new DeliveryError("auth"), "auth", true],
      [new DeliveryError("rate_limit"), "provider", false],
      [new DeliveryError("provider"), "provider", false],
      [null, "auth", false],
    ];
    for (const [error, reason, expired] of cases) {
      const t = await ledger();
      await t.repos.marketingItems.create(
        item({
          status: "published",
          path: "api",
          destinationId: SOCIAL,
          remoteId: "1700000000000000001",
        }),
      );
      if (error) t.hub.social.removeFails = error;
      else await t.repos.connections.update({ ...t.connection, status: "expired" });
      const failure = await takeDownMarketingItem(t.deps, {
        userId: "owner",
        botId: "bot",
        id: "item-1",
        version: 1,
      }).catch((caught: unknown) => caught);
      expect(failure, reason).toBeInstanceOf(TakeDownError);
      expect((failure as TakeDownError).reason).toBe(reason);
      expect((failure as Error).message).toBe(`Take down failed: ${reason}`);
      expect((await t.stored()).status).toBe("published");
      if (expired) {
        expect((await t.repos.connections.findById("bot", "conn-1"))?.status).toBe("expired");
      }
    }
    const t = await ledger();
    await t.repos.marketingItems.create(
      item({
        status: "published",
        path: "api",
        destinationId: SOCIAL,
        remoteId: "1700000000000000001",
      }),
    );
    await expect(
      takeDownMarketingItem(
        { ...t.deps, connections: null },
        { userId: "owner", botId: "bot", id: "item-1", version: 1 },
      ),
    ).rejects.toMatchObject({ reason: "provider" });
  });

  it("grants: lists card grants only, and revoking a mandate hands its queue back", async () => {
    const t = await ledger();
    const card: StandingGrant = {
      id: "card",
      botId: "bot",
      scope: "cms_drafts",
      destinationId: BLOG,
      cap: 1,
      expiresAt: new Date(NOW.getTime() + DAY),
      createdAt: NOW,
      revokedAt: null,
    };
    await t.repos.standingGrants.create(card);
    await t.repos.standingGrants.create(mandate({ pausedAt: NOW, pauseReason: "refused" }));
    const listed = await listStandingGrants(t.deps, { userId: "owner", botId: "bot" });
    expect(listed.map((grant) => grant.id)).toEqual(["card"]);
    const wire = wireStandingGrant((await t.repos.standingGrants.findById("bot", "mandate-x"))!);
    expect(wire).toMatchObject({
      scope: "x_posts",
      holdMinutes: 120,
      minGapMinutes: 180,
      feeCapMillicents: 500_000,
      pausedAt: NOW.toISOString(),
      pauseReason: "refused",
      consentVersion: 1,
    });
    expect(StandingGrantSchema.safeParse(wire).success).toBe(true);
    await t.repos.marketingItems.create(queued());
    const revoked = await revokeStandingGrant(t.deps, {
      userId: "owner",
      botId: "bot",
      id: "mandate-x",
    });
    expect(revoked).toMatchObject({ revokedAt: NOW, pauseReason: "refused", holdMinutes: 120 });
    expect(await t.stored()).toMatchObject({ status: "proposed", grantId: "mandate-x" });
    expect((await t.stored()).needs).toBeUndefined();
    // A card grant's revoke touches nothing else.
    expect(
      await revokeStandingGrant(t.deps, { userId: "owner", botId: "bot", id: "card" }),
    ).toEqual({
      ...card,
      revokedAt: NOW,
    });
  });

  it("goingOut carries autopilot items and needsYou their hold codes", async () => {
    const t = await ledger();
    await t.repos.marketingItems.create(queued({ id: "out" }));
    await t.repos.marketingItems.create(
      item({
        id: "held",
        status: "proposed",
        path: "api",
        destinationId: SOCIAL,
        needs: "sensitive",
      }),
    );
    const feed = await marketingFeed(t.deps, { userId: "owner", botId: "bot" });
    expect(feed.goingOut.map((row) => row.id)).toEqual(["out"]);
    expect(feed.needsYou.map((row) => wireMarketingItem(row).needs)).toEqual(["sensitive"]);
  });
});

describe("growth loop in the ledger", () => {
  const plan: WeeklyPlan = {
    weekOf: "2026-10-12",
    cadence: { x: 14, linkedin: 3, cms: 2 },
    topics: ["Setup in five minutes", "Pricing clarity"],
    experiment: {
      channel: "x",
      change: "Post at 8:30 AM instead of noon",
      startsOn: "2026-10-12",
      endsOn: "2026-10-18",
    },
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
    ],
    tried: {
      channel: "x",
      change: "Open each post with a question",
      startsOn: "2026-09-28",
      endsOn: "2026-10-04",
      baseline: 0.026,
      verdict: "better",
      rate: 0.036,
      posts: 12,
    },
    learned: "Questions draw replies; links in the first post don't.",
  };
  const row = (over: Partial<MarketingAutopilot> = {}): MarketingAutopilot => ({
    botId: "bot",
    pausedAt: null,
    quietFrom: QUIET_FROM_DEFAULT,
    quietTo: QUIET_TO_DEFAULT,
    discloseAi: false,
    version: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  });
  const wire = (feed: Awaited<ReturnType<typeof marketingFeed>>) => ({
    ...feed,
    waiting: feed.waiting.map(wireMarketingItem),
    needsYou: feed.needsYou.map(wireMarketingItem),
    goingOut: feed.goingOut.map(wireMarketingItem),
    shipped: feed.shipped.map(wireMarketingItem),
  });

  it("keeps each applied fix's change on its row, as the card showed it", () => {
    const apply = validateMarketingAnswer(fixesBlock, {
      blockId: "fixes-card",
      version: 1,
      action: "apply",
      selectedIds: ["f1", "f2"],
    })!;
    const items = marketingItemsFromResponse({
      botId: "bot",
      blockId: "fixes-card",
      response: apply,
      now: NOW,
    });
    expect(items.map((entry) => entry.fix)).toEqual([
      {
        kind: "title",
        before: "Pricing",
        after: "Pricing – Fictional Planner",
        why: "Names the product",
      },
      { kind: "h1", before: "Welcome", after: "Plan the week", why: "Says what it does" },
    ]);
    for (const entry of items) {
      const wired = wireMarketingItem(entry);
      expect(wired.fix).toEqual(entry.fix);
      expect(MarketingItemSchema.safeParse(wired).success).toBe(true);
    }
    // Publish rows never carry one.
    const rows = marketingItemsFromResponse({
      botId: "bot",
      blockId: "publish-card",
      response: authorize,
      now: NOW,
    });
    expect(rows.some((entry) => "fix" in entry)).toBe(false);
  });

  it("puts a fix on the wire only on a fix row and only in its shape", () => {
    const change = { kind: "meta" as const, before: "Old", after: "New", why: "Clearer" };
    const fixRow = item({ kind: "fix", channel: "site", url: "https://example.com/", fix: change });
    expect(wireMarketingItem(fixRow).fix).toEqual(change);
    // Any other kind drops it, so a stray value never reaches an older reader.
    const post = wireMarketingItem(item({ fix: change }));
    expect(post).not.toHaveProperty("fix");
    expect(MarketingItemSchema.safeParse(post).success).toBe(true);
    // Out of shape (a kind no reader knows, a blank value): dropped, and the row still reads.
    for (const odd of [
      { ...change, kind: "favicon" },
      { ...change, after: " " },
      { ...change, before: "b".repeat(1001) },
    ]) {
      const wired = wireMarketingItem({ ...fixRow, fix: odd as typeof change });
      expect(wired).not.toHaveProperty("fix");
      expect(MarketingItemSchema.safeParse(wired).success).toBe(true);
    }
    // Without a fix at all, a fix row is as before.
    const { fix: _fix, ...bare } = fixRow;
    expect(wireMarketingItem(bare)).not.toHaveProperty("fix");
  });

  it("stores a fix row's change and reads it back from the ledger", async () => {
    const { repos } = await setup();
    const apply = validateMarketingAnswer(fixesBlock, {
      blockId: "fixes-card",
      version: 1,
      action: "apply",
      selectedIds: ["f1"],
    })!;
    const [created] = marketingItemsFromResponse({
      botId: "bot",
      blockId: "fixes-card",
      response: apply,
      now: NOW,
    });
    await repos.marketingItems.create(created!);
    const stored = await repos.marketingItems.findById(created!.id);
    expect(stored?.fix).toEqual(created!.fix);
    expect(wireMarketingItem(stored!).fix).toEqual(created!.fix);
  });

  it("carries the last review and its plan in the Feed, absent before the first", async () => {
    const { repos, deps } = await setup();
    const before = await marketingFeed(deps, { userId: "owner", botId: "bot" });
    expect(before).not.toHaveProperty("review");
    expect(before).not.toHaveProperty("plan");
    expect(MarketingFeedSchema.safeParse(wire(before)).success).toBe(true);
    await repos.marketingAutopilot.save(row({ plan, review }), null);
    const feed = await marketingFeed(deps, { userId: "owner", botId: "bot" });
    expect(feed.review).toEqual(review);
    expect(feed.plan).toEqual(plan);
    const parsed = MarketingFeedSchema.safeParse(wire(feed));
    expect(parsed.success).toBe(true);
    expect(parsed.data?.review).toEqual(review);
    expect(parsed.data?.plan).toEqual(plan);
  });

  it("leaves out a stored plan or review that fails its schema, and the Feed still reads", async () => {
    const { repos, deps } = await setup();
    await repos.marketingItems.create(item({ id: "w1" }));
    const badReview = { ...review, weekOf: "5 Oct" } as unknown as WeeklyReview;
    const badPlan = { ...plan, topics: [] } as unknown as WeeklyPlan;
    // As a store that hands back its JSON unchecked would.
    const unchecked = {
      ...deps,
      repos: {
        ...repos,
        marketingAutopilot: {
          ...repos.marketingAutopilot,
          find: async () => row({ version: 1, plan: badPlan, review: badReview }),
        },
      },
    };
    const feed = await marketingFeed(unchecked, { userId: "owner", botId: "bot" });
    expect(feed).not.toHaveProperty("review");
    expect(feed).not.toHaveProperty("plan");
    expect(feed.needsYou.map((entry) => entry.id)).toEqual(["w1"]);
    expect(MarketingFeedSchema.safeParse(wire(feed)).success).toBe(true);
    // One bad half never hides the good one.
    const half = {
      ...unchecked,
      repos: {
        ...unchecked.repos,
        marketingAutopilot: {
          ...repos.marketingAutopilot,
          find: async () => row({ version: 1, plan, review: badReview }),
        },
      },
    };
    const mixed = await marketingFeed(half, { userId: "owner", botId: "bot" });
    expect(mixed.plan).toEqual(plan);
    expect(mixed).not.toHaveProperty("review");
    // The memory store reads the same way: an invalid review is absent there too.
    await repos.marketingAutopilot.save(row({ plan, review: badReview }), null);
    const stored = await marketingFeed(deps, { userId: "owner", botId: "bot" });
    expect(stored.plan).toEqual(plan);
    expect(stored).not.toHaveProperty("review");
  });
});
