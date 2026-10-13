import { describe, expect, it } from "vitest";
import type { MarketingItem } from "../domain.js";
import type { JobDeps } from "../jobs.js";
import { createMemoryRepos } from "../memory.js";
import {
  HN_COMMENT_NODES_MAX,
  HN_ITEM_API,
  HN_WATCH_BYTES,
  HN_WATCH_TIMEOUT_MS,
  hnMetricsOf,
  hnWatchJob,
  nextHnMetricsAt,
} from "./hn-watch.js";
import { createFakeSafeFetch, createTestItemRepo, testItem } from "./test-support.js";

const PUBLISHED = new Date("2026-10-01T09:00:00.000Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(PUBLISHED.getTime() + days * DAY);
const STORY = `${HN_ITEM_API}41000000`;
const story = (overrides: Partial<MarketingItem> = {}) =>
  testItem({ channel: "hacker_news", remoteId: "41000000", ...overrides });
const THREAD = JSON.stringify({
  id: 41000000,
  points: 42,
  children: [
    { id: 1, children: [{ id: 2, children: [] }, { id: 3 }] },
    { id: 4, children: [] },
    null,
  ],
});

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

describe("hnMetricsOf", () => {
  it("counts points and every nested comment", () => {
    expect(hnMetricsOf(JSON.parse(THREAD))).toEqual({ points: 42, comments: 4 });
    expect(hnMetricsOf({})).toEqual({ points: 0, comments: 0 });
    expect(hnMetricsOf({ points: "many", children: "none" })).toEqual({ points: 0, comments: 0 });
    expect(hnMetricsOf(null)).toBeNull();
    expect(hnMetricsOf("story")).toBeNull();
  });

  it("counts a very wide thread up to the cap without overflowing", () => {
    const wide = Array.from({ length: 3 * HN_COMMENT_NODES_MAX }, (_, id) => ({ id }));
    expect(hnMetricsOf({ points: 1, children: wide })).toEqual({
      points: 1,
      comments: HN_COMMENT_NODES_MAX,
    });
  });
});

describe("nextHnMetricsAt", () => {
  it("follows the liveness cadence for published Hacker News items with an id", () => {
    expect(nextHnMetricsAt(story())).toEqual(at(1));
    const read = { at: at(1), source: "hn", values: {} };
    expect(nextHnMetricsAt(story({ metrics: [read] }))).toEqual(at(7));
    expect(nextHnMetricsAt(story({ metrics: [read, read] }))).toEqual(at(30));
    expect(nextHnMetricsAt(story({ metrics: [read, read, read] }))).toBeNull();
    // Other sources do not count against the cadence.
    expect(nextHnMetricsAt(story({ metrics: [{ ...read, source: "other" }] }))).toEqual(at(1));
    expect(nextHnMetricsAt(testItem())).toBeNull();
    expect(nextHnMetricsAt(story({ status: "waiting" }))).toBeNull();
    expect(nextHnMetricsAt(story({ remoteId: undefined }))).toBeNull();
    expect(nextHnMetricsAt(story({ remoteId: "../admin" }))).toBeNull();
    expect(nextHnMetricsAt(story({ publishedAt: undefined }))).toBeNull();
  });
});

describe("hnWatchJob", () => {
  it("records points and comments from the bounded Algolia read", async () => {
    const t = setup([story()], { [STORY]: { text: THREAD, contentType: "application/json" } });
    await t.ready;
    await hnWatchJob(t.deps, { botId: "bot-1", itemId: "item-1" });
    expect(t.fetch.calls).toEqual([
      { url: STORY, options: { maxBytes: HN_WATCH_BYTES, timeoutMs: HN_WATCH_TIMEOUT_MS } },
    ]);
    expect(await t.item()).toMatchObject({
      metrics: [{ at: at(1), source: "hn", values: { points: 42, comments: 4 } }],
      checks: [],
      version: 2,
    });
  });

  it("reads once per due date, a day, a week and a month out", async () => {
    const t = setup([story()], { [STORY]: THREAD });
    await t.ready;
    const run = () => hnWatchJob(t.deps, { botId: "bot-1", itemId: "item-1" });
    t.clock.now = at(0.9);
    await run();
    expect(t.fetch.calls).toHaveLength(0);
    t.clock.now = at(1);
    await run();
    await run();
    t.clock.now = at(7);
    await run();
    t.clock.now = at(30);
    await run();
    t.clock.now = at(90);
    await run();
    expect(t.fetch.calls).toHaveLength(3);
    expect((await t.item())?.metrics.map((entry) => entry.at)).toEqual([at(1), at(7), at(30)]);
  });

  it("records an empty read when the API fails or answers nonsense, so the cadence moves on", async () => {
    const t = setup(
      [story(), story({ id: "b", remoteId: "41000001" }), story({ id: "c", remoteId: "41000002" })],
      {
        [STORY]: { status: 500, text: "" },
        [`${HN_ITEM_API}41000001`]: "not json",
        [`${HN_ITEM_API}41000002`]: { error: new Error("boom") },
      },
    );
    await t.ready;
    for (const id of ["item-1", "b", "c"]) {
      await hnWatchJob(t.deps, { botId: "bot-1", itemId: id });
      expect((await t.item(id))?.metrics).toEqual([{ at: at(1), source: "hn", values: {} }]);
    }
  });

  it("ignores items that are not published Hacker News stories, and foreign ones", async () => {
    const t = setup([
      testItem(),
      story({ id: "w", status: "waiting" }),
      story({ id: "n", remoteId: undefined }),
    ]);
    await t.ready;
    await hnWatchJob(t.deps, { botId: "bot-1" });
    await hnWatchJob(t.deps, { botId: "bot-1", itemId: "item-1" });
    await hnWatchJob(t.deps, { botId: "bot-1", itemId: "w" });
    await hnWatchJob(t.deps, { botId: "bot-1", itemId: "n" });
    await hnWatchJob(t.deps, { botId: "bot-2", itemId: "item-1" });
    expect(t.fetch.calls).toHaveLength(0);
    for (const id of ["item-1", "w", "n"]) expect((await t.item(id))?.version).toBe(1);
  });
});
