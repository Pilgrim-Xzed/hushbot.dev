import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  initTypography,
  setTypographyPreference,
  subscribeTypography,
  TYPOGRAPHIES,
  typographyPreference,
} from "./typography";

beforeEach(() => {
  localStorage.clear();
  setTypographyPreference("hush");
  localStorage.clear();
  initTypography();
});

afterEach(() => {
  vi.restoreAllMocks();
  setTypographyPreference("hush");
  localStorage.clear();
  initTypography();
});

test.each(TYPOGRAPHIES)("restores the saved %s typography before rendering", (typography) => {
  localStorage.setItem("hush-typography", typography);
  document.documentElement.removeAttribute("data-typography");
  initTypography();
  expect(typographyPreference()).toBe(typography);
  expect(document.documentElement.dataset.typography).toBe(typography);
});

test("Claude Code is an opt-in preset that retains the owner's theme and accent", () => {
  expect(TYPOGRAPHIES).toContain("claude-code");
  localStorage.setItem("hush-theme", "light");
  localStorage.setItem("hush-accent", "rose");
  const listener = vi.fn();
  const unsubscribe = subscribeTypography(listener);
  expect(setTypographyPreference("claude-code")).toBe(true);
  expect(typographyPreference()).toBe("claude-code");
  expect(document.documentElement.dataset.typography).toBe("claude-code");
  expect(localStorage.getItem("hush-typography")).toBe("claude-code");
  expect(localStorage.getItem("hush-theme")).toBe("light");
  expect(localStorage.getItem("hush-accent")).toBe("rose");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
});

test("missing or unsupported preferences keep Hush's existing typography", () => {
  expect(typographyPreference()).toBe("hush");
  localStorage.setItem("hush-theme", "dark");
  localStorage.setItem("hush-accent", "rose");
  localStorage.setItem("hush-typography", "unknown");
  initTypography();
  expect(document.documentElement.dataset.typography).toBe("hush");
  expect(localStorage.getItem("hush-theme")).toBe("dark");
  expect(localStorage.getItem("hush-accent")).toBe("rose");
});

test("choosing a preset applies immediately, persists, and notifies mounted controls", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeTypography(listener);
  expect(setTypographyPreference("opencode")).toBe(true);
  expect(typographyPreference()).toBe("opencode");
  expect(document.documentElement.dataset.typography).toBe("opencode");
  expect(localStorage.getItem("hush-typography")).toBe("opencode");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  setTypographyPreference("macos");
  expect(listener).toHaveBeenCalledOnce();
  initTypography();
  expect(document.documentElement.dataset.typography).toBe("macos");
});

test("other windows synchronize once, even after repeated initialization", () => {
  initTypography();
  initTypography();
  const listener = vi.fn();
  const unsubscribe = subscribeTypography(listener);
  localStorage.setItem("hush-typography", "opencode");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-typography",
      newValue: "opencode",
      storageArea: localStorage,
    }),
  );
  expect(typographyPreference()).toBe("opencode");
  expect(document.documentElement.dataset.typography).toBe("opencode");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
});

test("removing a preference or clearing storage in another window restores Hush", () => {
  setTypographyPreference("macos");
  localStorage.removeItem("hush-typography");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-typography", newValue: null }));
  expect(typographyPreference()).toBe("hush");
  setTypographyPreference("opencode");
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  expect(typographyPreference()).toBe("hush");
});

test("delayed storage events cannot overwrite a newer local choice", () => {
  setTypographyPreference("opencode");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-typography",
      newValue: "macos",
      storageArea: localStorage,
    }),
  );
  expect(typographyPreference()).toBe("opencode");
  expect(localStorage.getItem("hush-typography")).toBe("opencode");
});

test("unrelated keys and session storage leave the font choice alone", () => {
  setTypographyPreference("opencode");
  const listener = vi.fn();
  const unsubscribe = subscribeTypography(listener);
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-theme", newValue: "dark" }));
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-typography",
      newValue: "macos",
      storageArea: sessionStorage,
    }),
  );
  expect(typographyPreference()).toBe("opencode");
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});

test("unavailable reads do not block startup or reset a new session choice", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(() => initTypography()).not.toThrow();
  expect(typographyPreference()).toBe("hush");
  setTypographyPreference("macos");
  initTypography();
  expect(typographyPreference()).toBe("macos");
});

test("failed writes retain a usable session choice until a later save succeeds", () => {
  setTypographyPreference("macos");
  const save = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setTypographyPreference("opencode")).toBe(false);
  expect(typographyPreference()).toBe("opencode");
  expect(localStorage.getItem("hush-typography")).toBe("macos");
  initTypography();
  expect(document.documentElement.dataset.typography).toBe("opencode");
  save.mockRestore();
  expect(setTypographyPreference("hush")).toBe(true);
  expect(localStorage.getItem("hush-typography")).toBe("hush");
});
