import { describe, expect, it } from "vitest";
import {
  encodeAccountNumber,
  formatAccountNumber,
  generateAccountNumber,
  generateSessionToken,
  hashAccountNumber,
  hashSessionToken,
  InvalidAccountNumberError,
  isSessionRenewalDue,
  normalizeAccountNumber,
  SESSION_RENEW_AFTER_MS,
  SESSION_TTL_MS,
} from "./identity.js";

const FORMATTED_PATTERN = /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){5}$/;

describe("encodeAccountNumber", () => {
  it("encodes fixed byte vectors to known formatted strings", () => {
    expect(encodeAccountNumber(new Uint8Array(15))).toBe("0000-0000-0000-0000-0000-0000");
    expect(encodeAccountNumber(new Uint8Array(15).fill(0xff))).toBe(
      "ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ",
    );
    expect(
      encodeAccountNumber(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])),
    ).toBe("000G-40R4-0M30-E209-185G-R38E");
    // 24 five-bit groups holding 0..23 walk the first 24 alphabet symbols in order.
    expect(
      encodeAccountNumber(
        new Uint8Array([
          0x00, 0x44, 0x32, 0x14, 0xc7, 0x42, 0x54, 0xb6, 0x35, 0xcf, 0x84, 0x65, 0x3a, 0x56, 0xd7,
        ]),
      ),
    ).toBe("0123-4567-89AB-CDEF-GHJK-MNPQ");
    expect(
      encodeAccountNumber(
        new Uint8Array([
          0xde, 0xad, 0xbe, 0xef, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa,
        ]),
      ),
    ).toBe("VTPV-XVR0-24H3-6H2N-CSVR-H6DA");
  });

  it("rejects anything but 15 bytes", () => {
    expect(() => encodeAccountNumber(new Uint8Array(0))).toThrow(InvalidAccountNumberError);
    expect(() => encodeAccountNumber(new Uint8Array(14))).toThrow(InvalidAccountNumberError);
    expect(() => encodeAccountNumber(new Uint8Array(16))).toThrow(InvalidAccountNumberError);
  });
});

describe("normalizeAccountNumber", () => {
  it("strips separators and uppercases", () => {
    expect(normalizeAccountNumber("0123-4567-89ab-cdef-ghjk-mnpq")).toBe(
      "0123456789ABCDEFGHJKMNPQ",
    );
    expect(normalizeAccountNumber(" 0123 4567 89AB CDEF GHJK MNPQ ")).toBe(
      "0123456789ABCDEFGHJKMNPQ",
    );
    expect(normalizeAccountNumber("0123456789abcdefghjkmnpq")).toBe("0123456789ABCDEFGHJKMNPQ");
  });

  it("maps the confusable characters O→0 and I/L→1", () => {
    expect(normalizeAccountNumber("oI23-4567-89ab-cdef-ghjk-mnpq")).toBe(
      "0123456789ABCDEFGHJKMNPQ",
    );
    expect(normalizeAccountNumber("Ol23-4567-89AB-CDEF-GHJK-MNPQ")).toBe(
      "0123456789ABCDEFGHJKMNPQ",
    );
    expect(normalizeAccountNumber("OOOO-oooo-IIII-iiii-LLLL-llll")).toBe(
      "000000001111111111111111",
    );
  });

  it("round-trips with formatAccountNumber and encodeAccountNumber", () => {
    const formatted = encodeAccountNumber(
      new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]),
    );
    const normalized = normalizeAccountNumber(formatted);
    expect(formatAccountNumber(normalized)).toBe(formatted);
    expect(normalizeAccountNumber(formatAccountNumber(normalized))).toBe(normalized);
  });

  it("rejects bad charset and bad length", () => {
    expect(() => normalizeAccountNumber("")).toThrow(InvalidAccountNumberError);
    expect(() => normalizeAccountNumber("0123456789ABCDEFGHJKMNP")).toThrow(
      InvalidAccountNumberError,
    );
    expect(() => normalizeAccountNumber("0123456789ABCDEFGHJKMNPQ0")).toThrow(
      InvalidAccountNumberError,
    );
    // U is not in the Crockford alphabet and is not a mapped confusable.
    expect(() => normalizeAccountNumber("U123456789ABCDEFGHJKMNPQ")).toThrow(
      InvalidAccountNumberError,
    );
    expect(() => normalizeAccountNumber("!123-4567-89AB-CDEF-GHJK-MNPQ")).toThrow(
      InvalidAccountNumberError,
    );
  });
});

