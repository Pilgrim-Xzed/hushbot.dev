/*
 * Whether bots may use this computer at all. Absent means allowed, as today:
 * each bot still asks the owner once before it touches the machine. Off is the
 * only value stored, so clearing the key returns to that behaviour.
 */
const STORAGE_KEY = "hush-local-computer";

const listeners = new Set<() => void>();
let allowed = true;
let sessionPreference: boolean | undefined;
let removeListener: (() => void) | undefined;

function parseAllowed(value: string | null): boolean {
  return value !== "off";
}

function storedAllowed(): boolean | undefined {
  try {
    return parseAllowed(localStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export function localComputerAllowed(): boolean {
  return allowed;
}

export function subscribeLocalComputer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyLocalComputer(next: boolean): void {
  allowed = next;
  for (const listener of listeners) listener();
}

/** Apply before rendering; reinitialization never accumulates window listeners. */
export function initLocalComputer(): void {
  removeListener?.();
  applyLocalComputer(sessionPreference ?? storedAllowed() ?? allowed);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    sessionPreference = undefined;
    // Read current storage so a queued event cannot replace a newer choice.
    applyLocalComputer(storedAllowed() ?? parseAllowed(event.key === null ? null : event.newValue));
  };
  window.addEventListener("storage", onStorage);
  removeListener = () => window.removeEventListener("storage", onStorage);
}

/** False means saving failed; the switch still holds for this session. */
export function setLocalComputerAllowed(next: boolean): boolean {
  let saved = true;
  try {
    if (next) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, "off");
    sessionPreference = undefined;
  } catch {
    sessionPreference = next;
    saved = false;
  }
  applyLocalComputer(next);
  return saved;
}
