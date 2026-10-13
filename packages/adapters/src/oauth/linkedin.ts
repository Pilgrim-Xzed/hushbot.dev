import type { OAuthClient } from "@hush/core";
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
 * LinkedIn "Share on LinkedIn": member tokens last 60 days and cannot be
 * refreshed without partner status, so `refresh` fails with "auth" and the
 * owner reconnects. LinkedIn has no PKCE; the signed state alone binds the
 * callback, and the redirect URI must be https.
 */
export const LINKEDIN_SCOPES = ["openid", "profile", "w_member_social"] as const;
/** What LinkedIn grants when it omits `expires_in`. */
export const LINKEDIN_TOKEN_SECONDS = 60 * 24 * 60 * 60;
const AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const REVOKE_URL = "https://www.linkedin.com/oauth/v2/revoke";

const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
});

export interface LinkedInOAuthOptions {
  clientId: string;
  clientSecret: string;
  /** `${HUSH_PUBLIC_URL}/connections/callback/linkedin`, https, registered on the LinkedIn app. */
  redirectUri: string;
  fetch?: typeof fetch;
  clock?: () => number;
}

export function createLinkedInOAuthClient(options: LinkedInOAuthOptions): OAuthClient {
  const clientId = requireText(options.clientId, "LinkedIn client id");
  const clientSecret = requireText(options.clientSecret, "LinkedIn client secret");
  const redirectUri = requireHttpUrl(options.redirectUri, "LinkedIn redirect URI");
  const fetcher = options.fetch ?? fetch;
  const now = options.clock ?? Date.now;
  const credentials = { client_id: clientId, client_secret: clientSecret };
  return {
    provider: "linkedin",
    authorizeUrl(state) {
      return buildUrl(AUTHORIZE_URL, {
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: LINKEDIN_SCOPES.join(" "),
        state,
      });
    },
    async exchange(code) {
      if (!code) throw new DeliveryError("auth");
      const data = await providerRequest(
        fetcher,
        {
          url: TOKEN_URL,
          form: {
            ...credentials,
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
          },
        },
        tokenResponse,
      );
      return {
        accessToken: data.access_token,
        expiresAt:
          expiresIn(now(), data.expires_in) ?? new Date(now() + LINKEDIN_TOKEN_SECONDS * 1000),
        scopes: grantedScopes(data.scope, LINKEDIN_SCOPES),
      };
    },
    async refresh() {
      throw new DeliveryError("auth");
    },
    async revoke(token) {
      await providerRequest(
        fetcher,
        { url: REVOKE_URL, form: { ...credentials, token } },
        z.unknown(),
      );
    },
  };
}
