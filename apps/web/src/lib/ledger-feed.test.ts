import type { MarketingFeed, MarketingItem } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { Accessor } from "solid-js";
import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOPILOT_OFF, AUTOPILOT_ON, AUTOPILOT_PAUSED, QUEUED_X } from "../test-autopilot";
import {
  CONNECTIONS,
  DESTINATIONS,
  FEED_NOW,
  GOING_OUT_X,
  GRANT_DRAFTS,
  PROPOSED_X,
} from "../test-marketing";
import { flush } from "../test-solid";
import { FAILURE_COPY } from "./feed";
import { TOAST_MS } from "./item-actions";
import {
  createLedgerFeed,
  LEDGER_DUE_SLACK_MS,
  LEDGER_SENDING_MS,
  LEDGER_TICK_MS,
} from "./ledger-feed";

const rpc = vi.hoisted(() => ({
  feed: { get: vi.fn() },
  grants: { list: vi.fn() },
  connections: { list: vi.fn() },
  autopilot: { get: vi.fn() } as { get: ReturnType<typeof vi.fn> } | undefined,
  items: {
    approve: vi.fn(),
    edit: vi.fn(),
    markPosted: vi.fn(),
    dismiss: vi.fn(),
    retry: vi.fn(),
    stop: vi.fn(),
  },
}));
vi.mock("./rpc", () => ({ rpc }));

const NOW = new Date("2026-10-12T08:00:00.000Z");
const BOT_ID = "test-cmo";

const sample = (overrides: Partial<MarketingFeed> = {}): MarketingFeed =>
  structuredClone({ ...FEED_NOW, ...overrides });

let disposers: (() => void)[] = [];

/** The store under a root of its own, read once its first loads landed. */
async function mount(epoch?: Accessor<number>) {
  const ledger = createRoot((dispose) => {
    disposers.push(dispose);
    return createLedgerFeed(() => BOT_ID, { epoch });
  });
  await flush(5);
  return ledger;
}

const autopilotGet = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW });
  rpc.autopilot = { get: autopilotGet };
  autopilotGet.mockResolvedValue(structuredClone(AUTOPILOT_OFF));
  rpc.feed.get.mockResolvedValue(sample());
  rpc.grants.list.mockResolvedValue({ grants: [GRANT_DRAFTS] });
  rpc.connections.list.mockResolvedValue({ connections: CONNECTIONS, destinations: DESTINATIONS });
});

