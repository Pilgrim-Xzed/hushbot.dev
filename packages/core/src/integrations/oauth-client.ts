import type { ConnectionProvider } from "@hush/contracts";

/**
 * What an authorization code or a refresh buys. Core writes it into the
 * vault as one blob at once and keeps only `scopes` and, when nothing can
 * refresh it, `expiresAt` on the connection row.
 */
export interface OAuthGrant {
  accessToken: string;
  /** Absent when the provider cannot refresh (LinkedIn, WordPress.com): the owner reconnects. */
  refreshToken?: string;
  expiresAt?: Date;
  scopes: string[];
}

/**
 * One provider's authorization-code client; the composition root makes one
 * per configured provider. A GitHub App's install flow fits too: its
 * verifies its OAuth user code against the separate installation id. Every rejection is a
 * DeliveryError with a fixed reason and no provider text in its message.
 */
export interface OAuthClient {
  readonly provider: ConnectionProvider;
  /**
   * Where the owner's browser goes. `codeChallenge` is sent only by
   * providers that support PKCE; `target` is the site URL a self-hosted
   * WordPress needs to build its authorize-application page, unused otherwise.
   */
  authorizeUrl(state: string, codeChallenge: string, target?: string): string;
  exchange(
    code: string,
    codeVerifier: string,
    context?: { installationId?: string },
  ): Promise<OAuthGrant>;
  /** Rejects obsolete or unverified stored credentials before any provider operation. */
  validateStoredGrant?(grant: { refreshToken?: string }): void;
  /** Rejects with reason "auth" at providers without refresh, so core marks the connection expired. */
  refresh(refreshToken: string): Promise<OAuthGrant>;
  /** Best-effort invalidation at the provider; absent where the provider offers none. */
  revoke?(token: string): Promise<void>;
}
