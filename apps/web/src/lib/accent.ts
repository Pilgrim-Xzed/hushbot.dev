const STORAGE_KEY = "hush-accent";

export const ACCENTS = ["violet", "blue", "bronze", "rose", "neutral", "mono"] as const;
export type Accent = (typeof ACCENTS)[number];

const DEFAULT_ACCENT: Accent = "bronze";
const listeners = new Set<() => void>();
let preference: Accent = DEFAULT_ACCENT;
let sessionPreference: Accent | undefined;
let removeListener: (() => void) | undefined;

function parseAccent(value: string | null): Accent {
  return ACCENTS.find((accent) => accent === value) ?? DEFAULT_ACCENT;
}

function storedAccent(): Accent | undefined {
  try {
    return parseAccent(localStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export function accentPreference(): Accent {
  return preference;
}

/** External-store subscription shared by every accent control. */
export function subscribeAccent(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyAccent(accent: Accent): void {
  preference = accent;
  document.documentElement.dataset.accent = accent;
  for (const listener of listeners) listener();
}

/** Apply before rendering. Reinitializing replaces the cross-window listener. */
export function initAccent(): void {
  removeListener?.();
  applyAccent(sessionPreference ?? storedAccent() ?? preference);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    sessionPreference = undefined;
    // A queued event may predate a newer choice in this window.
    applyAccent(storedAccent() ?? parseAccent(event.key === null ? null : event.newValue));
  };
  window.addEventListener("storage", onStorage);
  removeListener = () => window.removeEventListener("storage", onStorage);
}

/** Applies immediately. False means storage was unavailable and this session holds the choice. */
export function setAccentPreference(accent: Accent): boolean {
  let saved = true;
  try {
    localStorage.setItem(STORAGE_KEY, accent);
    sessionPreference = undefined;
  } catch {
    sessionPreference = accent;
    saved = false;
  }
  applyAccent(accent);
  return saved;
}
