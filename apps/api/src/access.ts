import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The operator's access code (HUSH_ACCESS_CODE): when set, creating an account
 * requires it. Null leaves sign-up open, as in local development.
 */
export function resolveAccessCode(env: NodeJS.ProcessEnv): string | null {
  const code = env.HUSH_ACCESS_CODE?.trim();
  return code ? code : null;
}

/** Whether a presented code is the operator's, compared in constant time. */
export function accessCodeMatches(expected: string, presented: string | undefined): boolean {
  if (presented === undefined) return false;
  const digest = (value: string) => createHash("sha256").update(value.trim()).digest();
  return timingSafeEqual(digest(expected), digest(presented));
}
