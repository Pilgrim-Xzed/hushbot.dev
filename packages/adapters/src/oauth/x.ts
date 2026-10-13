import type { OAuthClient, OAuthGrant } from "@hush/core";
import { DeliveryError } from "@hush/core";
import * as z from "zod";
import {
  basicAuth,
  buildUrl,
  expiresIn,
  grantedScopes,
  providerRequest,
  requireHttpUrl,
  requireText,
} from "./client.js";

/**
 * X, OAuth 2.0 with PKCE as a confidential client. Access tokens last two
 * hours; `offline.access` yields a refresh token, and each refresh rotates
 * it, so the returned blob always replaces the stored one whole.
 */
export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access"] as const;
const AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
const TOKEN_URL = "https://api.x.com/2/oauth2/token";
const REVOKE_URL = "https://api.x.com/2/oauth2/revoke";

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
});

export interface XOAuthOptions {
  clientId: string;
  clientSecret: string;
  /** `${HUSH_PUBLIC_URL}/connections/callback/x`, registered on the X app. */
  redirectUri: string;
  fetch?: typeof fetch;
  clock?: () => number;
}

export function createXOAuthClient(options: XOAuthOptions): OAuthClient {
  const clientId = requireText(options.clientId, "X client id");
  const clientSecret = requireText(options.clientSecret, "X client secret");
  const redirectUri = requireHttpUrl(options.redirectUri, "X redirect URI");
  const fetcher = options.fetch ?? fetch;
  const now = options.clock ?? Date.now;
  const headers = { Authorization: basicAuth(clientId, clientSecret) };
  async function token(form: Record<string, string>): Promise<OAuthGrant> {
    const data = await providerRequest(fetcher, { url: TOKEN_URL, headers, form }, tokenResponse);
    const expiresAt = expiresIn(now(), data.expires_in);
    return {
      accessToken: data.access_token,
      ...(data.refresh_token ? { refreshToken: data.refresh_token } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      scopes: grantedScopes(data.scope, X_SCOPES),
    };
  }
  return {
    provider: "x",
    authorizeUrl(state, codeChallenge) {
      return buildUrl(AUTHORIZE_URL, {
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: X_SCOPES.join(" "),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      });
    },
    async exchange(code, codeVerifier) {
      if (!code || !codeVerifier) throw new DeliveryError("auth");
      return token({
        code,
        grant_type: "authorization_code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      });
    },
    async refresh(refreshToken) {
      if (!refreshToken) throw new DeliveryError("auth");
      return token({
        refresh_token: refreshToken,
        grant_type: "refresh_token",
        client_id: clientId,
      });
    },
    async revoke(token) {
      await providerRequest(
        fetcher,
        {
          url: REVOKE_URL,
          headers,
          form: { token, client_id: clientId, token_type_hint: "access_token" },
        },
        z.unknown(),
      );
    },
  };
}
