import type { JobDeps, JobHandler, JobName, JobPayload, MarketingItem, Repos } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInProcessQueue, SCAN_INTERVAL_MS } from "./in-process-queue.js";

const PUBLISHED = new Date("2026-10-01T09:00:00.000Z");

function item(overrides: Partial<MarketingItem>): MarketingItem {
  return {
    id: "item-1",
    botId: "bot-1",
    kind: "post",
    channel: "x",
    status: "published",
    path: "handoff",
    title: "t",
    body: "b",
    bodyHash: "a".repeat(64),
    remoteId: "1",
    publishedAt: PUBLISHED,
    checks: [],
    metrics: [],
    version: 1,
    createdAt: PUBLISHED,
    updatedAt: PUBLISHED,
    ...overrides,
  };
}

/** A queue over recording handlers; `repos` stands in for the scan's ledger when given. */
function setup(options: { tick?: number; repos?: Repos } = {}) {
  const calls: { name: JobName; payload: JobPayload }[] = [];
  const log = vi.fn<(line: string) => void>();
  const listDue = vi.fn<(now: Date) => Promise<MarketingItem[]>>().mockResolvedValue([]);
  const deps = {
    repos: options.repos ?? { marketingItems: { listDue } },
    now: () => new Date(),
    fetch: { fetchText: vi.fn() },
  } as unknown as JobDeps;
  const record =
    (name: JobName): JobHandler =>
    async (_deps, payload) => {
      calls.push({ name, payload });
    };
  const handlers: Record<JobName, JobHandler> = {
    "site.snapshot": async (_deps, payload) => {
      calls.push({ name: "site.snapshot", payload });
      throw new Error(`boom ${payload.url ?? ""}`);
    },
    "measure.item": record("measure.item"),
    "hn.watch": record("hn.watch"),
    "publish.deliver": record("publish.deliver"),
    "analytics.pull": record("analytics.pull"),
    "cwv.pull": record("cwv.pull"),
    "seo.refresh": record("seo.refresh"),
    "coding.advance": record("coding.advance"),
  };
  const queue = createInProcessQueue({
    handlers,
    deps,
    log,
    ...(options.tick === undefined ? {} : { tick: options.tick }),
  });
  return { queue, calls, log, listDue, handlers };
}

