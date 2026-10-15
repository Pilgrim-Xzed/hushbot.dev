import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  ACCENTS,
  accentPreference,
  initAccent,
  setAccentPreference,
  subscribeAccent,
} from "./accent";

beforeEach(() => {
  localStorage.clear();
  setAccentPreference("violet");
  localStorage.clear();
  initAccent();
});

afterEach(() => {
  vi.restoreAllMocks();
  setAccentPreference("violet");
  localStorage.clear();
  initAccent();
});

test.each(ACCENTS)("initialization restores the saved %s accent before rendering", (accent) => {
  localStorage.setItem("hush-accent", accent);
  const save = vi.spyOn(Storage.prototype, "setItem");
  document.documentElement.removeAttribute("data-accent");
  initAccent();
  expect(accentPreference()).toBe(accent);
  expect(document.documentElement.dataset.accent).toBe(accent);
  expect(localStorage.getItem("hush-accent")).toBe(accent);
  expect(save).not.toHaveBeenCalled();
});

test("initializing the default applies bronze without saving a preference", () => {
  const save = vi.spyOn(Storage.prototype, "setItem");
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  initAccent();
  expect(accentPreference()).toBe("bronze");
  expect(document.documentElement.dataset.accent).toBe("bronze");
  expect(localStorage.getItem("hush-accent")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

test("missing or unknown preferences use bronze without changing other preferences", () => {
  expect(accentPreference()).toBe("bronze");
  expect(document.documentElement.dataset.accent).toBe("bronze");
  localStorage.setItem("hush-theme", "dark");
  localStorage.setItem("hush-accent", "unsupported");
  initAccent();
  expect(accentPreference()).toBe("bronze");
  expect(document.documentElement.dataset.accent).toBe("bronze");
  expect(localStorage.getItem("hush-accent")).toBe("unsupported");
  expect(localStorage.getItem("hush-theme")).toBe("dark");
});

test("choosing an accent persists it, applies immediately, and updates subscribed controls", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeAccent(listener);
  expect(setAccentPreference("bronze")).toBe(true);
  expect(accentPreference()).toBe("bronze");
  expect(localStorage.getItem("hush-accent")).toBe("bronze");
  expect(document.documentElement.dataset.accent).toBe("bronze");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  setAccentPreference("rose");
  expect(listener).toHaveBeenCalledOnce();

  document.documentElement.removeAttribute("data-accent");
  initAccent();
  expect(document.documentElement.dataset.accent).toBe("rose");
});

test("other windows update the accent once even after repeated initialization", () => {
  initAccent();
  initAccent();
  const listener = vi.fn();
  const unsubscribe = subscribeAccent(listener);
  localStorage.setItem("hush-accent", "blue");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-accent",
      newValue: "blue",
      storageArea: localStorage,
    }),
  );
  expect(document.documentElement.dataset.accent).toBe("blue");
  expect(accentPreference()).toBe("blue");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
});

test("removing the saved accent or clearing storage in another window restores bronze", () => {
  setAccentPreference("rose");
  localStorage.removeItem("hush-accent");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-accent", newValue: null }));
  expect(accentPreference()).toBe("bronze");
  expect(document.documentElement.dataset.accent).toBe("bronze");

  setAccentPreference("neutral");
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  expect(accentPreference()).toBe("bronze");
  expect(document.documentElement.dataset.accent).toBe("bronze");
});

test("a delayed storage event cannot replace a newer saved choice", () => {
  setAccentPreference("rose");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-accent",
      newValue: "blue",
      storageArea: localStorage,
    }),
  );
  expect(accentPreference()).toBe("rose");
  expect(document.documentElement.dataset.accent).toBe("rose");
  expect(localStorage.getItem("hush-accent")).toBe("rose");
});

test("unrelated keys and session storage do not notify accent controls", () => {
  setAccentPreference("blue");
  const listener = vi.fn();
  const unsubscribe = subscribeAccent(listener);
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-theme", newValue: "dark" }));
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-accent",
      newValue: "rose",
      storageArea: sessionStorage,
    }),
  );
  expect(document.documentElement.dataset.accent).toBe("blue");
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});

test("unavailable storage reads fall back to bronze without blocking initialization", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(() => initAccent()).not.toThrow();
  expect(accentPreference()).toBe("bronze");
  expect(document.documentElement.dataset.accent).toBe("bronze");
});

test("a choice stays usable when storage reads fail, including during reinitialization", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setAccentPreference("rose")).toBe(true);
  expect(accentPreference()).toBe("rose");
  expect(document.documentElement.dataset.accent).toBe("rose");
  initAccent();
  expect(accentPreference()).toBe("rose");
  expect(document.documentElement.dataset.accent).toBe("rose");
});

test("a failed save stays usable for the session and a later successful save persists normally", () => {
  setAccentPreference("blue");
  const save = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setAccentPreference("rose")).toBe(false);
  expect(accentPreference()).toBe("rose");
  expect(document.documentElement.dataset.accent).toBe("rose");
  expect(localStorage.getItem("hush-accent")).toBe("blue");
  initAccent();
  expect(document.documentElement.dataset.accent).toBe("rose");

  save.mockRestore();
  expect(setAccentPreference("neutral")).toBe(true);
  expect(accentPreference()).toBe("neutral");
  expect(localStorage.getItem("hush-accent")).toBe("neutral");
});
