import * as z from "zod";

/** Whether the runtime knows this IANA time zone. */
export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The owner's IANA time zone, stored per schedule only. Coarse location data:
 * never logged. Kept apart from schedules so chat inputs can carry one too.
 */
export const TimeZoneSchema = z.string().min(1).max(64).refine(isValidTimeZone);

/** A calendar day as `localDateKey` returns it: "YYYY-MM-DD". */
export const DayKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** One "en-CA" day formatter per zone, which formats as YYYY-MM-DD; an unknown zone gets UTC's. */
function dayFormat(timeZone: string): Intl.DateTimeFormat {
  const cached = dayFormats.get(timeZone);
  if (cached) return cached;
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const format =
    dayFormats.get(zone) ??
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  dayFormats.set(zone, format);
  return format;
}

/**
 * The owner's local calendar day of an instant, "YYYY-MM-DD", for per-day
 * limits counted in the owner's own day. An unknown zone counts in UTC.
 */
export function localDateKey(at: Date | string, timeZone: string): string {
  const parts = dayFormat(timeZone).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const minuteFormats = new Map<string, Intl.DateTimeFormat>();

/** One 24-hour "en-US" hour and minute formatter per zone; an unknown zone gets UTC's. */
function minuteFormat(timeZone: string): Intl.DateTimeFormat {
  const cached = minuteFormats.get(timeZone);
  if (cached) return cached;
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const format =
    minuteFormats.get(zone) ??
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  minuteFormats.set(zone, format);
  return format;
}

/**
 * Minutes since the owner's local midnight of an instant, 0 to 1439, for
 * quiet hours read on the owner's own clock. An unknown zone counts in UTC.
 */
export function localMinuteOfDay(at: Date | string, timeZone: string): number {
  const parts = minuteFormat(timeZone).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  return (part("hour") % 24) * 60 + part("minute");
}
