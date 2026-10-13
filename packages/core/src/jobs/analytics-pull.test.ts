import { CMO_PAGE_TITLES, campaignTag, destinationId } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { cmoPageId } from "../cmo-structure.js";
import type { MarketingItem } from "../domain.js";
import { DeliveryError } from "../errors.js";
import type { AnalyticsRow } from "../integrations/index.js";
import { encodeConnectionToken } from "../integrations/index.js";
import { createTestOAuthClient, TEST_CODE } from "../integrations/test-support.js";
import type { JobDeps } from "../jobs.js";
import { createMemoryRepos } from "../memory.js";
import { createCodeVerifier } from "../oauth-state.js";
import { seedEntitlement } from "../test-support.js";
import {
  ANALYTICS_METRICS_SOURCE,
  analyticsPullJob,
  analyticsRange,
  MARKETING_MEASURE_KEEP_DAYS,
  nextAnalyticsAt,
  RESULTS_SEARCH_HEADING,
  RESULTS_TRAFFIC_HEADING,
  sumRows,
} from "./analytics-pull.js";
import type { FakeAnalytics } from "./test-support.js";
import {
  createFakeAnalytics,
  createFakeHub,
  createFakeSafeFetch,
  seedConnection,
  testItem,
} from "./test-support.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const DAY = 86_400_000;
const RESULTS = `Supplied aggregate results and the next experiment; never event-level data.

## Aggregate results

No results supplied.

## Next experiment

Choose one change.
`;

async function setup(
  options: { google?: boolean; analytics?: ReturnType<typeof createFakeAnalytics> } = {},
) {
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "user-1");
  await repos.bots.create({
    id: "bot-1",
    userId: "user-1",
    name: "CMO",
    description: "",
    character: "hush",
    templateId: "cmo",
    templateSpaceId: "space",
    templateSetup: "ready",
    createdAt: NOW,
  });
  await repos.pages.create({
    id: cmoPageId("space", "results"),
    teamId,
    spaceId: "space",
    parentId: null,
    title: CMO_PAGE_TITLES.results,
    body: RESULTS,
    position: 0,
    revision: 1,
    updatedBy: "owner",
    createdAt: NOW,
    updatedAt: NOW,
  });
  const hub = createFakeHub(repos, () => NOW, {
    ...(options.analytics ? { analytics: options.analytics } : {}),
  });
  if (options.google !== false) {
    await seedConnection(repos, hub.vault, NOW, {
      provider: "google",
      destinations: [
        { target: "sc-domain:example.com", kind: "analytics", name: "example.com" },
        { target: "properties/123", kind: "analytics", name: "Example GA4" },
        { target: "properties/999", kind: "analytics", name: "Unlisted" },
      ],
    });
  }
  const deps: JobDeps = {
    repos,
    now: () => NOW,
    fetch: createFakeSafeFetch(),
    connections: hub.deps,
  };
  return {
    repos,
    hub,
    deps,
    teamId,
    results: async () =>
      (await repos.pages.findById(teamId, cmoPageId("space", "results")))?.body ?? "",
  };
}

