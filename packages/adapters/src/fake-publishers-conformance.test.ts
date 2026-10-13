import { createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import { createFakeSiteAnalytics, createFakeSiteAudit } from "./fake-analytics.js";
import { createFakeCmsPublisher } from "./fake-cms.js";
import { createFakeRepoProvider } from "./fake-repo.js";
import { createFakeSocialPublisher, fakeRemoteId } from "./fake-social.js";
import {
  cmsPublisherConformance,
  fakeSimulation,
  repoProviderConformance,
  siteAnalyticsConformance,
  siteAuditConformance,
  socialPublisherConformance,
  storeConnection,
} from "./publisher-conformance.js";

const SECRET = "fake-access-token";
const now = () => new Date("2026-01-02T00:00:00.000Z");

async function connected() {
  const vault = createMemoryVault();
  const connection = await storeConnection(vault, { accessToken: SECRET });
  const refresh = () => storeConnection(vault, { accessToken: SECRET });
  return { vault, connection, refresh };
}

socialPublisherConformance("fake", async () => {
  const { vault, connection, refresh } = await connected();
  const publisher = createFakeSocialPublisher({ vault, now });
  return {
    publisher,
    connection,
    secret: SECRET,
    writes: () => publisher.inspect().posts.length,
    simulate: fakeSimulation(publisher),
    refresh,
    remoteIdPattern: /^\d{1,30}$/,
  };
});

cmsPublisherConformance("fake", async () => {
  const { vault, connection, refresh } = await connected();
  const publisher = createFakeCmsPublisher({ vault, now });
  return {
    publisher,
    connection,
    secret: SECRET,
    writes: () => publisher.inspect().pages.length,
    simulate: fakeSimulation(publisher),
    refresh,
    isLive: (remoteId) =>
      publisher
        .inspect()
        .pages.some((page) => page.remoteId === remoteId && page.status === "publish"),
  };
});

repoProviderConformance("fake", async () => {
  const { vault, connection, refresh } = await connected();
  const publisher = createFakeRepoProvider({ vault, now });
  return {
    publisher,
    connection,
    secret: SECRET,
    writes: () => publisher.inspect().pullRequests.length,
    simulate: fakeSimulation(publisher),
    refresh,
  };
});

siteAnalyticsConformance("fake", async () => {
  const { vault, connection } = await connected();
  const publisher = createFakeSiteAnalytics({ vault });
  return {
    publisher,
    connection,
    secret: SECRET,
    writes: () => 0,
    simulate: fakeSimulation(publisher),
  };
});

siteAuditConformance("fake", async () => {
  const audit = createFakeSiteAudit({ now });
  return { audit, simulate: fakeSimulation(audit) };
});

describe("fake publishers", () => {
  it("gives the same text the same x-shaped id, like a refused duplicate", async () => {
    const { vault, connection } = await connected();
    const publisher = createFakeSocialPublisher({ vault, now });
    const a = await publisher.publish({ connection, text: "Same", idempotencyKey: "a" });
    const b = await publisher.publish({ connection, text: "Same", idempotencyKey: "b" });
    expect(a.remoteId).toBe(b.remoteId);
    expect(a.remoteId).toBe(fakeRemoteId("Same"));
    expect(publisher.inspect().posts).toHaveLength(1);
  });
  it("names a thread's replies with their own x-shaped ids and records take downs", async () => {
    const { vault, connection } = await connected();
    const publisher = createFakeSocialPublisher({ vault, now });
    const thread = await publisher.publish({
      connection,
      text: "One",
      parts: ["Two", "Three"],
      idempotencyKey: "t",
    });
    expect(thread.remoteId).toBe(fakeRemoteId("One"));
    const parts = thread.parts ?? [];
    expect(parts).toHaveLength(2);
    for (const id of parts) expect(id).toMatch(/^\d{1,30}$/);
    expect(new Set([thread.remoteId, ...parts]).size).toBe(3);
    expect(publisher.inspect().posts[0]?.partIds).toEqual(parts);
    const single = await publisher.publish({ connection, text: "Solo", idempotencyKey: "s" });
    expect(single).toEqual({ remoteId: fakeRemoteId("Solo"), at: now() });
    for (const remoteId of [...parts].reverse()) await publisher.remove({ connection, remoteId });
    await publisher.remove({ connection, remoteId: thread.remoteId });
    expect(publisher.inspect().removals).toEqual([parts[1], parts[0], thread.remoteId]);
    for (const remoteId of [thread.remoteId, ...parts]) {
      expect(await publisher.verify({ connection, remoteId })).toBe("removed");
    }
    expect(await publisher.metrics({ connection, remoteId: thread.remoteId })).toBeNull();
    // A post the network removed on its own is not a take down.
    publisher.markRemoved(single.remoteId);
    expect(await publisher.verify({ connection, remoteId: single.remoteId })).toBe("removed");
    expect(publisher.inspect().removals).toHaveLength(3);
  });
  it("unpublishes a fake page back to draft, so its URL reads missing", async () => {
    const { vault, connection } = await connected();
    const publisher = createFakeCmsPublisher({ vault, now });
    const receipt = await publisher.publish({
      connection,
      destination: "blog",
      article: { title: "Hi", slug: "hi", body: "<p>x</p>" },
      mapping: {},
      status: "publish",
      idempotencyKey: "k",
    });
    const url = receipt.url ?? "";
    expect((await publisher.verify({ url })).state).toBe("live");
    await publisher.unpublish({ connection, destination: "blog", remoteId: receipt.remoteId });
    expect(publisher.inspect().pages[0]?.status).toBe("draft");
    expect(publisher.inspect().unpublished).toEqual([receipt.remoteId]);
    expect((await publisher.verify({ url })).state).toBe("missing");
    await expect(
      publisher.unpublish({ connection, destination: "other", remoteId: receipt.remoteId }),
    ).rejects.toMatchObject({ reason: "provider" });
  });
  it("publishes fake pages under fake.invalid and applies meta", async () => {
    const { vault, connection } = await connected();
    const publisher = createFakeCmsPublisher({ vault, now });
    const receipt = await publisher.publish({
      connection,
      destination: "blog",
      article: { title: "Hi", slug: "hi there", body: "<p>x</p>" },
      mapping: {},
      status: "publish",
      idempotencyKey: "k",
    });
    expect(receipt.url).toBe("https://fake.invalid/hi%20there");
    expect(receipt.status).toBe("publish");
    expect(
      await publisher.updateMeta?.({
        connection,
        destination: "blog",
        remoteId: receipt.remoteId,
        meta: { title: "Hi" },
      }),
    ).toBe("applied");
    expect(publisher.inspect().pages[0]?.meta).toEqual({ title: "Hi" });
  });
  it("tracks pull request state and branch contents", async () => {
    const { vault, connection } = await connected();
    const provider = createFakeRepoProvider({ vault, now });
    await provider.pushFiles({
      connection,
      repoId: "1",
      branch: "fix",
      message: "m",
      files: [{ path: "a.md", content: "a" }],
    });
    const pr = await provider.openPullRequest({
      connection,
      repoId: "1",
      head: "fix",
      base: "main",
      title: "t",
      body: "b",
      idempotencyKey: "k",
    });
    expect(provider.inspect().branches.get("fix")).toEqual([{ path: "a.md", content: "a" }]);
    provider.setPullRequestState(pr.number, "merged");
    expect(await provider.pullRequestState(connection, "1", pr.number)).toBe("merged");
    await expect(
      provider.openPullRequest({
        connection,
        repoId: "1",
        head: "nowhere",
        base: "main",
        title: "t",
        body: "b",
        idempotencyKey: "k3",
      }),
    ).rejects.toMatchObject({ reason: "provider" });
  });
  it("scales analytics rows with the range and answers campaigns", async () => {
    const { vault, connection } = await connected();
    const analytics = createFakeSiteAnalytics({ vault });
    const week = await analytics.queries({
      connection,
      site: "sc-domain:fake.invalid",
      range: { start: "2026-01-01", end: "2026-01-07" },
      limit: 1,
    });
    const month = await analytics.queries({
      connection,
      site: "sc-domain:fake.invalid",
      range: { start: "2026-01-01", end: "2026-01-30" },
      limit: 1,
    });
    expect(month[0]?.clicks).toBeGreaterThan(week[0]?.clicks ?? 0);
    const campaign = await analytics.pages({
      connection,
      site: "properties/1",
      range: { start: "2026-01-01", end: "2026-01-07" },
      filter: { utmCampaign: "item-9" },
    });
    expect(campaign).toEqual([{ key: "/?utm_campaign=item-9", sessions: 14 }]);
  });
});
