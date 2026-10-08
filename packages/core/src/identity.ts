import { createHash, randomBytes } from "node:crypto";

/** Crockford base32: no I, L, O, U. */
const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ACCOUNT_NUMBER_BYTES = 15;
const ACCOUNT_NUMBER_LENGTH = 24;
const CANONICAL_PATTERN = /^[0-9A-HJKMNP-TV-Z]{24}$/;
const GROUP_SIZE = 4;

export class InvalidAccountNumberError extends Error {
  constructor() {
    // Never echo the input: account numbers are credentials.
    super("Invalid account number");
    this.name = "InvalidAccountNumberError";
  }
}

/** 15 bytes (120 bits) → 24 Crockford base32 chars, formatted XXXX-XXXX-XXXX-XXXX-XXXX-XXXX. */
export function encodeAccountNumber(bytes: Uint8Array): string {
  if (bytes.length !== ACCOUNT_NUMBER_BYTES) {
    throw new InvalidAccountNumberError();
  }
  let buffer = 0;
  let bits = 0;
  let encoded = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += CROCKFORD_ALPHABET.charAt((buffer >> bits) & 31);
    }
  }
  return formatAccountNumber(encoded);
}

export function generateAccountNumber(): string {
  return encodeAccountNumber(randomBytes(ACCOUNT_NUMBER_BYTES));
}

/**
 * Uppercase, map O→0 and I/L→1, strip dashes and spaces; returns the 24-char
 * canonical string or throws InvalidAccountNumberError.
 */
export function normalizeAccountNumber(input: string): string {
  const canonical = input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (!CANONICAL_PATTERN.test(canonical)) {
    throw new InvalidAccountNumberError();
  }
  return canonical;
}

/** Canonical 24-char string → groups of 4 joined with dashes. */
export function formatAccountNumber(normalized: string): string {
  if (!CANONICAL_PATTERN.test(normalized)) {
    throw new InvalidAccountNumberError();
  }
  const groups: string[] = [];
  for (let index = 0; index < ACCOUNT_NUMBER_LENGTH; index += GROUP_SIZE) {
    groups.push(normalized.slice(index, index + GROUP_SIZE));
  }
  return groups.join("-");
}

/** SHA-256 hex of the canonical form. 120 bits of entropy make a plain hash sufficient. */
export function hashAccountNumber(normalized: string): string {
  if (!CANONICAL_PATTERN.test(normalized)) {
    throw new InvalidAccountNumberError();
  }
  return createHash("sha256").update(normalized).digest("hex");
}

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Sliding sessions renew at most once per day: a session is renewed (to a
 * fresh SESSION_TTL_MS) once it has fewer than SESSION_TTL_MS -
 * SESSION_RENEW_AFTER_MS left.
 */
export const SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

/** Whether a still-valid session is due for renewal at `now`. */
export function isSessionRenewalDue(expiresAt: Date, now: Date): boolean {
  return expiresAt.getTime() - now.getTime() < SESSION_TTL_MS - SESSION_RENEW_AFTER_MS;
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