afterEach(() => {
  for (const dispose of disposers) dispose();
  disposers = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createLedgerFeed", () => {
  it("reads the ledger, its grants and its destination names once on mount", async () => {
    const ledger = createRoot((dispose) => {
      disposers.push(dispose);
      return createLedgerFeed(() => BOT_ID);
    });
    expect(ledger.state()).toBe("loading");
    await flush(5);
    expect(ledger.state()).toBe("ready");
    expect(rpc.feed.get).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID });
    expect(rpc.grants.list).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID });
    expect(rpc.connections.list).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID });
    expect(ledger.feed()?.goingOut?.map((item) => item.id)).toEqual([GOING_OUT_X.id]);
    expect(ledger.grants()).toEqual([GRANT_DRAFTS]);
    expect(ledger.destinations()).toEqual(DESTINATIONS);
  });

  it("says a failed read, and Try again reads anew", async () => {
    rpc.feed.get.mockRejectedValueOnce(new Error("offline"));
    const ledger = await mount();
    expect(ledger.state()).toBe("failed");
    ledger.reload();
    expect(ledger.state()).toBe("loading");
    await flush(5);
    expect(ledger.state()).toBe("ready");
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
  });

  it("reads again when a run completed and when the window comes back, never while hidden", async () => {
    const [epoch, setEpoch] = createSignal(0);
    await mount(epoch);
    expect(rpc.feed.get).toHaveBeenCalledTimes(1);
    setEpoch(1);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("focus"));
    expect(rpc.feed.get).toHaveBeenCalledTimes(3);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(rpc.feed.get).toHaveBeenCalledTimes(4);
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    expect(rpc.feed.get).toHaveBeenCalledTimes(4);
    hidden.mockRestore();
    // Once its owner is gone, nothing reads.
    for (const dispose of disposers) dispose();
    disposers = [];
    window.dispatchEvent(new Event("focus"));
    setEpoch(2);
    expect(rpc.feed.get).toHaveBeenCalledTimes(4);
  });

  it("reads again once, just after the soonest post in Going out was due", async () => {
    const later: MarketingItem = {
      ...GOING_OUT_X,
      id: "item-going-later",
      scheduledFor: "2026-10-12T16:00:00.000Z",
    };
    rpc.feed.get.mockResolvedValue(sample({ goingOut: [later, GOING_OUT_X] }));
    await mount();
    const due = Date.parse(GOING_OUT_X.scheduledFor!) - NOW.getTime() + LEDGER_DUE_SLACK_MS;
    vi.advanceTimersByTime(due - 1);
    expect(rpc.feed.get).toHaveBeenCalledTimes(1);
    // It went out; nothing else is ahead.
    rpc.feed.get.mockResolvedValue(sample({ goingOut: [] }));
    vi.advanceTimersByTime(1);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    await flush(5);
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
  });

  it("ticks the clock each minute only while something is going out", async () => {
    const going = await mount();
    const first = going.now().getTime();
    expect(first).toBe(NOW.getTime());
    vi.advanceTimersByTime(LEDGER_TICK_MS);
    expect(going.now().getTime()).toBe(first + LEDGER_TICK_MS);

    rpc.feed.get.mockResolvedValue(sample({ goingOut: [] }));
    const idle = await mount();
    const read = idle.now().getTime();
    vi.advanceTimersByTime(LEDGER_TICK_MS * 3);
    expect(idle.now().getTime()).toBe(read);
  });

  it("places what an action returned, with no read", async () => {
    const ledger = await mount();
    const approved: MarketingItem = { ...PROPOSED_X, status: "authorized", version: 2 };
    rpc.items.approve.mockResolvedValue({ item: approved });
    expect(await ledger.actions.approve(PROPOSED_X)).toBe(true);
    expect(rpc.items.approve).toHaveBeenCalledExactlyOnceWith({
      botId: BOT_ID,
      id: PROPOSED_X.id,
      version: PROPOSED_X.version,
    });
    expect(ledger.feed()?.needsYou?.some((item) => item.id === PROPOSED_X.id)).toBe(false);
    expect(ledger.feed()?.goingOut?.[0]).toEqual(approved);
    expect(ledger.actions.toast()).toBe("Sending.");
    vi.advanceTimersByTime(TOAST_MS);
    expect(ledger.actions.toast()).toBeNull();
    expect(rpc.feed.get).toHaveBeenCalledTimes(1);
  });

  it("hands a row's words to the toast when the read its conflict asked for took the row away", async () => {
    const ledger = await mount();
    rpc.items.approve.mockRejectedValue(new ORPCError("CONFLICT", { status: 409 }));
    rpc.feed.get.mockResolvedValue(
      sample({ needsYou: FEED_NOW.needsYou?.filter((item) => item.id !== PROPOSED_X.id) }),
    );
    const approving = ledger.actions.approve(PROPOSED_X);
    expect(ledger.actions.busy(PROPOSED_X.id)).toBe(true);
    expect(await approving).toBe(false);
    expect(ledger.actions.busy(PROPOSED_X.id)).toBe(false);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    await flush(5);
    expect(ledger.feed()?.needsYou?.some((item) => item.id === PROPOSED_X.id)).toBe(false);
    expect(ledger.actions.failure(PROPOSED_X.id)).toBeNull();
    expect(ledger.actions.toast()).toBe(FAILURE_COPY.changed);
  });
});

