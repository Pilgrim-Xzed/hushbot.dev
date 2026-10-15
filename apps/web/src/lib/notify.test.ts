import type { AutopilotRow, AutopilotView } from "@hush/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTOPILOT_ON,
  MANDATE_ARTICLES,
  MANDATE_X,
  ROW_ARTICLES_ON,
  ROW_X_ON,
} from "../test-autopilot";
import { dateLabel } from "./autopilot";
import type { NotifyCheck } from "./notify";
import {
  AUTOPILOT_SEEN_KEY,
  AUTOPILOT_SEEN_MAX,
  autopilotNotice,
  autopilotSeen,
  markAutopilotSeen,
  markNotified,
  mayNotify,
  NOTIFIED_DAY_KEY,
  NOTIFY_KEY,
  needsYouBody,
  needsYouNoted,
  noteNeedsYou,
  notifiedDay,
  notifyEnabled,
  setNotifyEnabled,
  shouldNotify,
  showAutopilotNotice,
  showBotNeedsYou,
  showNeedsYou,
  showSignInIdle,
} from "./notify";

const ZONE = "America/New_York";
/** 14:00 in New York. */
const AFTERNOON = new Date("2026-10-12T18:00:00.000Z");

const check = (overrides: Partial<NotifyCheck> = {}): NotifyCheck => ({
  enabled: true,
  count: 3,
  previous: 1,
  focused: false,
  now: AFTERNOON,
  timeZone: ZONE,
  lastDay: null,
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("shouldNotify", () => {
  it("fires when more posts need the owner, Hush is in the background, by day", () => {
    expect(shouldNotify(check())).toBe(true);
  });

  it("never when off, while Hush is focused, or when the count did not rise", () => {
    expect(shouldNotify(check({ enabled: false }))).toBe(false);
    expect(shouldNotify(check({ focused: true }))).toBe(false);
    expect(shouldNotify(check({ count: 1, previous: 1 }))).toBe(false);
    expect(shouldNotify(check({ count: 0, previous: 2 }))).toBe(false);
  });

  it("at most once a day, in the owner's own day", () => {
    expect(shouldNotify(check({ lastDay: "2026-10-12" }))).toBe(false);
    expect(shouldNotify(check({ lastDay: "2026-10-11" }))).toBe(true);
    // 23:30 in UTC is already the 13th there, still the 12th in New York.
    const late = new Date("2026-10-12T23:30:00.000Z");
    expect(shouldNotify(check({ now: late, lastDay: "2026-10-12" }))).toBe(false);
  });

  it("never between 21:00 and 08:00 in the owner's zone", () => {
    const at = (iso: string) => shouldNotify(check({ now: new Date(iso) }));
    // New York is UTC-4 in October.
    expect(at("2026-10-12T11:59:00.000Z")).toBe(false); // 07:59
    expect(at("2026-10-12T12:00:00.000Z")).toBe(true); // 08:00
    expect(at("2026-10-13T00:59:00.000Z")).toBe(true); // 20:59
    expect(at("2026-10-13T01:00:00.000Z")).toBe(false); // 21:00
    expect(at("2026-10-13T06:00:00.000Z")).toBe(false); // 02:00
  });
});

describe("the count at the last look", () => {
  it("is 0 until the Feed showed one or a check counted one, per CMO", () => {
    expect(needsYouNoted("cmo-unseen")).toBe(0);
    noteNeedsYou("cmo-a", 3);
    noteNeedsYou("cmo-b", 1);
    noteNeedsYou("cmo-a", 0);
    expect(needsYouNoted("cmo-a")).toBe(0);
    expect(needsYouNoted("cmo-b")).toBe(1);
  });
});

describe("the body", () => {
  it("is a count and nothing else", () => {
    expect(needsYouBody(1)).toBe("1 post needs you");
    expect(needsYouBody(3)).toBe("3 posts need you");
  });

  it("is all a notification carries", () => {
    const shown: { title: string; options: NotificationOptions }[] = [];
    class FakeNotification {
      static permission = "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, options: NotificationOptions) {
        shown.push({ title, options });
      }
      close = vi.fn();
    }
    vi.stubGlobal("Notification", FakeNotification);
    const onOpen = vi.fn();
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const notification = showNeedsYou(3, onOpen) as unknown as FakeNotification;
    expect(shown).toEqual([
      { title: "Hush", options: { body: "3 posts need you", tag: "hush-feed" } },
    ]);
    notification.onclick?.();
    expect(focus).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(notification.close).toHaveBeenCalledOnce();
  });

  it("shows nothing without permission", () => {
    vi.stubGlobal("Notification", { permission: "denied" });
    expect(showNeedsYou(2, () => {})).toBeNull();
    vi.stubGlobal("Notification", undefined);
    expect(showNeedsYou(2, () => {})).toBeNull();
  });
});

describe("storage", () => {
  it("keeps the switch and the day under their keys", () => {
    expect(notifyEnabled()).toBe(false);
    setNotifyEnabled(true);
    expect(localStorage.getItem(NOTIFY_KEY)).toBe("1");
    expect(notifyEnabled()).toBe(true);
    setNotifyEnabled(false);
    expect(localStorage.getItem(NOTIFY_KEY)).toBeNull();
    markNotified(AFTERNOON, ZONE);
    expect(localStorage.getItem(NOTIFIED_DAY_KEY)).toBe("2026-10-12");
    expect(notifiedDay()).toBe("2026-10-12");
  });

  it("reads as off when storage throws, and writing never throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    vi.stubGlobal("localStorage", broken);
    expect(notifyEnabled()).toBe(false);
    expect(notifiedDay()).toBeNull();
    expect(() => setNotifyEnabled(true)).not.toThrow();
    expect(() => markNotified(AFTERNOON, ZONE)).not.toThrow();
  });
});

