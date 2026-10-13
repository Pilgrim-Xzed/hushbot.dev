import { createHash } from "node:crypto";
import { CONNECTION_STATE_MAX_LENGTH, CONNECTION_TARGET_MAX_LENGTH } from "@hush/contracts";
import type { OAuthClient } from "@hush/core";
import { DeliveryError, parseAllowedUrl } from "@hush/core";
import { buildUrl } from "./client.js";

/**
 * A self-hosted WordPress has no OAuth: its authorize-application page
 * issues an application password and redirects to a `success_url` with the
 * site, login and password appended. The desktop registers that URL as
 * `hush://connections/wordpress` and posts the three fields to the API,
 * where core verifies the password with one read call and seals it. This
 * client only builds the page's URL for `begin`: there is no code to
 * exchange, nothing to refresh, and no revoke (the owner deletes the
 * password on their profile; Hush deletes its copy).
 *
 * WordPress refuses a second password under a name the user already has,
 * so the shown name carries a short tag from the state: a reconnect never
 * collides with a password left behind.
 */
export const WORDPRESS_SUCCESS_URL = "hush://connections/wordpress";
export const WORDPRESS_AUTHORIZE_PATH = "/wp-admin/authorize-application.php";
/** A fixed UUID WordPress files the password under, so a site recognises Hush across connects. */
export const WORDPRESS_APP_ID = "5b1f0a47-9c3e-4d62-8e15-2f7a6c0d9b43";
export const WORDPRESS_APP_NAME = "Hush";
/**
 * The state as core issues it (`1.<time>.<nonce>.<mac>`) is RFC 3986
 * unreserved; anything else would be mangled by WordPress's redirect.
 */
const STATE = /^[A-Za-z0-9._~-]+$/;

export interface WordPressOAuthOptions {
  /** What the owner sees on the authorize page and later in their password list. */
  appName?: string;
}

/** The site as an https URL the url policy allows, with no trailing slash; null otherwise. */
export function wordPressSiteUrl(target: string | undefined): string | null {
  if (!target || target.length > CONNECTION_TARGET_MAX_LENGTH) return null;
  const url = parseAllowedUrl(target);
  if (url?.protocol !== "https:" || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function createWordPressOAuthClient(options: WordPressOAuthOptions = {}): OAuthClient {
  const appName = options.appName?.trim() || WORDPRESS_APP_NAME;
  return {
    provider: "wordpress",
    authorizeUrl(state, _codeChallenge, target) {
      const site = wordPressSiteUrl(target);
      if (!site || !STATE.test(state) || state.length > CONNECTION_STATE_MAX_LENGTH) {
        throw new DeliveryError("provider");
      }
      const tag = createHash("sha256").update(state).digest("hex").slice(0, 6);
      return buildUrl(`${site}${WORDPRESS_AUTHORIZE_PATH}`, {
        app_name: `${appName} ${tag}`,
        app_id: WORDPRESS_APP_ID,
        success_url: `${WORDPRESS_SUCCESS_URL}?state=${state}`,
      });
    },
    async exchange() {
      throw new DeliveryError("auth");
    },
    async refresh() {
      throw new DeliveryError("auth");
    },
  };
}
