import type { AutopilotRow, AutopilotView } from "@hush/contracts";
import { CONSENT_INTRO, pauseText } from "@hush/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTOPILOT_NOW,
  AUTOPILOT_OFF,
  AUTOPILOT_ON,
  AUTOPILOT_PAUSED,
  DESTINATION_LOCKED_BLOG,
  MANDATE_ARTICLES,
  MANDATE_X,
  ROW_ARTICLES_OFF,
  ROW_ARTICLES_ON,
  ROW_X_OFF,
  ROW_X_ON,
} from "../test-autopilot";
import { DESTINATIONS } from "../test-marketing";
import {
  allowEndsOn,
  autopilotLive,
  autopilotState,
  blockedLine,
  capChoices,
  consentFor,
  dateLabel,
  dismissOffer,
  feeChoices,
  goesOutIn,
  goingOutLine,
  holdChoices,
  initialChoice,
  minuteLabel,
  offerDismissed,
  offerKey,
  offerText,
  planEnded,
  quietChoices,
  quietLine,
  quietRange,
  rowLine,
  sameZone,
  scopesToTurnOn,
  zoneCity,
} from "./autopilot";
import { clockLabel } from "./feed";

const NOW = AUTOPILOT_NOW;
const UTC = { now: NOW, timeZone: "UTC" };
const context = (live: boolean) => ({ ...UTC, live, destinations: DESTINATIONS });
const at = (iso: string) => clockLabel(iso, UTC);

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("time", () => {
  it("writes quiet hours on the reader's clock, naming the slots' city when the zones differ", () => {
    expect(minuteLabel(1260)).toMatch(/^9:00\s(PM|pm)$/);
    expect(minuteLabel(480)).toMatch(/^8:00\s(AM|am)$/);
    const range = quietRange(1260, 480, "UTC", "UTC", "en-US");
    expect(range).toBe("9:00 PM–8:00 AM");
    expect(quietRange(1260, 480, "Europe/London", "America/New_York", "en-US")).toBe(
      "9:00 PM–8:00 AM, New York time",
    );
    // An alias of the same zone is the same zone.
    expect(sameZone("US/Eastern", "America/New_York")).toBe(true);
    expect(zoneCity("America/Argentina/Buenos_Aires")).toBe("Buenos Aires");
    expect(quietRange(600, 600, "UTC", "UTC")).toBeNull();
  });

  it("reads the card's quiet line, or no quiet hours", () => {
    expect(quietLine(AUTOPILOT_ON, "UTC", "en-US")).toBe("Quiet 9:00 PM–8:00 AM");
    const none: AutopilotView = {
      ...AUTOPILOT_ON,
      settings: { ...AUTOPILOT_ON.settings, quietFrom: 0, quietTo: 0 },
    };
    expect(quietLine(none, "UTC")).toBe("No quiet hours");
  });

  it("says how long until an item goes out, and nothing once it is due", () => {
    expect(goesOutIn("2026-10-12T13:40:00.000Z", NOW)).toBe("in 1 h 40 m");
    expect(goesOutIn("2026-10-12T12:25:00.000Z", NOW)).toBe("in 25 m");
    expect(goesOutIn("2026-10-12T14:00:00.000Z", NOW)).toBe("in 2 h");
    expect(goesOutIn("2026-10-12T12:00:30.000Z", NOW)).toBe("in 1 m");
    expect(goesOutIn("2026-10-13T15:00:00.000Z", NOW)).toBe("in 1 d 3 h");
    expect(goesOutIn("2026-10-12T12:00:00.000Z", NOW)).toBeNull();
    expect(goesOutIn("2026-10-12T11:00:00.000Z", NOW)).toBeNull();
  });

  it("reads Going out's line on the app's clock, and Sending… once due", () => {
    const when = "2026-10-12T14:30:00.000Z";
    expect(goingOutLine(when, UTC)).toBe(`Goes out ${at(when)} · in 2 h 30 m`);
    expect(at(when)).toMatch(/^2:30\s(PM|pm)$/);
    expect(goingOutLine("2026-10-12T11:00:00.000Z", UTC)).toBe("Sending…");
    expect(goingOutLine(undefined, UTC)).toBe("Sending…");
  });

  it("writes dates without a time, the year only when it isn't this one", () => {
    expect(dateLabel("2026-10-03T08:00:00.000Z", { ...UTC, locale: "en-GB" })).toBe("3 Oct");
    expect(dateLabel("2027-01-03T08:00:00.000Z", { ...UTC, locale: "en-GB" })).toBe("3 Jan 2027");
    expect(allowEndsOn({ ...UTC })).toBe(dateLabel("2026-11-11T12:00:00.000Z", UTC));
  });
});