describe("autopilot notices", () => {
  const now = new Date("2026-10-12T15:00:00.000Z");
  const options = (seen: string[] = []) => ({ now, timeZone: "UTC", seen: new Set(seen) });
  const paused: AutopilotRow = {
    ...ROW_X_ON,
    state: "paused",
    mandate: { ...MANDATE_X, pausedAt: "2026-10-12T14:00:00.000Z", pauseReason: "rate_limit" },
  };
  const ending: AutopilotRow = {
    ...ROW_ARTICLES_ON,
    mandate: { ...MANDATE_ARTICLES, expiresAt: "2026-10-14T09:00:00.000Z" },
  };
  const view: AutopilotView = {
    ...AUTOPILOT_ON,
    rows: [paused, ending],
    blocked: [
      { slot: "content", outcome: "human_check", at: "2026-10-12T13:00:00.000Z" },
      { slot: "social", outcome: "needs_plan", at: "2026-10-12T13:00:00.000Z" },
    ],
  };

  it("shows one at a time, pause before a blocked run before an ending mandate, each once", () => {
    const seen: string[] = [];
    const bodies: string[] = [];
    for (;;) {
      const notice = autopilotNotice(view, options(seen));
      if (!notice) break;
      seen.push(notice.key);
      bodies.push(notice.body);
    }
    expect(bodies).toEqual([
      "Paused X: rate limited. It resumes on its own in 24 h.",
      "Content stopped at a human check on the computer.",
      `Articles autopilot ends ${dateLabel("2026-10-14T09:00:00.000Z", { now, timeZone: "UTC" })}.`,
    ]);
    expect(seen).toEqual([
      `${MANDATE_X.id}:2026-10-12T14:00:00.000Z`,
      "content:2026-10-12T13:00:00.000Z",
      `${MANDATE_ARTICLES.id}:ending`,
    ]);
  });

  it("says three Stops once, and nothing for a channel that is simply on", () => {
    const stopped: AutopilotRow = {
      ...ROW_X_ON,
      state: "ended",
      mandate: { ...MANDATE_X, revokedAt: "2026-10-12T11:00:00.000Z", pauseReason: "stops" },
    };
    const notice = autopilotNotice({ ...AUTOPILOT_ON, rows: [stopped] }, options());
    expect(notice).toEqual({
      key: `${MANDATE_X.id}:2026-10-12T11:00:00.000Z`,
      body: "X is back to Ask: you stopped 3 this week.",
    });
    expect(autopilotNotice(AUTOPILOT_ON, options())).toBeNull();
  });

  it("keeps the newest 50 keys seen, and reads nothing seen when storage throws", () => {
    // A§2.6 fixes the number; the constant may not drift from it.
    expect(AUTOPILOT_SEEN_MAX).toBe(50);
    for (let index = 0; index < AUTOPILOT_SEEN_MAX + 5; index += 1)
      markAutopilotSeen(`key-${index}`);
    const kept = autopilotSeen();
    expect(kept).toHaveLength(AUTOPILOT_SEEN_MAX);
    expect(kept[0]).toBe("key-5");
    expect(kept.at(-1)).toBe(`key-${AUTOPILOT_SEEN_MAX + 4}`);
    markAutopilotSeen("key-10");
    expect(autopilotSeen().at(-1)).toBe("key-10");
    expect(autopilotSeen()).toHaveLength(AUTOPILOT_SEEN_MAX);
    localStorage.setItem(AUTOPILOT_SEEN_KEY, "not json");
    expect(autopilotSeen()).toEqual([]);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(autopilotSeen()).toEqual([]);
    expect(() => markAutopilotSeen("key")).not.toThrow();
  });

  it("may show only when on, in the background and by day", () => {
    const gate = { enabled: true, focused: false, now: AFTERNOON, timeZone: ZONE };
    expect(mayNotify(gate)).toBe(true);
    expect(mayNotify({ ...gate, enabled: false })).toBe(false);
    expect(mayNotify({ ...gate, focused: true })).toBe(false);
    expect(mayNotify({ ...gate, now: new Date("2026-10-13T02:00:00.000Z") })).toBe(false);
  });

  it("carries its fixed body and nothing else", () => {
    const shown: { title: string; options: NotificationOptions }[] = [];
    class FakeNotification {
      static permission = "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, options: NotificationOptions) {
        shown.push({ title, options });
      }
      close = vi.fn();
    }
    vi.stubGlobal("Notification", FakeNotification);
    showAutopilotNotice("Paused X: a post was removed.", () => {});
    expect(shown).toEqual([
      { title: "Hush", options: { body: "Paused X: a post was removed.", tag: "hush-autopilot" } },
    ]);
  });
});

