import type { ScheduleOutcome } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import {
  daysFor,
  deviceTimeZone,
  formatNextRun,
  formatTimeOfDay,
  nextRunLabel,
  outcomeLabel,
  recurrenceLabel,
  repeatOf,
  sortDays,
  zoneLabel,
} from "./schedule-format";

// Every zone, clock and locale is passed in: nothing depends on the host's settings.
const NOW = new Date("2026-10-07T12:00:00.000Z");
const ALL_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

describe("repeat", () => {
  it("reads daily, weekdays, one day and any other set whatever order the days came in", () => {
    expect(repeatOf(["sun", "sat", "fri", "thu", "wed", "tue", "mon"])).toBe("daily");
    expect(repeatOf(["fri", "mon", "tue", "wed", "thu"])).toBe("weekdays");
    expect(repeatOf(["mon"])).toBe("weekly");
    expect(repeatOf(["sun", "sun"])).toBe("weekly");
    expect(repeatOf(["mon", "tue", "wed", "thu", "fri", "sat"])).toBe("custom");
    expect(repeatOf(["mon", "tue", "wed", "thu", "sat"])).toBe("custom");
    expect(repeatOf(["sat", "sun"])).toBe("custom");
    expect(repeatOf([])).toBe("custom");
  });

  it("maps each choice back to its days, unique and in week order", () => {
    const picks = { day: "thu", custom: ["fri", "mon"] } as const;
    expect(sortDays(["sun", "mon", "wed", "mon"])).toEqual(["mon", "wed", "sun"]);
    expect(daysFor("daily", picks)).toEqual([...ALL_DAYS]);
    expect(daysFor("weekdays", picks)).toEqual(["mon", "tue", "wed", "thu", "fri"]);
    expect(daysFor("weekly", picks)).toEqual(["thu"]);
    expect(daysFor("custom", picks)).toEqual(["mon", "fri"]);
    expect(daysFor("custom", { ...picks, custom: [] })).toEqual([]);
  });

  it("round-trips every choice", () => {
    const picks = { day: "sat", custom: ["tue", "thu"] } as const;
    for (const repeat of ["daily", "weekdays", "weekly", "custom"] as const) {
      expect(repeatOf(daysFor(repeat, picks))).toBe(repeat);
    }
  });

  it("labels each repeat with the time of day", () => {
    expect(recurrenceLabel({ days: [...ALL_DAYS], time: "09:00" }, "en-US")).toBe(
      "Daily · 9:00 AM",
    );
    expect(
      recurrenceLabel({ days: ["mon", "tue", "wed", "thu", "fri"], time: "09:00" }, "en-US"),
    ).toBe("Weekdays · 9:00 AM");
    expect(recurrenceLabel({ days: ["mon"], time: "07:30" }, "en-US")).toBe("Mondays · 7:30 AM");
    expect(recurrenceLabel({ days: ["fri", "mon", "wed"], time: "07:30" }, "en-US")).toBe(
      "Mon, Wed, Fri · 7:30 AM",
    );
    expect(recurrenceLabel({ days: ["sat", "sun"], time: "23:59" }, "en-US")).toBe(
      "Sat, Sun · 11:59 PM",
    );
  });

  it("writes the time on a 12-hour clock in the reader's locale", () => {
    expect(formatTimeOfDay("00:05", "en-US")).toBe("12:05 AM");
    expect(formatTimeOfDay("12:00", "en-US")).toBe("12:00 PM");
    expect(formatTimeOfDay("17:45", "en-US")).toBe("5:45 PM");
    expect(formatTimeOfDay("09:00", "en-GB")).toBe("9:00 am");
  });
});

describe("outcome", () => {
  it("says a word only when the last run did not happen", () => {
    expect(outcomeLabel("busy")).toBe("Skipped: busy");
    expect(outcomeLabel("needs_plan")).toBe("Needs a plan");
    expect(outcomeLabel("missed")).toBe("Missed");
    expect(outcomeLabel("ran")).toBeNull();
    expect(outcomeLabel(null)).toBeNull();
  });

  it("says a run stopped on the computer, and nothing for a code a newer server sends", () => {
    expect(outcomeLabel("human_check")).toBe("Stopped: a human check");
    expect(outcomeLabel("needs_owner")).toBe("Stopped: needs you on the computer");
    expect(outcomeLabel("failed")).toBe("Failed. It runs again at the next time.");
    expect(outcomeLabel("runtime_outdated")).toContain("older runtime");
    expect(outcomeLabel("some_new_code" as ScheduleOutcome)).toBeNull();
  });

  it("says a browser slot that needs the owner needs a sign-in; the other channels ran", () => {
    const signIn = "Needs a sign-in on the computer; the other channels ran.";
    expect(outcomeLabel("needs_owner", "growth")).toBe(signIn);
    expect(outcomeLabel("needs_owner", "engagement")).toBe(signIn);
    expect(outcomeLabel("needs_owner", "measure")).toBe("Stopped: needs you on the computer");
    expect(outcomeLabel("needs_owner", null)).toBe("Stopped: needs you on the computer");
    expect(outcomeLabel("human_check", "growth")).toBe("Stopped: a human check");
    expect(outcomeLabel("ran", "growth")).toBeNull();
  });

  it("says here what a silent occurrence never says in the chat", () => {
    expect(outcomeLabel("nothing_due")).toBe("Nothing due. No model or computer used.");
    expect(outcomeLabel("paused")).toBe("Recurring work is paused. Nothing ran.");
    expect(outcomeLabel("changed")).toBe("This task changed. No model or computer used.");
    expect(outcomeLabel("waiting_app")).toBe("Waiting for your app request.");
  });
});

