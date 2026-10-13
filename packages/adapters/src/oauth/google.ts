import type { OAuthClient, OAuthGrant } from "@hush/core";
import { DeliveryError } from "@hush/core";
import * as z from "zod";
import {
  buildUrl,
  expiresIn,
  grantedScopes,
  providerRequest,
  requireHttpUrl,
  requireText,
} from "./client.js";

/**
 * Google, authorization code + PKCE, read-only Search Console and GA4. The
 * consent screen must be in Production: a Testing app's refresh tokens die
 * in 7 days. `prompt=consent` with `access_type=offline` makes Google issue
 * a refresh token on every connect, not only the first.
 */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/webmasters.readonly",
  "https://www.googleapis.com/auth/analytics.readonly",
] as const;
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
});

export interface GoogleOAuthOptions {
  clientId: string;
  clientSecret: string;
  /** `${HUSH_PUBLIC_URL}/connections/callback/google`, registered on the Google client. */
  redirectUri: string;
  fetch?: typeof fetch;
  clock?: () => number;
}

export function createGoogleOAuthClient(options: GoogleOAuthOptions): OAuthClient {
  const clientId = requireText(options.clientId, "Google client id");
  const clientSecret = requireText(options.clientSecret, "Google client secret");
  const redirectUri = requireHttpUrl(options.redirectUri, "Google redirect URI");
  const fetcher = options.fetch ?? fetch;
  const now = options.clock ?? Date.now;
  const credentials = { client_id: clientId, client_secret: clientSecret };
  async function token(form: Record<string, string>, refreshToken?: string): Promise<OAuthGrant> {
    const data = await providerRequest(fetcher, { url: TOKEN_URL, form }, tokenResponse);
    // A refresh keeps the refresh token it was made with: Google rarely sends a new one.
    const refresh = data.refresh_token ?? refreshToken;
    const expiresAt = expiresIn(now(), data.expires_in);
    return {
      accessToken: data.access_token,
      ...(refresh ? { refreshToken: refresh } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      scopes: grantedScopes(data.scope, GOOGLE_SCOPES),
    };
  }
  return {
    provider: "google",
    authorizeUrl(state, codeChallenge) {
      return buildUrl(AUTHORIZE_URL, {
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: GOOGLE_SCOPES.join(" "),
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      });
    },
    async exchange(code, codeVerifier) {
      if (!code || !codeVerifier) throw new DeliveryError("auth");
      return token({
        ...credentials,
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      });
    },
    async refresh(refreshToken) {
      if (!refreshToken) throw new DeliveryError("auth");
      return token(
        { ...credentials, refresh_token: refreshToken, grant_type: "refresh_token" },
        refreshToken,
      );
    },
    async revoke(token) {
      // Revoking either token ends the whole grant; the token travels in the body, never the query.
      await providerRequest(fetcher, { url: REVOKE_URL, form: { token } }, z.unknown());
    },
  };
}
