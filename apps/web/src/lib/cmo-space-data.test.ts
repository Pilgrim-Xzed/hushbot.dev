import type { Accessor } from "solid-js";
import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOPILOT, CMO_BOT, DESTINATIONS, DRAFT_X, feedOf, NOW, spaceOf } from "../test-cmo-space";
import { flush } from "../test-solid";
import { createCmoSpaceData } from "./cmo-space-data";
import { LEDGER_DUE_SLACK_MS } from "./ledger-feed";

const rpc = vi.hoisted(() => ({
  feed: { get: vi.fn() },
  grants: { list: vi.fn() },
  connections: { list: vi.fn() },
  autopilot: { get: vi.fn() },
  marketingSpace: { get: vi.fn() },
  items: { stop: vi.fn() },
}));
vi.mock("./rpc", () => ({ rpc }));

let disposers: (() => void)[] = [];

/** The store under a root of its own, read once its first loads landed. */
async function mount(options: { epoch?: Accessor<number>; spaceEpoch?: Accessor<number> } = {}) {
  const data = createRoot((dispose) => {
    disposers.push(dispose);
    return createCmoSpaceData(() => CMO_BOT.id, options);
  });
  await flush(6);
  return data;
}

const keys = (data: Awaited<ReturnType<typeof mount>>) => data.entries().map((entry) => entry.key);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW });
  rpc.feed.get.mockImplementation(async () => feedOf());
  rpc.grants.list.mockResolvedValue({ grants: [] });
  rpc.connections.list.mockResolvedValue({ connections: [], destinations: DESTINATIONS });
  rpc.autopilot.get.mockRejectedValue(new Error("older API"));
  rpc.marketingSpace.get.mockImplementation(async () => spaceOf());
});

afterEach(() => {
  for (const dispose of disposers) dispose();
  disposers = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createCmoSpaceData", () => {
  it("reads the ledger and the Space once on mount, and lists both", async () => {
    const data = createRoot((dispose) => {
      disposers.push(dispose);
      return createCmoSpaceData(() => CMO_BOT.id);
    });
    expect(data.state()).toBe("loading");
    expect(data.spaceState()).toBe("loading");
    await flush(6);
    expect(rpc.feed.get).toHaveBeenCalledExactlyOnceWith({ botId: CMO_BOT.id });
    expect(rpc.marketingSpace.get).toHaveBeenCalledExactlyOnceWith({ botId: CMO_BOT.id });
    expect(data.state()).toBe("ready");
    expect(data.spaceState()).toBe("ready");
    expect(keys(data)).toContain(`draft:${DRAFT_X.id}`);
    expect(keys(data)).toContain("item:skipped-x");
    expect(data.destinations()).toEqual(DESTINATIONS);
  });

  it("reads both again when a run completed or the window comes back, and the Space alone when it changed", async () => {
    const [epoch, setEpoch] = createSignal(0);
    const [spaceEpoch, setSpaceEpoch] = createSignal(0);
    await mount({ epoch, spaceEpoch });
    setEpoch(1);
    await flush(4);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    expect(rpc.marketingSpace.get).toHaveBeenCalledTimes(2);
    setSpaceEpoch(1);
    await flush(4);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    expect(rpc.marketingSpace.get).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new Event("focus"));
    await flush(4);
    expect(rpc.feed.get).toHaveBeenCalledTimes(3);
    expect(rpc.marketingSpace.get).toHaveBeenCalledTimes(4);
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    window.dispatchEvent(new Event("focus"));
    expect(rpc.marketingSpace.get).toHaveBeenCalledTimes(4);
    hidden.mockRestore();
  });

  it("Try again reads both", async () => {
    const data = await mount();
    data.reload();
    await flush(4);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    expect(rpc.marketingSpace.get).toHaveBeenCalledTimes(2);
  });

  it("reads the ledger, not the Space, just after the soonest post in Going out is due", async () => {
    await mount();
    const due = Date.parse(AUTOPILOT.scheduledFor ?? "") - NOW.getTime();
    await vi.advanceTimersByTimeAsync(due + LEDGER_DUE_SLACK_MS - 1);
    expect(rpc.feed.get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(rpc.feed.get).toHaveBeenCalledTimes(2);
    expect(rpc.marketingSpace.get).toHaveBeenCalledTimes(1);
  });

  it("still lists the ledger's groups when the Space read fails (an older API)", async () => {
    rpc.marketingSpace.get.mockRejectedValue(new Error("older API"));
    const data = await mount();
    expect(data.spaceState()).toBe("failed");
    expect(data.space()).toBeNull();
    expect(new Set(data.entries().map((entry) => entry.group))).toEqual(
      new Set(["needs", "going", "shipped"]),
    );
  });

  it("keeps the Space it had when a later read fails", async () => {
    const [spaceEpoch, setSpaceEpoch] = createSignal(0);
    const data = await mount({ spaceEpoch });
    rpc.marketingSpace.get.mockRejectedValueOnce(new Error("offline"));
    setSpaceEpoch(1);
    await flush(4);
    expect(data.spaceState()).toBe("ready");
    expect(keys(data)).toContain(`draft:${DRAFT_X.id}`);
  });

  it("acts on rows through the Feed's shared actions: Stop moves the row to Needs you", async () => {
    const data = await mount();
    const stopped = {
      ...structuredClone(AUTOPILOT),
      status: "proposed" as const,
      needs: "stopped",
      version: 2,
    };
    rpc.items.stop.mockResolvedValueOnce({ item: stopped });
    expect(data.entries().find((entry) => entry.key === "item:autopilot-x")?.group).toBe("going");
    await data.actions.stop(AUTOPILOT);
    expect(rpc.items.stop).toHaveBeenCalledWith({
      botId: CMO_BOT.id,
      id: AUTOPILOT.id,
      version: AUTOPILOT.version,
    });
    expect(data.entries().find((entry) => entry.key === "item:autopilot-x")?.group).toBe("needs");
    expect(data.actions.toast()).toBe("Stopped. It’s in Needs you.");
  });

  it("keeps the filter across reads", async () => {
    const data = await mount();
    data.setFilter({ status: "drafts", channel: "x" });
    data.reload();
    await flush(4);
    expect(data.filter()).toEqual({ status: "drafts", channel: "x" });
  });
});
