import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  initLocalComputer,
  localComputerAllowed,
  setLocalComputerAllowed,
  subscribeLocalComputer,
} from "./local-computer";

beforeEach(() => {
  localStorage.clear();
  setLocalComputerAllowed(true);
  localStorage.clear();
  initLocalComputer();
});

afterEach(() => {
  vi.restoreAllMocks();
  setLocalComputerAllowed(true);
  localStorage.clear();
  initLocalComputer();
});

test("bots may use this computer unless the owner has switched it off", () => {
  expect(localComputerAllowed()).toBe(true);
  localStorage.setItem("hush-local-computer", "off");
  initLocalComputer();
  expect(localComputerAllowed()).toBe(false);
  // Only "off" means off; anything else keeps today's behaviour.
  localStorage.setItem("hush-local-computer", "no");
  initLocalComputer();
  expect(localComputerAllowed()).toBe(true);
});

test("switching off stores only that, switching on removes it, and controls hear both", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeLocalComputer(listener);
  expect(setLocalComputerAllowed(false)).toBe(true);
  expect(localComputerAllowed()).toBe(false);
  expect(localStorage.getItem("hush-local-computer")).toBe("off");
  expect(listener).toHaveBeenCalledOnce();
  expect(setLocalComputerAllowed(true)).toBe(true);
  expect(localComputerAllowed()).toBe(true);
  expect(localStorage.getItem("hush-local-computer")).toBeNull();
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
  setLocalComputerAllowed(false);
  expect(listener).toHaveBeenCalledTimes(2);
});

test("other windows change the switch once even after repeated initialization", () => {
  initLocalComputer();
  initLocalComputer();
  const listener = vi.fn();
  const unsubscribe = subscribeLocalComputer(listener);
  localStorage.setItem("hush-local-computer", "off");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-local-computer",
      newValue: "off",
      storageArea: localStorage,
    }),
  );
  expect(localComputerAllowed()).toBe(false);
  expect(listener).toHaveBeenCalledOnce();

  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  expect(localComputerAllowed()).toBe(true);
  unsubscribe();
});

test("a delayed storage event cannot replace a newer choice", () => {
  setLocalComputerAllowed(true);
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-local-computer",
      newValue: "off",
      storageArea: localStorage,
    }),
  );
  expect(localComputerAllowed()).toBe(true);
});

test("unrelated keys and session storage do not notify the switch", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeLocalComputer(listener);
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-theme", newValue: "dark" }));
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-local-computer",
      newValue: "off",
      storageArea: sessionStorage,
    }),
  );
  expect(localComputerAllowed()).toBe(true);
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});

test("unavailable storage keeps the switch on, and a choice still holds for the session", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(() => initLocalComputer()).not.toThrow();
  expect(localComputerAllowed()).toBe(true);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setLocalComputerAllowed(false)).toBe(false);
  expect(localComputerAllowed()).toBe(false);
  initLocalComputer();
  expect(localComputerAllowed()).toBe(false);
});
