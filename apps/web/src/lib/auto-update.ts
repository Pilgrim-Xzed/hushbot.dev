import { setDesktopAutoUpdate } from "./desktop";

const STORAGE_KEY = "hush-auto-update";
/** The stored value when the checks are off; on is the absence of one. */
const OFF = "off";

/**
 * Whether the desktop shell checks for updates on its own on this device
 * (at start, every few hours and on wake). On unless switched off; a check
 * the owner asks for is never affected. The shell follows this device's
 * choice; apps/desktop/src/main.ts keeps its own copy for the next launch.
 */
const listeners = new Set<() => void>();
let preference = true;
let sessionPreference: boolean | undefined;
let removeListener: (() => void) | undefined;

function parseAutoUpdate(value: string | null): boolean {
  return value !== OFF;
}

function storedAutoUpdate(): boolean | undefined {
  try {
    return parseAutoUpdate(localStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export function autoUpdatePreference(): boolean {
  return preference;
}

export function subscribeAutoUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyAutoUpdate(next: boolean): void {
  preference = next;
  setDesktopAutoUpdate(next);
  for (const listener of listeners) listener();
}

/**
 * Apply on every load, so the shell follows this device's choice even if its
 * own copy is missing; reinitialization never accumulates window listeners.
 */
export function initAutoUpdate(): void {
  removeListener?.();
  applyAutoUpdate(sessionPreference ?? storedAutoUpdate() ?? preference);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    sessionPreference = undefined;
    // Read current storage so a queued event cannot replace a newer choice.
    applyAutoUpdate(
      storedAutoUpdate() ?? parseAutoUpdate(event.key === null ? null : event.newValue),
    );
  };
  window.addEventListener("storage", onStorage);
  removeListener = () => window.removeEventListener("storage", onStorage);
}

/** False means saving failed; the choice still applies for this session. */
export function setAutoUpdatePreference(enabled: boolean): boolean {
  let saved = true;
  try {
    if (enabled) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, OFF);
    sessionPreference = undefined;
  } catch {
    sessionPreference = enabled;
    saved = false;
  }
  applyAutoUpdate(enabled);
  return saved;
}