describe("a sign-in reminder", () => {
  it("carries its fixed body and nothing else", () => {
    const shown: { title: string; options: NotificationOptions }[] = [];
    class FakeNotification {
      static permission = "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, options: NotificationOptions) {
        shown.push({ title, options });
      }
      close = vi.fn();
    }
    vi.stubGlobal("Notification", FakeNotification);
    const onOpen = vi.fn();
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    // An earlier case may have spied on focus already; only this click counts.
    focus.mockClear();
    const notification = showSignInIdle(onOpen) as unknown as FakeNotification;
    expect(shown).toEqual([
      { title: "Hush", options: { body: "Bots are waiting on your sign-in", tag: "hush-sign-in" } },
    ]);
    notification.onclick?.();
    expect(focus).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(notification.close).toHaveBeenCalledOnce();
    vi.stubGlobal("Notification", { permission: "denied" });
    expect(showSignInIdle(onOpen)).toBeNull();
  });
});

describe("a bot that needs you", () => {
  it("carries the bot's name and a per-bot tag, nothing of what it asked", () => {
    const shown: { title: string; options: NotificationOptions }[] = [];
    class FakeNotification {
      static permission = "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, options: NotificationOptions) {
        shown.push({ title, options });
      }
      close = vi.fn();
    }
    vi.stubGlobal("Notification", FakeNotification);
    const onOpen = vi.fn();
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    focus.mockClear();
    const notification = showBotNeedsYou("Scout", "bot-7", onOpen) as unknown as FakeNotification;
    expect(shown).toEqual([
      { title: "Hush", options: { body: "Scout needs you", tag: "hush-needs-you:bot-7" } },
    ]);
    notification.onclick?.();
    expect(focus).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(notification.close).toHaveBeenCalledOnce();
    vi.stubGlobal("Notification", { permission: "denied" });
    expect(showBotNeedsYou("Scout", "bot-7", onOpen)).toBeNull();
  });
});
