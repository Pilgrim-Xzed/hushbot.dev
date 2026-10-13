import { CMO_PAGE_TITLES, destinationId } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { cmoPageId } from "../cmo-structure.js";
import { DeliveryError } from "../errors.js";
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
  nextAnalyticsAt,
  RESULTS_SEARCH_HEADING,
  RESULTS_TRAFFIC_HEADING,
  sumRows,
} from "./analytics-pull.js";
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
