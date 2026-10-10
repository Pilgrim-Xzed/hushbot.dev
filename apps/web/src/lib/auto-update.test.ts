import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  autoUpdatePreference,
  initAutoUpdate,
  setAutoUpdatePreference,
  subscribeAutoUpdate,
} from "./auto-update";

/** A desktop shell whose only interesting call is the auto-update switch. */
function installShell() {
  const setAutoUpdate = vi.fn();
  (window as { hushDesktop?: unknown }).hushDesktop = {
    version: "0.1.0",
    platform: "darwin",
    updater: { subscribe: () => () => {}, check: async () => {}, install: async () => {} },
    whatsNew: async () => null,
    reportTheme: () => {},
    setAutoUpdate,
  };
  return setAutoUpdate;
}

beforeEach(() => {
  localStorage.clear();
  setAutoUpdatePreference(true);
  localStorage.clear();
  initAutoUpdate();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as { hushDesktop?: unknown }).hushDesktop;
  setAutoUpdatePreference(true);
  localStorage.clear();
  initAutoUpdate();
});

test("restores switched-off checks and stops the shell's on load", () => {
  const setAutoUpdate = installShell();
  localStorage.setItem("hush-auto-update", "off");
  initAutoUpdate();
  expect(autoUpdatePreference()).toBe(false);
  expect(setAutoUpdate).toHaveBeenLastCalledWith(false);
});

test("no stored choice, or one it does not know, keeps the checks on", () => {
  const setAutoUpdate = installShell();
  for (const value of [null, "", "on", "false", "never"]) {
    if (value === null) localStorage.removeItem("hush-auto-update");
    else localStorage.setItem("hush-auto-update", value);
    initAutoUpdate();
    expect(autoUpdatePreference()).toBe(true);
    expect(setAutoUpdate).toHaveBeenLastCalledWith(true);
  }
});

test("switching the checks off reaches the shell at once, persists, and notifies mounted controls", () => {
  const setAutoUpdate = installShell();
  const listener = vi.fn();
  const unsubscribe = subscribeAutoUpdate(listener);
  expect(setAutoUpdatePreference(false)).toBe(true);
  expect(autoUpdatePreference()).toBe(false);
  expect(setAutoUpdate).toHaveBeenLastCalledWith(false);
  expect(localStorage.getItem("hush-auto-update")).toBe("off");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  // On is the absence of a stored value, so a fresh device starts with checks on.
  expect(setAutoUpdatePreference(true)).toBe(true);
  expect(localStorage.getItem("hush-auto-update")).toBeNull();
  expect(setAutoUpdate).toHaveBeenLastCalledWith(true);
  expect(listener).toHaveBeenCalledOnce();
});

test("a browser never checks: the preference is kept and nothing else happens", () => {
  expect(() => setAutoUpdatePreference(false)).not.toThrow();
  expect(autoUpdatePreference()).toBe(false);
});

test("a device that cannot save still switches the checks off for this session", () => {
  const setAutoUpdate = installShell();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setAutoUpdatePreference(false)).toBe(false);
  expect(autoUpdatePreference()).toBe(false);
  expect(setAutoUpdate).toHaveBeenLastCalledWith(false);
  // Reinitializing keeps the session's choice rather than falling back.
  initAutoUpdate();
  expect(autoUpdatePreference()).toBe(false);
});

test("other windows follow a choice made elsewhere, once, however often this one initializes", () => {
  const setAutoUpdate = installShell();
  initAutoUpdate();
  initAutoUpdate();
  setAutoUpdate.mockClear();
  localStorage.setItem("hush-auto-update", "off");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-auto-update", newValue: "off" }));
  expect(autoUpdatePreference()).toBe(false);
  expect(setAutoUpdate).toHaveBeenCalledExactlyOnceWith(false);
  setAutoUpdate.mockClear();
  localStorage.removeItem("hush-auto-update");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-auto-update", newValue: null }));
  expect(autoUpdatePreference()).toBe(true);
  expect(setAutoUpdate).toHaveBeenCalledExactlyOnceWith(true);
});
