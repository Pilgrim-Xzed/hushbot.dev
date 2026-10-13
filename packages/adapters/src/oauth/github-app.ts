import type { KeyObject } from "node:crypto";
import { createPrivateKey, createSign } from "node:crypto";
import type { OAuthClient, OAuthGrant } from "@hush/core";
import { DeliveryError } from "@hush/core";
import * as z from "zod";
import { buildUrl, providerRequest, requireText } from "./client.js";

/**
 * A GitHub App installation. The owner installs the app on chosen repos;
 * GitHub returns to the callback with `installation_id` and `state`, which
 * the API hands here as the `code`. Each exchange or refresh mints a one-hour
 * installation token with a short app JWT, so the stored blob is
 * `{ accessToken: <installation token>, refreshToken: <installation id> }`
 * and the installation id is the lasting credential. No PKCE: the install
 * flow has none, and the signed state binds the callback.
 */
const API = "https://api.github.com";
const API_VERSION = "2022-11-28";
/** GitHub caps an app JWT at ten minutes; one minute of skew keeps a fast clock valid. */
const JWT_SKEW_SECONDS = 60;
const JWT_LIFETIME_SECONDS = 540;
const INSTALLATION_ID = /^\d{1,20}$/;

const installationToken = z.object({
  token: z.string().min(1),
  expires_at: z.string().min(1),
  permissions: z.record(z.string(), z.string()).optional(),
});

export interface GitHubAppOptions {
  /** HUSH_GITHUB_APP_ID. */
  appId: string;
  /** The app's private key, PEM text or base64 of it (HUSH_GITHUB_PRIVATE_KEY). */
  privateKey: string;
  /** The app's URL slug, which the install page needs (HUSH_GITHUB_APP_SLUG). */
  slug: string;
  fetch?: typeof fetch;
  clock?: () => number;
}

/** PEM as given, or decoded from base64 so one line fits an environment variable. */
export function decodeGitHubPrivateKey(value: string): string {
  const text = value.trim();
  if (text.includes("-----BEGIN")) return text;
  const decoded = Buffer.from(text, "base64").toString("utf8").trim();
  if (!decoded.includes("-----BEGIN")) throw new Error("GitHub App private key must be PEM");
  return decoded;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** RS256 app JWT, the only way an app authenticates as itself. */
export function signGitHubAppJwt(appId: string, key: KeyObject, nowMs: number): string {
  const seconds = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iat: seconds - JWT_SKEW_SECONDS,
      exp: seconds + JWT_LIFETIME_SECONDS,
      iss: appId,
    }),
  );
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).end().sign(key);
  return `${header}.${claims}.${base64url(signature)}`;
}

export function createGitHubAppClient(options: GitHubAppOptions): OAuthClient {
  const appId = requireText(options.appId, "GitHub App id");
  if (!/^\d+$/.test(appId)) throw new Error("GitHub App id must be a number");
  const slug = requireText(options.slug, "GitHub App slug");
  if (!/^[A-Za-z0-9-]+$/.test(slug)) throw new Error("GitHub App slug must be a URL slug");
  let key: KeyObject;
  try {
    key = createPrivateKey(
      decodeGitHubPrivateKey(requireText(options.privateKey, "GitHub App key")),
    );
  } catch {
    throw new Error("GitHub App private key must be PEM");
  }
  if (key.asymmetricKeyType !== "rsa") throw new Error("GitHub App private key must be RSA");
  const fetcher = options.fetch ?? fetch;
  const now = options.clock ?? Date.now;
  async function mint(installationId: string): Promise<OAuthGrant> {
    if (!INSTALLATION_ID.test(installationId)) throw new DeliveryError("auth");
    const data = await providerRequest(
      fetcher,
      {
        url: `${API}/app/installations/${installationId}/access_tokens`,
        headers: {
          Authorization: `Bearer ${signGitHubAppJwt(appId, key, now())}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": API_VERSION,
        },
        json: {},
      },
      installationToken,
    );
    const expiresAt = new Date(data.expires_at);
    if (Number.isNaN(expiresAt.getTime())) throw new DeliveryError("provider");
    return {
      accessToken: data.token,
      refreshToken: installationId,
      expiresAt,
      scopes: Object.entries(data.permissions ?? {})
        .map(([name, level]) => `${name}:${level}`)
        .sort()
        .slice(0, 20),
    };
  }
  return {
    provider: "github",
    authorizeUrl(state) {
      return buildUrl(`https://github.com/apps/${slug}/installations/new`, { state });
    },
    exchange(code) {
      return mint(code);
    },
    refresh(refreshToken) {
      return mint(refreshToken);
    },
    async revoke(token) {
      // Ends the current installation token; the owner uninstalls the app on GitHub to end the grant.
      await providerRequest(
        fetcher,
        {
          url: `${API}/installation/token`,
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": API_VERSION,
          },
        },
        z.unknown(),
      );
    },
  };
}
