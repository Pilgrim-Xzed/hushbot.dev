import type { SlotRun } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import {
  AUTOPILOT,
  at,
  FAILED,
  feedOf,
  HANDOFF,
  ledgerItem,
  NOW,
  PROPOSED,
  SHIPPED_ARTICLE,
  SHIPPED_X,
  STOPPED,
  TIMED_ARTICLE,
} from "../test-cmo-space";
import {
  addDays,
  CALENDAR_WEEKS_AHEAD,
  CALENDAR_WEEKS_BACK,
  calendarEntries,
  dayLabel,
  dayName,
  timeLabel,
  unplacedCount,
  weekDays,
  weekRangeLabel,
  weekStart,
} from "./cmo-calendar";

const UTC = { now: NOW, timeZone: "UTC" };
const run = (slot: string, name: string, minutes: number): SlotRun => ({
  slot,
  name,
  at: at(minutes),
});

describe("weeks", () => {
  it.each([
    // New York leaves daylight time on Sunday 1 November.
    ["America/New_York", "2026-11-01T12:00:00.000Z", "2026-10-26"],
    ["America/New_York", "2026-11-02T04:30:00.000Z", "2026-10-26"],
    ["America/New_York", "2026-11-02T05:30:00.000Z", "2026-11-02"],
    // London on Sunday 25 October.
    ["Europe/London", "2026-10-25T23:30:00.000Z", "2026-10-19"],
    ["Europe/London", "2026-10-26T00:30:00.000Z", "2026-10-26"],
    // Sydney enters daylight time on Sunday 4 October.
    ["Australia/Sydney", "2026-10-04T12:30:00.000Z", "2026-09-28"],
    ["Australia/Sydney", "2026-10-04T13:30:00.000Z", "2026-10-05"],
  ])("starts on the reader's Monday in %s (%s)", (zone, instant, monday) => {
    expect(weekStart(instant, zone)).toBe(monday);
  });

  it("is seven calendar days, Monday first, across a clock change", () => {
    expect(weekDays("2026-10-26")).toEqual([
      "2026-10-26",
      "2026-10-27",
      "2026-10-28",
      "2026-10-29",
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
    ]);
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2026-03-02", -1)).toBe("2026-03-01");
    // An unknown zone reads as the device's, never throws.
    expect(weekStart(NOW, "Not/AZone")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("reaches from last week to two weeks ahead", () => {
    expect([CALENDAR_WEEKS_BACK, CALENDAR_WEEKS_AHEAD]).toEqual([1, 2]);
  });

  it("labels days, times and the week in the reader's words", () => {
    expect(dayLabel("2026-10-12", "en-US")).toBe("Mon 12");
    expect(dayName("2026-10-12", "en-US")).toBe("Monday, October 12");
    expect(timeLabel("2026-10-12T08:37:00.000Z", { timeZone: "UTC", locale: "en-US" })).toBe(
      "8:37 AM",
    );
    expect(
      timeLabel("2026-10-12T08:37:00.000Z", { timeZone: "America/New_York", locale: "en-US" }),
    ).toBe("4:37 AM");
    expect(weekRangeLabel("2026-10-12", { ...UTC, locale: "en-US" })).toMatch(/^Oct 12\s–\s18$/u);
    // Another year says which.
    expect(weekRangeLabel("2026-12-28", { ...UTC, locale: "en-US" })).toMatch(
      /^Dec 28, 2026\s–\sJan 3, 2027$/u,
    );
  });
});

describe("calendarEntries", () => {
  it("places shipped, going and timed rows where they stand, and runs still ahead", () => {
    const feed = feedOf({
      needsYou: [
        PROPOSED,
        STOPPED,
        HANDOFF,
        ledgerItem({ id: "held-x", needs: "first_post", scheduledFor: at(1500) }),
      ],
      goingOut: [AUTOPILOT, TIMED_ARTICLE, { ...AUTOPILOT, id: "due-x", scheduledFor: at(-1) }],
    });
    const entries = calendarEntries(
      feed,
      [run("social", "Social", -30), run("social", "Social", 400), run("measure", "Measure", 2000)],
      UTC,
    );
    expect(entries.map((entry) => [entry.key, entry.day, entry.at])).toEqual([
      [`item:${SHIPPED_ARTICLE.id}`, "2026-10-09", SHIPPED_ARTICLE.publishedAt],
      [`item:${SHIPPED_X.id}`, "2026-10-11", SHIPPED_X.publishedAt],
      // A failed send sits when it failed.
      [`item:${FAILED.id}`, "2026-10-12", FAILED.updatedAt],
      // Due and sending: now.
      ["item:due-x", "2026-10-12", NOW.toISOString()],
      [`item:${AUTOPILOT.id}`, "2026-10-12", AUTOPILOT.scheduledFor],
      [`item:${TIMED_ARTICLE.id}`, "2026-10-12", TIMED_ARTICLE.scheduledFor],
      ["run:social:2026-10-12T19:30:00.000Z", "2026-10-12", at(400)],
      ["item:held-x", "2026-10-13", at(1500)],
      ["run:measure:2026-10-13T22:10:00.000Z", "2026-10-13", at(2000)],
    ]);
    const states = Object.fromEntries(
      entries.flatMap((entry) => (entry.kind === "item" ? [[entry.item.id, entry.state]] : [])),
    );
    expect(states).toMatchObject({
      [SHIPPED_X.id]: "shipped",
      [FAILED.id]: "shipped",
      [AUTOPILOT.id]: "going",
      "held-x": "needs",
    });
  });

  it("lays days out in the reader's zone: 23:30 on Sunday in New York stays Sunday", () => {
    // 23:30 on Sunday in New York is Monday in UTC.
    const late = { ...SHIPPED_X, publishedAt: "2026-10-12T03:30:00.000Z" };
    const feed = feedOf({ shipped: [late], needsYou: [], goingOut: [] });
    const day = (timeZone: string) => calendarEntries(feed, [], { now: NOW, timeZone })[0]?.day;
    expect(day("America/New_York")).toBe("2026-10-11");
    expect(day("UTC")).toBe("2026-10-12");
    expect(weekStart(late.publishedAt, "America/New_York")).toBe("2026-10-05");
  });

  it("opens a site fix as its page's entry, and lists a row twice listed once", () => {
    const fix = ledgerItem({
      id: "fix-title",
      kind: "fix",
      channel: "site",
      status: "published",
      path: "handoff",
      url: "https://example.com/pricing/",
      body: "title on https://example.com/pricing/: Pricing → Example Co pricing",
      publishedAt: at(-90),
    });
    const feed = feedOf({ shipped: [fix, fix], needsYou: [], goingOut: [] });
    expect(calendarEntries(feed, [], UTC).map((entry) => entry.key)).toEqual([
      "fixes:https://example.com/pricing",
    ]);
  });
});

describe("unplacedCount", () => {
  it("counts what waits on the owner with no time, or a time past the weeks it reaches (X11)", () => {
    const returned = ledgerItem({
      id: "returned-x",
      grantId: "grant-x",
      proposedHash: "f".repeat(64),
      needs: "paused",
    });
    const timed = ledgerItem({ id: "timed-x", scheduledFor: at(60 * 24 * 3) });
    const far = ledgerItem({ id: "far-x", scheduledFor: at(60 * 24 * 30) });
    const old = ledgerItem({ id: "old-x", needs: "missed", scheduledFor: at(-60 * 24 * 10) });
    const feed = feedOf({ needsYou: [returned, timed, far, old] });
    expect(unplacedCount(feed, UTC)).toBe(3);
    expect(unplacedCount(feedOf({ needsYou: [timed] }), UTC)).toBe(0);
    // A page's fixes count once, as the Library lists them.
    const fix = (id: string) =>
      ledgerItem({
        id,
        kind: "fix",
        channel: "site",
        status: "waiting",
        path: "handoff",
        url: "https://example.com/pricing",
        body: `title on https://example.com/pricing: Before ${id} → After ${id}`,
      });
    expect(unplacedCount(feedOf({ needsYou: [fix("a"), fix("b"), returned] }), UTC)).toBe(2);
    // An older API: its waiting copy is what needs the owner.
    expect(unplacedCount(feedOf({ needsYou: undefined, waiting: [HANDOFF] }), UTC)).toBe(1);
  });
});
