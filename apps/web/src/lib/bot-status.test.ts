import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BOT_STATUS_LINES, pickBotStatus, useBotStatuses } from "./bot-status";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-05T10:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("the catalog includes the requested line and selection uses injected randomness", () => {
  expect(BOT_STATUS_LINES).toHaveLength(24);
  expect(new Set(BOT_STATUS_LINES).size).toBe(BOT_STATUS_LINES.length);
  expect(pickBotStatus(undefined, () => 0)).toBe("This human thinks I am sleeping.");
  expect(pickBotStatus(undefined, () => 0.999)).toBe(BOT_STATUS_LINES.at(-1));
});

test("every status can refresh to every other status without immediately repeating", () => {
  for (const previous of BOT_STATUS_LINES) {
    const alternatives = BOT_STATUS_LINES.filter((line) => line !== previous);
    const selected = alternatives.map((_, index) =>
      pickBotStatus(previous, () => (index + 0.5) / alternatives.length),
    );
    expect(selected).toEqual(alternatives);
    expect(selected).not.toContain(previous);
  }
});

test("statuses survive rerenders, selection order changes, and adding another bot", () => {
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  const { result, rerender } = renderHook(({ ids }) => useBotStatuses(ids), {
    initialProps: { ids: ["sample-a", "sample-b"] },
  });
  const initial = { ...result.current.statuses };
  random.mockReturnValue(0.75);

  rerender({ ids: ["sample-b", "sample-a"] });
  expect(result.current.statuses).toEqual(initial);
  rerender({ ids: ["sample-b", "sample-c", "sample-a"] });
  expect(result.current.statuses["sample-a"]).toBe(initial["sample-a"]);
  expect(result.current.statuses["sample-b"]).toBe(initial["sample-b"]);
  expect(result.current.statuses["sample-c"]).not.toBe(initial["sample-a"]);
  expect(BOT_STATUS_LINES).toContain(result.current.statuses["sample-c"]);

  // A temporarily absent bot retains its session status when it returns.
  rerender({ ids: ["sample-b"] });
  rerender({ ids: ["sample-a", "sample-b"] });
  expect(result.current.statuses["sample-a"]).toBe(initial["sample-a"]);
});

test("New status refreshes only that bot and cannot repeat even with identical randomness", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const { result } = renderHook(() => useBotStatuses(["sample-a", "sample-b"]));
  const initial = { ...result.current.statuses };

  act(() => result.current.refreshStatus("sample-a"));

  expect(result.current.statuses["sample-a"]).not.toBe(initial["sample-a"]);
  expect(result.current.statuses["sample-b"]).toBe(initial["sample-b"]);
  const refreshed = result.current.statuses["sample-a"];
  act(() => result.current.refreshStatus("sample-a"));
  expect(result.current.statuses["sample-a"]).not.toBe(refreshed);

  act(() => result.current.refreshStatus("unknown-bot"));
  expect(result.current.statuses["unknown-bot"]).toBeUndefined();
});

test("statuses renew after four hours, manual refresh restarts that bot's lifetime, and timers clean up", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const { result, unmount } = renderHook(() => useBotStatuses(["sample-a", "sample-b"]));
  const initial = { ...result.current.statuses };

  act(() => vi.advanceTimersByTime(2 * 60 * 60 * 1_000));
  expect(result.current.statuses).toEqual(initial);
  act(() => result.current.refreshStatus("sample-a"));
  const refreshed = result.current.statuses["sample-a"];

  act(() => vi.advanceTimersByTime(2 * 60 * 60 * 1_000));
  expect(result.current.statuses["sample-a"]).toBe(refreshed);
  expect(result.current.statuses["sample-b"]).not.toBe(initial["sample-b"]);

  act(() => vi.advanceTimersByTime(2 * 60 * 60 * 1_000));
  expect(result.current.statuses["sample-a"]).not.toBe(refreshed);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test("unmounting starts a fresh session without restoring statuses from storage", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const store = vi.spyOn(Storage.prototype, "setItem");
  const read = vi.spyOn(Storage.prototype, "getItem");
  const first = renderHook(() => useBotStatuses(["sample-a"]));
  const initial = first.result.current.statuses["sample-a"];
  act(() => first.result.current.refreshStatus("sample-a"));
  expect(first.result.current.statuses["sample-a"]).not.toBe(initial);
  first.unmount();

  const second = renderHook(() => useBotStatuses(["sample-a"]));
  expect(second.result.current.statuses["sample-a"]).toBe(initial);
  expect(store).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
