import { renderHook } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BOT_STATUS_LINES, createBotStatuses, pickBotStatus } from "./bot-status";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-05T10:00:00Z"));
});

afterEach(() => {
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

test("statuses survive id changes, selection order changes, and adding another bot", () => {
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  const [ids, setIds] = createSignal(["sample-a", "sample-b"]);
  const { result } = renderHook(() => createBotStatuses(ids));
  const initial = { ...result.statuses() };
  random.mockReturnValue(0.75);

  setIds(["sample-b", "sample-a"]);
  expect(result.statuses()).toEqual(initial);
  setIds(["sample-b", "sample-c", "sample-a"]);
  expect(result.statuses()["sample-a"]).toBe(initial["sample-a"]);
  expect(result.statuses()["sample-b"]).toBe(initial["sample-b"]);
  expect(result.statuses()["sample-c"]).not.toBe(initial["sample-a"]);
  expect(BOT_STATUS_LINES).toContain(result.statuses()["sample-c"]);

  // A temporarily absent bot retains its session status when it returns.
  setIds(["sample-b"]);
  setIds(["sample-a", "sample-b"]);
  expect(result.statuses()["sample-a"]).toBe(initial["sample-a"]);
});

test("refresh changes only that bot and cannot repeat even with identical randomness", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const { result } = renderHook(() => createBotStatuses(() => ["sample-a", "sample-b"]));
  const initial = { ...result.statuses() };

  result.refresh("sample-a");

  expect(result.statuses()["sample-a"]).not.toBe(initial["sample-a"]);
  expect(result.statuses()["sample-b"]).toBe(initial["sample-b"]);
  const refreshed = result.statuses()["sample-a"];
  result.refresh("sample-a");
  expect(result.statuses()["sample-a"]).not.toBe(refreshed);

  result.refresh("unknown-bot");
  expect(result.statuses()["unknown-bot"]).toBeUndefined();
});

test("statuses renew after four hours, manual refresh restarts that bot's lifetime, and timers clean up", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const { result, cleanup } = renderHook(() => createBotStatuses(() => ["sample-a", "sample-b"]));
  const initial = { ...result.statuses() };

  vi.advanceTimersByTime(2 * 60 * 60 * 1_000);
  expect(result.statuses()).toEqual(initial);
  result.refresh("sample-a");
  const refreshed = result.statuses()["sample-a"];

  vi.advanceTimersByTime(2 * 60 * 60 * 1_000);
  expect(result.statuses()["sample-a"]).toBe(refreshed);
  expect(result.statuses()["sample-b"]).not.toBe(initial["sample-b"]);

  vi.advanceTimersByTime(2 * 60 * 60 * 1_000);
  expect(result.statuses()["sample-a"]).not.toBe(refreshed);
  cleanup();
  expect(vi.getTimerCount()).toBe(0);
});

test("disposing starts a fresh session without restoring statuses from storage", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const store = vi.spyOn(Storage.prototype, "setItem");
  const read = vi.spyOn(Storage.prototype, "getItem");
  const first = renderHook(() => createBotStatuses(() => ["sample-a"]));
  const initial = first.result.statuses()["sample-a"];
  first.result.refresh("sample-a");
  expect(first.result.statuses()["sample-a"]).not.toBe(initial);
  first.cleanup();

  const second = renderHook(() => createBotStatuses(() => ["sample-a"]));
  expect(second.result.statuses()["sample-a"]).toBe(initial);
  expect(store).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
