import { describe, expect, it } from "vitest";
import { localDateKey, localMinuteOfDay } from "./index.js";

describe("localDateKey", () => {
  it("turns over at the owner's local midnight, not UTC's", () => {
    expect(localDateKey(new Date("2026-10-11T23:59:59.999Z"), "UTC")).toBe("2026-10-11");
    expect(localDateKey(new Date("2026-10-12T00:00:00.000Z"), "UTC")).toBe("2026-10-12");
    expect(localDateKey("2026-10-11T14:59:59.999Z", "Asia/Tokyo")).toBe("2026-10-11");
    expect(localDateKey("2026-10-11T15:00:00.000Z", "Asia/Tokyo")).toBe("2026-10-12");
    expect(localDateKey("2026-10-12T06:59:59.999Z", "America/Los_Angeles")).toBe("2026-10-11");
    expect(localDateKey("2026-10-12T07:00:00.000Z", "America/Los_Angeles")).toBe("2026-10-12");
    expect(localDateKey("2026-12-31T23:30:00.000Z", "Africa/Lagos")).toBe("2027-01-01");
  });

  it("follows New York across the 2026-11-01 change from daylight time", () => {
    const zone = "America/New_York";
    // 23:59:59 EDT (UTC-4) on Oct 31, then midnight starting Nov 1.
    expect(localDateKey("2026-11-01T03:59:59.000Z", zone)).toBe("2026-10-31");
    expect(localDateKey("2026-11-01T04:00:00.000Z", zone)).toBe("2026-11-01");
    // 01:30 happens twice that night; both are Nov 1.
    expect(localDateKey("2026-11-01T05:30:00.000Z", zone)).toBe("2026-11-01");
    expect(localDateKey("2026-11-01T06:30:00.000Z", zone)).toBe("2026-11-01");
    // The day is 25 hours long: it ends at midnight EST (UTC-5).
    expect(localDateKey("2026-11-02T04:59:59.000Z", zone)).toBe("2026-11-01");
    expect(localDateKey("2026-11-02T05:00:00.000Z", zone)).toBe("2026-11-02");
  });

  it("counts an unknown zone in UTC and refuses an invalid instant", () => {
    expect(localDateKey("2026-10-11T23:30:00.000Z", "Mars/Olympus_Mons")).toBe("2026-10-11");
    expect(localDateKey("2026-10-11T23:30:00.000Z", "")).toBe("2026-10-11");
    expect(() => localDateKey("not a date", "UTC")).toThrow(RangeError);
  });
});

describe("localMinuteOfDay", () => {
  it("counts minutes from the owner's local midnight", () => {
    expect(localMinuteOfDay("2026-10-12T00:00:00.000Z", "UTC")).toBe(0);
    expect(localMinuteOfDay("2026-10-11T23:59:59.999Z", "UTC")).toBe(1439);
    expect(localMinuteOfDay(new Date("2026-10-12T21:00:00.000Z"), "UTC")).toBe(1260);
    // 23:59 and 00:00 in Tokyo (UTC+9).
    expect(localMinuteOfDay("2026-10-11T14:59:00.000Z", "Asia/Tokyo")).toBe(1439);
    expect(localMinuteOfDay("2026-10-11T15:00:00.000Z", "Asia/Tokyo")).toBe(0);
    expect(localMinuteOfDay("2026-10-12T05:30:00.000Z", "Asia/Kolkata")).toBe(660);
  });

  it("follows New York across the 2026-11-01 change from daylight time", () => {
    const zone = "America/New_York";
    expect(localMinuteOfDay("2026-11-01T03:59:00.000Z", zone)).toBe(1439);
    expect(localMinuteOfDay("2026-11-01T04:00:00.000Z", zone)).toBe(0);
    // 01:30 happens twice: first in EDT (UTC-4), then in EST (UTC-5).
    expect(localMinuteOfDay("2026-11-01T05:30:00.000Z", zone)).toBe(90);
    expect(localMinuteOfDay("2026-11-01T06:30:00.000Z", zone)).toBe(90);
    expect(localMinuteOfDay("2026-11-01T07:00:00.000Z", zone)).toBe(120);
    // 9:00 PM EST that evening.
    expect(localMinuteOfDay("2026-11-02T02:00:00.000Z", zone)).toBe(1260);
  });

  it("counts an unknown zone in UTC and refuses an invalid instant", () => {
    expect(localMinuteOfDay("2026-10-11T23:30:00.000Z", "Mars/Olympus_Mons")).toBe(1410);
    expect(localMinuteOfDay("2026-10-11T23:30:00.000Z", "")).toBe(1410);
    expect(() => localMinuteOfDay("not a date", "UTC")).toThrow(RangeError);
  });
});
