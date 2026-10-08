import { afterEach, expect, test, vi } from "vitest";
import { BOT_PINS_STORAGE_KEY, loadPinnedBots, storePinnedBots } from "./bot-pins";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

test("stored pins accept unique opaque ids and ignore malformed data", () => {
  localStorage.setItem(
    BOT_PINS_STORAGE_KEY,
    JSON.stringify(["test-one", "test-one", 5, null, "", "invalid path/", "test-two"]),
  );
  expect(loadPinnedBots()).toEqual(["test-one", "test-two"]);
  localStorage.setItem(BOT_PINS_STORAGE_KEY, "not-json");
  expect(loadPinnedBots()).toEqual([]);
  localStorage.setItem(BOT_PINS_STORAGE_KEY, JSON.stringify({ title: "Sample note" }));
  expect(loadPinnedBots()).toEqual([]);
});

test("blocked storage never prevents the workspace opening or pinning", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  expect(loadPinnedBots()).toEqual([]);
  expect(() => storePinnedBots(["test-one"])).not.toThrow();
});