describe("createInProcessQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-11T07:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs enqueued jobs on a timer, in order, one at a time", async () => {
    const t = setup();
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "1" });
    await t.queue.enqueue("hn.watch", { botId: "b", itemId: "1" });
    expect(t.queue.size).toBe(2);
    expect(t.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.map((call) => call.name)).toEqual(["measure.item", "hn.watch"]);
    expect(t.queue.size).toBe(0);
    t.queue.stop();
  });

  it("moves a waiting job up when the same job is asked for sooner, never later", async () => {
    const t = setup();
    const now = Date.now();
    const payload = { botId: "b", itemId: "post" };
    // Autopilot queued the post for later; the owner's Post now asks for it at once.
    await t.queue.enqueue("publish.deliver", payload, new Date(now + 3 * 60 * 60_000));
    await t.queue.enqueue("publish.deliver", payload);
    expect(t.queue.size).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.map((call) => call.payload.itemId)).toEqual(["post"]);
    expect(t.queue.size).toBe(0);
    // A later ask for a job already waiting sooner keeps the sooner time.
    await t.queue.enqueue("publish.deliver", payload, new Date(now + 1_000));
    await t.queue.enqueue("publish.deliver", payload, new Date(now + 60_000));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.calls).toHaveLength(2);
    expect(t.queue.size).toBe(0);
    t.queue.stop();
  });

  it("waits for runAt, earliest first, and re-arms after a job", async () => {
    const t = setup();
    const now = Date.now();
    await t.queue.enqueue("hn.watch", { botId: "b", itemId: "later" }, new Date(now + 60_000));
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "soon" }, new Date(now + 1_000));
    await vi.advanceTimersByTimeAsync(999);
    expect(t.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls.map((call) => call.payload.itemId)).toEqual(["soon"]);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(t.calls.map((call) => call.payload.itemId)).toEqual(["soon", "later"]);
    t.queue.stop();
  });

  it("survives a throwing handler, logging the bare job name, and goes on", async () => {
    const t = setup();
    await t.queue.enqueue("site.snapshot", { botId: "b", url: "https://owner.example/secret" });
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.map((call) => call.name)).toEqual(["site.snapshot", "measure.item"]);
    expect(t.log.mock.calls).toEqual([["site.snapshot failed"]]);
    expect(JSON.stringify(t.log.mock.calls)).not.toContain("secret");
    t.queue.stop();
  });

  it("drops a job already waiting with the same name and payload", async () => {
    const t = setup();
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "1" });
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "1" });
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "2" });
    await t.queue.enqueue("hn.watch", { botId: "b", itemId: "1" });
    expect(t.queue.size).toBe(3);
    await t.queue.drain();
    expect(t.calls.map((call) => `${call.name}:${call.payload.itemId}`)).toEqual([
      "measure.item:1",
      "measure.item:2",
      "hn.watch:1",
    ]);
    // Once run, the same job may be enqueued again.
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "1" });
    expect(t.queue.size).toBe(1);
    t.queue.stop();
  });

  it("lets one job finish before the next starts", async () => {
    const t = setup();
    let release: () => void = () => {};
    t.handlers["measure.item"] = async (_deps, payload) => {
      t.calls.push({ name: "measure.item", payload });
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "1" });
    await t.queue.enqueue("hn.watch", { botId: "b", itemId: "1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.map((call) => call.name)).toEqual(["measure.item"]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.map((call) => call.name)).toEqual(["measure.item", "hn.watch"]);
    t.queue.stop();
  });

  it("enqueues a check for every due item and a metrics read for Hacker News ones", async () => {
    const t = setup({ tick: 3_600_000 });
    t.listDue.mockResolvedValue([
      item({ id: "x-1" }),
      item({ id: "hn-1", channel: "hacker_news", remoteId: "41000000" }),
    ]);
    await t.queue.scan();
    expect(t.listDue).toHaveBeenCalledWith(new Date("2026-10-11T07:00:00.000Z"));
    expect(t.queue.size).toBe(3);
    await t.queue.drain();
    expect(t.calls.map((call) => `${call.name}:${call.payload.itemId}`)).toEqual([
      "measure.item:x-1",
      "measure.item:hn-1",
      "hn.watch:hn-1",
    ]);
    t.listDue.mockRejectedValueOnce(new Error("db down https://db.internal"));
    await t.queue.scan();
    expect(t.log.mock.calls).toEqual([["scan failed"]]);
    expect(t.queue.size).toBe(0);
    t.queue.stop();
  });

  it("delivers a forgotten approval and a delivery a crash cut short, and checks neither", async () => {
    const repos = createMemoryRepos();
    const now = Date.now();
    const minutes = (count: number) => new Date(now - count * 60_000);
    const api = {
      path: "api" as const,
      destinationId: "conn-1:account",
      remoteId: undefined,
      publishedAt: undefined,
    };
    // Approved eleven minutes ago, its job lost with the old process; and one queued just now.
    await repos.marketingItems.create(
      item({ id: "forgotten", status: "authorized", ...api, updatedAt: minutes(11) }),
    );
    await repos.marketingItems.create(
      item({ id: "queued", status: "authorized", ...api, updatedAt: minutes(5) }),
    );
    // Delivering for an hour and a minute: presumed dead. Half an hour: still in flight.
    await repos.marketingItems.create(
      item({ id: "stuck", status: "delivering", ...api, updatedAt: minutes(61) }),
    );
    await repos.marketingItems.create(
      item({ id: "sending", status: "delivering", ...api, updatedAt: minutes(30) }),
    );
    const t = setup({ tick: 3_600_000, repos });
    await t.queue.scan();
    await t.queue.drain();
    expect(t.calls).toEqual([
      { name: "publish.deliver", payload: { botId: "bot-1", itemId: "forgotten" } },
      { name: "publish.deliver", payload: { botId: "bot-1", itemId: "stuck" } },
    ]);
    expect(t.log).not.toHaveBeenCalled();
    t.queue.stop();
  });

  it("scans on every tick by itself", async () => {
    const t = setup({ tick: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.listDue).toHaveBeenCalledWith(new Date("2026-10-11T07:00:01.000Z"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.listDue).toHaveBeenCalledTimes(2);
    t.queue.stop();
  });

  it("scans every ten minutes by default", async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS - 1);
    expect(t.listDue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.listDue).toHaveBeenCalledTimes(1);
    t.queue.stop();
  });

  it("stops its timers and drops later enqueues", async () => {
    const t = setup({ tick: 1_000 });
    await t.queue.enqueue("measure.item", { botId: "b", itemId: "1" });
    t.queue.stop();
    await t.queue.enqueue("hn.watch", { botId: "b", itemId: "1" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.calls).toEqual([]);
    expect(t.listDue).not.toHaveBeenCalled();
    expect(t.queue.size).toBe(1);
  });
});
