import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deviceTimeZone } from "./schedule-format";
import {
  effectiveTimeZone,
  initTimeZone,
  setTimeZonePreference,
  subscribeTimeZone,
  timeZoneOptions,
  timeZonePreference,
} from "./time-zone";

beforeEach(() => {
  localStorage.clear();
  setTimeZonePreference(null);
  localStorage.clear();
  initTimeZone();
});

afterEach(() => {
  vi.restoreAllMocks();
  setTimeZonePreference(null);
  localStorage.clear();
  initTimeZone();
});

test("without a saved zone tasks follow this device's zone", () => {
  expect(timeZonePreference()).toBeNull();
  expect(effectiveTimeZone()).toBe(deviceTimeZone());
});

test("initialization restores the saved zone and ignores one this runtime doesn't know", () => {
  localStorage.setItem("hush-time-zone", "Asia/Tokyo");
  initTimeZone();
  expect(timeZonePreference()).toBe("Asia/Tokyo");
  expect(effectiveTimeZone()).toBe("Asia/Tokyo");

  localStorage.setItem("hush-theme", "dark");
  localStorage.setItem("hush-time-zone", "Not/AZone");
  initTimeZone();
  expect(timeZonePreference()).toBeNull();
  expect(localStorage.getItem("hush-theme")).toBe("dark");
});

test("choosing a zone persists it, applies immediately, and notifies subscribed controls", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeTimeZone(listener);
  expect(setTimeZonePreference("Europe/London")).toBe(true);
  expect(timeZonePreference()).toBe("Europe/London");
  expect(effectiveTimeZone()).toBe("Europe/London");
  expect(localStorage.getItem("hush-time-zone")).toBe("Europe/London");
  expect(listener).toHaveBeenCalledOnce();

  // Null returns to automatic and leaves nothing behind.
  expect(setTimeZonePreference(null)).toBe(true);
  expect(timeZonePreference()).toBeNull();
  expect(effectiveTimeZone()).toBe(deviceTimeZone());
  expect(localStorage.getItem("hush-time-zone")).toBeNull();
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
  setTimeZonePreference("Asia/Kolkata");
  expect(listener).toHaveBeenCalledTimes(2);
});

test("an unknown zone is refused and changes nothing", () => {
  setTimeZonePreference("Europe/Paris");
  const listener = vi.fn();
  const unsubscribe = subscribeTimeZone(listener);
  expect(setTimeZonePreference("Not/AZone")).toBe(false);
  expect(setTimeZonePreference("")).toBe(false);
  expect(timeZonePreference()).toBe("Europe/Paris");
  expect(localStorage.getItem("hush-time-zone")).toBe("Europe/Paris");
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});

test("other windows change the zone once even after repeated initialization", () => {
  initTimeZone();
  initTimeZone();
  const listener = vi.fn();
  const unsubscribe = subscribeTimeZone(listener);
  localStorage.setItem("hush-time-zone", "America/New_York");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-time-zone",
      newValue: "America/New_York",
      storageArea: localStorage,
    }),
  );
  expect(timeZonePreference()).toBe("America/New_York");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
});

test("removing the saved zone or clearing storage in another window returns to automatic", () => {
  setTimeZonePreference("Asia/Tokyo");
  localStorage.removeItem("hush-time-zone");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-time-zone", newValue: null }));
  expect(timeZonePreference()).toBeNull();

  setTimeZonePreference("Asia/Tokyo");
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  expect(timeZonePreference()).toBeNull();
  expect(effectiveTimeZone()).toBe(deviceTimeZone());
});

test("a delayed storage event cannot replace a newer saved choice", () => {
  setTimeZonePreference("Asia/Tokyo");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-time-zone",
      newValue: "Europe/London",
      storageArea: localStorage,
    }),
  );
  expect(timeZonePreference()).toBe("Asia/Tokyo");
  expect(localStorage.getItem("hush-time-zone")).toBe("Asia/Tokyo");
});

test("unrelated keys and session storage do not notify zone controls", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeTimeZone(listener);
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-theme", newValue: "dark" }));
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-time-zone",
      newValue: "Asia/Tokyo",
      storageArea: sessionStorage,
    }),
  );
  expect(timeZonePreference()).toBeNull();
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});

test("unavailable storage reads stay automatic without blocking initialization", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(() => initTimeZone()).not.toThrow();
  expect(timeZonePreference()).toBeNull();
  expect(setTimeZonePreference("Asia/Tokyo")).toBe(true);
  initTimeZone();
  expect(timeZonePreference()).toBe("Asia/Tokyo");
});

test("a failed save or clear holds for the session and a later successful save persists normally", () => {
  setTimeZonePreference("Europe/London");
  const save = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setTimeZonePreference("Asia/Tokyo")).toBe(false);
  expect(timeZonePreference()).toBe("Asia/Tokyo");
  expect(localStorage.getItem("hush-time-zone")).toBe("Europe/London");
  initTimeZone();
  expect(timeZonePreference()).toBe("Asia/Tokyo");

  const clear = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setTimeZonePreference(null)).toBe(false);
  expect(timeZonePreference()).toBeNull();
  initTimeZone();
  expect(timeZonePreference()).toBeNull();

  save.mockRestore();
  clear.mockRestore();
  expect(setTimeZonePreference("Asia/Kolkata")).toBe(true);
  expect(localStorage.getItem("hush-time-zone")).toBe("Asia/Kolkata");
});

test("the picker lists every known zone, sorted, with this device's and the chosen zone among them", () => {
  const options = timeZoneOptions();
  expect(options.length).toBeGreaterThan(100);
  expect(options).toContain(deviceTimeZone());
  expect(options).toContain("Europe/London");
  expect([...options]).toEqual([...options].sort());
  expect(new Set(options).size).toBe(options.length);

  // "UTC" is a valid zone the runtime's own list leaves out; a choice always shows.
  setTimeZonePreference("UTC");
  const chosen = timeZoneOptions();
  expect(chosen).toContain("UTC");
  expect([...chosen]).toEqual([...chosen].sort());
  expect(new Set(chosen).size).toBe(chosen.length);
});

test("a runtime that cannot enumerate zones still offers a short list plus this device's zone", () => {
  const original = Intl.supportedValuesOf;
  Object.defineProperty(Intl, "supportedValuesOf", {
    value: undefined,
    configurable: true,
    writable: true,
  });
  try {
    const options = timeZoneOptions();
    expect(options.length).toBeGreaterThan(5);
    expect(options.length).toBeLessThan(40);
    expect(options).toContain("UTC");
    expect(options).toContain(deviceTimeZone());
    setTimeZonePreference("Pacific/Chatham");
    expect(timeZoneOptions()).toContain("Pacific/Chatham");
  } finally {
    Object.defineProperty(Intl, "supportedValuesOf", {
      value: original,
      configurable: true,
      writable: true,
    });
  }
  vi.spyOn(Intl, "supportedValuesOf").mockImplementation(() => {
    throw new RangeError("unsupported");
  });
  expect(timeZoneOptions()).toContain("Pacific/Chatham");
  expect(timeZoneOptions()).toContain("Europe/London");
});
