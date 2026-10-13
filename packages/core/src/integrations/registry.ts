import type { ConnectionProvider } from "@hush/contracts";
import { CONNECTION_PROVIDERS, connectionFlows } from "@hush/contracts";
import type { SecretRef } from "../secret-vault.js";
import type { CmsPublisher } from "./cms-publisher.js";
import type { KeywordData } from "./keyword-data.js";
import type { OAuthClient } from "./oauth-client.js";
import type { RepoProvider } from "./repo-provider.js";
import type { SiteAnalytics } from "./site-analytics.js";
import type { SiteAudit } from "./site-audit.js";
import type { SocialPublisher } from "./social-publisher.js";

/**
 * Every adapter the composition root configured, by provider. Empty on a
 * first run: nothing connects, nothing is called. The development "fake"
 * provider fills several maps at once.
 */
export interface ProviderRegistry {
  social: Partial<Record<ConnectionProvider, SocialPublisher>>;
  cms: Partial<Record<ConnectionProvider, CmsPublisher>>;
  repo: Partial<Record<ConnectionProvider, RepoProvider>>;
  analytics: Partial<Record<ConnectionProvider, SiteAnalytics>>;
  audit?: SiteAudit;
  keywords?: KeywordData;
  oauth: Partial<Record<ConnectionProvider, OAuthClient>>;
}

export function createProviderRegistry(partial: Partial<ProviderRegistry> = {}): ProviderRegistry {
  return {
    social: { ...partial.social },
    cms: { ...partial.cms },
    repo: { ...partial.repo },
    analytics: { ...partial.analytics },
    ...(partial.audit ? { audit: partial.audit } : {}),
    ...(partial.keywords ? { keywords: partial.keywords } : {}),
    oauth: { ...partial.oauth },
  };
}

/** The adapter a connection publishes or reads through: the first configured for the provider. */
export function connectionAdapter(
  registry: ProviderRegistry,
  provider: ConnectionProvider,
): SocialPublisher | CmsPublisher | RepoProvider | SiteAnalytics | null {
  return (
    registry.social[provider] ??
    registry.cms[provider] ??
    registry.repo[provider] ??
    registry.analytics[provider] ??
    null
  );
}

/** The one read call a Check makes, or null when nothing is configured for the provider. */
export function labelReader(
  registry: ProviderRegistry,
  provider: ConnectionProvider,
): ((connection: SecretRef) => Promise<string | null>) | null {
  const adapter = connectionAdapter(registry, provider);
  return adapter ? (connection) => adapter.label(connection) : null;
}

/**
 * Whether a pasted key can connect the provider here: a token flow and an
 * adapter to verify it with.
 */
export function canConnectWithToken(
  registry: ProviderRegistry,
  provider: ConnectionProvider,
): boolean {
  return (
    connectionFlows(provider).includes("token") && connectionAdapter(registry, provider) !== null
  );
}

/** Whether a browser flow can connect the provider here: an OAuth client and an adapter to use after. */
export function canConnectInBrowser(
  registry: ProviderRegistry,
  provider: ConnectionProvider,
): boolean {
  return (
    connectionFlows(provider).includes("browser") &&
    registry.oauth[provider] !== undefined &&
    connectionAdapter(registry, provider) !== null
  );
}

/** What system.status reports: the providers an owner can connect on this server, in catalog order. */
export function connectableProviders(registry: ProviderRegistry): ConnectionProvider[] {
  return CONNECTION_PROVIDERS.filter(
    (provider) =>
      canConnectWithToken(registry, provider) || canConnectInBrowser(registry, provider),
  );
}
