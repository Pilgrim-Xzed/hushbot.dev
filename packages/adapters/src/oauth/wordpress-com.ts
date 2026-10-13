import type { OAuthClient } from "@hush/core";
import { DeliveryError } from "@hush/core";
import * as z from "zod";
import { buildUrl, grantedScopes, providerRequest, requireHttpUrl, requireText } from "./client.js";

/**
 * WordPress.com and Jetpack sites, OAuth2 without PKCE or refresh: the token
 * lives until the owner revokes it on WordPress.com, and a 401 later means
 * reconnect. The owner picks the site during authorization; the CMS adapter
 * lists it afterwards through `/me/sites`, so the grant carries no site id.
 */
export const WORDPRESS_COM_SCOPES = ["posts", "media"] as const;
const AUTHORIZE_URL = "https://public-api.wordpress.com/oauth2/authorize";
const TOKEN_URL = "https://public-api.wordpress.com/oauth2/token";

const tokenResponse = z.object({
  access_token: z.string().min(1),
  scope: z.string().optional(),
});

export interface WordPressComOAuthOptions {
  clientId: string;
  clientSecret: string;
  /** `${HUSH_PUBLIC_URL}/connections/callback/wordpress_com`, registered on the WordPress.com app. */
  redirectUri: string;
  fetch?: typeof fetch;
}

export function createWordPressComOAuthClient(options: WordPressComOAuthOptions): OAuthClient {
  const clientId = requireText(options.clientId, "WordPress.com client id");
  const clientSecret = requireText(options.clientSecret, "WordPress.com client secret");
  const redirectUri = requireHttpUrl(options.redirectUri, "WordPress.com redirect URI");
  const fetcher = options.fetch ?? fetch;
  return {
    provider: "wordpress_com",
    authorizeUrl(state) {
      return buildUrl(AUTHORIZE_URL, {
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: WORDPRESS_COM_SCOPES.join(" "),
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
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            code,
            grant_type: "authorization_code",
          },
        },
        tokenResponse,
      );
      return {
        accessToken: data.access_token,
        scopes: grantedScopes(data.scope, WORDPRESS_COM_SCOPES),
      };
    },
    async refresh() {
      throw new DeliveryError("auth");
    },
  };
}
