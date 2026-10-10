import { isValidTimeZone } from "@hush/contracts";
import { deviceTimeZone } from "./schedule-format";

/*
 * The zone tasks are scheduled in. Absent means automatic: the device's own
 * zone, as today. Coarse location data: it lives only in this device's
 * storage and travels only with a saved task, never in a log.
 */
const STORAGE_KEY = "hush-time-zone";

/** A short list for runtimes that cannot enumerate zones; the device's own always joins it. */
const FALLBACK_ZONES: readonly string[] = [
  "Africa/Johannesburg",
  "Africa/Lagos",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/New_York",
  "America/Sao_Paulo",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Shanghai",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Europe/Berlin",
  "Europe/London",
  "Europe/Paris",
  "UTC",
];

const listeners = new Set<() => void>();
let preference: string | null = null;
// Undefined means no session choice; null means the session chose automatic.
let sessionPreference: string | null | undefined;
let removeListener: (() => void) | undefined;

function parseZone(value: string | null): string | null {
  return value && isValidTimeZone(value) ? value : null;
}

function storedZone(): string | null | undefined {
  try {
    return parseZone(localStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

/** The session's choice, else storage's, else `fallback` when storage can't be read. */
function resolveZone(fallback: string | null): string | null {
  if (sessionPreference !== undefined) return sessionPreference;
  const stored = storedZone();
  return stored === undefined ? fallback : stored;
}

/** The explicit zone, or null while the zone follows the device. */
export function timeZonePreference(): string | null {
  return preference;
}

/** The zone a new task is scheduled in: the explicit choice, else this device's. */
export function effectiveTimeZone(): string {
  return preference ?? deviceTimeZone();
}

export function subscribeTimeZone(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyTimeZone(zone: string | null): void {
  preference = zone;
  for (const listener of listeners) listener();
}

/** Apply before rendering; reinitialization never accumulates window listeners. */
export function initTimeZone(): void {
  removeListener?.();
  applyTimeZone(resolveZone(preference));
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    sessionPreference = undefined;
    // Read current storage so a queued event cannot replace a newer choice.
    applyTimeZone(resolveZone(parseZone(event.key === null ? null : event.newValue)));
  };
  window.addEventListener("storage", onStorage);
  removeListener = () => window.removeEventListener("storage", onStorage);
}

/**
 * Null returns to automatic. False means saving failed and the choice holds for
 * this session, or that the zone is one this runtime doesn't know, which changes nothing.
 */
export function setTimeZonePreference(zone: string | null): boolean {
  if (zone !== null && !isValidTimeZone(zone)) return false;
  let saved = true;
  try {
    if (zone === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, zone);
    sessionPreference = undefined;
  } catch {
    sessionPreference = zone;
    saved = false;
  }
  applyTimeZone(zone);
  return saved;
}

/** Every zone the picker offers, sorted; the device's and the chosen zone are always among them. */
export function timeZoneOptions(): readonly string[] {
  let zones: readonly string[];
  try {
    zones =
      typeof Intl.supportedValuesOf === "function"
        ? Intl.supportedValuesOf("timeZone")
        : FALLBACK_ZONES;
  } catch {
    zones = FALLBACK_ZONES;
  }
  // The device's zone and the chosen one may be the same zone; it is listed once.
  const extra = [...new Set([deviceTimeZone(), preference])].filter(
    (zone): zone is string => zone !== null && !zones.includes(zone),
  );
  return extra.length === 0 ? zones : [...zones, ...extra].sort();
}