describe("formatAccountNumber", () => {
  it("formats a canonical string into groups of four", () => {
    expect(formatAccountNumber("0123456789ABCDEFGHJKMNPQ")).toBe("0123-4567-89AB-CDEF-GHJK-MNPQ");
  });

  it("rejects non-canonical input", () => {
    expect(() => formatAccountNumber("0123-4567-89AB-CDEF-GHJK-MNPQ")).toThrow(
      InvalidAccountNumberError,
    );
    expect(() => formatAccountNumber("0123456789abcdefghjkmnpq")).toThrow(
      InvalidAccountNumberError,
    );
    expect(() => formatAccountNumber("short")).toThrow(InvalidAccountNumberError);
  });
});

describe("hashAccountNumber", () => {
  it("is stable SHA-256 hex of the canonical form", () => {
    expect(hashAccountNumber("0".repeat(24))).toBe(
      "1aaa7999292f3795cc857ea24de1f4b299ba64b767338f5c8cbe6e93604cc5a5",
    );
    expect(hashAccountNumber("0123456789ABCDEFGHJKMNPQ")).toBe(
      "29ccd886d929fe050396086d70689724e32c8f9ace972d0f1419883adc9e0ee2",
    );
    expect(hashAccountNumber("0".repeat(24))).toBe(hashAccountNumber("0".repeat(24)));
  });

  it("refuses non-canonical input so one number has one hash", () => {
    expect(() => hashAccountNumber("0000-0000-0000-0000-0000-0000")).toThrow(
      InvalidAccountNumberError,
    );
    expect(() => hashAccountNumber("0123456789abcdefghjkmnpq")).toThrow(InvalidAccountNumberError);
  });
});

describe("generateAccountNumber", () => {
  it("produces formatted, normalizable, distinct numbers", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 100; index += 1) {
      const accountNumber = generateAccountNumber();
      expect(accountNumber).toMatch(FORMATTED_PATTERN);
      expect(formatAccountNumber(normalizeAccountNumber(accountNumber))).toBe(accountNumber);
      seen.add(accountNumber);
    }
    expect(seen.size).toBe(100);
  });
});

describe("session tokens", () => {
  it("generates 32-byte base64url tokens", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 100; index += 1) {
      const token = generateSessionToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      seen.add(token);
    }
    expect(seen.size).toBe(100);
  });

  it("hashes tokens with stable SHA-256 hex", () => {
    expect(hashSessionToken("test-token")).toBe(
      "4c5dc9b7708905f77f5e5d16316b5dfb425e68cb326dcd55a860e90a7707031e",
    );
    expect(hashSessionToken("test-token")).toBe(hashSessionToken("test-token"));
    expect(hashSessionToken("other")).not.toBe(hashSessionToken("test-token"));
  });

  it("keeps the session TTL at 30 days", () => {
    expect(SESSION_TTL_MS).toBe(2_592_000_000);
  });
});

describe("isSessionRenewalDue", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const expiringIn = (ms: number) => new Date(now.getTime() + ms);

  it("renews once more than a day of the 30-day window has been used", () => {
    expect(SESSION_RENEW_AFTER_MS).toBe(24 * 60 * 60 * 1000);
    expect(isSessionRenewalDue(expiringIn(SESSION_TTL_MS), now)).toBe(false);
    expect(isSessionRenewalDue(expiringIn(SESSION_TTL_MS - SESSION_RENEW_AFTER_MS), now)).toBe(
      false,
    );
    expect(isSessionRenewalDue(expiringIn(SESSION_TTL_MS - SESSION_RENEW_AFTER_MS - 1), now)).toBe(
      true,
    );
    expect(isSessionRenewalDue(expiringIn(1), now)).toBe(true);
  });
});
