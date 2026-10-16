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
  return packagedHttpsUrl(manifest, "hushUpdateUrl");
}

/**
 * Where the app lived before a domain move (`hushPreviousWebUrl`, baked at
 * packaging while the move lasts), so the session can follow it
 * (session-move.ts). https only; anything else means no move.
 */
export function packagedPreviousWebUrl(manifest: string): string | undefined {
  return packagedHttpsUrl(manifest, "hushPreviousWebUrl");
}

function packagedHttpsUrl(manifest: string, key: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(manifest)[key];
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

/**
 * The desktop's own scheme. `hush://connections/wordpress?…` is how a
 * WordPress site hands an application password back to this app (deep-link.ts);
 * it never passes `isAllowedUrl`, so a page can neither open nor navigate to it.
 */
export const DEEP_LINK_SCHEME = "hush";
/** Longer than any handoff once encoded (state ≤512, site ≤500, login and password ≤200). */
export const MAX_DEEP_LINK_LENGTH = 4096;
/** The owner's site URL, as long as the API's contract allows. */
export const MAX_SITE_URL_LENGTH = 500;

/** True for a `hush:` URL of a sane length: what the OS hands the app, not yet a route. */
export function isDeepLinkUrl(raw: string): boolean {
  if (raw.length > MAX_DEEP_LINK_LENGTH) return false;
  try {
    return new URL(raw).protocol === `${DEEP_LINK_SCHEME}:`;
  } catch {
    return false;
  }
}

/**
 * The one deep link in a launch's arguments: Windows and Linux pass it in
 * argv (macOS uses `open-url`). Exactly one; two links in a launch is not a
 * browser handing back a password.
 */
export function deepLinkFromArgv(argv: readonly string[]): string | null {
  const links = argv.filter(isDeepLinkUrl);
  return links.length === 1 ? (links[0] ?? null) : null;
}

/**
 * Arguments for `app.setAsDefaultProtocolClient`: a packaged build registers
 * by its bundle; a development run (`electron .`) must name the Electron
 * binary and this app's entry, or the OS would launch a bare Electron. Null
 * when there is no entry to name.
 */
export function protocolClientArgs(
  defaultApp: boolean,
  execPath: string,
  argv: readonly string[],
  resolve: (entry: string) => string,
): [protocol: string, path?: string, args?: string[]] | null {
  if (!defaultApp) return [DEEP_LINK_SCHEME];
  const entry = argv[1];
  return entry ? [DEEP_LINK_SCHEME, execPath, [resolve(entry)]] : null;
}

/** The owner's own site as WordPress names it: https, with a host and no credentials in it. */
export function isSiteUrl(raw: string): boolean {
  if (raw.length > MAX_SITE_URL_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" && url.hostname !== "" && url.username === "" && url.password === ""
  );
}
