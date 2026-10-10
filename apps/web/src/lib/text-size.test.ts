import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  initTextSize,
  setTextSizePreference,
  subscribeTextSize,
  TEXT_SIZES,
  textSizePreference,
} from "./text-size";

/** A desktop shell whose only interesting call is the zoom. */
function installShell() {
  const setTextSize = vi.fn();
  (window as { hushDesktop?: unknown }).hushDesktop = {
    version: "0.1.0",
    platform: "darwin",
    updater: { subscribe: () => () => {}, check: async () => {}, install: async () => {} },
    whatsNew: async () => null,
    reportTheme: () => {},
    setTextSize,
  };
  return setTextSize;
}

beforeEach(() => {
  localStorage.clear();
  setTextSizePreference(1);
  localStorage.clear();
  initTextSize();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as { hushDesktop?: unknown }).hushDesktop;
  setTextSizePreference(1);
  localStorage.clear();
  initTextSize();
});

test.each(TEXT_SIZES)("restores the saved %s size and zooms the shell to it on load", (size) => {
  const setTextSize = installShell();
  localStorage.setItem("hush-text-size", String(size));
  initTextSize();
  expect(textSizePreference()).toBe(size);
  expect(setTextSize).toHaveBeenLastCalledWith(size);
});

test("missing or unsupported sizes keep the design's own size", () => {
  const setTextSize = installShell();
  for (const value of ["1.05", "2", "large", ""]) {
    localStorage.setItem("hush-text-size", value);
    initTextSize();
    expect(textSizePreference()).toBe(1);
    expect(setTextSize).toHaveBeenLastCalledWith(1);
  }
});

test("choosing a size zooms the shell at once, persists, and notifies mounted controls", () => {
  const setTextSize = installShell();
  const listener = vi.fn();
  const unsubscribe = subscribeTextSize(listener);
  expect(setTextSizePreference(1.25)).toBe(true);
  expect(textSizePreference()).toBe(1.25);
  expect(setTextSize).toHaveBeenLastCalledWith(1.25);
  expect(localStorage.getItem("hush-text-size")).toBe("1.25");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  setTextSizePreference(0.9);
  expect(listener).toHaveBeenCalledOnce();
});

test("a browser has its own zoom: the preference is kept and nothing else happens", () => {
  expect(() => setTextSizePreference(1.1)).not.toThrow();
  expect(textSizePreference()).toBe(1.1);
});

test("a device that cannot save still gets the size for this session", () => {
  const setTextSize = installShell();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setTextSizePreference(1.4)).toBe(false);
  expect(textSizePreference()).toBe(1.4);
  expect(setTextSize).toHaveBeenLastCalledWith(1.4);
  // Reinitializing keeps the session's choice rather than falling back.
  initTextSize();
  expect(textSizePreference()).toBe(1.4);
});

test("other windows follow a size chosen elsewhere, once, however often this one initializes", () => {
  const setTextSize = installShell();
  initTextSize();
  initTextSize();
  setTextSize.mockClear();
  localStorage.setItem("hush-text-size", "1.1");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-text-size", newValue: "1.1" }));
  expect(textSizePreference()).toBe(1.1);
  expect(setTextSize).toHaveBeenCalledExactlyOnceWith(1.1);
});