describe("analyticsPullJob", () => {
  it("writes the properties' 7- and 30-day aggregates and top queries onto the Results page", async () => {
    const t = await setup();
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect(await t.results()).toBe(`${RESULTS}
${RESULTS_SEARCH_HEADING}

- example.com · 2026-10-11 · 7 days: 20 clicks, 540 impressions · 30 days: 20 clicks, 540 impressions
  - quiet planner · 7 clicks · 90 impressions
  - shared garden app · 3 clicks · 40 impressions

${RESULTS_TRAFFIC_HEADING}

- Example GA4 · 2026-10-11 · 7 days: 45 sessions · 30 days: 45 sessions
`);
    const sites = t.hub.analytics.calls.filter((call) => call.method === "sites");
    expect(sites).toHaveLength(1);
    const ranges = t.hub.analytics.calls
      .filter((call) => call.method === "pages")
      .map((call) => (call.input as { site: string; range: { start: string; end: string } }).site);
    // The unlisted property is skipped; the two listed ones are read for both ranges.
    expect(ranges).toEqual([
      "sc-domain:example.com",
      "sc-domain:example.com",
      "properties/123",
      "properties/123",
    ]);
    expect(analyticsRange(NOW, 7)).toEqual({ start: "2026-10-04", end: "2026-10-11" });
    // A second run replaces the sections rather than stacking them.
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect((await t.results()).split(RESULTS_SEARCH_HEADING)).toHaveLength(2);
    // No row, query or figure leaks anywhere but the page: the token stays sealed.
    expect(await t.results()).not.toContain("fake-access-token");
  });

  it("attaches each due item's figures by page URL and utm_campaign, a week and a month out", async () => {
    const t = await setup();
    const published = new Date(NOW.getTime() - 8 * DAY);
    await t.repos.marketingItems.create(
      testItem({
        id: "item-1",
        channel: "cms",
        url: "https://example.com/launch",
        remoteId: undefined,
        publishedAt: published,
      }),
    );
    await t.repos.marketingItems.create(
      testItem({ id: "fresh", publishedAt: new Date(NOW.getTime() - DAY) }),
    );
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    const item = await t.repos.marketingItems.findById("item-1");
    expect(item?.metrics).toEqual([
      {
        at: NOW,
        source: ANALYTICS_METRICS_SOURCE,
        values: { days: 7, clicks: 8, impressions: 200, sessions: 5 },
      },
    ]);
    expect(nextAnalyticsAt(item as NonNullable<typeof item>)).toEqual(
      new Date(published.getTime() + 30 * DAY),
    );
    expect((await t.repos.marketingItems.findById("fresh"))?.metrics).toEqual([]);
    // Read once per mark: the same run again adds nothing.
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect((await t.repos.marketingItems.findById("item-1"))?.metrics).toHaveLength(1);
  });

  it("refreshes a Google token that is due before reading, under the connection's lock", async () => {
    const t = await setup({ google: false });
    const client = createTestOAuthClient({
      now: () => NOW,
      provider: "google",
      accessMs: 3_600_000,
    });
    t.hub.deps.providers.oauth.google = client;
    // A token from an exchange an hour ago, about to expire: the read must not use it as is.
    const grant = await client.exchange(TEST_CODE, createCodeVerifier());
    const stale = await t.hub.vault.put(
      encodeConnectionToken({
        accessToken: grant.accessToken,
        refreshToken: grant.refreshToken as string,
        expiresAt: new Date(NOW.getTime() + 30_000).toISOString(),
      }),
      "conn-g",
    );
    const seeded = await seedConnection(t.repos, t.hub.vault, NOW, {
      id: "conn-g",
      provider: "google",
      noSecret: true,
      destinations: [{ target: "sc-domain:example.com", kind: "analytics", name: "example.com" }],
    });
    await t.repos.connections.update({ ...seeded, secretId: stale.id });
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect(client.refreshes).toEqual([grant.refreshToken]);
    const row = await t.repos.connections.findById("bot-1", "conn-g");
    expect(row?.status).toBe("connected");
    expect(row?.secretId).toBeDefined();
    expect(row?.secretId).not.toBe(stale.id);
    // Every read used the refreshed ref; the old blob is gone from the vault.
    const refs = t.hub.analytics.calls
      .filter((call) => call.method !== "sites")
      .map((call) => (call.input as { connection: { id: string } }).connection.id);
    expect(refs.length).toBeGreaterThan(0);
    expect(new Set(refs)).toEqual(new Set([row?.secretId]));
    await expect(t.hub.vault.get(stale)).rejects.toThrow("Secret not found");
    expect(await t.results()).toContain(RESULTS_SEARCH_HEADING);
  });

  it("expires the connection when Google refuses its token, and leaves the page alone", async () => {
    const t = await setup({ analytics: createFakeAnalytics({ fail: new DeliveryError("auth") }) });
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect((await t.repos.connections.findById("bot-1", "conn-1"))?.status).toBe("expired");
    expect(await t.results()).toBe(RESULTS);
    // An expired, pending or revoked row is never read; nothing but the sites call went out.
    expect(t.hub.analytics.calls.map((call) => call.method)).toEqual(["sites"]);
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect(t.hub.analytics.calls).toHaveLength(1);
  });

  it("does nothing without a connected Google property, a hub, or an analytics adapter", async () => {
    const none = await setup({ google: false });
    await analyticsPullJob(none.deps, { botId: "bot-1" });
    expect(await none.results()).toBe(RESULTS);
    const t = await setup();
    await analyticsPullJob({ ...t.deps, connections: null }, { botId: "bot-1" });
    expect(await t.results()).toBe(RESULTS);
    expect(t.hub.analytics.calls).toEqual([]);
    expect(sumRows([{ key: "a", clicks: 1 }, { key: "b", sessions: 2 }, { key: "c" }])).toEqual({
      clicks: 1,
      impressions: 0,
      sessions: 2,
    });
    expect(nextAnalyticsAt(testItem({ status: "waiting", publishedAt: undefined }))).toBeNull();
    expect(destinationId("c", "sc-domain:example.com")).toBe("c:sc-domain:example.com");
  });
});

