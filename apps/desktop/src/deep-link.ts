/**
 * `hush://connections/wordpress?state=…&site_url=…&user_login=…&password=…`:
 * a WordPress site's authorize-application page sends the new application
 * password back through the `success_url` the API put its signed state in,
 * and the OS hands that link to this app. Main checks it here and posts it to
 * the API in a JSON body (never a query, never through the renderer) with the
 * fetch injected, as link-rpc.ts does. The link and its fields live on the
 * stack only: never stored, logged or shown. Any other hush:// link is ignored.
 */

import type { Fetch } from "./link-rpc.js";
import { isDeepLinkUrl, isSiteUrl, MAX_SITE_URL_LENGTH } from "./url-policy.js";

/** The API route, as `CONNECTIONS_WORDPRESS_PATH` in @hush/contracts names it. */
export const CONNECTIONS_WORDPRESS_PATH = "/connections/wordpress";
/** `hush://connections/wordpress`, and nothing beside it. */
const DEEP_LINK_HOST = "connections";
const WORDPRESS_PATH = "/wordpress";
/** The contract's limits on the body: state ≤512, login and password ≤200. */
const MAX_STATE_LENGTH = 512;
const MAX_FIELD_LENGTH = 200;
/** The state as the API signed it: visible ASCII only, so a redirect could not have mangled it. */
const STATE = /^[\x21-\x7e]+$/;
const FETCH_TIMEOUT_MS = 15_000;

/** The body of POST /connections/wordpress, in the contract's own names. */
export type WordPressHandoff = { state: string; siteUrl: string; login: string; password: string };
export type HandoffResult =
  /** The API took it: the connection is verified and stored (as ciphertext) on the server. */
  | "connected"
  /** The API refused it: an expired or foreign state, or a site it could not read. */
  | "rejected"
  /** Offline or a server error: the owner connects again. */
  | "failed";

/** One trimmed value, given exactly once and within `max`. */
function field(params: URLSearchParams, name: string, max: number): string | null {
  const values = params.getAll(name);
  if (values.length !== 1) return null;
  const value = (values[0] ?? "").trim();
  return value.length >= 1 && value.length <= max ? value : null;
}

/**
 * The handoff in a deep link, or null: for any other hush:// route, a link
 * with credentials or a port in it, a missing or repeated field, a state that
 * is not the API's, or a site that is not https. WordPress adds its three
 * fields with `urlencode`, so spaces in the password arrive as `+`.
 */
export function parseWordPressHandoff(raw: string): WordPressHandoff | null {
  if (!isDeepLinkUrl(raw)) return null;
  const url = new URL(raw);
  if (url.host.toLowerCase() !== DEEP_LINK_HOST || url.pathname !== WORDPRESS_PATH) return null;
  if (url.username !== "" || url.password !== "") return null;
  const params = url.searchParams;
  const state = field(params, "state", MAX_STATE_LENGTH);
  const siteUrl = field(params, "site_url", MAX_SITE_URL_LENGTH);
  const login = field(params, "user_login", MAX_FIELD_LENGTH);
  const password = field(params, "password", MAX_FIELD_LENGTH);
  if (state === null || siteUrl === null || login === null || password === null) return null;
  if (!STATE.test(state) || !isSiteUrl(siteUrl)) return null;
  return { state, siteUrl, login, password };
}

/**
 * The POST on the app origin, shaped like the shell's other API call: a JSON
 * body, the origin header the API's request guard wants, the window session's
 * cookie, and no redirects, so the password can only reach the configured API.
 */
export function wordPressRequest(
  appOrigin: string,
  handoff: WordPressHandoff,
): { url: string; init: RequestInit } {
  const { state, siteUrl, login, password } = handoff;
  return {
    url: `${appOrigin}${CONNECTIONS_WORDPRESS_PATH}`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", origin: appOrigin },
      body: JSON.stringify({ state, siteUrl, login, password }),
      credentials: "include",
      cache: "no-store",
      redirect: "error",
    },
  };
}

/** Hands the application password to the API. Never throws; the answer's body is never read. */
export async function postWordPressHandoff(
  fetch: Fetch,
  appOrigin: string,
  handoff: WordPressHandoff,
): Promise<HandoffResult> {
  const { url, init } = wordPressRequest(appOrigin, handoff);
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    await response.body?.cancel().catch(() => {});
    if (response.ok) return "connected";
    return response.status >= 400 && response.status < 500 ? "rejected" : "failed";
  } catch {
    return "failed";
  }
}
