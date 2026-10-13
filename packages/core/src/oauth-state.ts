import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { CONNECTION_STATE_MAX_LENGTH } from "@hush/contracts";

/**
 * The state a browser flow carries out and back. It names nothing: a
 * version, when it was issued, a random nonce and an HMAC over the owner,
 * bot and provider it was issued for. The callback finds the pending row by
 * the state's hash, then recomputes the mac from that row, so a state can
 * neither be forged nor replayed (the row drops its hash once used) nor
 * redeemed after ten minutes. The PKCE verifier never travels: it waits in
 * the vault, named by the pending row.
 */
export const CONNECTION_STATE_TTL_MS = 10 * 60_000;
/** A later-issued state is tolerated this far ahead of a slow clock. */
const STATE_CLOCK_SKEW_MS = 60_000;
export const STATE_KEY_MIN_BYTES = 16;
const STATE_VERSION = "1";
const NONCE_BYTES = 16;
const STATE_PATTERN = /^1\.(\d{1,16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

export type StateKey = string | Uint8Array;

/**
 * What a state is bound to: the row the callback finds supplies the ids; a
 * flow that hands a token back (WordPress over hush://) also binds the site's
 * origin, so the hand-back must come from the site named at Connect. Empty
 * for a code callback.
 */
export interface ConnectionStateBinding {
  userId: string;
  botId: string;
  provider: string;
  target?: string;
}

export interface ConnectionStateParts {
  issuedAt: number;
  nonce: string;
  mac: string;
}

function keyBytes(key: StateKey): Buffer {
  const bytes = typeof key === "string" ? Buffer.from(key, "utf8") : Buffer.from(key);
  if (bytes.length < STATE_KEY_MIN_BYTES) throw new Error("State key too short");
  return bytes;
}

function mac(key: StateKey, binding: ConnectionStateBinding, nonce: string, issuedAt: number) {
  // A JSON array keeps the fields unambiguous whatever characters an id holds.
  return createHmac("sha256", keyBytes(key))
    .update(
      JSON.stringify([
        binding.userId,
        binding.botId,
        binding.provider,
        binding.target ?? "",
        nonce,
        issuedAt,
      ]),
    )
    .digest("base64url");
}

/**
 * The origin a site URL binds a state to: a subdirectory install reports
 * `https://host/wp` where the owner typed `https://host`, so only the origin
 * counts. Empty when there is no usable URL.
 */
export function connectionStateTarget(target: string | undefined): string {
  if (!target) return "";
  try {
    return new URL(target).origin;
  } catch {
    return "";
  }
}

export function newConnectionStateNonce(): string {
  return randomBytes(NONCE_BYTES).toString("base64url");
}

export function signConnectionState(
  key: StateKey,
  binding: ConnectionStateBinding,
  input: { nonce: string; issuedAt: number },
): string {
  const state = `${STATE_VERSION}.${input.issuedAt}.${input.nonce}.${mac(key, binding, input.nonce, input.issuedAt)}`;
  if (!STATE_PATTERN.test(state) || state.length > CONNECTION_STATE_MAX_LENGTH) {
    throw new Error("State could not be issued");
  }
  return state;
}

export function parseConnectionState(state: string): ConnectionStateParts | null {
  if (state.length > CONNECTION_STATE_MAX_LENGTH) return null;
  const match = STATE_PATTERN.exec(state);
  if (!match) return null;
  const [, issuedAt, nonce, signature] = match;
  return { issuedAt: Number(issuedAt), nonce: nonce ?? "", mac: signature ?? "" };
}

/** Within the ten-minute window, allowing a minute of clock skew ahead. */
export function isConnectionStateFresh(issuedAt: number, now: Date): boolean {
  const age = now.getTime() - issuedAt;
  return age >= -STATE_CLOCK_SKEW_MS && age <= CONNECTION_STATE_TTL_MS;
}

/** True only for a well-formed, fresh state whose mac matches `binding` under `key`. */
export function verifyConnectionState(
  key: StateKey,
  state: string,
  binding: ConnectionStateBinding,
  now: Date,
): boolean {
  const parts = parseConnectionState(state);
  if (!parts || !isConnectionStateFresh(parts.issuedAt, now)) return false;
  const expected = Buffer.from(mac(key, binding, parts.nonce, parts.issuedAt), "utf8");
  const given = Buffer.from(parts.mac, "utf8");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** sha256 hex of the state as issued: what the pending row stores, so a stored row never reveals its state. */
export function connectionStateHash(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

/** RFC 7636: 32 random bytes, base64url, 43 characters. */
export function createCodeVerifier(): string {
  return randomBytes(32).toString("base64url");
}

export function isCodeVerifier(value: string): boolean {
  return CODE_VERIFIER.test(value);
}

/** The S256 challenge of a verifier. */
export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}
