import { setDesktopMascot } from "./desktop";

const STORAGE_KEY = "hush-mascot";
/** The stored value when the mascot is hidden; shown is the absence of one. */
const OFF = "off";

/**
 * Whether the mascot, the pet window the desktop shell keeps on the screen,
 * is shown on this device. Shown unless switched off. The shell follows this
 * device's choice; apps/desktop/src/main.ts keeps its own copy for the next
 * launch, so the pet never opens only to be hidden.
 */
const listeners = new Set<() => void>();
let preference = true;
let sessionPreference: boolean | undefined;
let removeListener: (() => void) | undefined;

function parseMascot(value: string | null): boolean {
  return value !== OFF;
}

function storedMascot(): boolean | undefined {
  try {
    return parseMascot(localStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export function mascotPreference(): boolean {
  return preference;
}

export function subscribeMascot(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyMascot(next: boolean): void {
  preference = next;
  setDesktopMascot(next);
  for (const listener of listeners) listener();
}

/**
 * Apply on every load, so the shell follows this device's choice even if its
 * own copy is missing; reinitialization never accumulates window listeners.
 */
export function initMascot(): void {
  removeListener?.();
  applyMascot(sessionPreference ?? storedMascot() ?? preference);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    sessionPreference = undefined;
    // Read current storage so a queued event cannot replace a newer choice.
    applyMascot(storedMascot() ?? parseMascot(event.key === null ? null : event.newValue));
  };
  window.addEventListener("storage", onStorage);
  removeListener = () => window.removeEventListener("storage", onStorage);
}

/** False means saving failed; the choice still applies for this session. */
export function setMascotPreference(enabled: boolean): boolean {
  let saved = true;
  try {
    if (enabled) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, OFF);
    sessionPreference = undefined;
  } catch {
    sessionPreference = enabled;
    saved = false;
  }
  applyMascot(enabled);
  return saved;
}
