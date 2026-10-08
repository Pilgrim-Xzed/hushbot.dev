import { createHmac, randomBytes } from "node:crypto";

export interface RateLimit {
  /** Requests one client may make per window. */
  perClient: number;
  /** Requests everyone together may make per window. */
  global: number;
  windowMs: number;
}

export const ONBOARD_LIMIT: RateLimit = { perClient: 10, global: 60, windowMs: 60_000 };
export const LOGIN_LIMIT: RateLimit = { perClient: 20, global: 300, windowMs: 60_000 };

export interface RateLimiter {
  /** Counts one request; false when the client or everyone is over the limit. */
  take(clientAddress: string | undefined): boolean;
}

/**
 * In-memory fixed-window limiter. Clients are keyed by an HMAC of their
 * address under a random per-process secret, so the address itself is never
 * stored (nor logged) and the keys mean nothing after a restart. Only the
 * current window's keys are kept.
 */
export function createRateLimiter(limit: RateLimit, now: () => number): RateLimiter {
  const secret = randomBytes(32);
  let window = -1;
  let total = 0;
  const counts = new Map<string, number>();
  return {
    take(clientAddress) {
      const current = Math.floor(now() / limit.windowMs);
      if (current !== window) {
        window = current;
        total = 0;
        counts.clear();
      }
      const key = createHmac("sha256", secret)
        .update(clientAddress ?? "")
        .digest("base64url");
      const count = counts.get(key) ?? 0;
      if (count >= limit.perClient || total >= limit.global) return false;
      counts.set(key, count + 1);
      total += 1;
      return true;
    },
  };
}