describe("the card's state", () => {
  it("is off until a channel runs, On while one does, Paused while the bot is", () => {
    expect(autopilotLive(AUTOPILOT_OFF)).toBe(false);
    expect(autopilotState(AUTOPILOT_OFF)).toBeNull();
    expect(autopilotLive(AUTOPILOT_ON)).toBe(true);
    expect(autopilotState(AUTOPILOT_ON)).toBe("On");
    expect(autopilotState(AUTOPILOT_PAUSED)).toBe("Paused");
    const ended: AutopilotView = {
      ...AUTOPILOT_OFF,
      rows: [{ ...ROW_X_ON, state: "ended" }, ROW_ARTICLES_OFF],
    };
    expect(autopilotLive(ended)).toBe(false);
    expect(scopesToTurnOn(ended)).toEqual(["x_posts", "cms_publish"]);
    expect(scopesToTurnOn(AUTOPILOT_ON)).toEqual([]);
  });
});

describe("rowLine", () => {
  it("offers each channel's defaults while off, naming the blog", () => {
    expect(rowLine(ROW_X_OFF, context(false))).toEqual({
      scope: "x_posts",
      name: "X",
      text: "2 a day · waits 2 h · fees up to $5",
      action: null,
    });
    expect(rowLine(ROW_ARTICLES_OFF, context(false))).toEqual({
      scope: "cms_publish",
      name: "Articles on Morrow blog",
      text: "1 a day · live · waits 4 h",
      action: null,
    });
    // Beside a channel that runs, an off one turns on from its own row.
    expect(rowLine(ROW_ARTICLES_OFF, context(true)).action).toBe("turn_on");
  });

  it("asks to connect a channel with nowhere to post, and names a blog that can't unpublish", () => {
    expect(rowLine({ ...ROW_X_OFF, destinations: [] }, context(false))).toMatchObject({
      name: "X",
      text: "Connect X first",
      action: "connect",
    });
    expect(rowLine({ ...ROW_ARTICLES_OFF, destinations: [] }, context(false))).toMatchObject({
      name: "Articles",
      text: "Connect your blog first",
      action: "connect",
    });
    const locked = rowLine(
      { ...ROW_ARTICLES_OFF, destinations: [], otherDestinations: 1 },
      { ...context(false), destinations: [...DESTINATIONS, DESTINATION_LOCKED_BLOG] },
    );
    expect(locked).toEqual({
      scope: "cms_publish",
      name: "Articles on Example shop blog",
      text: "Autopilot needs WordPress, WordPress.com, Ghost or Webflow",
      action: null,
    });
  });

  it("counts today, the next send and the fees while on", () => {
    expect(rowLine(ROW_X_ON, context(true))).toEqual({
      scope: "x_posts",
      name: "X",
      text: `1 of 2 today · next ${at(ROW_X_ON.nextAt!)} · $0.21 of $5`,
      action: "change",
    });
    // Nothing queued: no next.
    expect(rowLine(ROW_ARTICLES_ON, context(true)).text).toBe("0 of 1 today · live on Morrow blog");
  });

  it("says when a mandate ends within 3 days, with Renew", () => {
    const ending = {
      ...ROW_X_ON,
      mandate: { ...MANDATE_X, expiresAt: "2026-10-14T09:00:00.000Z" },
    };
    const line = rowLine(ending, context(true));
    expect(line.text).toBe(
      `1 of 2 today · next ${at(ROW_X_ON.nextAt!)} · $0.21 of $5 · Ends ${dateLabel(
        "2026-10-14T09:00:00.000Z",
        UTC,
      )}`,
    );
    expect(line.action).toBe("renew");
  });

  it("says a channel's first post waits for the owner's tap", () => {
    expect(rowLine({ ...ROW_X_ON, firstPostNeeded: true }, context(true)).text).toBe(
      "Your first post waits for your tap.",
    );
  });

  it("says why a breaker paused a channel, with Resume", () => {
    const paused: AutopilotRow = {
      ...ROW_X_ON,
      state: "paused",
      mandate: { ...MANDATE_X, pausedAt: "2026-10-12T10:00:00.000Z", pauseReason: "spend" },
    };
    expect(rowLine(paused, context(true))).toMatchObject({
      text: pauseText("x_posts", "spend", 500_000),
      action: "resume",
    });
    expect(rowLine(paused, context(true)).text).toBe("Paused X: its $5 for fees is used.");
    // Paused with the bot, not by a breaker: the counts stay.
    expect(rowLine({ ...ROW_X_ON, state: "paused" }, context(true)).action).toBe("change");
  });

  it("asks to reconnect, then to allow again once a new account is there", () => {
    const reconnect: AutopilotRow = { ...ROW_X_ON, state: "reconnect", destinations: [] };
    expect(rowLine(reconnect, context(true))).toMatchObject({
      text: "Reconnect X, then allow again.",
      action: "reconnect",
    });
    const fresh: AutopilotRow = {
      ...reconnect,
      destinations: [{ id: "conn-x2:me", name: "X", connectedAt: "2026-10-12T11:00:00.000Z" }],
    };
    expect(rowLine(fresh, context(true)).action).toBe("allow");
    expect(
      rowLine({ ...ROW_ARTICLES_ON, state: "reconnect", destinations: [] }, context(true)).text,
    ).toBe("Reconnect your blog, then allow again.");
  });

  it("reads an ended mandate with its counts, and three Stops as back to Ask", () => {
    const ended: AutopilotRow = {
      ...ROW_X_ON,
      state: "ended",
      sent30d: 41,
      removed30d: 1,
      mandate: { ...MANDATE_X, expiresAt: "2026-10-10T09:00:00.000Z" },
    };
    expect(rowLine(ended, context(false))).toMatchObject({
      text: `Ended ${dateLabel("2026-10-10T09:00:00.000Z", UTC)} · 41 out · 1 removed. Posts wait for you.`,
      action: "renew",
    });
    const stopped: AutopilotRow = {
      ...ended,
      mandate: { ...MANDATE_X, revokedAt: "2026-10-11T09:00:00.000Z", pauseReason: "stops" },
    };
    expect(rowLine(stopped, context(false))).toMatchObject({
      text: "X is back to Ask: you stopped 3 this week.",
      action: "turn_on",
    });
  });
});

