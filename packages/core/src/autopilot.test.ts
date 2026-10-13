import { X_POST_MILLICENTS } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { DecideInput, NextSendInput, SendInput } from "./autopilot.js";
import {
  decide,
  inQuiet,
  isMandatePaused,
  nextSendAt,
  noRoomText,
  queueFullText,
  RATE_LIMIT_PAUSE_MS,
  SEND_SLACK_MS,
  sendDecision,
  sendTimeOf,
  sensitiveCodes,
} from "./autopilot.js";
import type { StandingGrant } from "./domain.js";

const NY = "America/New_York";
/** 12:00 PM in New York (EDT). */
const NOW = new Date("2026-10-12T16:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const QUIET = { from: 21 * 60, to: 8 * 60 };
const at = (iso: string) => new Date(iso);

const mandate: StandingGrant = {
  id: "mandate-x",
  botId: "bot",
  scope: "x_posts",
  destinationId: "conn-1:account",
  cap: 2,
  expiresAt: new Date(NOW.getTime() + 30 * DAY),
  createdAt: NOW,
  revokedAt: null,
  holdMinutes: 120,
  minGapMinutes: 180,
  feeCapMillicents: 500_000,
  consentVersion: 1,
};

function spacing(over: Partial<NextSendInput> = {}): NextSendInput {
  return {
    earliest: new Date(NOW.getTime() + 2 * HOUR),
    gapMinutes: 180,
    cap: 2,
    quiet: QUIET,
    taken: [],
    horizon: new Date(NOW.getTime() + 3 * DAY),
    timeZone: NY,
    ...over,
  };
}

describe("quiet hours", () => {
  it("cover [from, to) on the zone's clock, wrapping past midnight, and nothing when equal", () => {
    // 20:59, 21:00, 07:59 and 08:00 in New York (EDT).
    expect(inQuiet(at("2026-10-13T00:59:00.000Z"), QUIET, NY)).toBe(false);
    expect(inQuiet(at("2026-10-13T01:00:00.000Z"), QUIET, NY)).toBe(true);
    expect(inQuiet(at("2026-10-13T11:59:00.000Z"), QUIET, NY)).toBe(true);
    expect(inQuiet(at("2026-10-13T12:00:00.000Z"), QUIET, NY)).toBe(false);
    const day = { from: 60, to: 120 };
    expect(inQuiet(at("2026-10-12T01:00:00.000Z"), day, "UTC")).toBe(true);
    expect(inQuiet(at("2026-10-12T02:00:00.000Z"), day, "UTC")).toBe(false);
    expect(inQuiet(at("2026-10-12T03:00:00.000Z"), { from: 600, to: 600 }, "UTC")).toBe(false);
    // An unknown zone counts in UTC, as the day keys do.
    expect(inQuiet(at("2026-10-12T22:00:00.000Z"), QUIET, "Not/AZone")).toBe(true);
  });
});

describe("nextSendAt", () => {
  it("waits out the hold when nothing else is queued", () => {
    expect(nextSendAt(spacing())).toEqual(at("2026-10-12T18:00:00.000Z"));
  });

  it("keeps the gap from a send before and after it", () => {
    expect(nextSendAt(spacing({ taken: [at("2026-10-12T17:00:00.000Z")] }))).toEqual(
      at("2026-10-12T20:00:00.000Z"),
    );
    expect(nextSendAt(spacing({ taken: [at("2026-10-12T19:00:00.000Z")] }))).toEqual(
      at("2026-10-12T22:00:00.000Z"),
    );
    // Exactly the gap apart is fine.
    expect(nextSendAt(spacing({ taken: [at("2026-10-12T15:00:00.000Z")] }))).toEqual(
      at("2026-10-12T18:00:00.000Z"),
    );
  });

  it("moves to the next local day when the day's cap is taken, then out of quiet hours", () => {
    const taken = [at("2026-10-12T12:30:00.000Z"), at("2026-10-12T15:00:00.000Z")];
    // Midnight in New York is quiet: 8:00 AM there, 12:00 UTC.
    expect(nextSendAt(spacing({ taken }))).toEqual(at("2026-10-13T12:00:00.000Z"));
    expect(nextSendAt(spacing({ taken, cap: 3 }))).toEqual(at("2026-10-12T18:00:00.000Z"));
  });

  it("moves out of quiet hours across midnight, on the zone's clock", () => {
    // 10:00 PM and 3:00 AM in New York both go at 8:00 AM.
    expect(nextSendAt(spacing({ earliest: at("2026-10-13T02:00:00.000Z") }))).toEqual(
      at("2026-10-13T12:00:00.000Z"),
    );
    expect(nextSendAt(spacing({ earliest: at("2026-10-13T07:00:00.000Z") }))).toEqual(
      at("2026-10-13T12:00:00.000Z"),
    );
    expect(
      nextSendAt(spacing({ earliest: at("2026-10-13T02:00:00.000Z"), quiet: { from: 0, to: 0 } })),
    ).toEqual(at("2026-10-13T02:00:00.000Z"));
  });

  it("ends quiet hours at 8:00 AM local on the day the clocks fall back", () => {
    // 11:00 PM EDT on 31 Oct; 8:00 AM on 1 Nov is EST, 13:00 UTC.
    expect(
      nextSendAt(
        spacing({
          earliest: at("2026-11-01T03:00:00.000Z"),
          horizon: at("2026-11-04T00:00:00.000Z"),
        }),
      ),
    ).toEqual(at("2026-11-01T13:00:00.000Z"));
  });

  it("ends quiet hours and counts the day's cap on the zone's clock when the clocks spring forward", () => {
    // 10:00 PM EST on 13 March 2027; 8:00 AM on the 14th is EDT, 12:00 UTC, not 13:00.
    const spring = { horizon: at("2027-03-17T00:00:00.000Z") };
    expect(nextSendAt(spacing({ ...spring, earliest: at("2027-03-14T03:00:00.000Z") }))).toEqual(
      at("2027-03-14T12:00:00.000Z"),
    );
    // Two sends on the 23-hour day fill it: the next goes at 8:00 AM EDT on the 15th.
    const taken = [at("2027-03-14T12:00:00.000Z"), at("2027-03-14T15:00:00.000Z")];
    expect(
      nextSendAt(spacing({ ...spring, taken, earliest: at("2027-03-14T18:00:00.000Z") })),
    ).toEqual(at("2027-03-15T12:00:00.000Z"));
    // On the 25-hour day the clocks fall back, 11:30 PM EST is still 1 November in New York.
    const fall = [at("2026-11-01T13:00:00.000Z"), at("2026-11-01T16:00:00.000Z")];
    expect(
      nextSendAt(
        spacing({
          taken: fall,
          quiet: { from: 0, to: 0 },
          earliest: at("2026-11-02T04:30:00.000Z"),
          horizon: at("2026-11-04T00:00:00.000Z"),
        }),
      ),
    ).toEqual(at("2026-11-02T05:00:00.000Z"));
  });

  it("gives no slot past the horizon", () => {
    expect(
      nextSendAt(
        spacing({
          earliest: at("2026-10-13T02:00:00.000Z"),
          horizon: at("2026-10-13T03:00:00.000Z"),
        }),
      ),
    ).toBeNull();
    expect(nextSendAt(spacing({ horizon: new Date(NOW.getTime() + HOUR) }))).toBeNull();
  });

  it("counts a send at its time, or at its last write when it has none", () => {
    const base = { updatedAt: NOW, scheduledFor: undefined, publishedAt: undefined };
    const later = new Date(NOW.getTime() + HOUR);
    expect(sendTimeOf({ ...base, status: "scheduled", scheduledFor: later })).toEqual(later);
    expect(sendTimeOf({ ...base, status: "authorized" })).toEqual(NOW);
    expect(sendTimeOf({ ...base, status: "delivering" })).toEqual(NOW);
    expect(sendTimeOf({ ...base, status: "published", publishedAt: later })).toEqual(later);
    expect(sendTimeOf({ ...base, status: "proposed" })).toBeNull();
    expect(sendTimeOf({ ...base, status: "failed" })).toBeNull();
  });
});

describe("isMandatePaused", () => {
  it("lifts a rate-limit pause on its own after 24 h, and only that one", () => {
    const limited = { pausedAt: NOW, pauseReason: "rate_limit" as const };
    expect(isMandatePaused(limited, new Date(NOW.getTime() + RATE_LIMIT_PAUSE_MS - 1))).toBe(true);
    expect(isMandatePaused(limited, new Date(NOW.getTime() + RATE_LIMIT_PAUSE_MS))).toBe(false);
    expect(
      isMandatePaused(
        { pausedAt: NOW, pauseReason: "refused" },
        new Date(NOW.getTime() + 30 * DAY),
      ),
    ).toBe(true);
    expect(isMandatePaused({}, NOW)).toBe(false);
    expect(isMandatePaused({ pausedAt: null }, NOW)).toBe(false);
  });
});

describe("sensitiveCodes", () => {
  it("hits each list as whole words, ignoring case, and returns codes only", () => {
    expect(sensitiveCodes("Vote for the new parliament.", [])).toEqual(["politics"]);
    expect(sensitiveCodes("A prayer-free morning routine.", [])).toEqual(["religion"]);
    expect(sensitiveCodes("RIP to the old planner.", [])).toEqual(["tragedy"]);
    expect(sensitiveCodes("It cures procrastination, FDA aside.", [])).toEqual(["health"]);
    expect(sensitiveCodes("Passive income while you sleep.", [])).toEqual(["finance"]);
    expect(sensitiveCodes("This is not legal advice.", [])).toEqual(["legal"]);
    for (const price of [
      "Now $5 a month",
      "20% off this week",
      "Use promo code TIDE",
      "Refund any time",
      "Guaranteed to help",
    ]) {
      expect(sensitiveCodes(price, []), price).toEqual(["price"]);
    }
    expect(sensitiveCodes("Elections, prayer and a coupon", [])).toEqual([
      "politics",
      "religion",
      "price",
    ]);
  });

  it("misses words that merely contain one", () => {
    for (const text of [
      "Our campaign starts Monday.",
      "A warm welcome to Example Co.",
      "We won an award.",
      "Every plan has a warranty.",
      "Treaty planning, godspeed.",
    ]) {
      expect(sensitiveCodes(text, []), text).toEqual([]);
    }
  });

  it("matches competitors by whole name only", () => {
    const competitors = ["Example Rival", "Acme"];
    expect(sensitiveCodes("Better than example rival at tides.", competitors)).toEqual([
      "competitor",
    ]);
    expect(sensitiveCodes("Unlike Acme's planner.", competitors)).toEqual(["competitor"]);
    expect(sensitiveCodes("Acmeplanner is ours.", competitors)).toEqual([]);
    expect(sensitiveCodes("Plain copy.", ["", "a", "(.*)"])).toEqual([]);
  });
});

function decision(over: Partial<DecideInput> = {}): DecideInput {
  return {
    scope: "x_posts",
    destinationId: "conn-1:account",
    mandate,
    destinationConnected: true,
    botPaused: false,
    ownerPublishedBefore: true,
    sensitive: [],
    criticPassed: true,
    spent: 0,
    estimate: X_POST_MILLICENTS,
    queued: 0,
    slot: at("2026-10-12T18:00:00.000Z"),
    now: NOW,
    ...over,
  };
}

describe("decide", () => {
  it("schedules under a live mandate when every check passes", () => {
    expect(decide(decision())).toEqual({
      kind: "auto",
      grant: mandate,
      scheduledFor: at("2026-10-12T18:00:00.000Z"),
    });
  });

  it("asks plainly when no mandate covers the draft", () => {
    for (const over of [
      { scope: null },
      { destinationId: undefined },
      { mandate: null },
      { destinationId: "conn-2:account" },
      { destinationConnected: false },
    ] satisfies Partial<DecideInput>[]) {
      expect(decide(decision(over))).toEqual({ kind: "ask" });
    }
  });

  it("runs the content checks before the first-post, pause and budget checks", () => {
    const paused = { ...mandate, pausedAt: NOW, pauseReason: "refused" as const };
    expect(
      decide(decision({ sensitive: ["price"], mandate: paused, criticPassed: false })),
    ).toEqual({ kind: "ask", needs: "sensitive" });
    expect(decide(decision({ criticPassed: false, ownerPublishedBefore: false }))).toEqual({
      kind: "ask",
      needs: "check",
    });
    expect(decide(decision({ ownerPublishedBefore: false, botPaused: true }))).toEqual({
      kind: "ask",
      needs: "first_post",
    });
    expect(decide(decision({ mandate: paused, queued: 9 }))).toEqual({
      kind: "ask",
      needs: "paused",
    });
    expect(decide(decision({ botPaused: true }))).toEqual({ kind: "ask", needs: "paused" });
    // A rate limit lifted after 24 h no longer holds.
    const lapsed = {
      ...mandate,
      pausedAt: new Date(NOW.getTime() - DAY),
      pauseReason: "rate_limit" as const,
    };
    expect(decide(decision({ mandate: lapsed })).kind).toBe("auto");
  });

  it("refuses a full queue, and one with no time left, with the model's texts", () => {
    expect(decide(decision({ queued: 2 }))).toEqual({
      kind: "refuse",
      message: "X is full: 2 queued to go out. Propose nothing more on X until they do.",
    });
    expect(decide(decision({ slot: null }))).toEqual({
      kind: "refuse",
      message: "X has no open time before this would expire. Propose nothing more on X today.",
    });
    expect(queueFullText("cms_publish", 1)).toContain("Articles are full: 1 queued");
    expect(noRoomText("cms_publish")).toContain("no open time");
  });

  it("holds over the fee limit, tripping the breaker only when even a plain post can't fit", () => {
    expect(decide(decision({ spent: 499_000 }))).toEqual({
      kind: "ask",
      needs: "budget",
      trip: "spend",
    });
    // A link post over the limit, while a plain one would still fit.
    expect(decide(decision({ spent: 490_000, estimate: 20_000 }))).toEqual({
      kind: "ask",
      needs: "budget",
    });
    expect(decide(decision({ spent: 498_500 })).kind).toBe("auto");
    // Articles carry no fees.
    const articles = { ...mandate, scope: "cms_publish" as const, feeCapMillicents: undefined };
    expect(
      decide(decision({ scope: "cms_publish", mandate: articles, spent: 9e9, estimate: 0 })).kind,
    ).toBe("auto");
  });
});

function sending(over: Partial<SendInput> = {}): SendInput {
  return {
    hub: true,
    botPaused: false,
    scope: "x_posts",
    mandate,
    destinationConnected: true,
    spent: 0,
    estimate: X_POST_MILLICENTS,
    slot: NOW,
    now: NOW,
    ...over,
  };
}

describe("sendDecision", () => {
  it("waits without a hub, whatever else holds", () => {
    expect(sendDecision(sending({ hub: false, botPaused: true, mandate: null }))).toEqual({
      kind: "wait",
    });
  });

  it("returns the item for a pause, an ended grant, a disconnect, fees or a missed time", () => {
    expect(sendDecision(sending({ botPaused: true }))).toEqual({ kind: "return", needs: "paused" });
    expect(sendDecision(sending({ mandate: null }))).toEqual({ kind: "return" });
    expect(sendDecision(sending({ scope: null }))).toEqual({ kind: "return" });
    expect(
      sendDecision(sending({ mandate: { ...mandate, pausedAt: NOW, pauseReason: "removed" } })),
    ).toEqual({ kind: "return", needs: "paused" });
    expect(sendDecision(sending({ destinationConnected: false }))).toEqual({
      kind: "return",
      trip: "reconnect",
    });
    expect(sendDecision(sending({ spent: 499_000 }))).toEqual({
      kind: "return",
      needs: "budget",
      trip: "spend",
    });
    expect(sendDecision(sending({ slot: null }))).toEqual({ kind: "return", needs: "missed" });
  });

  it("goes now within a minute, and reschedules anything later", () => {
    expect(sendDecision(sending({ slot: new Date(NOW.getTime() + SEND_SLACK_MS) }))).toEqual({
      kind: "send",
    });
    const later = new Date(NOW.getTime() + SEND_SLACK_MS + 1);
    expect(sendDecision(sending({ slot: later }))).toEqual({
      kind: "reschedule",
      scheduledFor: later,
    });
  });

  it("spaces a late send after downtime instead of missing it or bursting", () => {
    // Two items were due at 9:00 and 9:30 PM UTC the night before; it is now noon in New York.
    const other = at("2026-10-12T15:30:00.000Z");
    const slot = nextSendAt(spacing({ earliest: NOW, taken: [other] }));
    expect(slot).toEqual(new Date(other.getTime() + 3 * HOUR));
    expect(sendDecision(sending({ slot }))).toEqual({ kind: "reschedule", scheduledFor: slot });
    // Quiet hours at send time, and a lowered cap, push it too; past the horizon it is missed.
    const night = at("2026-10-13T02:00:00.000Z");
    expect(nextSendAt(spacing({ earliest: night }))).toEqual(at("2026-10-13T12:00:00.000Z"));
    const today = [at("2026-10-12T13:00:00.000Z")];
    expect(nextSendAt(spacing({ earliest: NOW, taken: today, cap: 1 }))).toEqual(
      at("2026-10-13T12:00:00.000Z"),
    );
    expect(
      nextSendAt(
        spacing({ earliest: NOW, taken: today, cap: 1, horizon: at("2026-10-13T00:00:00.000Z") }),
      ),
    ).toBeNull();
  });
});
