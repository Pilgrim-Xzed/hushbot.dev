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

/**
 * The web app to open: `HUSH_WEB_URL`, else the address a packaged build was
 * given at packaging, when it passes the policy; otherwise the loopback default.
 */
export function resolveWebUrl(env: string | undefined, packaged?: string): string {
  const candidate = env?.trim() || packaged?.trim();
  if (!candidate) return DEFAULT_WEB_URL;
  return isAllowedUrl(candidate) ? candidate : DEFAULT_WEB_URL;
}

/** The `hushWebUrl` a packaged build carries in its package.json, if any. */
export function packagedWebUrl(manifest: string): string | undefined {
  try {
    const value: unknown = JSON.parse(manifest).hushWebUrl;
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The update feed a release build carries in its package.json (`hushUpdateUrl`,
 * baked at packaging): the first-party `/desktop/updates` directory, always
 * https. Anything else, including an http feed, leaves the updater off.
 */
export function packagedUpdateUrl(manifest: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(manifest).hushUpdateUrl;
  } catch {
    return undefined;
  }
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
