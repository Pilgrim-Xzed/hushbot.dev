import type { MarketingItem } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUEUED_X, SHIPPED_ARTICLE, SHIPPED_AUTOPILOT_X } from "../test-autopilot";
import { FAILURE_COPY } from "./feed";
import type { ItemActions } from "./item-actions";
import { createItemActions, takeDownReason, takeDownToast } from "./item-actions";

const rpc = vi.hoisted(() => ({
  items: { edit: vi.fn(), stop: vi.fn(), postNow: vi.fn(), takeDown: vi.fn() },
}));
vi.mock("./rpc", () => ({ rpc }));

const BOT_ID = "test-cmo";
let disposers: (() => void)[] = [];

function mount() {
  const place = vi.fn();
  const drop = vi.fn();
  const reload = vi.fn();
  const changed = vi.fn();
  const actions: ItemActions = createRoot((dispose) => {
    disposers.push(dispose);
    return createItemActions({ botId: () => BOT_ID, place, drop, reload, changed });
  });
  return { actions, place, drop, reload, changed };
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  for (const dispose of disposers) dispose();
  disposers = [];
});

const failed = (reason: string) =>
  new ORPCError("TAKE_DOWN_FAILED", { status: 502, data: { reason } });

describe("Stop and Post now", () => {
  it("Stop sends the version, places the row back in Needs you, and says so", async () => {
    const stopped: MarketingItem = {
      ...QUEUED_X,
      status: "proposed",
      needs: "stopped",
      stoppedAt: "2026-10-12T12:00:00.000Z",
      scheduledFor: undefined,
      version: 2,
    };
    rpc.items.stop.mockResolvedValue({ item: stopped });
    const { actions, place, changed } = mount();
    expect(await actions.stop(QUEUED_X)).toBe(true);
    expect(rpc.items.stop).toHaveBeenCalledExactlyOnceWith({
      botId: BOT_ID,
      id: QUEUED_X.id,
      version: QUEUED_X.version,
    });
    expect(place).toHaveBeenCalledExactlyOnceWith(stopped);
    expect(actions.toast()).toBe("Stopped. It’s in Needs you.");
    // The Autopilot card's counts moved with it.
    expect(changed).toHaveBeenCalledOnce();
  });

  it("Post now sends it as the owner's approval and says Sending.", async () => {
    const sent = {
      ...QUEUED_X,
      status: "authorized" as const,
      approvedAt: "2026-10-12T12:00:00.000Z",
    };
    rpc.items.postNow.mockResolvedValue({ item: sent });
    const { actions, place, changed } = mount();
    expect(await actions.postNow(QUEUED_X)).toBe(true);
    expect(rpc.items.postNow).toHaveBeenCalledExactlyOnceWith({
      botId: BOT_ID,
      id: QUEUED_X.id,
      version: QUEUED_X.version,
    });
    expect(place).toHaveBeenCalledExactlyOnceWith(sent);
    expect(actions.toast()).toBe("Sending.");
    expect(changed).toHaveBeenCalledOnce();
  });

  it("a refused or stale Stop reads in fixed words and reads the ledger again", async () => {
    rpc.items.stop.mockRejectedValue(
      new ORPCError("BAD_REQUEST", { status: 400, message: "provider said no" }),
    );
    const { actions, reload, changed } = mount();
    expect(await actions.stop(QUEUED_X)).toBe(false);
    expect(actions.failure(QUEUED_X.id)).toBe(FAILURE_COPY.refused);
    expect(reload).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    rpc.items.postNow.mockRejectedValue(new ORPCError("CONFLICT", { status: 409 }));
    expect(await actions.postNow(QUEUED_X)).toBe(false);
    expect(actions.failure(QUEUED_X.id)).toBe(FAILURE_COPY.changed);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("an edit that keeps an autopilot item in Going out says when it goes", async () => {
    rpc.items.edit.mockImplementation(async ({ body }: { body: string }) => ({
      item: { ...QUEUED_X, body, version: 2 },
    }));
    const { actions } = mount();
    expect(await actions.edit(QUEUED_X, "Proof first.")).toBe(true);
    expect(actions.toast()).toMatch(/^Saved\. It goes out .+\.$/);
  });
});

describe("Take down", () => {
  it("places the item the server returned, with no toast of its own", async () => {
    const removed = {
      ...SHIPPED_AUTOPILOT_X,
      status: "removed" as const,
      takenDownAt: "2026-10-12T12:00:00.000Z",
      version: 2,
    };
    rpc.items.takeDown.mockResolvedValue({ item: removed });
    const { actions, place, changed } = mount();
    expect(await actions.takeDown(SHIPPED_AUTOPILOT_X)).toBe(true);
    expect(rpc.items.takeDown).toHaveBeenCalledExactlyOnceWith({
      botId: BOT_ID,
      id: SHIPPED_AUTOPILOT_X.id,
      version: SHIPPED_AUTOPILOT_X.version,
    });
    expect(place).toHaveBeenCalledExactlyOnceWith(removed);
    expect(actions.toast()).toBeNull();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("says a provider's failure by its reason only, never the provider's words", async () => {
    const { actions } = mount();
    rpc.items.takeDown.mockRejectedValue(failed("provider"));
    expect(await actions.takeDown(SHIPPED_AUTOPILOT_X)).toBe(false);
    expect(actions.toast()).toBe("Couldn’t take it down. Try again.");
    expect(actions.failure(SHIPPED_AUTOPILOT_X.id)).toBeNull();
    rpc.items.takeDown.mockRejectedValue(failed("auth"));
    expect(await actions.takeDown(SHIPPED_AUTOPILOT_X)).toBe(false);
    expect(actions.toast()).toBe("Reconnect X to take it down.");
    expect(await actions.takeDown(SHIPPED_ARTICLE)).toBe(false);
    expect(actions.toast()).toBe("Reconnect your blog to take it down.");
  });

  it("reads anything else as the row's own failure", async () => {
    const { actions } = mount();
    rpc.items.takeDown.mockRejectedValue(new ORPCError("BAD_REQUEST", { status: 400 }));
    expect(await actions.takeDown(SHIPPED_AUTOPILOT_X)).toBe(false);
    expect(actions.failure(SHIPPED_AUTOPILOT_X.id)).toBe(FAILURE_COPY.refused);
  });

  it("reads the typed reason only when it is one the contract knows", () => {
    expect(takeDownReason(failed("auth"))).toBe("auth");
    expect(takeDownReason(failed("provider"))).toBe("provider");
    expect(takeDownReason(failed("secret"))).toBeNull();
    expect(takeDownReason(new ORPCError("TAKE_DOWN_FAILED", { status: 502 }))).toBeNull();
    expect(takeDownReason(new Error("TAKE_DOWN_FAILED"))).toBeNull();
    expect(takeDownToast({ channel: "x" }, "auth")).toBe("Reconnect X to take it down.");
  });
});
