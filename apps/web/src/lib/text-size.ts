import { setDesktopTextSize } from "./desktop";

const STORAGE_KEY = "hush-text-size";

/**
 * How large the whole interface reads, as a zoom factor; 1 is the design's
 * own size. The desktop shell zooms every window to it, sidebar and pet
 * included; apps/desktop/src/appearance.ts accepts the same steps.
 */
export const TEXT_SIZES = [0.9, 1, 1.1, 1.25, 1.4] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

const DEFAULT_TEXT_SIZE: TextSize = 1;
const listeners = new Set<() => void>();
let preference: TextSize = DEFAULT_TEXT_SIZE;
let sessionPreference: TextSize | undefined;
let removeListener: (() => void) | undefined;

function parseTextSize(value: string | null): TextSize {
  return TEXT_SIZES.find((size) => String(size) === value) ?? DEFAULT_TEXT_SIZE;
}

function storedTextSize(): TextSize | undefined {
  try {
    return parseTextSize(localStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export function textSizePreference(): TextSize {
  return preference;
}

export function subscribeTextSize(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyTextSize(next: TextSize): void {
  preference = next;
  setDesktopTextSize(next);
  for (const listener of listeners) listener();
}

/**
 * Apply on every load, so the shell zooms to this device's choice even if its
 * own copy is missing; reinitialization never accumulates window listeners.
 */
export function initTextSize(): void {
  removeListener?.();
  applyTextSize(sessionPreference ?? storedTextSize() ?? preference);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    sessionPreference = undefined;
    // Read current storage so a queued event cannot replace a newer choice.
    applyTextSize(storedTextSize() ?? parseTextSize(event.key === null ? null : event.newValue));
  };
  window.addEventListener("storage", onStorage);
  removeListener = () => window.removeEventListener("storage", onStorage);
}

/** False means saving failed; the size still applies for this session. */
export function setTextSizePreference(next: TextSize): boolean {
  let saved = true;
  try {
    localStorage.setItem(STORAGE_KEY, String(next));
    sessionPreference = undefined;
  } catch {
    sessionPreference = next;
    saved = false;
  }
  applyTextSize(next);
  return saved;
}
