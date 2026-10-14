import { ensureClaudeFonts } from "./claude-fonts";

const STORAGE_KEY = "hush-typography";

// The Default option keeps its original key so saved choices remain valid.
export const TYPOGRAPHIES = ["macos", "hush", "opencode", "claude-code"] as const;
export type Typography = (typeof TYPOGRAPHIES)[number];

const DEFAULT_TYPOGRAPHY: Typography = "hush";
const listeners = new Set<() => void>();
let preference: Typography = DEFAULT_TYPOGRAPHY;
let sessionPreference: Typography | undefined;
let removeListener: (() => void) | undefined;

function parseTypography(value: string | null): Typography {
  return TYPOGRAPHIES.find((item) => item === value) ?? DEFAULT_TYPOGRAPHY;
}

function storedTypography(): Typography | undefined {
  try {
    return parseTypography(localStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export function typographyPreference(): Typography {
  return preference;
}

export function subscribeTypography(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyTypography(next: Typography): void {
  preference = next;
  document.documentElement.dataset.typography = next;
  if (next === "claude-code") void ensureClaudeFonts();
  for (const listener of listeners) listener();
}

/** Apply before rendering; reinitialization never accumulates window listeners. */
export function initTypography(): void {
  removeListener?.();
  applyTypography(sessionPreference ?? storedTypography() ?? preference);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    sessionPreference = undefined;
    // Read current storage so a queued event cannot replace a newer choice.
    applyTypography(
      storedTypography() ?? parseTypography(event.key === null ? null : event.newValue),
    );
  };
  window.addEventListener("storage", onStorage);
  removeListener = () => window.removeEventListener("storage", onStorage);
}

/** False means saving failed; the selected fonts still apply for this session. */
export function setTypographyPreference(next: Typography): boolean {
  let saved = true;
  try {
    localStorage.setItem(STORAGE_KEY, next);
    sessionPreference = undefined;
  } catch {
    sessionPreference = next;
    saved = false;
  }
  applyTypography(next);
  return saved;
}
