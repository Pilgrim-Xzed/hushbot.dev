import type { MarketingBlock } from "@hush/contracts";
import {
  CmoResultsSchema,
  RESULTS_SERIES_DAYS,
  RESULTS_TOP_MAX,
  RESULTS_WEEKS,
  validateMarketingAnswer,
} from "@hush/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BotNotFoundError } from "./chat.js";
import { cmoTimeZone } from "./cmo-slots.js";
import type { Bot, MarketingItem, MarketingItemMetrics, Schedule } from "./domain.js";
import { ANALYTICS_METRICS_SOURCE } from "./jobs/analytics-pull.js";
import { marketingBodyHash, marketingFeed } from "./marketing-items.js";
import {
  bucketResultsWeeks,
  localWeekStart,
  marketingResults,
  RESULTS_ITEMS_WINDOW_MS,
  resultsTop,
  shiftDayKey,
  weekStartOfDay,
} from "./marketing-results.js";
import { createMemoryRepos } from "./memory.js";

// Fake ids and sample content only.
const NOW = new Date("2026-10-14T15:00:00.000Z"); // a Wednesday
const DAY = 86_400_000;
const NEW_YORK = "America/New_York";

const ROOT: Bot = {
  id: "cmo",
  userId: "owner",
  name: "CMO",
  description: "",
  character: "hush",
  templateId: "cmo",
  templateSpaceId: "space-a",
  templateSetup: "ready",
  createdAt: new Date("2026-06-01T00:00:00.000Z"),
};

async function setup(options: { slotZone?: string } = {}) {
  const repos = createMemoryRepos();
  const clock = { now: NOW };
  const deps = { repos, now: () => clock.now };
  await repos.bots.create(ROOT);
  if (options.slotZone) {
    const schedule: Schedule = {
      id: "slot-measure",
      botId: ROOT.id,
      instruction: "Slot Measure.",
      days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
      time: "08:00",
      timeZone: options.slotZone,
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: false,
      freshStart: true,
      effort: "low",
      slot: "measure",
      createdAt: ROOT.createdAt,
      updatedAt: ROOT.createdAt,
    };
    await repos.schedules.create(schedule);
  }
  let count = 0;
  /** An item that went out at `publishedAt` (created then too), published unless told otherwise. */
  const shipped = async (publishedAt: string, over: Partial<MarketingItem> = {}) => {
    count += 1;
    const body = `A fictional post number ${count}.`;
    const at = new Date(publishedAt);
    const created: MarketingItem = {
      id: `item-${String(count).padStart(3, "0")}`,
      botId: ROOT.id,
      kind: "post",
      channel: "x",
      status: "published",
      path: "api",
      title: `Fictional item ${count}`,
      body,
      bodyHash: marketingBodyHash(body),
      publishedAt: at,
      checks: [],
      metrics: [],
      version: 1,
      createdAt: at,
      updatedAt: at,
      ...over,
    };
    await repos.marketingItems.create(created);
    return created;
  };
  const results = (timeZone?: string) =>
    marketingResults(deps, {
      userId: "owner",
      botId: ROOT.id,
      ...(timeZone ? { timeZone } : {}),
    });
  return { repos, clock, deps, shipped, results };
}

