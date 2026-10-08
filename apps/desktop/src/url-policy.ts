/**
 * URL policy for the desktop shell. Security-sensitive: every load, navigation,
 * and external open goes through these pure functions so they stay unit-testable.
 */

export const DEFAULT_WEB_URL = "http://127.0.0.1:5175";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "::1", "localhost"]);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** http is allowed only on loopback; anything else must be https; no other schemes. */
export function isAllowedUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return isLoopbackHost(url.hostname);
  return false;
}

/** True when the target shares the configured app origin (in-window navigation). */
export function isSameOrigin(targetUrl: string, appUrl: string): boolean {
  try {
    return new URL(targetUrl).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

/** `HUSH_WEB_URL` when it passes the policy; otherwise the loopback default. */
export function resolveWebUrl(env: string | undefined): string {
  const candidate = env?.trim();
  if (!candidate) return DEFAULT_WEB_URL;
  return isAllowedUrl(candidate) ? candidate : DEFAULT_WEB_URL;
}