describe("the earned offer", () => {
  it("shows at a streak of 10 on an off channel with somewhere to post", () => {
    expect(offerText({ ...ROW_X_OFF, streak: 9 })).toBeNull();
    expect(offerText({ ...ROW_X_OFF, streak: 10 })).toBe(
      "10 X posts went out as written. Let X post on its own?",
    );
    expect(offerText({ ...ROW_X_ON, streak: 12 })).toBeNull();
    expect(offerText({ ...ROW_X_OFF, streak: 12, destinations: [] })).toBeNull();
  });

  it("keeps Not now on this device, and tolerates storage that throws", () => {
    expect(offerKey("test-cmo", "x_posts")).toBe("hush.autopilot.offer.test-cmo.x_posts");
    expect(offerDismissed("test-cmo", "x_posts")).toBe(false);
    dismissOffer("test-cmo", "x_posts");
    expect(offerDismissed("test-cmo", "x_posts")).toBe(true);
    expect(offerDismissed("test-cmo", "cms_publish")).toBe(false);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(offerDismissed("test-cmo", "x_posts")).toBe(false);
    expect(() => dismissOffer("test-cmo", "x_posts")).not.toThrow();
  });
});

describe("notes", () => {
  it("names the slot a run stopped in, and a plan's end", () => {
    expect(
      blockedLine({ slot: "content", outcome: "human_check", at: "2026-10-12T09:00:00.000Z" }),
    ).toBe("Content stopped at a human check on the computer.");
    expect(
      blockedLine({ slot: "communities", outcome: "needs_owner", at: "2026-10-12T09:00:00.000Z" }),
    ).toBe("Communities stopped: it needs you on the computer.");
    expect(
      blockedLine({ slot: "social", outcome: "waiting_app", at: "2026-10-12T09:00:00.000Z" }),
    ).toBe("Social is waiting for your app request.");
    expect(
      blockedLine({ slot: "social", outcome: "needs_plan", at: "2026-10-12T09:00:00.000Z" }),
    ).toBeNull();
    expect(planEnded(AUTOPILOT_ON)).toBe(false);
    expect(
      planEnded({
        ...AUTOPILOT_ON,
        blocked: [{ slot: "social", outcome: "needs_plan", at: "2026-10-12T09:00:00.000Z" }],
      }),
    ).toBe(true);
  });
});

