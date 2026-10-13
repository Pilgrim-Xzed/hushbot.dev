import type {
  CardGrantScope,
  Connection,
  ConnectionProvider,
  ConnectionStatus,
  ConnectTokenInput,
  Destination,
  MarketingItem,
  MarketingItemChannel,
  MarketingItemStatus,
  StandingGrant,
  StandingGrantScope,
} from "@hush/contracts";
import {
  CONNECTION_PROVIDER_TARGETS,
  CONNECTION_PROVIDERS,
  ConnectTokenInput as ConnectTokenInputSchema,
  connectionTargetLabel,
  destinationAcceptsChannel,
  isCardGrantScope,
  parseDestinationId,
  STANDING_GRANT_CHANNELS,
} from "@hush/contracts";

/*
 * What the web says and asks about connections: destination names, delivery
 * states, the paste form per provider. The rules are the contract's; the
 * words are the web's. Nothing here keeps a secret.
 */

/** The name a destination shows; its target id once the list has moved on. */
export function destinationName(
  destinations: readonly Destination[],
  id: string | undefined,
): string | null {
  if (!id) return null;
  const found = destinations.find((destination) => destination.id === id);
  return found?.name ?? parseDestinationId(id)?.targetId ?? id;
}

/** The connected destinations that can carry an item of this channel. */
export function destinationsFor(
  destinations: readonly Destination[],
  channel: MarketingItemChannel,
): Destination[] {
  return destinations.filter((destination) => destinationAcceptsChannel(destination, channel));
}

/**
 * The standing grant an item of this channel may ask for on a card; null for
 * social and the rest. Autopilot mandates come only from the Autopilot card.
 */
export function grantScopeFor(channel: MarketingItemChannel): CardGrantScope | null {
  for (const [scope, covered] of Object.entries(STANDING_GRANT_CHANNELS)) {
    if (covered === channel && isCardGrantScope(scope)) return scope;
  }
  return null;
}

/** What a card's grant option asks for: a month, a handful a day. */
export const GRANT_DAYS = 30;
export const GRANT_CAP = 5;

const GRANT_SCOPE_NAMES: Record<StandingGrantScope, string> = {
  cms_drafts: "Drafts",
  repo_prs: "Pull requests",
  x_posts: "X autopilot",
  cms_publish: "Articles autopilot",
};
export function grantScopeName(scope: StandingGrantScope): string {
  return GRANT_SCOPE_NAMES[scope];
}

/** What the grant lets the bot do, as the option reads. */
export function grantVerb(scope: StandingGrantScope): string {
  return scope === "cms_drafts" ? "publish drafts" : "open pull requests";
}

/** A grant still in force: not revoked and not past its end. */
export function grantActive(grant: StandingGrant, now: Date): boolean {
  return grant.revokedAt === null && Date.parse(grant.expiresAt) > now.getTime();
}

/** Where an "api" item stands between authorization and its receipt. */
export type DeliveryState = "delivering" | "scheduled" | "published" | "draft" | "failed";

const DELIVERY_STATES: Partial<Record<MarketingItemStatus, DeliveryState>> = {
  authorized: "delivering",
  delivering: "delivering",
  scheduled: "scheduled",
  published: "published",
  draft: "draft",
  failed: "failed",
};

/** Null for anything the owner or the bot's browser carries: those read by their own rows. */
export function deliveryState(item: Pick<MarketingItem, "path" | "status">): DeliveryState | null {
  return item.path === "api" ? (DELIVERY_STATES[item.status] ?? null) : null;
}

/** Authorized or on its way: the adapter holds it, nobody else can act on it. */
export function inFlight(item: Pick<MarketingItem, "path" | "status">): boolean {
  const state = deliveryState(item);
  return state === "delivering" || state === "scheduled";
}

const DELIVERY_LABELS: Record<DeliveryState, string> = {
  delivering: "Delivering…",
  scheduled: "Scheduled",
  published: "Published",
  draft: "Draft",
  failed: "Failed",
};
export function deliveryLabel(state: DeliveryState): string {
  return DELIVERY_LABELS[state];
}

const STATUS_LABELS: Record<ConnectionStatus, string> = {
  pending: "Finish in the browser",
  connected: "Connected",
  expired: "Expired",
  revoked: "Revoked",
};
export function connectionStatusLabel(status: ConnectionStatus): string {
  return STATUS_LABELS[status];
}

/**
 * Connections the view lists, newest first: connected and expired ones. A
 * pending row is a browser flow not finished yet, and a revoked one is history.
 */
export function liveConnections(connections: readonly Connection[]): Connection[] {
  return connections
    .filter((connection) => connection.status === "connected" || connection.status === "expired")
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/**
 * Providers still to connect, in catalog order: offered by the server and
 * without a listed connection (an expired one reconnects from its own row).
 */
export function availableProviders(
  providers: readonly ConnectionProvider[],
  connections: readonly Connection[],
): ConnectionProvider[] {
  const taken = new Set(liveConnections(connections).map((connection) => connection.provider));
  return CONNECTION_PROVIDERS.filter(
    (provider) => providers.includes(provider) && !taken.has(provider),
  );
}

/** One field of the paste form; `secret` fields are password inputs, never echoed. */
export type TokenField = {
  id: "target" | "login" | "password" | "secret";
  label: string;
  secret: boolean;
};

const SECRET_LABELS: Partial<Record<ConnectionProvider, string>> = {
  webflow: "Site token",
  ghost: "Admin API key",
  shopify: "Admin API access token",
  notion: "Integration token",
  framer: "API key",
  wix: "API key",
  sanity: "Token",
};

/** The exact fields a provider's paste form asks for, the property first. */
export function tokenFields(provider: ConnectionProvider): TokenField[] {
  const target = CONNECTION_PROVIDER_TARGETS[provider];
  const fields: TokenField[] = target
    ? [{ id: "target", label: connectionTargetLabel(target), secret: false }]
    : [];
  if (provider === "wordpress") {
    fields.push(
      { id: "login", label: "Username", secret: false },
      { id: "password", label: "Application password", secret: true },
    );
  } else {
    fields.push({ id: "secret", label: SECRET_LABELS[provider] ?? "API key", secret: true });
  }
  return fields;
}

export type TokenFormValues = Partial<Record<TokenField["id"], string>>;

/**
 * The connectToken call from the form, or the fixed reason it cannot be made
 * yet. WordPress joins its two fields as the contract asks; nothing is kept.
 */
export function tokenInput(
  botId: string,
  provider: ConnectionProvider,
  values: TokenFormValues,
): { input: ConnectTokenInput } | { issue: string | null } {
  const target = values.target?.trim() ?? "";
  const secret =
    provider === "wordpress"
      ? values.login?.trim() && values.password?.trim()
        ? `${values.login.trim()}:${values.password.trim()}`
        : ""
      : (values.secret?.trim() ?? "");
  if (!secret || (CONNECTION_PROVIDER_TARGETS[provider] && !target)) return { issue: null };
  const input: ConnectTokenInput = { botId, provider, secret, ...(target ? { target } : {}) };
  const parsed = ConnectTokenInputSchema.safeParse(input);
  if (parsed.success) return { input };
  // The contract's own words for a wrong site URL or domain; never the value.
  return { issue: parsed.error.issues[0]?.message ?? "Check the fields" };
}

/**
 * Opens the provider's page in a new tab; the desktop hands http(s) URLs to
 * the system browser. False for anything else, which is never opened or linked.
 */
export function openAuthorizeUrl(url: string): boolean {
  if (!/^https?:\/\//.test(url)) return false;
  window.open(url, "_blank", "noopener");
  return true;
}
