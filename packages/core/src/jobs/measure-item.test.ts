import { X_READ_MILLICENTS } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { MarketingItem, StandingGrant } from "../domain.js";
import { DeliveryError } from "../errors.js";
import type { JobDeps } from "../jobs.js";
import { createMemoryRepos } from "../memory.js";
import { MarketingItemConflictError } from "../repos.js";
import {
  livenessOf,
  MEASURE_ITEM_BYTES,
  MEASURE_ITEM_TIMEOUT_MS,
  measureItemJob,
} from "./measure-item.js";
import {
  createFakeHub,
  createFakeSafeFetch,
  createTestItemRepo,
  seedConnection,
  testItem,
} from "./test-support.js";

const PUBLISHED = new Date("2026-10-01T09:00:00.000Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(PUBLISHED.getTime() + days * DAY);
const X_URL = "https://x.com/i/status/1234567890";

function setup(items: MarketingItem[], routes: Parameters<typeof createFakeSafeFetch>[0] = {}) {
  const marketingItems = createTestItemRepo();
  const fetch = createFakeSafeFetch(routes);
  const clock = { now: at(1) };
  const deps: JobDeps = {
    repos: { ...createMemoryRepos(), marketingItems },
    now: () => clock.now,
    fetch,
  };
  return {
    deps,
    fetch,
    clock,
    ready: Promise.all(items.map((item) => marketingItems.create(item))),
    item: (id = "item-1") => marketingItems.findById(id),
  };
}

describe("measureItemJob", () => {
  it("records a live check with the bounded fetch and verifies the item", async () => {
    const t = setup([testItem()], { [X_URL]: "<html>the post</html>" });
    await t.ready;
    await measureItemJob(t.deps, { botId: "bot-1", itemId: "item-1" });
    expect(t.fetch.calls).toEqual([
      { url: X_URL, options: { maxBytes: MEASURE_ITEM_BYTES, timeoutMs: MEASURE_ITEM_TIMEOUT_MS } },
    ]);
    expect(await t.item()).toMatchObject({
      status: "published",
      checks: [{ at: at(1), state: "live" }],
      verifiedAt: at(1),
      updatedAt: at(1),
      version: 2,
    });
  });

  it("moves a 404 or 410 destination to removed without touching verifiedAt", async () => {
    for (const status of [404, 410]) {
      const t = setup([testItem({ verifiedAt: PUBLISHED })], { [X_URL]: { status, text: "" } });
      await t.ready;
      await measureItemJob(t.deps, { botId: "bot-1", itemId: "item-1" });
      expect(await t.item()).toMatchObject({
        status: "removed",
        checks: [{ at: at(1), state: "removed" }],
        verifiedAt: PUBLISHED,
      });
    }
  });

  it("reads a channel's own gone markers on a 200 page", async () => {
    const reddit = testItem({ id: "r", channel: "reddit", remoteId: "abc123/def456" });
    const story = testItem({ id: "h", channel: "hacker_news", remoteId: "41000000" });
    const t = setup([reddit, story], {
      "https://www.reddit.com/comments/abc123/_/def456": "<p>[removed]</p>",
      "https://news.ycombinator.com/item?id=41000000": "No such item.",
    });
    await t.ready;
    await measureItemJob(t.deps, { botId: "bot-1", itemId: "r" });
    await measureItemJob(t.deps, { botId: "bot-1", itemId: "h" });
    expect((await t.item("r"))?.status).toBe("removed");
    expect((await t.item("h"))?.status).toBe("removed");
    expect(
      await livenessOf(
        createFakeSafeFetch({ [X_URL]: "we deleted the old [removed] copy" }),
        testItem(),
      ),
    ).toBe("live");
  });

  it("records unknown for errors, other statuses, refused and underivable destinations", async () => {
    const site = testItem({
      id: "s",
      channel: "site",
      remoteId: undefined,
      url: "http://10.0.0.1/post",
    });
    const mail = testItem({ id: "m", channel: "mail", remoteId: undefined });
    const down = testItem({ id: "d", remoteId: "500" });
    const broken = testItem({ id: "b", remoteId: "777" });
    const t = setup([site, mail, down, broken], {
      "https://x.com/i/status/500": { status: 503, text: "later" },
      "https://x.com/i/status/777": { error: new Error("boom") },
    });
    await t.ready;
    for (const id of ["s", "m", "d", "b"]) {
      await measureItemJob(t.deps, { botId: "bot-1", itemId: id });
      expect(await t.item(id)).toMatchObject({
        status: "published",
        checks: [{ at: at(1), state: "unknown" }],
      });
      expect(await t.item(id)).not.toHaveProperty("verifiedAt");
    }
    // Refused and underivable destinations are never fetched.
    expect(t.fetch.calls.map((call) => call.url)).toEqual([
      "https://x.com/i/status/500",
      "https://x.com/i/status/777",
    ]);
  });

  it("checks a day, a week and a month after publishing, and only once per due date", async () => {
    const t = setup([testItem()], { [X_URL]: "up" });
    await t.ready;
    const run = () => measureItemJob(t.deps, { botId: "bot-1", itemId: "item-1" });
    t.clock.now = at(0.5);
    await run();
    expect(t.fetch.calls).toHaveLength(0);
    t.clock.now = at(1);
    await run();
    await run();
    expect(t.fetch.calls).toHaveLength(1);
    t.clock.now = at(3);
    await run();
    expect(t.fetch.calls).toHaveLength(1);
    t.clock.now = at(7);
    await run();
    t.clock.now = at(30);
    await run();
    t.clock.now = at(60);
    await run();
    expect(t.fetch.calls).toHaveLength(3);
    expect((await t.item())?.checks.map((check) => check.at)).toEqual([at(1), at(7), at(30)]);
    expect((await t.item())?.version).toBe(4);
  });

  it("expires a post after three days, anything else after seven, and leaves younger ones", async () => {
    const open = { remoteId: undefined };
    const post = testItem({ ...open, id: "post", status: "waiting", createdAt: at(-3) });
    const recent = testItem({ ...open, id: "recent", status: "proposed", createdAt: at(-2) });
    const article = (id: string, createdAt: Date) =>
      testItem({ ...open, id, kind: "article", channel: "cms", status: "waiting", createdAt });
    const old = article("old", at(-8));
    const proposed = testItem({
      ...open,
      id: "p",
      kind: "article",
      channel: "cms",
      status: "proposed",
      createdAt: at(-7),
    });
    const fresh = article("f", at(-5));
    const t = setup([post, recent, old, proposed, fresh]);
    await t.ready;
    t.clock.now = at(0);
    for (const id of ["post", "recent", "old", "p", "f"])
      await measureItemJob(t.deps, { botId: "bot-1", itemId: id });
    expect((await t.item("post"))?.status).toBe("expired");
    expect(await t.item("recent")).toMatchObject({ status: "proposed", version: 1 });
    expect((await t.item("old"))?.status).toBe("expired");
    expect((await t.item("p"))?.status).toBe("expired");
    expect(await t.item("f")).toMatchObject({ status: "waiting", version: 1 });
    expect(t.fetch.calls).toHaveLength(0);
  });

  it("ignores missing, foreign and unpublished items", async () => {
    const t = setup([testItem(), testItem({ id: "a", status: "authorized" })]);
    await t.ready;
    await measureItemJob(t.deps, { botId: "bot-1" });
    await measureItemJob(t.deps, { botId: "bot-1", itemId: "nope" });
    await measureItemJob(t.deps, { botId: "bot-2", itemId: "item-1" });
    await measureItemJob(t.deps, { botId: "bot-1", itemId: "a" });
    expect(t.fetch.calls).toHaveLength(0);
    expect((await t.item())?.version).toBe(1);
    expect((await t.item("a"))?.version).toBe(1);
  });

  it("lets a concurrent write win and surfaces any other storage error", async () => {
    const t = setup([testItem()], { [X_URL]: "up" });
    await t.ready;
    const update = vi
      .spyOn(t.deps.repos.marketingItems, "update")
      .mockRejectedValueOnce(new MarketingItemConflictError());
    await expect(
      measureItemJob(t.deps, { botId: "bot-1", itemId: "item-1" }),
    ).resolves.toBeUndefined();
    update.mockRejectedValueOnce(new Error("storage"));
    await expect(measureItemJob(t.deps, { botId: "bot-1", itemId: "item-1" })).rejects.toThrow(
      "storage",
    );
  });
});

describe("measureItemJob under autopilot", () => {
  const SOCIAL = "conn-1:account";
  const mandate: StandingGrant = {
    id: "mandate-x",
    botId: "bot-1",
    scope: "x_posts",
    destinationId: SOCIAL,
    cap: 2,
    expiresAt: at(30),
    createdAt: PUBLISHED,
    revokedAt: null,
    holdMinutes: 120,
    minGapMinutes: 180,
    feeCapMillicents: 500_000,
    consentVersion: 1,
  };

  async function hubSetup(over: Partial<MarketingItem> = {}) {
    const repos = createMemoryRepos();
    const clock = { now: at(1) };
    const now = () => clock.now;
    const hub = createFakeHub(repos, now);
    const connection = await seedConnection(repos, hub.vault, PUBLISHED);
    await repos.standingGrants.create(mandate);
    const fetch = createFakeSafeFetch({ [X_URL]: "<html>the post</html>" });
    const deps: JobDeps = { repos, now, fetch, connections: hub.deps };
    const item = testItem({ path: "api", destinationId: SOCIAL, grantId: "mandate-x", ...over });
    await repos.marketingItems.create(item);
    const measure = () => measureItemJob(deps, { botId: "bot-1", itemId: "item-1" });
    const stored = async () => (await repos.marketingItems.findById("item-1")) as MarketingItem;
    const grant = async () =>
      (await repos.standingGrants.findById("bot-1", "mandate-x")) as StandingGrant;
    return { repos, hub, connection, fetch, deps, clock, measure, stored, grant };
  }

  it("reads an autopilot X post's numbers through the API, never the public page, and charges the read", async () => {
    const t = await hubSetup();
    await t.measure();
    expect(t.fetch.calls).toEqual([]);
    expect(t.hub.social.reads).toEqual([{ method: "metrics", remoteId: "1234567890" }]);
    expect(await t.stored()).toMatchObject({
      status: "published",
      checks: [{ at: at(1), state: "live" }],
      verifiedAt: at(1),
      metrics: [{ at: at(1), source: "x", values: { impressions: 120, engagements: 6 } }],
      chargedMillicents: X_READ_MILLICENTS,
    });
  });

  it("asks verify when there are no numbers, and pauses the mandate on a removal", async () => {
    const live = await hubSetup({ chargedMillicents: 1_500 });
    live.hub.social.metricsAnswer = null;
    await live.measure();
    expect(live.hub.social.reads.map((read) => read.method)).toEqual(["metrics", "verify"]);
    expect(await live.stored()).toMatchObject({
      checks: [{ state: "live" }],
      chargedMillicents: 1_500 + 2 * X_READ_MILLICENTS,
    });
    const gone = await hubSetup();
    const queued = testItem({
      id: "next",
      status: "scheduled",
      path: "api",
      destinationId: SOCIAL,
      grantId: "mandate-x",
      scheduledFor: at(2),
      remoteId: undefined,
      publishedAt: undefined,
    });
    await gone.repos.marketingItems.create(queued);
    gone.hub.social.metricsAnswer = null;
    gone.hub.social.verifyAnswer = "removed";
    await gone.measure();
    expect(await gone.stored()).toMatchObject({
      status: "removed",
      checks: [{ state: "removed" }],
    });
    expect(await gone.grant()).toMatchObject({ pausedAt: at(1), pauseReason: "removed" });
    expect(await gone.repos.marketingItems.findById("next")).toMatchObject({
      status: "proposed",
      needs: "paused",
    });
    // A verify that couldn't tell is no paid answer.
    const unsure = await hubSetup();
    unsure.hub.social.metricsAnswer = null;
    unsure.hub.social.verifyAnswer = "unknown";
    await unsure.measure();
    expect(await unsure.stored()).toMatchObject({
      checks: [{ state: "unknown" }],
      chargedMillicents: X_READ_MILLICENTS,
    });
  });

  it("still charges a paid read when another write won the row meanwhile", async () => {
    const t = await hubSetup({ chargedMillicents: 1_500 });
    const read = t.hub.social.metrics?.bind(t.hub.social);
    if (!read) throw new Error("No metrics");
    t.hub.social.metrics = async (input) => {
      // Another write lands while X answers (an owner's take down, say).
      const row = await t.stored();
      await t.repos.marketingItems.update({ ...row, updatedAt: at(1) });
      return read(input);
    };
    await t.measure();
    const row = await t.stored();
    // The check gave way to that write; the read X answered is still on the fee ledger.
    expect(row.checks).toEqual([]);
    expect(row.chargedMillicents).toBe(1_500 + X_READ_MILLICENTS);
  });

  it("records a read that failed as unknown: no breaker and no charge", async () => {
    for (const reason of ["rate_limit", "provider", "auth"] as const) {
      const t = await hubSetup();
      t.hub.social.metricsAnswer = () => {
        throw new DeliveryError(reason);
      };
      await t.measure();
      const row = await t.stored();
      expect(row.checks, reason).toEqual([{ at: at(1), state: "unknown" }]);
      expect(row.chargedMillicents, reason).toBeUndefined();
      expect((await t.grant()).pausedAt, reason).toBeUndefined();
      // A refused token expires the connection, as any call does.
      expect((await t.repos.connections.findById("bot-1", "conn-1"))?.status, reason).toBe(
        reason === "auth" ? "expired" : "connected",
      );
    }
  });

  it("keeps the public check for the owner's own X posts, LinkedIn, and a disconnected account", async () => {
    const cases: [string, Partial<MarketingItem>, string][] = [
      ["owner approved", { approvedAt: PUBLISHED }, X_URL],
      [
        "linkedin",
        { channel: "linkedin", remoteId: "urn:li:share:123", grantId: undefined },
        "https://www.linkedin.com/feed/update/urn:li:share:123",
      ],
    ];
    for (const [name, over, url] of cases) {
      const t = await hubSetup(over);
      t.fetch.set(url, "<html>the post</html>");
      await t.measure();
      expect(t.hub.social.reads, name).toEqual([]);
      expect(
        t.fetch.calls.map((call) => call.url),
        name,
      ).toEqual([url]);
      expect((await t.stored()).chargedMillicents, name).toBeUndefined();
    }
    const t = await hubSetup();
    await t.repos.connections.update({ ...t.connection, status: "expired" });
    await t.measure();
    expect(t.hub.social.reads).toEqual([]);
    expect(t.fetch.calls.map((call) => call.url)).toEqual([X_URL]);
  });

  it("pauses the mandate when the public check finds a post at its destination removed", async () => {
    const t = await hubSetup({ approvedAt: PUBLISHED });
    t.fetch.set(X_URL, { status: 404, text: "" });
    await t.measure();
    expect(await t.stored()).toMatchObject({ status: "removed" });
    expect(await t.grant()).toMatchObject({ pauseReason: "removed" });
  });
});
