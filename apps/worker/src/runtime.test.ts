import { createHash } from "node:crypto";
import { resolveConnectionCredentials, resolveConnections } from "@hush/adapters";
import type { Connection, MarketingItem, SafeFetch } from "@hush/core";
import { cmoPageId, createBotLocks, createMemoryRepos, encodeConnectionToken } from "@hush/core";
import type { JobHelpers } from "graphile-worker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveWorkerRuntime } from "./runtime.js";
import { createJobTasks } from "./tasks.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const DAY = 86_400_000;
const ENV = {
  HUSH_VAULT_KEY: "12".repeat(32),
  HUSH_CONNECTIONS_FAKE: "1",
  HUSH_PUBLIC_URL: "https://hush.example.test",
};
const helpers = {} as JobHelpers;

async function setup(env: NodeJS.ProcessEnv = ENV) {
  const repos = createMemoryRepos();
  const locks = createBotLocks();
  const clock = { at: NOW };
  const now = () => clock.at;
  const fetch: SafeFetch = {
    fetchText: vi.fn(async () => {
      throw new Error("Offline fixture only");
    }),
  };
  const deps = resolveWorkerRuntime(env, { repos, locks, now, fetch });
  const tasks = createJobTasks(deps, locks);
  await repos.teams.create({
    id: "team",
    ownerId: "owner",
    name: "Fictional workspace",
    createdAt: NOW,
  });
  await repos.bots.create({
    id: "bot",
    userId: "owner",
    name: "Fixture CMO",
    description: "",
    character: "hush",
    templateId: "cmo",
    templateSpaceId: "space",
    templateSetup: "ready",
    createdAt: NOW,
  });
  // A separate API composition seals the credential. The worker must open
  // the persisted ciphertext with its own vault, rather than a shared object.
  const api = resolveConnections(resolveConnectionCredentials(ENV), { repos, now }).hub!;
  async function connection(provider: Connection["provider"] = "fake", target = "account") {
    const id = `${provider}-connection`;
    const secret = await api.vault.put(
      encodeConnectionToken({ accessToken: "fixture-access-token" }),
      id,
    );
    const row: Connection = {
      id,
      botId: "bot",
      userId: "owner",
      provider,
      kind: "oauth",
      status: "connected",
      secretId: secret.id,
      scopes: ["fixture"],
      destinations: [
        {
          id: `${id}:${target}`,
          connectionId: id,
          provider,
          kind: provider === "google" ? "analytics" : "social",
          name: "Fictional property",
        },
      ],
      lastVerifiedAt: NOW,
      revokedAt: null,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
    };
    await repos.connections.create(row);
    return row;
  }
  async function item(overrides: Partial<MarketingItem> = {}) {
    const body = "A fictional product now supports quiet planning.";
    const row: MarketingItem = {
      id: "item",
      botId: "bot",
      kind: "post",
      channel: "x",
      status: "authorized",
      path: "api",
      destinationId: "fake-connection:account",
      title: "Fixture launch",
      body,
      bodyHash: createHash("sha256").update(body).digest("hex"),
      checks: [],
      metrics: [],
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    };
    await repos.marketingItems.create(row);
    return row;
  }
  return { repos, deps, tasks, clock, locks, connection, item, fetch };
}

