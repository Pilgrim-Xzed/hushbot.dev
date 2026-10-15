import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  currentTheme,
  initTheme,
  setThemePreference,
  subscribeTheme,
  themePreference,
  toggleTheme,
} from "./theme";

let systemDark = false;
const systemListeners = new Set<(event: MediaQueryListEvent) => void>();

function changeSystem(dark: boolean) {
  systemDark = dark;
  for (const listener of systemListeners) listener({ matches: dark } as MediaQueryListEvent);
}

beforeEach(() => {
  localStorage.clear();
  systemDark = false;
  systemListeners.clear();
  vi.stubGlobal("matchMedia", () => ({
    matches: systemDark,
    addEventListener: (_event: string, listener: (event: MediaQueryListEvent) => void) =>
      systemListeners.add(listener),
    removeEventListener: (_event: string, listener: (event: MediaQueryListEvent) => void) =>
      systemListeners.delete(listener),
  }));
  setThemePreference("light");
  localStorage.removeItem("hush-theme");
  initTheme();
});

afterEach(() => {
  vi.restoreAllMocks();
  setThemePreference("system");
  initTheme("light");
  localStorage.clear();
  vi.unstubAllGlobals();
});

test("initialization defaults to light on a dark device without saving a preference", () => {
  changeSystem(true);
  const save = vi.spyOn(Storage.prototype, "setItem");
  initTheme();
  expect(themePreference()).toBe("light");
  expect(currentTheme()).toBe("light");
  expect(localStorage.getItem("hush-theme")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

test("initialization keeps a saved dark choice and uses light for invalid values", () => {
  expect(themePreference()).toBe("light");
  expect(currentTheme()).toBe("light");
  localStorage.setItem("hush-theme", "dark");
  initTheme();
  expect(themePreference()).toBe("dark");
  expect(currentTheme()).toBe("dark");
  localStorage.setItem("hush-theme", "invalid");
  changeSystem(true);
  initTheme();
  expect(themePreference()).toBe("light");
  expect(currentTheme()).toBe("light");
  expect(systemListeners.size).toBe(1);
});

test("choosing System persists the opt-in and follows device changes after initialization", () => {
  localStorage.setItem("unrelated-preference", "kept");
  expect(setThemePreference("dark")).toBe(true);
  expect(localStorage.getItem("hush-theme")).toBe("dark");
  changeSystem(false);
  expect(currentTheme()).toBe("dark");
  expect(setThemePreference("system")).toBe(true);
  expect(currentTheme()).toBe("light");
  expect(localStorage.getItem("hush-theme")).toBe("system");
  expect(localStorage.getItem("unrelated-preference")).toBe("kept");
  changeSystem(true);
  expect(currentTheme()).toBe("dark");
  initTheme();
  expect(currentTheme()).toBe("dark");
  expect(themePreference()).toBe("system");
});

test("subscribers hear preference changes even when the resolved color stays the same", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeTheme(listener);
  setThemePreference("light");
  expect(currentTheme()).toBe("light");
  expect(themePreference()).toBe("light");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  setThemePreference("dark");
  expect(listener).toHaveBeenCalledOnce();
});

test("the existing toggle still chooses and persists the opposite resolved theme", () => {
  expect(toggleTheme()).toBe("dark");
  expect(currentTheme()).toBe("dark");
  expect(themePreference()).toBe("dark");
  expect(localStorage.getItem("hush-theme")).toBe("dark");
  expect(toggleTheme()).toBe("light");
  expect(localStorage.getItem("hush-theme")).toBe("light");
});

test("a failed save still applies for the session without letting system changes override it", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setThemePreference("dark")).toBe(false);
  expect(currentTheme()).toBe("dark");
  expect(themePreference()).toBe("dark");
  changeSystem(false);
  expect(currentTheme()).toBe("dark");
});

test("a failed System save can still follow the device for this session", () => {
  setThemePreference("dark");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setThemePreference("system")).toBe(false);
  expect(themePreference()).toBe("system");
  expect(currentTheme()).toBe("light");
  changeSystem(true);
  expect(currentTheme()).toBe("dark");
});

test("unavailable storage defaults to light even on a dark device", () => {
  changeSystem(true);
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  initTheme();
  expect(themePreference()).toBe("light");
  expect(currentTheme()).toBe("light");
});

test("changes in another window update the theme, while unrelated storage changes do not", () => {
  localStorage.setItem("hush-theme", "dark");
  window.dispatchEvent(new StorageEvent("storage", { key: "another-key" }));
  expect(currentTheme()).toBe("light");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-theme" }));
  expect(currentTheme()).toBe("dark");
  changeSystem(true);
  localStorage.removeItem("hush-theme");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-theme" }));
  expect(themePreference()).toBe("light");
  expect(currentTheme()).toBe("light");
});

test("a fixed surface ignores saved preferences and does not follow the device", () => {
  setThemePreference("light");
  initTheme("dark");
  expect(currentTheme()).toBe("dark");
  expect(systemListeners.size).toBe(0);
  changeSystem(false);
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-theme" }));
  expect(currentTheme()).toBe("dark");
});
