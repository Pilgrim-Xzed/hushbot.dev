import type { CmoResults, WeeklyReview } from "@hush/contracts";
import { createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { LAST_MONDAY, NOW, OUT, PLAN, REVIEW, results, SERIES, weeklyFeed } from "../test-weekly";
import {
  addDays,
  barText,
  changeLabel,
  channelTotals,
  createCmoResults,
  dayLabel,
  editFreeLabel,
  latestReading,
  linePath,
  niceScale,
  outBars,
  outSummary,
  planLine,
  pointText,
  seriesDays,
  seriesPoints,
  seriesRuns,
  seriesTicks,
  seriesWindow,
  shippedAny,
  weekOf,
  weekOnWeek,
  weekRange,
  weekStory,
} from "./cmo-results";

const rpc = vi.hoisted(() => ({ marketingSpace: { results: vi.fn() } }));
vi.mock("./rpc", () => ({ rpc }));

const story = (feed = weeklyFeed(), now = NOW) => weekStory(feed, { now, timeZone: "UTC" });

describe("days", () => {
  it("steps day keys as calendar days, across a month and DST, with no zone shift", () => {
    expect(addDays("2026-10-05", 6)).toBe("2026-10-11");
    expect(addDays("2026-10-28", 7)).toBe("2026-11-04");
    expect(addDays("2026-03-30", -7)).toBe("2026-03-23");
    expect(dayLabel("2026-10-05", "en-US")).toBe("Oct 5");
    expect(dayLabel("2026-10-05", "en-GB")).toBe("5 Oct");
    expect(weekRange(LAST_MONDAY, "en-US")).toMatch(/^Oct 5\s–\s11$/);
    expect(weekRange(LAST_MONDAY, "en-GB")).toMatch(/^5\s?–\s?11 Oct$/);
  });
});

describe("weekStory", () => {
  it("says the week as A§2.8 does: channels in plan order with only what was measured", () => {
    const week = story();
    expect(week?.title).toBe("This week");
    expect(week?.current).toBe(true);
    expect(week?.channels).toEqual([
      { channel: "x", name: "X", out: "12 out", facts: ["2.9% engaged", "4,210 views"] },
      // LinkedIn shares no numbers: none are made up.
      { channel: "linkedin", name: "LinkedIn", out: "3 out", facts: [] },
      { channel: "cms", name: "Articles", out: "1 out", facts: ["85 visits so far"] },
    ]);
    expect(week?.tried).toEqual({
      change: "Open each post with a question",
      verdict: "better",
      rates: "3.6% vs 2.6%",
    });
    expect(week?.learned).toBe("Questions draw replies; links in the first post don't.");
    expect(week?.running).toBe("Post at 8:30 AM instead of noon on X, until Oct 18");
    expect(week?.plan).toBe(
      "X 14 · LinkedIn 3 · Articles 2 · Topics: setup in 5 minutes, pricing clarity",
    );
    expect(week?.ask).toBe("Allow 3 X posts a day.");
    expect(week?.pageId).toBe("page-results");
  });

  it("words every verdict, and a verdict of too few posts names no rates", () => {
    const tried = REVIEW.tried;
    if (!tried) throw new Error("fixture");
    const verdicts = {
      better: "better",
      worse: "worse",
      no_change: "no clear change",
      too_few: "too few posts",
    } as const;
    for (const [verdict, word] of Object.entries(verdicts)) {
      const review: WeeklyReview = {
        ...REVIEW,
        tried: { ...tried, verdict: verdict as keyof typeof verdicts },
      };
      const week = story(weeklyFeed({ review }));
      expect(week?.tried?.verdict).toBe(word);
      expect(week?.tried?.rates).toBe(verdict === "too_few" ? null : "3.6% vs 2.6%");
    }
    // A rate nobody measured is never shown.
    const unmeasured = { ...REVIEW, tried: { ...tried, rate: undefined } } as WeeklyReview;
    expect(story(weeklyFeed({ review: unmeasured }))?.tried?.rates).toBeNull();
  });

  it("counts removals only when there were some", () => {
    const review: WeeklyReview = {
      ...REVIEW,
      channels: [{ channel: "x", out: 4, removed: 1 }],
    };
    expect(story(weeklyFeed({ review }))?.channels[0]?.facts).toEqual(["1 removed"]);
  });

  it("is absent before the first review and when the stored review or its plan does not parse", () => {
    expect(story(weeklyFeed({ review: undefined }))).toBeNull();
    expect(weekStory(null, { now: NOW, timeZone: "UTC" })).toBeNull();
    const broken = weeklyFeed({ review: { ...REVIEW, weekOf: "last week" } as never });
    expect(story(broken)).toBeNull();
    expect(weekOf(broken)).toBeNull();
    // A plan that does not parse drops its lines; the review still reads.
    const noPlan = story(weeklyFeed({ plan: { ...PLAN, topics: [] } as never }));
    expect(noPlan?.plan).toBeNull();
    expect(noPlan?.running).toBeNull();
    expect(noPlan?.learned).toBe(REVIEW.learned);
  });

  it("says Latest review once the plan's week has passed, and drops an experiment that ended", () => {
    const later = new Date("2026-10-20T09:00:00.000Z");
    const week = story(weeklyFeed(), later);
    expect(week?.title).toBe("Latest review");
    expect(week?.current).toBe(false);
    expect(week?.running).toBeNull();
    // The plan is still the last one set.
    expect(week?.plan).toMatch(/^X 14/);
    // The last day of the experiment still shows it.
    expect(story(weeklyFeed(), new Date("2026-10-18T22:00:00.000Z"))?.running).not.toBeNull();
  });

  it("reads today in the reader's zone", () => {
    // Monday 19 Oct 01:00 in UTC is still Sunday 18 Oct in New York: the plan's week.
    const monday = new Date("2026-10-19T01:00:00.000Z");
    expect(weekStory(weeklyFeed(), { now: monday, timeZone: "UTC" })?.current).toBe(false);
    expect(weekStory(weeklyFeed(), { now: monday, timeZone: "America/New_York" })?.current).toBe(
      true,
    );
  });

  it("writes the plan with only the channels it sets", () => {
    expect(planLine({ ...PLAN, cadence: { linkedin: 2 } })).toBe(
      "LinkedIn 2 · Topics: setup in 5 minutes, pricing clarity",
    );
  });
});

describe("Out per week", () => {
  it("draws twelve weeks, the current one last, and sums them in words", () => {
    const value = results();
    const bars = outBars(value.weeks, "en-US");
    expect(bars).toHaveLength(12);
    expect(bars.map((bar) => bar.value)).toEqual([...OUT]);
    expect(bars.filter((bar) => bar.current).map((bar) => bar.start)).toEqual(["2026-10-12"]);
    expect(bars[10]?.label).toBe("Oct 5");
    expect(barText(bars[10] ?? bars[0]!, "out", "en-US")).toBe("Week of Oct 5: 9 out");
    expect(barText(bars[11] ?? bars[0]!, "out", "en-US")).toBe("Week of Oct 12 (this week): 3 out");
    expect(outSummary(value.weeks)).toBe("41 out in 12 weeks");
  });

  it("totals channels this week and over twelve, busiest first, leaving silent ones off", () => {
    expect(channelTotals(results().weeks)).toEqual([
      { channel: "x", name: "X", week: 2, total: 24 },
      { channel: "cms", name: "Articles", week: 1, total: 17 },
    ]);
  });

  it("knows when nothing went out", () => {
    const quiet = results({
      weeks: results().weeks.map((week) => ({ ...week, out: 0, byChannel: {} })),
      live: 0,
      removed: 0,
      top: [],
    });
    expect(shippedAny(quiet)).toBe(false);
    expect(shippedAny(results())).toBe(true);
    expect(editFreeLabel(null)).toBe("—");
    expect(editFreeLabel(0.75)).toBe("75%");
  });
});

describe("niceScale", () => {
  it("rounds the top up to a 1, 2 or 5 step, in whole counts", () => {
    expect(niceScale(9)).toEqual({ max: 10, ticks: [0, 5, 10] });
    expect(niceScale(16)).toEqual({ max: 20, ticks: [0, 5, 10, 15, 20] });
    expect(niceScale(5300)).toEqual({ max: 6000, ticks: [0, 2000, 4000, 6000] });
    expect(niceScale(3)).toEqual({ max: 3, ticks: [0, 1, 2, 3] });
    expect(niceScale(1)).toEqual({ max: 1, ticks: [0, 1] });
    expect(niceScale(0)).toEqual({ max: 1, ticks: [0] });
  });
});

describe("search and visits", () => {
  it("reads each row as its own 7-day point, oldest first, one per day, never summed", () => {
    const shuffled = [SERIES[3], SERIES[0], SERIES[4], SERIES[1], SERIES[2], SERIES[4]].filter(
      (row) => row !== undefined,
    );
    const days = seriesDays(shuffled);
    expect(days.map((row) => row.day)).toEqual(SERIES.map((row) => row.day));
    // A day listed twice is one reading, as read: never added up.
    expect(days.at(-1)).toEqual(SERIES[4]);
    expect(seriesDays(undefined)).toEqual([]);
    expect(seriesWindow([])).toBeNull();
  });

  it("spans the 90 days to the newest reading, each point at its day", () => {
    const days = seriesDays(SERIES);
    const window = seriesWindow(days);
    expect(window).toEqual({ start: "2026-07-16", end: "2026-10-13", days: 90 });
    if (!window) throw new Error("window");
    const points = seriesPoints(days, "sessions", window);
    expect(points).toEqual([
      { day: "2026-09-29", at: 75, value: 200 },
      { day: "2026-10-04", at: 80, value: 220 },
      { day: "2026-10-11", at: 87, value: 250 },
      { day: "2026-10-12", at: 88, value: 255 },
      { day: "2026-10-13", at: 89, value: 260 },
    ]);
    // A reading older than the window is left off rather than squeezed in.
    const old = seriesDays([
      { day: "2026-07-01", clicks: 1, impressions: 1, sessions: 1 },
      ...SERIES,
    ]);
    expect(seriesPoints(old, "clicks", window).map((point) => point.day)).not.toContain(
      "2026-07-01",
    );
    expect(pointText(points[4] ?? points[0]!, "visits", "en-US")).toBe(
      "7 days to Oct 13: 260 visits",
    );
  });

  it("breaks the line at a day nobody read, so no stretch of it stands for a missing number", () => {
    const days = seriesDays(SERIES);
    const window = seriesWindow(days);
    if (!window) throw new Error("window");
    const runs = seriesRuns(seriesPoints(days, "clicks", window));
    expect(runs.map((run) => run.map((point) => point.day))).toEqual([
      ["2026-09-29"],
      ["2026-10-04"],
      ["2026-10-11", "2026-10-12", "2026-10-13"],
    ]);
    const scale = niceScale(120);
    expect(scale.max).toBe(150);
    const run = runs[2] ?? [];
    expect(linePath(run, scale)).toBe("M87 33.33 L88 30.67 L89 20");
  });

  it("draws no point for a figure nobody read, and names the newest figure that was (R20)", () => {
    // Search Console alone on the newest two days: no visits were read, never 0 visits.
    const days = seriesDays(
      SERIES.map((row) => (row.day >= "2026-10-12" ? { ...row, sessions: null } : row)),
    );
    const window = seriesWindow(days);
    if (!window) throw new Error("window");
    expect(seriesPoints(days, "sessions", window).map((point) => point.day)).toEqual([
      "2026-09-29",
      "2026-10-04",
      "2026-10-11",
    ]);
    expect(latestReading(days, "sessions")?.day).toBe("2026-10-11");
    expect(latestReading(days, "clicks")?.day).toBe("2026-10-13");
    expect(
      latestReading(
        days.map((row) => ({ ...row, sessions: null })),
        "sessions",
      ),
    ).toBeNull();
    // No change is claimed against a week nobody read.
    const unread = [...days, { day: "2026-10-06", clicks: 100, impressions: 0, sessions: null }];
    const newest = days.at(-1);
    if (!newest) throw new Error("fixture");
    expect(weekOnWeek(unread, newest, "sessions")).toBeNull();
    expect(weekOnWeek(unread, newest, "clicks")).toBeCloseTo(0.2);
  });

  it("names Mondays four weeks apart on the time axis, counted back from the newest", () => {
    const window = seriesWindow(seriesDays(SERIES));
    if (!window) throw new Error("window");
    expect(seriesTicks(window, "en-US")).toEqual([
      { day: "2026-07-20", at: 4, label: "Jul 20" },
      { day: "2026-08-17", at: 32, label: "Aug 17" },
      { day: "2026-09-14", at: 60, label: "Sep 14" },
      { day: "2026-10-12", at: 88, label: "Oct 12" },
    ]);
  });

  it("compares a reading with the one exactly a week before it, never an overlapping one", () => {
    const latest = SERIES.at(-1);
    if (!latest) throw new Error("fixture");
    // Oct 13 against Oct 6: none was read that day, so no change is claimed.
    expect(weekOnWeek(SERIES, latest, "clicks")).toBeNull();
    const withWeekBefore = [
      ...SERIES,
      { day: "2026-10-06", clicks: 100, impressions: 0, sessions: 260 },
    ];
    expect(weekOnWeek(withWeekBefore, latest, "clicks")).toBeCloseTo(0.2);
    expect(weekOnWeek(withWeekBefore, latest, "impressions")).toBeNull();
    expect(changeLabel(0.2, "en-US")).toBe("+20.0%");
    expect(changeLabel(-0.034, "en-US")).toBe("−3.4%");
    expect(changeLabel(0, "en-US")).toBe("No change");
  });
});

describe("createCmoResults", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("reads on a change of what it follows, never on its first value, and drops a stale read", async () => {
    rpc.marketingSpace.results.mockReset();
    rpc.marketingSpace.results.mockImplementation(async () => results());
    const [follow, setFollow] = createSignal<object | null>(null);
    const [bot, setBot] = createSignal("bot-a");
    const store = createRoot((dispose) => ({
      dispose,
      ...createCmoResults(bot, { timeZone: () => "Not/AZone", reloadOn: follow }),
    }));
    expect(store.state()).toBe("loading");
    await settle();
    // A zone this runtime doesn't know is not sent: the server uses the CMO's own.
    expect(rpc.marketingSpace.results).toHaveBeenLastCalledWith({ botId: "bot-a" });
    expect(store.state()).toBe("ready");
    setFollow({});
    await settle();
    expect(rpc.marketingSpace.results).toHaveBeenCalledTimes(1);
    setFollow({});
    await settle();
    expect(rpc.marketingSpace.results).toHaveBeenCalledTimes(2);
    // A later failure keeps the figures shown.
    rpc.marketingSpace.results.mockRejectedValueOnce(new Error("offline"));
    store.reload();
    await settle();
    expect(store.state()).toBe("ready");
    // Another CMO's figures never show while its own load.
    let release: (value: CmoResults) => void = () => {};
    rpc.marketingSpace.results.mockImplementationOnce(
      () => new Promise<CmoResults>((resolve) => (release = resolve)),
    );
    setBot("bot-b");
    expect(store.results()).toBeNull();
    expect(store.state()).toBe("loading");
    release(results({ live: 7 }));
    await settle();
    expect(store.results()?.live).toBe(7);
    store.dispose();
  });

  it("without anything to follow, reads again when the window comes back", async () => {
    rpc.marketingSpace.results.mockReset();
    rpc.marketingSpace.results.mockImplementation(async () => results());
    const store = createRoot((dispose) => ({
      dispose,
      ...createCmoResults(() => "bot-a", { timeZone: () => "UTC" }),
    }));
    await settle();
    expect(rpc.marketingSpace.results).toHaveBeenLastCalledWith({
      botId: "bot-a",
      timeZone: "UTC",
    });
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(rpc.marketingSpace.results).toHaveBeenCalledTimes(2);
    store.dispose();
  });
});
