import type { MessageKey } from "./i18n/en";
import { en } from "./i18n/en";
import { zh } from "./i18n/zh";
import { createExternalStore } from "./solid";

const STORAGE_KEY = "hush-language";

export const LANGUAGES = ["en", "zh"] as const;
export type Language = (typeof LANGUAGES)[number];
export type { MessageKey } from "./i18n/en";

/** Each language named in itself, so the picker reads to anyone. */
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", zh: "中文" };

type Locale = "en-US" | "zh-CN";
const LOCALES: Record<Language, Locale> = { en: "en-US", zh: "zh-CN" };
/** What the document declares; the Chinese is Simplified. */
const LANG_TAGS: Record<Language, string> = { en: "en", zh: "zh-CN" };
const MESSAGES: Record<Language, Record<MessageKey, string>> = { en, zh };

type Params = Record<string, string | number>;

const listeners = new Set<() => void>();
let preference: Language = "en";
let sessionPreference: Language | undefined;
let removeListener: (() => void) | undefined;

function parseLanguage(value: string | null): Language | undefined {
  return LANGUAGES.find((language) => language === value);
}

/** The language a device reads in: Chinese for any zh-* tag, else English. Pure. */
export function detectLanguage(navigatorLanguage: string | undefined): Language {
  return /^zh\b/i.test(navigatorLanguage ?? "") ? "zh" : "en";
}

/** Storage's choice: null when there is none, undefined when storage can't be read. */
function readLanguage(): Language | null | undefined {
  try {
    return parseLanguage(localStorage.getItem(STORAGE_KEY)) ?? null;
  } catch {
    return undefined;
  }
}

/** The explicit choice, if any; absent means the language follows the device. */
export function storedLanguage(): Language | undefined {
  return sessionPreference ?? readLanguage() ?? undefined;
}

/** The session's choice, else storage's, else the device's; `fallback` when storage can't be read. */
function resolveLanguage(fallback: Language): Language {
  if (sessionPreference) return sessionPreference;
  const stored = readLanguage();
  if (stored === undefined) return fallback;
  return stored ?? detectLanguage(navigator.language);
}

/** The language in effect: the explicit choice, else the device's. */
export function languagePreference(): Language {
  return preference;
}

/** The BCP 47 tag for Intl formatting in the language in effect. */
export function locale(): Locale {
  return LOCALES[preference];
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyLanguage(language: Language): void {
  preference = language;
  document.documentElement.lang = LANG_TAGS[language];
  for (const listener of listeners) listener();
}

/** Apply before rendering; reinitialization never accumulates window listeners. */
export function initLanguage(): void {
  removeListener?.();
  applyLanguage(resolveLanguage(preference));
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    sessionPreference = undefined;
    // Read current storage so a queued event cannot replace a newer choice.
    applyLanguage(
      resolveLanguage(
        parseLanguage(event.key === null ? null : event.newValue) ??
          detectLanguage(navigator.language),
      ),
    );
  };
  window.addEventListener("storage", onStorage);
  removeListener = () => window.removeEventListener("storage", onStorage);
}

/** False means saving failed; the language still applies for this session. */
export function setLanguagePreference(language: Language): boolean {
  let saved = true;
  try {
    localStorage.setItem(STORAGE_KEY, language);
    sessionPreference = undefined;
  } catch {
    sessionPreference = language;
    saved = false;
  }
  applyLanguage(language);
  return saved;
}

/** A message in the given language with its {param} placeholders filled; English when empty. */
export function translate(language: Language, key: MessageKey, params?: Params): string {
  const message = MESSAGES[language][key] || en[key];
  if (!params) return message;
  return message.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in params ? String(params[name]) : placeholder,
  );
}

/** The message in the language in effect; not reactive, for code outside components. */
export function t(key: MessageKey, params?: Params): string {
  return translate(preference, key, params);
}

/**
 * A translator for JSX: call it inside a component, where it subscribes to the
 * language, so what it renders follows a change for as long as the component lives.
 */
export function createTranslator(): (key: MessageKey, params?: Params) => string {
  const language = createExternalStore(subscribeLanguage, languagePreference);
  return (key, params) => translate(language(), key, params);
}