describe("a post that is sending", () => {
  const SENDING: MarketingItem = { ...GOING_OUT_X, status: "delivering", scheduledFor: undefined };

  it("reads again, a little later each time, until it lands", async () => {
    rpc.feed.get.mockResolvedValue(sample({ goingOut: [SENDING] }));
    await mount();
    vi.advanceTimersByTime(LEDGER_SENDING_MS[0] - 1);
    expect(rpc.feed.get).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    await flush(5);
    // The next read waits longer.
    vi.advanceTimersByTime(LEDGER_SENDING_MS[0]);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    rpc.feed.get.mockResolvedValue(sample({ goingOut: [] }));
    vi.advanceTimersByTime(LEDGER_SENDING_MS[1] - LEDGER_SENDING_MS[0]);
    expect(rpc.feed.get).toHaveBeenCalledTimes(3);
    await flush(5);
    // It landed: nothing reads again.
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(rpc.feed.get).toHaveBeenCalledTimes(3);
  });

  it("stops after the last wait, leaving it to focus and runs", async () => {
    rpc.feed.get.mockResolvedValue(sample({ goingOut: [SENDING] }));
    await mount();
    for (const wait of LEDGER_SENDING_MS) {
      vi.advanceTimersByTime(wait);
      await flush(5);
    }
    expect(rpc.feed.get).toHaveBeenCalledTimes(1 + LEDGER_SENDING_MS.length);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(rpc.feed.get).toHaveBeenCalledTimes(1 + LEDGER_SENDING_MS.length);
  });

  it("never reads early for a post still ahead", async () => {
    await mount();
    vi.advanceTimersByTime(LEDGER_SENDING_MS[0] * 4);
    expect(rpc.feed.get).toHaveBeenCalledTimes(1);
  });
});

describe("two views of one ledger", () => {
  it("reads the bot's other views when one acts, never itself or another bot's", async () => {
    const callsFor = (botId: string) =>
      rpc.feed.get.mock.calls.filter(([input]) => input.botId === botId).length;
    const feedView = await mount();
    await mount();
    createRoot((dispose) => {
      disposers.push(dispose);
      return createLedgerFeed(() => "other-cmo");
    });
    await flush(5);
    expect(callsFor(BOT_ID)).toBe(2);
    expect(callsFor("other-cmo")).toBe(1);
    rpc.items.stop.mockResolvedValue({ item: { ...GOING_OUT_X, status: "proposed", version: 2 } });
    expect(await feedView.actions.stop(GOING_OUT_X)).toBe(true);
    await flush(5);
    // The Library read again; the Feed placed the row itself; the other CMO never moved.
    expect(callsFor(BOT_ID)).toBe(3);
    expect(callsFor("other-cmo")).toBe(1);
  });
});

describe("reads that race the owner", () => {
  it("never brings back a sent post: a read that began before the row landed reads anew", async () => {
    const ledger = await mount();
    const approved: MarketingItem = { ...PROPOSED_X, status: "authorized", version: 2 };
    const fresh = sample({
      needsYou: FEED_NOW.needsYou?.filter((item) => item.id !== PROPOSED_X.id),
      goingOut: [approved, GOING_OUT_X],
    });
    // The window comes back: a read starts, and the server answers it from before the tap.
    let answer = (_feed: MarketingFeed) => {};
    rpc.feed.get.mockImplementationOnce(
      () =>
        new Promise<MarketingFeed>((resolve) => {
          answer = resolve;
        }),
    );
    rpc.feed.get.mockResolvedValue(fresh);
    window.dispatchEvent(new Event("focus"));
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    rpc.items.approve.mockResolvedValue({ item: approved });
    expect(await ledger.actions.approve(PROPOSED_X)).toBe(true);
    answer(sample());
    await flush(5);
    expect(rpc.feed.get).toHaveBeenCalledTimes(3);
    expect(ledger.feed()?.needsYou?.some((item) => item.id === PROPOSED_X.id)).toBe(false);
    expect(ledger.feed()?.goingOut?.[0]).toEqual(approved);
  });

  it("keeps the ledger it had when a later read fails", async () => {
    const ledger = await mount();
    const shown = ledger.feed();
    rpc.feed.get.mockRejectedValueOnce(new Error("offline"));
    window.dispatchEvent(new Event("focus"));
    await flush(5);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    expect(ledger.state()).toBe("ready");
    expect(ledger.feed()).toBe(shown);
  });

  it("reads again only when its own epoch moves, not a neighbour's", async () => {
    const [epochs, setEpochs] = createSignal<Readonly<Record<string, number>>>({});
    await mount(() => epochs()[BOT_ID] ?? 0);
    setEpochs({ "other-cmo": 1 });
    expect(rpc.feed.get).toHaveBeenCalledTimes(1);
    setEpochs({ "other-cmo": 1, [BOT_ID]: 1 });
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
  });

  it("never shows one bot's ledger while another's loads", async () => {
    const [botId, setBotId] = createSignal(BOT_ID);
    const ledger = createRoot((dispose) => {
      disposers.push(dispose);
      return createLedgerFeed(botId);
    });
    await flush(5);
    expect(ledger.state()).toBe("ready");
    rpc.feed.get.mockImplementationOnce(() => new Promise<MarketingFeed>(() => {}));
    rpc.grants.list.mockImplementationOnce(() => new Promise(() => {}));
    rpc.connections.list.mockImplementationOnce(() => new Promise(() => {}));
    setBotId("other-cmo");
    expect(rpc.feed.get).toHaveBeenLastCalledWith({ botId: "other-cmo" });
    expect(ledger.state()).toBe("loading");
    expect(ledger.feed()).toBeNull();
    expect(ledger.grants()).toEqual([]);
    expect(ledger.destinations()).toEqual([]);
  });
});