describe("external worker connection runtime", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("delivers using API-sealed credentials and suppresses duplicate sends and paid reads", async () => {
    const network = vi.fn(async () => {
      throw new Error("Unexpected network");
    });
    vi.stubGlobal("fetch", network);
    const t = await setup();
    await t.connection();
    await t.item({ grantId: "fixture-grant" });
    const social = t.deps.connections!.providers.social.fake!;
    const publish = vi.spyOn(social, "publish");
    const metrics = vi.spyOn(social, "metrics");
    const payload = { botId: "bot", itemId: "item" };
    await Promise.all([
      t.tasks["publish.deliver"]!(payload, helpers),
      t.tasks["publish.deliver"]!(payload, helpers),
    ]);
    const delivered = await t.repos.marketingItems.findById("item");
    expect(delivered).toMatchObject({ status: "published", publishedAt: NOW });
    expect(delivered?.remoteId).toMatch(/^\d+$/);
    expect(publish).toHaveBeenCalledTimes(1);
    t.clock.at = new Date(NOW.getTime() + DAY);
    await Promise.all([
      t.tasks["measure.item"]!(payload, helpers),
      t.tasks["measure.item"]!(payload, helpers),
    ]);
    const measured = await t.repos.marketingItems.findById("item");
    expect(metrics).toHaveBeenCalledTimes(1);
    expect(measured?.checks).toEqual([{ at: t.clock.at, state: "live" }]);
    expect(measured?.metrics[0]?.values.impressions).toBeGreaterThan(0);
    expect(network).not.toHaveBeenCalled();
    expect(t.fetch.fetchText).not.toHaveBeenCalled();
  });

  it("runs the configured Google reader in the worker against offline HTTP fixtures", async () => {
    const network = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/sites"))
        return Response.json({ siteEntry: [{ siteUrl: "sc-domain:example.test" }] });
      if (url.endsWith("/accountSummaries")) return Response.json({ accountSummaries: [] });
      if (url.endsWith("/searchAnalytics/query")) {
        const body = JSON.parse(String(init?.body)) as { dimensions: string[] };
        return Response.json({
          rows: [
            {
              keys: [
                body.dimensions[0] === "query" ? "fictional planner" : "https://example.test/",
              ],
              clicks: 8,
              impressions: 40,
            },
          ],
        });
      }
      throw new Error("Unexpected offline fixture route");
    });
    vi.stubGlobal("fetch", network);
    const t = await setup({
      ...ENV,
      HUSH_GOOGLE_CLIENT_ID: "fixture-id",
      HUSH_GOOGLE_CLIENT_SECRET: "fixture-secret",
    });
    await t.connection("google", "sc-domain:example.test");
    const id = cmoPageId("space", "results");
    await t.repos.pages.create({
      id,
      teamId: "team",
      spaceId: "space",
      parentId: null,
      title: "Results",
      body: "Owner's experiment notes.\n",
      position: 0,
      revision: 1,
      updatedBy: "owner",
      createdAt: NOW,
      updatedAt: NOW,
    });
    await t.tasks["analytics.pull"]!({ botId: "bot" }, helpers);
    const results = await t.repos.pages.findById("team", id);
    expect(results?.body).toContain("Owner's experiment notes.");
    expect(results?.body).toContain("7 days: 8 clicks, 40 impressions");
    expect(results?.body).toContain("fictional planner · 8 clicks · 40 impressions");
    expect(results?.body).not.toContain("fixture-access-token");
    expect(network).toHaveBeenCalledTimes(5);
    expect(t.fetch.fetchText).not.toHaveBeenCalled();
  });

  it("keeps no-configuration delivery closed and analytics offline", async () => {
    const network = vi.fn(async () => {
      throw new Error("Unexpected network");
    });
    vi.stubGlobal("fetch", network);
    const t = await setup({});
    await t.connection();
    await t.item();
    expect(t.deps.connections).toBeNull();
    await t.tasks["publish.deliver"]!({ botId: "bot", itemId: "item" }, helpers);
    await t.tasks["analytics.pull"]!({ botId: "bot" }, helpers);
    await t.tasks["cwv.pull"]!({ botId: "bot", url: "https://example.test/" }, helpers);
    expect(await t.repos.marketingItems.findById("item")).toMatchObject({
      status: "failed",
      failure: "auth",
    });
    expect(network).not.toHaveBeenCalled();
    expect(t.fetch.fetchText).not.toHaveBeenCalled();
  });

  it("cannot send with the wrong vault key or a revoked connection", async () => {
    for (const wrongKey of [false, true]) {
      const t = await setup(wrongKey ? { ...ENV, HUSH_VAULT_KEY: "34".repeat(32) } : ENV);
      const row = await t.connection();
      if (!wrongKey)
        await t.repos.connections.update({ ...row, status: "revoked", revokedAt: NOW });
      await t.item();
      const publish = vi.spyOn(t.deps.connections!.providers.social.fake!, "publish");
      await t.tasks["publish.deliver"]!({ botId: "bot", itemId: "item" }, helpers);
      expect(await t.repos.marketingItems.findById("item")).toMatchObject({ status: "failed" });
      expect(publish).not.toHaveBeenCalled();
    }
  });

  it("preserves queued work while paused and resumes it only after the pause is cleared", async () => {
    const t = await setup();
    await t.connection();
    await t.item();
    const row = await t.repos.marketingAutopilot.save(
      {
        botId: "bot",
        pausedAt: null,
        workPausedAt: NOW,
        quietFrom: 1260,
        quietTo: 480,
        discloseAi: true,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
      null,
    );
    const publish = vi.spyOn(t.deps.connections!.providers.social.fake!, "publish");
    await t.tasks["publish.deliver"]!({ botId: "bot", itemId: "item" }, helpers);
    expect(await t.repos.marketingItems.findById("item")).toMatchObject({
      status: "authorized",
      version: 1,
    });
    expect(publish).not.toHaveBeenCalled();
    await t.repos.marketingAutopilot.save({ ...row, workPausedAt: null }, row.version);
    await t.tasks["publish.deliver"]!({ botId: "bot", itemId: "item" }, helpers);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(await t.repos.marketingItems.findById("item")).toMatchObject({ status: "published" });
  });

  it("does no provider work when the shared job lock is unavailable", async () => {
    const t = await setup();
    await t.connection();
    await t.item();
    const publish = vi.spyOn(t.deps.connections!.providers.social.fake!, "publish");
    const tasks = createJobTasks(t.deps, {
      withLock: async () => {
        throw new Error("fixture-private-driver-error");
      },
    });
    await expect(
      tasks["publish.deliver"]!({ botId: "bot", itemId: "item" }, helpers),
    ).rejects.toThrow(/^publish\.deliver failed$/);
    expect(publish).not.toHaveBeenCalled();
    expect(await t.repos.marketingItems.findById("item")).toMatchObject({
      status: "authorized",
      version: 1,
    });
  });
});
