import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initMascot, mascotPreference, setMascotPreference, subscribeMascot } from "./mascot";

/** A desktop shell whose only interesting call is the mascot switch. */
function installShell() {
  const setMascot = vi.fn();
  (window as { hushDesktop?: unknown }).hushDesktop = {
    version: "0.1.0",
    platform: "darwin",
    updater: { subscribe: () => () => {}, check: async () => {}, install: async () => {} },
    whatsNew: async () => null,
    reportTheme: () => {},
    setMascot,
  };
  return setMascot;
}

beforeEach(() => {
  localStorage.clear();
  setMascotPreference(true);
  localStorage.clear();
  initMascot();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as { hushDesktop?: unknown }).hushDesktop;
  setMascotPreference(true);
  localStorage.clear();
  initMascot();
});

test("restores a hidden mascot and hides the shell's on load", () => {
  const setMascot = installShell();
  localStorage.setItem("hush-mascot", "off");
  initMascot();
  expect(mascotPreference()).toBe(false);
  expect(setMascot).toHaveBeenLastCalledWith(false);
});

test("no stored choice, or one it does not know, shows the mascot", () => {
  const setMascot = installShell();
  for (const value of [null, "", "on", "false", "hidden"]) {
    if (value === null) localStorage.removeItem("hush-mascot");
    else localStorage.setItem("hush-mascot", value);
    initMascot();
    expect(mascotPreference()).toBe(true);
    expect(setMascot).toHaveBeenLastCalledWith(true);
  }
});

test("hiding the mascot reaches the shell at once, persists, and notifies mounted controls", () => {
  const setMascot = installShell();
  const listener = vi.fn();
  const unsubscribe = subscribeMascot(listener);
  expect(setMascotPreference(false)).toBe(true);
  expect(mascotPreference()).toBe(false);
  expect(setMascot).toHaveBeenLastCalledWith(false);
  expect(localStorage.getItem("hush-mascot")).toBe("off");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  // Shown is the absence of a stored value, so a fresh device starts shown.
  expect(setMascotPreference(true)).toBe(true);
  expect(localStorage.getItem("hush-mascot")).toBeNull();
  expect(setMascot).toHaveBeenLastCalledWith(true);
  expect(listener).toHaveBeenCalledOnce();
});

test("a browser has no mascot: the preference is kept and nothing else happens", () => {
  expect(() => setMascotPreference(false)).not.toThrow();
  expect(mascotPreference()).toBe(false);
});

test("a device that cannot save still hides the mascot for this session", () => {
  const setMascot = installShell();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setMascotPreference(false)).toBe(false);
  expect(mascotPreference()).toBe(false);
  expect(setMascot).toHaveBeenLastCalledWith(false);
  // Reinitializing keeps the session's choice rather than falling back.
  initMascot();
  expect(mascotPreference()).toBe(false);
});

test("other windows follow a choice made elsewhere, once, however often this one initializes", () => {
  const setMascot = installShell();
  initMascot();
  initMascot();
  setMascot.mockClear();
  localStorage.setItem("hush-mascot", "off");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-mascot", newValue: "off" }));
  expect(mascotPreference()).toBe(false);
  expect(setMascot).toHaveBeenCalledExactlyOnceWith(false);
  setMascot.mockClear();
  localStorage.removeItem("hush-mascot");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-mascot", newValue: null }));
  expect(mascotPreference()).toBe(true);
  expect(setMascot).toHaveBeenCalledExactlyOnceWith(true);
});
