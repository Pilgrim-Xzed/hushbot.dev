import { describe, expect, it } from "vitest";
import { autopilotSettings } from "./autopilot-service.js";
import { createFakeSafeFetch, testItem } from "./jobs/test-support.js";
import {
  connectionLockKey,
  dueJobs,
  isJobName,
  JOB_HANDLERS,
  JOB_NAMES,
  parseJobPayload,
} from "./jobs.js";
import { createMemoryRepos } from "./memory.js";

describe("job registry", () => {
  it("names the supported handlers", () => {
    expect(JOB_NAMES).toEqual([
      "site.snapshot",
      "measure.item",
      "hn.watch",
      "publish.deliver",
      "analytics.pull",
      "cwv.pull",
      "seo.refresh",
      "coding.advance",
    ]);
    expect(Object.keys(JOB_HANDLERS)).toEqual([...JOB_NAMES]);
    expect(Object.values(JOB_HANDLERS).every((handler) => typeof handler === "function")).toBe(
      true,
    );
    expect(isJobName("hn.watch")).toBe(true);
    expect(isJobName("publish.deliver")).toBe(true);
    expect(isJobName("heartbeat")).toBe(false);
    expect(isJobName("__proto__")).toBe(false);
  });

  it("blocks every queued job before any fetch or ledger mutation while all work is paused", async () => {
    const repos = createMemoryRepos();
    const now = () => new Date("2026-10-12T12:00:00.000Z");
    const settings = await autopilotSettings({ repos, now }, "b");
    await repos.marketingAutopilot.save({ ...settings, workPausedAt: now() }, null);
    const fetch = createFakeSafeFetch();
    const item = testItem({ id: "i", botId: "b" });
    await repos.marketingItems.create(item);
    for (const handler of Object.values(JOB_HANDLERS)) {
      await handler(
        { repos, now, fetch },
        { botId: "b", itemId: "i", url: "https://example.com/" },
      );
    }
    expect(fetch.calls).toEqual([]);
    expect(await repos.marketingItems.findById("i")).toEqual(item);
  });

  it("keys a connection's lock apart from any bot's run lock", () => {
    expect(connectionLockKey("conn-1")).toBe("connection:conn-1");
    expect(connectionLockKey("bot-1")).not.toBe("bot-1");
  });
});

describe("parseJobPayload", () => {
  it("keeps the ids and url it knows and drops the rest", () => {
    expect(parseJobPayload({ botId: "b" })).toEqual({ botId: "b" });
    expect(
      parseJobPayload({ botId: "b", itemId: "i", url: "https://example.com/", extra: 1 }),
    ).toEqual({ botId: "b", itemId: "i", url: "https://example.com/" });
  });

  it("refuses anything that is not one of ours", () => {
    expect(parseJobPayload(null)).toBeNull();
    expect(parseJobPayload("botId")).toBeNull();
    expect(parseJobPayload({})).toBeNull();
    expect(parseJobPayload({ botId: "" })).toBeNull();
    expect(parseJobPayload({ botId: 1 })).toBeNull();
    expect(parseJobPayload({ botId: "b", itemId: 2 })).toBeNull();
    expect(parseJobPayload({ botId: "b", itemId: "x".repeat(129) })).toBeNull();
    expect(parseJobPayload({ botId: "b", url: 7 })).toBeNull();
    expect(parseJobPayload({ botId: "b", url: `https://e.com/${"a".repeat(2100)}` })).toBeNull();
  });
});

describe("dueJobs", () => {
  const now = new Date("2026-10-02T10:00:00.000Z");

  it("checks every due item and reads metrics only for Hacker News items whose read is due", () => {
    const post = testItem({ id: "x-1" });
    const story = testItem({ id: "hn-1", channel: "hacker_news", remoteId: "41000000" });
    const read = testItem({
      id: "hn-2",
      channel: "hacker_news",
      remoteId: "41000001",
      metrics: [{ at: now, source: "hn", values: { points: 1, comments: 0 } }],
    });
    expect(dueJobs([post, story, read], now)).toEqual([
      { name: "measure.item", payload: { botId: "bot-1", itemId: "x-1" } },
      { name: "measure.item", payload: { botId: "bot-1", itemId: "hn-1" } },
      { name: "hn.watch", payload: { botId: "bot-1", itemId: "hn-1" } },
      { name: "measure.item", payload: { botId: "bot-1", itemId: "hn-2" } },
    ]);
    expect(dueJobs([], now)).toEqual([]);
  });

  it("delivers a due authorized api item instead of checking it", () => {
    const api = testItem({
      id: "api-1",
      status: "authorized",
      path: "api",
      destinationId: "conn-1:account",
      remoteId: undefined,
      publishedAt: undefined,
    });
    const browser = testItem({ id: "browser-1", status: "authorized", path: "browser" });
    expect(dueJobs([api, browser], now)).toEqual([
      { name: "publish.deliver", payload: { botId: "bot-1", itemId: "api-1" } },
      { name: "measure.item", payload: { botId: "bot-1", itemId: "browser-1" } },
    ]);
  });

  it("delivers an autopilot item at its time: the send-time check runs in the job", () => {
    const queued = testItem({
      id: "auto-1",
      status: "scheduled",
      path: "api",
      destinationId: "conn-1:account",
      grantId: "mandate-1",
      scheduledFor: now,
      remoteId: undefined,
      publishedAt: undefined,
    });
    expect(dueJobs([queued], now)).toEqual([
      { name: "publish.deliver", payload: { botId: "bot-1", itemId: "auto-1" } },
    ]);
  });

  it("delivers again a delivering api item a crash left behind, and never checks it", () => {
    const stuck = testItem({
      id: "stuck-1",
      status: "delivering",
      path: "api",
      destinationId: "conn-1:account",
      remoteId: undefined,
      publishedAt: undefined,
    });
    expect(dueJobs([stuck], now)).toEqual([
      { name: "publish.deliver", payload: { botId: "bot-1", itemId: "stuck-1" } },
    ]);
  });
});
