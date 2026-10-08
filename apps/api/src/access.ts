import { createHash, timingSafeEqual } from "node:crypto";
import { ACCESS_CODE_MAX } from "@hush/contracts";

/**
 * The operator's access code (HUSH_ACCESS_CODE): when set, creating an account
 * requires it. Null leaves sign-up open, as in local development. A code too
 * long to ever be entered stops the API at boot rather than closing sign-up.
 */
export function resolveAccessCode(env: NodeJS.ProcessEnv): string | null {
  const code = env.HUSH_ACCESS_CODE?.trim();
  if (code && code.length > ACCESS_CODE_MAX) {
    throw new Error(`HUSH_ACCESS_CODE is longer than ${ACCESS_CODE_MAX} characters`);
  }
  return code ? code : null;
}

/** Whether a presented code is the operator's, compared in constant time. */
export function accessCodeMatches(expected: string, presented: string | undefined): boolean {
  if (presented === undefined) return false;
  const digest = (value: string) => createHash("sha256").update(value.trim()).digest();
  return timingSafeEqual(digest(expected), digest(presented));
}