describe("next run", () => {
  it("formats the next run in the task's zone", () => {
    const at = new Date("2026-10-08T08:00:00.000Z");
    expect(formatNextRun(at, { timeZone: "Europe/London", now: NOW, locale: "en-GB" })).toBe(
      "Thu 8 Oct, 9:00 am",
    );
    expect(formatNextRun(at, { timeZone: "Asia/Kolkata", now: NOW, locale: "en-GB" })).toBe(
      "Thu 8 Oct, 1:30 pm",
    );
    expect(formatNextRun(at, { timeZone: "America/New_York", now: NOW, locale: "en-GB" })).toBe(
      "Thu 8 Oct, 4:00 am",
    );
  });

  it("names the year only when it isn't this year in that zone", () => {
    const newYear = new Date("2027-01-01T09:00:00.000Z");
    expect(formatNextRun(newYear, { timeZone: "UTC", now: NOW, locale: "en-GB" })).toBe(
      "Fri, 1 Jan 2027, 9:00 am",
    );
    // Still 31 December in New York.
    const eve = new Date("2027-01-01T03:00:00.000Z");
    const lateNow = new Date("2026-12-31T12:00:00.000Z");
    expect(
      formatNextRun(eve, { timeZone: "America/New_York", now: lateNow, locale: "en-GB" }),
    ).toBe("Thu 31 Dec, 10:00 pm");
  });

  it("follows the locale", () => {
    const at = new Date("2026-10-08T08:00:00.000Z");
    expect(formatNextRun(at, { timeZone: "Europe/London", now: NOW, locale: "en-US" })).toBe(
      "Thu, Oct 8, 9:00 AM",
    );
  });

  it("falls back to the device zone for a zone this runtime doesn't know", () => {
    const at = new Date("2026-10-08T08:00:00.000Z");
    expect(() => formatNextRun(at, { timeZone: "Not/AZone", now: NOW })).not.toThrow();
  });

  it("reads the next run, Off while disabled, and nothing without a run ahead", () => {
    const schedule = {
      enabled: true,
      nextRunAt: "2026-10-08T08:00:00.000Z",
      timeZone: "Europe/London",
    };
    expect(nextRunLabel(schedule, { now: NOW, locale: "en-US" })).toBe("Thu, Oct 8, 9:00 AM");
    expect(nextRunLabel({ ...schedule, enabled: false, nextRunAt: null }, { now: NOW })).toBe(
      "Off",
    );
    expect(nextRunLabel({ ...schedule, enabled: false }, { now: NOW })).toBe("Off");
    expect(nextRunLabel({ ...schedule, nextRunAt: null }, { now: NOW })).toBeNull();
  });
});

describe("time zone", () => {
  it("uses the zone the device resolves", () => {
    expect(deviceTimeZone("Europe/London")).toBe("Europe/London");
    expect(deviceTimeZone("Pacific/Chatham")).toBe("Pacific/Chatham");
    expect(deviceTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  });

  it("falls back to UTC when the device names no known zone", () => {
    expect(deviceTimeZone("")).toBe("UTC");
    expect(deviceTimeZone("Not/AZone")).toBe("UTC");
  });

  it("names a zone the everyday way, in the reader's language", () => {
    expect(zoneLabel("Africa/Lagos", "en-US")).toBe("West Africa Time");
    expect(zoneLabel("America/New_York", "en-US")).toBe("Eastern Time");
    expect(zoneLabel("Asia/Kolkata", "en-GB")).toBe("India Standard Time");
  });

  it("falls back to the IANA id when there is no name for it", () => {
    expect(zoneLabel("Not/AZone", "en-US")).toBe("Not/AZone");
  });
});