/** The fake's Google, with `pages` answered by `answer` first when it returns rows (or throws). */
function analyticsWith(
  answer: (input: Parameters<FakeAnalytics["pages"]>[0]) => AnalyticsRow[] | null,
): FakeAnalytics {
  const fake = createFakeAnalytics();
  return {
    ...fake,
    async pages(input) {
      const rows = answer(input);
      if (rows === null) return fake.pages(input);
      fake.calls.push({ method: "pages", input });
      return rows;
    },
  };
}

const dayKey = (at: Date) => at.toISOString().slice(0, 10);

describe("analyticsPullJob, growth loop", () => {
  it("reads an item's visits by its campaign tag, as its links were tagged, never its whole id", async () => {
    const id = "0123456789abcdef-a-long-item-id";
    const tag = campaignTag(id);
    expect(tag).toBe("0123456789abcdef");
    const analytics = analyticsWith((input) =>
      input.filter?.utmCampaign === tag && input.site === "properties/123"
        ? [{ key: tag, sessions: 7 }]
        : null,
    );
    const t = await setup({ analytics });
    await t.repos.marketingItems.create(
      testItem({ id, publishedAt: new Date(NOW.getTime() - 8 * DAY) }),
    );
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect((await t.repos.marketingItems.findById(id))?.metrics).toEqual([
      {
        at: NOW,
        source: ANALYTICS_METRICS_SOURCE,
        values: { days: 7, clicks: 0, impressions: 0, sessions: 7 },
      },
    ]);
    const campaigns = analytics.calls
      .map((call) => (call.input as { filter?: { utmCampaign?: string } } | undefined)?.filter)
      .flatMap((filter) => (filter?.utmCampaign ? [filter.utmCampaign] : []));
    expect(campaigns.length).toBeGreaterThan(0);
    expect(new Set(campaigns)).toEqual(new Set([tag]));
  });

  it("keeps one row a day of the 7-day totals: clicks and impressions from search, sessions from traffic", async () => {
    const t = await setup();
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    // Search: 12 + 8 clicks and 340 + 200 impressions; GA4: 40 + 5 sessions.
    const today = { botId: "bot-1", day: "2026-10-11", clicks: 20, impressions: 540, sessions: 45 };
    expect(await t.repos.marketingMeasures.list("bot-1", 10)).toEqual([today]);
    // Again the same day: the day's row is replaced, not doubled.
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect(await t.repos.marketingMeasures.list("bot-1", 10)).toEqual([today]);
    // The next day gets its own row.
    const tomorrow = new Date(NOW.getTime() + DAY);
    await analyticsPullJob({ ...t.deps, now: () => tomorrow }, { botId: "bot-1" });
    expect((await t.repos.marketingMeasures.list("bot-1", 10)).map((row) => row.day)).toEqual([
      "2026-10-12",
      "2026-10-11",
    ]);
  });

  it("leaves a figure no property of its kind read out, never 0 (R20)", async () => {
    for (const [target, name, row, values] of [
      // Search Console alone reads no sessions.
      [
        "sc-domain:example.com",
        "example.com",
        { clicks: 20, impressions: 540, sessions: null },
        { days: 7, clicks: 8, impressions: 200 },
      ],
      // Analytics alone reads no clicks or impressions.
      [
        "properties/123",
        "Example GA4",
        { clicks: null, impressions: null, sessions: 45 },
        { days: 7, sessions: 5 },
      ],
    ] as const) {
      const t = await setup({ google: false });
      await seedConnection(t.repos, t.hub.vault, NOW, {
        provider: "google",
        destinations: [{ target, kind: "analytics", name }],
      });
      await t.repos.marketingItems.create(
        testItem({
          id: "item-1",
          url: "https://example.com/launch",
          publishedAt: new Date(NOW.getTime() - 8 * DAY),
        }),
      );
      await analyticsPullJob(t.deps, { botId: "bot-1" });
      expect(await t.repos.marketingMeasures.list("bot-1", 10)).toEqual([
        { botId: "bot-1", day: "2026-10-11", ...row },
      ]);
      expect((await t.repos.marketingItems.findById("item-1"))?.metrics).toEqual([
        { at: NOW, source: ANALYTICS_METRICS_SOURCE, values },
      ]);
    }
  });

  it("counts a property two connections both list once", async () => {
    const t = await setup();
    await seedConnection(t.repos, t.hub.vault, NOW, {
      id: "conn-2",
      provider: "google",
      destinations: [
        { target: "sc-domain:example.com", kind: "analytics", name: "example.com" },
        { target: "properties/123", kind: "analytics", name: "Example GA4" },
      ],
    });
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect(await t.repos.marketingMeasures.list("bot-1", 10)).toEqual([
      { botId: "bot-1", day: "2026-10-11", clicks: 20, impressions: 540, sessions: 45 },
    ]);
  });

  it("writes no row from a partial read: a property or a connection that would not answer", async () => {
    const partial = await setup({
      analytics: analyticsWith((input) => {
        if (input.site === "properties/123" && !input.filter) throw new Error("unavailable");
        return null;
      }),
    });
    await analyticsPullJob(partial.deps, { botId: "bot-1" });
    // The search lines still land; the day's row would chart a dip that never was.
    expect(await partial.results()).toContain(RESULTS_SEARCH_HEADING);
    expect(await partial.repos.marketingMeasures.list("bot-1", 10)).toEqual([]);
    const refused = await setup({
      analytics: createFakeAnalytics({ fail: new DeliveryError("auth") }),
    });
    await analyticsPullJob(refused.deps, { botId: "bot-1" });
    expect(await refused.repos.marketingMeasures.list("bot-1", 10)).toEqual([]);
  });

  it("stores no figure from a read that failed (R20): the item stays due and is read again", async () => {
    let failing = true;
    const t = await setup({
      analytics: analyticsWith((input) => {
        if (failing && input.filter?.utmCampaign && input.site === "properties/123") {
          throw new Error("unavailable");
        }
        return null;
      }),
    });
    const fresh = testItem({
      id: "item-1",
      channel: "cms",
      url: "https://example.com/launch",
      remoteId: undefined,
      publishedAt: new Date(NOW.getTime() - 8 * DAY),
    });
    // A month on, its week's figures stand: a failed month read must not replace them with 0.
    const weekOld = { at: new Date(NOW.getTime() - 24 * DAY), source: ANALYTICS_METRICS_SOURCE };
    const older = testItem({
      id: "item-2",
      publishedAt: new Date(NOW.getTime() - 31 * DAY),
      metrics: [{ ...weekOld, values: { days: 7, clicks: 3, impressions: 60, sessions: 9 } }],
    });
    await t.repos.marketingItems.create(fresh);
    await t.repos.marketingItems.create(older);
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    const unread = await t.repos.marketingItems.findById("item-1");
    expect(unread?.metrics).toEqual([]);
    expect(nextAnalyticsAt(unread as MarketingItem)?.getTime()).toBeLessThanOrEqual(NOW.getTime());
    expect((await t.repos.marketingItems.findById("item-2"))?.metrics).toEqual(older.metrics);
    // The site's own totals still read in full, so the day's row is kept.
    expect(await t.repos.marketingMeasures.list("bot-1", 10)).toHaveLength(1);

    failing = false;
    await analyticsPullJob(t.deps, { botId: "bot-1" });
    expect((await t.repos.marketingItems.findById("item-1"))?.metrics).toEqual([
      {
        at: NOW,
        source: ANALYTICS_METRICS_SOURCE,
        values: { days: 7, clicks: 8, impressions: 200, sessions: 5 },
      },
    ]);
    expect((await t.repos.marketingItems.findById("item-2"))?.metrics).toHaveLength(2);
  });

  it("reads an item's figures from a property two connections list once, and none while a connection fails", async () => {
    const both = async (analytics?: FakeAnalytics) => {
      const t = await setup(analytics ? { analytics } : {});
      await seedConnection(t.repos, t.hub.vault, NOW, {
        id: "conn-2",
        provider: "google",
        destinations: [
          { target: "sc-domain:example.com", kind: "analytics", name: "example.com" },
          { target: "properties/123", kind: "analytics", name: "Example GA4" },
        ],
      });
      await t.repos.marketingItems.create(
        testItem({
          channel: "cms",
          url: "https://example.com/launch",
          remoteId: undefined,
          publishedAt: new Date(NOW.getTime() - 8 * DAY),
        }),
      );
      await analyticsPullJob(t.deps, { botId: "bot-1" });
      return t;
    };
    const read = await both();
    expect((await read.repos.marketingItems.findById("item-1"))?.metrics).toEqual([
      {
        at: NOW,
        source: ANALYTICS_METRICS_SOURCE,
        values: { days: 7, clicks: 8, impressions: 200, sessions: 5 },
      },
    ]);

    // One of the two connections does not answer this run: its share is unknown, so nothing is stored.
    const fake = createFakeAnalytics();
    let listed = 0;
    const flaky: FakeAnalytics = {
      ...fake,
      async sites(connection) {
        listed += 1;
        if (listed === 2) throw new Error("unreachable");
        return fake.sites(connection);
      },
    };
    const partial = await both(flaky);
    expect(listed).toBe(2);
    expect((await partial.repos.marketingItems.findById("item-1"))?.metrics).toEqual([]);
    expect(await partial.repos.marketingMeasures.list("bot-1", 10)).toEqual([]);
  });

  it(`prunes the bot's rows past ${MARKETING_MEASURE_KEEP_DAYS} days at every pull, Google connected or not`, async () => {
    expect(MARKETING_MEASURE_KEEP_DAYS).toBe(120);
    for (const google of [true, false]) {
      const t = await setup({ google });
      const kept = dayKey(new Date(NOW.getTime() - MARKETING_MEASURE_KEEP_DAYS * DAY));
      const gone = dayKey(new Date(NOW.getTime() - (MARKETING_MEASURE_KEEP_DAYS + 1) * DAY));
      const row = { clicks: 1, impressions: 2, sessions: 3 };
      await t.repos.marketingMeasures.upsert({ botId: "bot-1", day: kept, ...row });
      await t.repos.marketingMeasures.upsert({ botId: "bot-1", day: gone, ...row });
      await t.repos.marketingMeasures.upsert({ botId: "bot-2", day: gone, ...row });
      await analyticsPullJob(t.deps, { botId: "bot-1" });
      const days = (await t.repos.marketingMeasures.list("bot-1", 200)).map((entry) => entry.day);
      expect(days).toEqual(google ? ["2026-10-11", kept] : [kept]);
      // Another bot's rows wait for its own pull.
      expect(await t.repos.marketingMeasures.list("bot-2", 10)).toHaveLength(1);
    }
  });
});
