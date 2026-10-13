import { createHash } from "node:crypto";
import type { OAuthClient, OAuthGrant } from "@hush/core";
import { DeliveryError, isCodeVerifier } from "@hush/core";
import { buildUrl, requireHttpUrl } from "./client.js";

/**
 * The development provider: its authorize URL is the API's own callback with
 * a fixed code, so a browser (or a test) completes the flow offline. It
 * still demands a well-formed PKCE verifier and rotates its refresh token,
 * and a revoke ends the whole grant whichever of its tokens it is given, as
 * core revokes with the access token. Only the API's composition root
 * enables it, and only outside production.
 */
export const FAKE_CODE = "fake-ok";
export const FAKE_SCOPES = ["fake"] as const;
const ACCESS_SECONDS = 3600;
const REFRESH_PREFIX = "fake-refresh-";
const REFRESH_TOKEN = /^fake-refresh-([0-9a-f]{16})-(\d+)$/;
/** Tokens remembered for revocation; a development server never issues this many. */
const TOKENS_MAX = 1000;

export interface FakeOAuthOptions {
  /** `${HUSH_PUBLIC_URL}/connections/callback/fake`. */
  callbackUrl: string;
  clock?: () => number;
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);

export function createFakeOAuthClient(options: FakeOAuthOptions): OAuthClient {
  const callbackUrl = requireHttpUrl(options.callbackUrl, "Fake callback URL");
  const now = options.clock ?? Date.now;
  /** Every token issued, by the grant family (the verifier's digest) it belongs to. */
  const families = new Map<string, string>();
  const revoked = new Set<string>();
  const grant = (family: string, seed: string, generation: number): OAuthGrant => {
    const accessToken = `fake-access-${digest(seed)}`;
    const refreshToken = `${REFRESH_PREFIX}${family}-${generation}`;
    for (const token of [accessToken, refreshToken]) {
      if (families.size >= TOKENS_MAX) families.delete(families.keys().next().value as string);
      families.set(token, family);
    }
    return {
      accessToken,
      refreshToken,
      expiresAt: new Date(now() + ACCESS_SECONDS * 1000),
      scopes: [...FAKE_SCOPES],
    };
  };
  return {
    provider: "fake",
    authorizeUrl(state) {
      return buildUrl(callbackUrl, { code: FAKE_CODE, state });
    },
    async exchange(code, codeVerifier) {
      if (code !== FAKE_CODE || !isCodeVerifier(codeVerifier)) throw new DeliveryError("auth");
      return grant(digest(codeVerifier), codeVerifier, 1);
    },
    async refresh(refreshToken) {
      const match = REFRESH_TOKEN.exec(refreshToken);
      const family = match?.[1];
      if (!family || revoked.has(family)) throw new DeliveryError("auth");
      const generation = Number(match[2]) + 1;
      return grant(family, `${refreshToken}:${generation}`, generation);
    },
    async revoke(token) {
      const family = families.get(token);
      if (family) revoked.add(family);
    },
  };
}
