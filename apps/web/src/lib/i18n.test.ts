import { renderHook } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  createTranslator,
  detectLanguage,
  initLanguage,
  LANGUAGE_NAMES,
  LANGUAGES,
  languagePreference,
  locale,
  setLanguagePreference,
  storedLanguage,
  subscribeLanguage,
  t,
  translate,
} from "./i18n";
import { en } from "./i18n/en";
import { zh } from "./i18n/zh";

/** What this device reads in, as the browser reports it. */
function deviceSpeaks(language: string): void {
  vi.spyOn(navigator, "language", "get").mockReturnValue(language);
}

beforeEach(() => {
  localStorage.clear();
  setLanguagePreference("en");
  localStorage.clear();
  initLanguage();
});

afterEach(() => {
  vi.restoreAllMocks();
  setLanguagePreference("en");
  localStorage.clear();
  initLanguage();
});

test("detects Chinese from any zh tag and reads everything else as English", () => {
  expect(detectLanguage("zh")).toBe("zh");
  expect(detectLanguage("zh-CN")).toBe("zh");
  expect(detectLanguage("zh-Hans-CN")).toBe("zh");
  expect(detectLanguage("ZH-TW")).toBe("zh");
  expect(detectLanguage("en-US")).toBe("en");
  expect(detectLanguage("fr")).toBe("en");
  expect(detectLanguage("zha")).toBe("en");
  expect(detectLanguage("")).toBe("en");
  expect(detectLanguage(undefined)).toBe("en");
});

test.each(LANGUAGES)(
  "restores the saved %s language and declares it on the document",
  (language) => {
    localStorage.setItem("hush-language", language);
    document.documentElement.lang = "";
    initLanguage();
    expect(languagePreference()).toBe(language);
    expect(storedLanguage()).toBe(language);
    expect(document.documentElement.lang).toBe(language === "zh" ? "zh-CN" : "en");
  },
);

test("without a saved choice the language follows the device", () => {
  expect(languagePreference()).toBe("en");
  expect(storedLanguage()).toBeUndefined();
  expect(locale()).toBe("en-US");
  deviceSpeaks("zh-CN");
  initLanguage();
  expect(languagePreference()).toBe("zh");
  expect(storedLanguage()).toBeUndefined();
  expect(locale()).toBe("zh-CN");
  expect(document.documentElement.lang).toBe("zh-CN");
});

test("an unknown saved value follows the device without touching other preferences", () => {
  localStorage.setItem("hush-theme", "dark");
  localStorage.setItem("hush-language", "fr");
  initLanguage();
  expect(languagePreference()).toBe("en");
  expect(storedLanguage()).toBeUndefined();
  expect(localStorage.getItem("hush-theme")).toBe("dark");
});

test("choosing a language persists it, applies immediately, and notifies subscribed controls", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeLanguage(listener);
  expect(setLanguagePreference("zh")).toBe(true);
  expect(languagePreference()).toBe("zh");
  expect(storedLanguage()).toBe("zh");
  expect(localStorage.getItem("hush-language")).toBe("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  setLanguagePreference("en");
  expect(listener).toHaveBeenCalledOnce();
  expect(document.documentElement.lang).toBe("en");
});

test("other windows change the language once even after repeated initialization", () => {
  initLanguage();
  initLanguage();
  const listener = vi.fn();
  const unsubscribe = subscribeLanguage(listener);
  localStorage.setItem("hush-language", "zh");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-language",
      newValue: "zh",
      storageArea: localStorage,
    }),
  );
  expect(languagePreference()).toBe("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
});

test("removing the saved language or clearing storage in another window follows the device again", () => {
  deviceSpeaks("zh-CN");
  setLanguagePreference("en");
  localStorage.removeItem("hush-language");
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-language", newValue: null }));
  expect(languagePreference()).toBe("zh");

  setLanguagePreference("en");
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  expect(languagePreference()).toBe("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
});

test("a delayed storage event cannot replace a newer saved choice", () => {
  setLanguagePreference("en");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-language",
      newValue: "zh",
      storageArea: localStorage,
    }),
  );
  expect(languagePreference()).toBe("en");
  expect(localStorage.getItem("hush-language")).toBe("en");
});

test("unrelated keys and session storage do not notify language controls", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeLanguage(listener);
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-theme", newValue: "dark" }));
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "hush-language",
      newValue: "zh",
      storageArea: sessionStorage,
    }),
  );
  expect(languagePreference()).toBe("en");
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});

test("unavailable storage reads follow the device without blocking initialization", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(() => initLanguage()).not.toThrow();
  expect(languagePreference()).toBe("en");
  expect(storedLanguage()).toBeUndefined();
  expect(setLanguagePreference("zh")).toBe(true);
  initLanguage();
  expect(languagePreference()).toBe("zh");
});

test("a failed save holds for the session and a later successful save persists normally", () => {
  const save = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  expect(setLanguagePreference("zh")).toBe(false);
  expect(languagePreference()).toBe("zh");
  expect(storedLanguage()).toBe("zh");
  expect(localStorage.getItem("hush-language")).toBeNull();
  initLanguage();
  expect(languagePreference()).toBe("zh");
  expect(document.documentElement.lang).toBe("zh-CN");

  save.mockRestore();
  expect(setLanguagePreference("en")).toBe(true);
  expect(localStorage.getItem("hush-language")).toBe("en");
});

test("every language names itself and covers every English key", () => {
  expect(LANGUAGE_NAMES).toEqual({ en: "English", zh: "中文" });
  for (const key of Object.keys(en) as (keyof typeof en)[]) {
    expect(zh[key], key).not.toBe("");
    expect(zh[key], key).not.toBe(en[key]);
  }
});

test("translate fills placeholders, leaves unknown ones, and falls back to English when empty", () => {
  expect(translate("en", "rail.home")).toBe("Home");
  expect(translate("zh", "rail.home")).toBe("主页");
  expect(translate("en", "rail.home", { name: "Archive" })).toBe("Home");
  // The seeded strings carry no placeholders yet; a patched one shows the substitution.
  const original = zh["bar.workspace"];
  try {
    zh["bar.workspace"] = "{name} 的工作区 ({count} {other})";
    expect(translate("zh", "bar.workspace", { name: "Archive", count: 2 })).toBe(
      "Archive 的工作区 (2 {other})",
    );
    zh["bar.workspace"] = "";
    expect(translate("zh", "bar.workspace")).toBe("Workspace");
  } finally {
    zh["bar.workspace"] = original;
  }
});

test("t reads the language in effect at the time it is called", () => {
  expect(t("rail.settings")).toBe("Settings");
  setLanguagePreference("zh");
  expect(t("rail.settings")).toBe("设置");
});

test("a component's translator follows a language change until its owner is disposed", () => {
  const { result, cleanup } = renderHook(() => createTranslator());
  expect(result("rail.home")).toBe("Home");
  setLanguagePreference("zh");
  expect(result("rail.home")).toBe("主页");
  cleanup();
  setLanguagePreference("en");
  expect(result("rail.home")).toBe("主页");
});