describe("the sheet's choices", () => {
  it("lists each scope's limits as the contract allows them", () => {
    expect(capChoices("x_posts").map(([, label]) => label)).toEqual([
      "1 a day",
      "2 a day",
      "3 a day",
      "4 a day",
      "5 a day",
    ]);
    expect(capChoices("cms_publish")).toHaveLength(2);
    expect(holdChoices("x_posts").map(([, label]) => label)).toEqual([
      "waits 30 min",
      "waits 1 h",
      "waits 2 h",
      "waits 4 h",
      "waits 8 h",
      "waits 12 h",
    ]);
    expect(holdChoices("cms_publish").at(-1)).toEqual([1440, "waits 24 h"]);
    expect(feeChoices("x_posts").map(([, label]) => label)).toEqual([
      "fees up to $1",
      "fees up to $2",
      "fees up to $5",
      "fees up to $10",
      "fees up to $20",
      "fees up to $50",
    ]);
    expect(feeChoices("cms_publish")).toEqual([]);
  });

  it("offers 24 whole hours, plus a stored minute between them", () => {
    expect(quietChoices(1260)).toHaveLength(24);
    const odd = quietChoices(1290);
    expect(odd).toHaveLength(25);
    expect(odd.map(([value]) => value)).toContain(1290);
  });

  it("starts from the live mandate, else the defaults at the newest account", () => {
    expect(initialChoice(ROW_X_ON)).toEqual({
      destinationId: MANDATE_X.destinationId,
      cap: 2,
      holdMinutes: 120,
      feeCapMillicents: 500_000,
    });
    expect(initialChoice(ROW_ARTICLES_ON)).toEqual({
      destinationId: MANDATE_ARTICLES.destinationId,
      cap: 1,
      holdMinutes: 240,
    });
    const two: AutopilotRow = {
      ...ROW_X_OFF,
      destinations: [
        ...ROW_X_OFF.destinations,
        { id: "conn-x2:me", name: "X", connectedAt: "2026-10-11T08:00:00.000Z" },
      ],
    };
    expect(initialChoice(two)?.destinationId).toBe("conn-x2:me");
    expect(initialChoice({ ...ROW_X_OFF, destinations: [] })).toBeNull();
  });

  it("writes the consent lines for what is chosen", () => {
    expect(CONSENT_INTRO).toBe("Hush may post for you through each account’s official API.");
    const choice = {
      destinationId: "conn-x:me",
      cap: 2,
      holdMinutes: 120,
      feeCapMillicents: 500_000,
    };
    expect(consentFor("x_posts", choice, "9:00 PM–8:00 AM", "X")).toEqual([
      "Original posts and threads from your plan. No replies, likes, follows, reposts or messages.",
      "Up to 2 a day, at least 3 h apart, never 9:00 PM–8:00 AM.",
      "Each waits 2 h in Going out, where you can stop or edit it.",
      "Up to $5 in X fees every 30 days.",
    ]);
    expect(
      consentFor(
        "cms_publish",
        { destinationId: "conn-wp:site", cap: 1, holdMinutes: 240 },
        null,
        "Morrow blog",
      ),
    ).toEqual([
      "Live articles from your Space.",
      "Up to 1 a day.",
      "Each waits 4 h in Going out, where you can stop or edit it.",
      "Take down puts it back to draft.",
    ]);
  });
});