const google = (at: string, clicks: number, sessions: number): MarketingItemMetrics => ({
  at: new Date(at),
  source: ANALYTICS_METRICS_SOURCE,
  values: { days: 7, clicks, impressions: clicks * 20, sessions },
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("day keys and weeks", () => {
  it("counts calendar days and Monday starts without a zone or a clock change", () => {
    expect(shiftDayKey("2026-10-12", -7)).toBe("2026-10-05");
    expect(shiftDayKey("2026-02-28", 1)).toBe("2026-03-01");
    expect(shiftDayKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(weekStartOfDay("2026-10-12")).toBe("2026-10-12"); // a Monday
    expect(weekStartOfDay("2026-10-11")).toBe("2026-10-05"); // the Sunday before
    expect(weekStartOfDay("2026-11-01")).toBe("2026-10-26"); // the Sunday the US clocks go back
  });

  it("reads the local Monday in the zone given, UTC for an unknown one", () => {
    const sundayNight = new Date("2026-10-12T03:30:00.000Z"); // Sunday 23:30 in New York
    expect(localWeekStart(sundayNight, NEW_YORK)).toBe("2026-10-05");
    expect(localWeekStart(sundayNight, "UTC")).toBe("2026-10-12");
    expect(localWeekStart(sundayNight, "Not/AZone")).toBe("2026-10-12");
    // Auckland is already well into Monday.
    expect(localWeekStart(new Date("2026-10-11T12:30:00.000Z"), "Pacific/Auckland")).toBe(
      "2026-10-12",
    );
  });
});

describe("marketingResults", () => {
  it("buckets twelve weeks in the CMO's zone: out per week and channel, live and removed", async () => {
    const t = await setup({ slotZone: NEW_YORK });
    await t.shipped("2026-10-12T03:30:00.000Z"); // Sunday 23:30 New York: the week of 5 Oct
    await t.shipped("2026-10-06T16:00:00.000Z", { status: "removed" });
    await t.shipped("2026-10-13T14:00:00.000Z", { channel: "linkedin" });
    await t.shipped("2026-09-01T12:00:00.000Z", { channel: "cms", kind: "article" });
    await t.shipped("2026-07-27T03:00:00.000Z"); // Sunday night in New York: before the twelve weeks
    // Never out: a CMS draft, a failure, a proposal, and one published long before the window.
    await t.shipped("2026-10-07T12:00:00.000Z", { status: "draft", channel: "cms" });
    await t.shipped("2026-10-07T13:00:00.000Z", { status: "failed", publishedAt: undefined });
    await t.shipped("2026-10-07T14:00:00.000Z", { status: "proposed", publishedAt: undefined });
    await t.shipped("2026-10-08T12:00:00.000Z", {
      createdAt: new Date(NOW.getTime() - RESULTS_ITEMS_WINDOW_MS - DAY),
    });

    const results = await t.results("UTC");
    expect(CmoResultsSchema.safeParse(results).success).toBe(true);
    expect(results.weeks).toHaveLength(RESULTS_WEEKS);
    expect(results.weeks[0]?.start).toBe("2026-07-27");
    expect(results.weeks.at(-1)?.start).toBe("2026-10-12");
    // Every week is a Monday, seven days apart, the current one last.
    results.weeks.forEach((week, index) => {
      expect(weekStartOfDay(week.start)).toBe(week.start);
      if (index > 0) expect(shiftDayKey(results.weeks[index - 1]!.start, 7)).toBe(week.start);
    });
    const week = (start: string) => results.weeks.find((entry) => entry.start === start);
    expect(week("2026-10-12")).toEqual({ start: "2026-10-12", out: 1, byChannel: { linkedin: 1 } });
    expect(week("2026-10-05")).toEqual({ start: "2026-10-05", out: 2, byChannel: { x: 2 } });
    expect(week("2026-08-31")).toEqual({ start: "2026-08-31", out: 1, byChannel: { cms: 1 } });
    expect(week("2026-07-27")).toEqual({ start: "2026-07-27", out: 0, byChannel: {} });
    expect(results.weeks.reduce((sum, entry) => sum + entry.out, 0)).toBe(4);
    expect(results.live).toBe(3);
    expect(results.removed).toBe(1);
    expect(results.top).toEqual([]);
    expect(results).not.toHaveProperty("series");
  });

  it("(X8) slots on New York time, reader on UTC: Sunday 23:30 New York stays in the review's week", async () => {
    const t = await setup({ slotZone: NEW_YORK });
    const sundayNight = new Date("2026-10-12T03:30:00.000Z"); // Sunday 11 Oct, 23:30 in New York
    await t.shipped(sundayNight.toISOString());
    // The one zone the review, This week and Results all count in (R7).
    const zone = await cmoTimeZone(t.deps, ROOT.id, "UTC");
    expect(zone).toBe(NEW_YORK);
    // On Wednesday the week under review is the one before this Monday: 5 to 11 Oct.
    const reviewed = shiftDayKey(localWeekStart(NOW, zone), -7);
    expect(reviewed).toBe("2026-10-05");
    expect(localWeekStart(sundayNight, zone)).toBe(reviewed);
    const results = await t.results("UTC");
    expect(results.weeks.find((week) => week.start === reviewed)?.out).toBe(1);
    expect(results.weeks.at(-1)).toEqual({ start: "2026-10-12", out: 0, byChannel: {} });
    // The reader's zone alone, before any slot exists, would have put it in the week of 12 Oct.
    const bare = await setup();
    await bare.shipped(sundayNight.toISOString());
    expect((await bare.results("UTC")).weeks.at(-1)?.out).toBe(1);
  });

  it("(X8) keeps Sunday night in the slots' week on both sides of a change of clocks, the reader on UTC", async () => {
    for (const [now, sunday, monday, weekOf] of [
      // Clocks go forward on Sunday 8 March: 23:30 that night is EDT.
      [
        "2026-03-11T15:00:00.000Z",
        "2026-03-09T03:30:00.000Z",
        "2026-03-09T04:30:00.000Z",
        "2026-03-02",
      ],
      // Clocks go back on Sunday 1 November: 23:30 that night is EST.
      [
        "2026-11-04T15:00:00.000Z",
        "2026-11-02T04:30:00.000Z",
        "2026-11-02T05:30:00.000Z",
        "2026-10-26",
      ],
    ] as const) {
      const t = await setup({ slotZone: NEW_YORK });
      t.clock.now = new Date(now);
      await t.shipped(sunday); // Sunday 23:30 in New York, Monday in UTC
      await t.shipped(monday, { channel: "linkedin" }); // Monday 00:30 in New York
      const { weeks } = await t.results("UTC");
      expect(weeks.at(-2)).toEqual({ start: weekOf, out: 1, byChannel: { x: 1 } });
      expect(weeks.at(-1)).toEqual({
        start: shiftDayKey(weekOf, 7),
        out: 1,
        byChannel: { linkedin: 1 },
      });
      // The weekly review counts the same Sunday in the same week.
      expect(localWeekStart(new Date(sunday), await cmoTimeZone(t.deps, ROOT.id, "UTC"))).toBe(
        weekOf,
      );
    }
  });

  it("falls back to the reader's zone without slots, then UTC, and stays put across a change of clocks", async () => {
    const t = await setup();
    t.clock.now = new Date("2026-11-04T15:00:00.000Z"); // New York is on EST from 1 Nov
    await t.shipped("2026-11-02T04:30:00.000Z"); // Sunday 1 Nov, 23:30 EST
    await t.shipped("2026-11-02T05:30:00.000Z"); // Monday 2 Nov, 00:30 EST
    const york = await t.results(NEW_YORK);
    expect(york.weeks.at(-1)).toEqual({ start: "2026-11-02", out: 1, byChannel: { x: 1 } });
    expect(york.weeks.at(-2)).toEqual({ start: "2026-10-26", out: 1, byChannel: { x: 1 } });
    // No reader's zone and no slots: UTC, where both fall on Monday 2 Nov.
    const utc = await t.results();
    expect(utc.weeks.at(-1)).toEqual({ start: "2026-11-02", out: 2, byChannel: { x: 2 } });
  });

  it("lists what worked by each item's latest Google sample, never a sum, at most five", async () => {
    const t = await setup({ slotZone: NEW_YORK });
    // Two cumulative samples: the month's figures stand, not week + month.
    const twice = await t.shipped("2026-09-01T12:00:00.000Z", {
      metrics: [
        google("2026-09-08T12:00:00.000Z", 3, 10),
        { at: new Date("2026-09-09T12:00:00.000Z"), source: "x", values: { impressions: 900 } },
        google("2026-10-01T12:00:00.000Z", 5, 12),
      ],
    });
    // Out of order in storage: the newer sample still wins.
    const reordered = await t.shipped("2026-09-02T12:00:00.000Z", {
      channel: "cms",
      kind: "article",
      metrics: [
        google("2026-10-02T12:00:00.000Z", 8, 12),
        google("2026-09-09T12:00:00.000Z", 1, 2),
      ],
    });
    // Removed since, but it brought visits while it was up.
    const removed = await t.shipped("2026-09-03T12:00:00.000Z", {
      status: "removed",
      metrics: [google("2026-09-10T12:00:00.000Z", 1, 40)],
    });
    // Measured at nothing, or not measured yet: neither "worked".
    await t.shipped("2026-09-04T12:00:00.000Z", {
      metrics: [google("2026-09-11T12:00:00.000Z", 0, 0)],
    });
    await t.shipped("2026-10-13T12:00:00.000Z");
    const rest = [];
    for (const sessions of [1, 2, 3]) {
      rest.push(
        await t.shipped(`2026-09-1${sessions}T12:00:00.000Z`, {
          metrics: [google(`2026-09-2${sessions}T12:00:00.000Z`, 0, sessions)],
        }),
      );
    }
    const results = await t.results();
    expect(results.top).toEqual([
      { itemId: removed.id, title: removed.title, channel: "x", clicks: 1, sessions: 40 },
      { itemId: reordered.id, title: reordered.title, channel: "cms", clicks: 8, sessions: 12 },
      { itemId: twice.id, title: twice.title, channel: "x", clicks: 5, sessions: 12 },
      { itemId: rest[2]!.id, title: rest[2]!.title, channel: "x", clicks: 0, sessions: 3 },
      { itemId: rest[1]!.id, title: rest[1]!.title, channel: "x", clicks: 0, sessions: 2 },
    ]);
    expect(results.top).toHaveLength(RESULTS_TOP_MAX);
    expect(CmoResultsSchema.safeParse(results).success).toBe(true);
  });

  it("leaves out a sample whose figures are no counts, and items outside the twelve weeks", () => {
    const base = {
      botId: ROOT.id,
      kind: "post" as const,
      channel: "x" as const,
      status: "published" as const,
      path: "api" as const,
      body: "Fictional.",
      bodyHash: marketingBodyHash("Fictional."),
      checks: [],
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      publishedAt: new Date("2026-10-13T12:00:00.000Z"),
    };
    const odd: MarketingItem = {
      ...base,
      id: "odd",
      title: "Odd figures",
      metrics: [
        {
          at: NOW,
          source: ANALYTICS_METRICS_SOURCE,
          values: { clicks: Number.NaN, sessions: 4 },
        },
      ],
    };
    const missing: MarketingItem = {
      ...base,
      id: "missing",
      title: "No sessions figure",
      metrics: [{ at: NOW, source: ANALYTICS_METRICS_SOURCE, values: { clicks: 4 } }],
    };
    const old: MarketingItem = {
      ...base,
      id: "old",
      title: "Long ago",
      publishedAt: new Date("2026-01-05T12:00:00.000Z"),
      metrics: [google("2026-01-12T12:00:00.000Z", 9, 9)],
    };
    // No Analytics: the visits nobody read are null, never 0 (R20); a figure that is no count leaves the item out.
    const searchOnly = {
      itemId: "missing",
      title: "No sessions figure",
      channel: "x",
      clicks: 4,
      sessions: null,
    };
    expect(resultsTop([odd, missing])).toEqual([searchOnly]);
    const bucketed = bucketResultsWeeks([odd, missing, old], NOW, "UTC");
    expect(bucketed.out.map((item) => item.id)).toEqual(["odd", "missing"]);
    expect(resultsTop(bucketed.out)).toEqual([searchOnly]);
    // An item with visits ranks above one whose visits nobody read.
    const visited: MarketingItem = {
      ...missing,
      id: "visited",
      metrics: [google("2026-10-13T12:00:00.000Z", 1, 1)],
    };
    expect(resultsTop([missing, visited]).map((item) => item.itemId)).toEqual([
      "visited",
      "missing",
    ]);
  });

  it("shows the Feed's own edit-free figure: null before any approval", async () => {
    const t = await setup();
    expect((await t.results()).editFreeRate).toBeNull();
    const hash = marketingBodyHash("A fictional post number 1.");
    await t.shipped("2026-10-13T12:00:00.000Z", { approvedAt: NOW, proposedHash: hash });
    await t.shipped("2026-10-13T13:00:00.000Z", { approvedAt: NOW, proposedHash: "b".repeat(64) });
    // A card decision with one of three items edited counts too.
    const block: MarketingBlock = {
      kind: "marketing",
      id: "publish-card",
      version: 1,
      card: {
        type: "publish",
        objective: "Announce the fictional launch",
        items: ["a", "b", "c"].map((id) => ({
          id,
          kind: "post" as const,
          channel: "x" as const,
          title: `Note ${id}`,
          body: `Fictional note ${id}.`,
          path: "handoff" as const,
        })),
      },
    };
    const response = validateMarketingAnswer(block, {
      blockId: "publish-card",
      version: 1,
      action: "authorize",
      selectedIds: ["a", "b", "c"],
      edits: [{ id: "a", body: "Fictional note a, edited." }],
    });
    expect(response).not.toBeNull();
    const card: MarketingBlock = { ...block, ...(response ? { response } : {}) };
    await t.repos.messages.append(ROOT.id, (seq) => ({
      id: "card",
      botId: ROOT.id,
      seq,
      role: "bot",
      blocks: [card],
      createdAt: NOW,
    }));
    const results = await t.results();
    const feed = await marketingFeed(t.deps, { userId: "owner", botId: ROOT.id });
    expect(results.editFreeRate).toBe(feed.editFreeRate);
    expect(results.editFreeRate).toBe(3 / 5);
  });

  it("charts the newest stored days oldest first, and has no series before the first", async () => {
    const t = await setup();
    expect(await t.results()).not.toHaveProperty("series");
    for (let index = 0; index < RESULTS_SERIES_DAYS + 5; index += 1) {
      await t.repos.marketingMeasures.upsert({
        botId: ROOT.id,
        day: shiftDayKey("2026-10-14", -index),
        clicks: index,
        impressions: index * 10,
        sessions: index * 2,
      });
    }
    // Another bot's days never show.
    await t.repos.marketingMeasures.upsert({
      botId: "someone-else",
      day: "2026-10-15",
      clicks: 99,
      impressions: 99,
      sessions: 99,
    });
    const { series } = await t.results();
    expect(series).toHaveLength(RESULTS_SERIES_DAYS);
    expect(series?.[0]).toEqual({
      day: shiftDayKey("2026-10-14", -(RESULTS_SERIES_DAYS - 1)),
      clicks: RESULTS_SERIES_DAYS - 1,
      impressions: (RESULTS_SERIES_DAYS - 1) * 10,
      sessions: (RESULTS_SERIES_DAYS - 1) * 2,
    });
    expect(series?.at(-1)).toEqual({ day: "2026-10-14", clicks: 0, impressions: 0, sessions: 0 });
    const days = series?.map((entry) => entry.day) ?? [];
    expect([...days].sort()).toEqual(days);
  });

  it("reads a task session's parent, and finds no other owner's bot and no bot but a CMO", async () => {
    const t = await setup({ slotZone: NEW_YORK });
    await t.shipped("2026-10-13T12:00:00.000Z");
    await t.repos.bots.create({ ...ROOT, id: "task", parentBotId: ROOT.id, task: "Launch" });
    const fromTask = await marketingResults(t.deps, { userId: "owner", botId: "task" });
    expect(fromTask.weeks.at(-1)?.out).toBe(1);
    await t.repos.bots.create({ ...ROOT, id: "theirs", userId: "someone-else" });
    await t.repos.bots.create({ ...ROOT, id: "plain", templateId: undefined });
    for (const botId of ["theirs", "plain", "missing"]) {
      await expect(marketingResults(t.deps, { userId: "owner", botId })).rejects.toBeInstanceOf(
        BotNotFoundError,
      );
    }
  });

  it("logs nothing, the reader's zone included", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const t = await setup({ slotZone: NEW_YORK });
    await t.shipped("2026-10-13T12:00:00.000Z", {
      metrics: [google("2026-10-14T12:00:00.000Z", 2, 3)],
    });
    await t.results("Europe/Paris");
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
