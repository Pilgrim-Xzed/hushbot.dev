const STORAGE_KEY = "hush-theme";

export type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";

const listeners = new Set<() => void>();
let sessionPreference: ThemePreference | undefined;
let removeListeners: (() => void) | undefined;

function storedTheme(): Theme | undefined {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : undefined;
  } catch {
    return undefined;
  }
}

function systemTheme(): Theme {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function themePreference(): ThemePreference {
  return sessionPreference ?? storedTheme() ?? "system";
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  for (const listener of listeners) listener();
}

function applyPreference(): void {
  const preference = themePreference();
  applyTheme(preference === "system" ? systemTheme() : preference);
}

/**
 * Follows the system scheme until an explicit preference is saved. A surface
 * with a fixed look (the desktop pet) passes its theme and never follows.
 * Reinitializing replaces listeners rather than accumulating them.
 */
export function initTheme(fixed?: Theme): void {
  removeListeners?.();
  removeListeners = undefined;
  if (fixed) {
    applyTheme(fixed);
    return;
  }
  applyPreference();
  const media =
    typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
  const onSystemChange = (event: MediaQueryListEvent) => {
    if (themePreference() === "system") applyTheme(event.matches ? "dark" : "light");
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    sessionPreference = undefined;
    applyPreference();
  };
  media?.addEventListener("change", onSystemChange);
  window.addEventListener("storage", onStorage);
  removeListeners = () => {
    media?.removeEventListener("change", onSystemChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Applies immediately. False means storage was unavailable and this session holds the choice. */
export function setThemePreference(preference: ThemePreference): boolean {
  let saved = true;
  try {
    if (preference === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
    sessionPreference = undefined;
  } catch {
    sessionPreference = preference;
    saved = false;
  }
  applyPreference();
  return saved;
}

export function toggleTheme(): Theme {
  const next: Theme = currentTheme() === "dark" ? "light" : "dark";
  setThemePreference(next);
  return next;
}