describe("a conflict on a row the read keeps", () => {
  it("leaves the words on the row", async () => {
    const ledger = await mount();
    rpc.items.edit.mockRejectedValue(new ORPCError("CONFLICT", { status: 409 }));
    expect(await ledger.actions.edit(PROPOSED_X, "Shorter.")).toBe(false);
    await flush(5);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    expect(ledger.actions.failure(PROPOSED_X.id)).toBe(FAILURE_COPY.changed);
    expect(ledger.actions.toast()).toBeNull();
  });
});

describe("the autopilot the ledger runs under", () => {
  it("reads beside the ledger, on the same triggers", async () => {
    const [epoch, setEpoch] = createSignal(0);
    const ledger = await mount(epoch);
    expect(autopilotGet).toHaveBeenCalledExactlyOnceWith({ botId: BOT_ID });
    expect(ledger.autopilot()).toEqual(AUTOPILOT_OFF);
    setEpoch(1);
    window.dispatchEvent(new Event("focus"));
    ledger.reload();
    expect(autopilotGet).toHaveBeenCalledTimes(4);
    autopilotGet.mockResolvedValue(structuredClone(AUTOPILOT_ON));
    window.dispatchEvent(new Event("focus"));
    await flush(5);
    expect(ledger.autopilot()).toEqual(AUTOPILOT_ON);
  });

  it("stays null on an older API without it, and the ledger reads all the same", async () => {
    rpc.autopilot = undefined;
    const ledger = await mount();
    expect(ledger.state()).toBe("ready");
    expect(ledger.autopilot()).toBeNull();
    rpc.autopilot = { get: autopilotGet };
    autopilotGet.mockRejectedValue(new ORPCError("NOT_FOUND", { status: 404 }));
    const older = await mount();
    expect(older.autopilot()).toBeNull();
    expect(older.state()).toBe("ready");
  });

  it("keeps the view it had when a later read fails", async () => {
    const ledger = await mount();
    autopilotGet.mockRejectedValueOnce(new Error("offline"));
    window.dispatchEvent(new Event("focus"));
    await flush(5);
    expect(ledger.autopilot()).toEqual(AUTOPILOT_OFF);
  });

  it("never lets a read that began before an owner action replace the view it returned", async () => {
    const ledger = await mount();
    let answer = (_view: unknown) => {};
    autopilotGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    window.dispatchEvent(new Event("focus"));
    ledger.placeAutopilot(structuredClone(AUTOPILOT_PAUSED));
    answer(structuredClone(AUTOPILOT_ON));
    await flush(5);
    expect(ledger.autopilot()).toEqual(AUTOPILOT_PAUSED);
  });

  it("reads it again after Stop, whose count it shows", async () => {
    const ledger = await mount();
    rpc.items.stop.mockResolvedValue({
      item: { ...QUEUED_X, status: "proposed", needs: "stopped", version: 2 },
    });
    expect(await ledger.actions.stop(QUEUED_X)).toBe(true);
    expect(autopilotGet).toHaveBeenCalledTimes(2);
    expect(rpc.feed.get).toHaveBeenCalledTimes(1);
  });

  it("never shows one bot's autopilot while another's loads", async () => {
    const [botId, setBotId] = createSignal(BOT_ID);
    const ledger = createRoot((dispose) => {
      disposers.push(dispose);
      return createLedgerFeed(botId);
    });
    await flush(5);
    expect(ledger.autopilot()).toEqual(AUTOPILOT_OFF);
    autopilotGet.mockImplementationOnce(() => new Promise(() => {}));
    setBotId("other-cmo");
    expect(ledger.autopilot()).toBeNull();
  });
});
