import { oc } from "@orpc/contract";
import * as z from "zod";
import { AUTOPILOT_SCOPES, PauseReasonSchema } from "./autopilot.js";
import { Id, IsoDate } from "./domain.js";
import type { MarketingItemChannel } from "./marketing-items.js";
import {
  DESTINATION_ID_MAX_LENGTH,
  DeliveryFailureSchema,
  DestinationIdSchema,
  HttpsUrlSchema,
} from "./marketing-items.js";

/**
 * Connections: the owner's verified sign-ins to their own accounts and
 * properties. Tokens live only as ciphertext on the server and never reach
 * the wire; a connection row names a provider, a kind and a status. No user
 * id, handle, email or account label: the provider's label is fetched by an
 * explicit Check, returned once and never stored.
 */
export const CONNECTION_PROVIDERS = [
  "google",
  "x",
  "linkedin",
  "github",
  "wordpress",
  "wordpress_com",
  "webflow",
  "ghost",
  "shopify",
  "notion",
  "framer",
  "wix",
  "sanity",
  "fake",
] as const;
export const ConnectionProviderSchema = z.enum(CONNECTION_PROVIDERS);
export type ConnectionProvider = z.infer<typeof ConnectionProviderSchema>;

export const CONNECTION_KINDS = ["oauth", "token", "app_install"] as const;
export const ConnectionKindSchema = z.enum(CONNECTION_KINDS);
export type ConnectionKind = z.infer<typeof ConnectionKindSchema>;

export const CONNECTION_STATUSES = ["pending", "connected", "expired", "revoked"] as const;
export const ConnectionStatusSchema = z.enum(CONNECTION_STATUSES);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

/** How each provider's credential is obtained and held; "fake" walks the OAuth path in development. */
export const CONNECTION_PROVIDER_KINDS: Record<ConnectionProvider, ConnectionKind> = {
  google: "oauth",
  x: "oauth",
  linkedin: "oauth",
  github: "app_install",
  wordpress: "token",
  wordpress_com: "oauth",
  webflow: "token",
  ghost: "token",
  shopify: "token",
  notion: "token",
  framer: "token",
  wix: "token",
  sanity: "token",
  fake: "oauth",
};
export function connectionKind(provider: ConnectionProvider): ConnectionKind {
  return CONNECTION_PROVIDER_KINDS[provider];
}

/**
 * How a provider gets connected: "browser" opens an authorize URL (`begin`),
 * "token" pastes a key the provider issued (`connectToken`). WordPress offers
 * both: its application-password page hands the password to the desktop over
 * hush://, and the web pastes it.
 */
export const CONNECTION_FLOWS = ["browser", "token"] as const;
export type ConnectionFlow = (typeof CONNECTION_FLOWS)[number];
export function connectionFlows(provider: ConnectionProvider): readonly ConnectionFlow[] {
  if (provider === "wordpress") return CONNECTION_FLOWS;
  return connectionKind(provider) === "token" ? ["token"] : ["browser"];
}

const PROVIDER_LABELS: Record<ConnectionProvider, string> = {
  google: "Google",
  x: "X",
  linkedin: "LinkedIn",
  github: "GitHub",
  wordpress: "WordPress",
  wordpress_com: "WordPress.com",
  webflow: "Webflow",
  ghost: "Ghost",
  shopify: "Shopify",
  notion: "Notion",
  framer: "Framer",
  wix: "Wix",
  sanity: "Sanity",
  fake: "Fake",
};
/** The provider's own name, shared by the Connections view and the desktop. */
export function connectionProviderLabel(provider: ConnectionProvider): string {
  return PROVIDER_LABELS[provider];
}

/**
 * What a provider needs beside its key or authorization to name the owner's
 * property; absent when the credential alone does. The id kinds are opaque
 * provider ids, never a person.
 */
export const CONNECTION_TARGETS = ["site_url", "shop_domain", "site_id", "project_id"] as const;
export type ConnectionTarget = (typeof CONNECTION_TARGETS)[number];
export const CONNECTION_PROVIDER_TARGETS: Partial<Record<ConnectionProvider, ConnectionTarget>> = {
  wordpress: "site_url",
  ghost: "site_url",
  shopify: "shop_domain",
  wix: "site_id",
  sanity: "project_id",
  framer: "project_id",
};
const TARGET_LABELS: Record<ConnectionTarget, string> = {
  site_url: "Site URL",
  shop_domain: "Shop domain",
  site_id: "Site id",
  project_id: "Project id",
};
export function connectionTargetLabel(target: ConnectionTarget): string {
  return TARGET_LABELS[target];
}

export const CONNECTION_SCOPES_MAX = 20;
export const CONNECTION_SCOPE_MAX_LENGTH = 80;
export const CONNECTION_SECRET_MAX_LENGTH = 2000;
export const CONNECTION_TARGET_MAX_LENGTH = 200;
export const CONNECTION_LABEL_MAX_LENGTH = 200;
export const CONNECTION_STATE_MAX_LENGTH = 512;
export const AUTHORIZE_URL_MAX_LENGTH = 2000;

const text = (max: number) => z.string().trim().min(1).max(max);
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/** Wire connection — never carries userId, a handle, an email or a label. */
export const ConnectionSchema = z.object({
  id: Id,
  botId: Id,
  provider: ConnectionProviderSchema,
  kind: ConnectionKindSchema,
  status: ConnectionStatusSchema,
  scopes: z.array(z.string().min(1).max(CONNECTION_SCOPE_MAX_LENGTH)).max(CONNECTION_SCOPES_MAX),
  /** When the provider's grant ends on its own (LinkedIn: 60 days); absent when it refreshes or never ends. */
  expiresAt: IsoDate.optional(),
  createdAt: IsoDate,
  /** The last explicit Check or daily verify that found it live. */
  lastVerifiedAt: IsoDate.nullable(),
  revokedAt: IsoDate.nullable(),
});
export type Connection = z.infer<typeof ConnectionSchema>;

/** What a destination can carry: a social network, a CMS, a code repo or a measured property. */
export const DESTINATION_KINDS = ["social", "cms", "repo", "analytics"] as const;
export const DestinationKindSchema = z.enum(DESTINATION_KINDS);
export type DestinationKind = z.infer<typeof DestinationKindSchema>;
export const DESTINATION_FIELDS_MAX = 40;
export const DestinationFieldSchema = z.object({ id: text(64), type: text(32) });
export type DestinationField = z.infer<typeof DestinationFieldSchema>;

/**
 * `<connectionId>:<targetId>`. The target may itself contain ":" (a Search
 * Console "sc-domain:" site), the connection id never does, so the first ":"
 * splits them.
 */
export function destinationId(connectionId: string, targetId: string): string {
  const id = `${connectionId}:${targetId}`;
  if (!connectionId || connectionId.includes(":") || !targetId)
    throw new Error("Invalid destination");
  if (id.length > DESTINATION_ID_MAX_LENGTH) throw new Error("Invalid destination");
  return id;
}
export function parseDestinationId(id: string): { connectionId: string; targetId: string } | null {
  const at = id.indexOf(":");
  if (at <= 0 || at === id.length - 1 || id.length > DESTINATION_ID_MAX_LENGTH) return null;
  return { connectionId: id.slice(0, at), targetId: id.slice(at + 1) };
}

/**
 * A place a connection can publish to or measure. `name` is the provider's
 * own name for the collection, blog, repo, site or property: the owner's
 * property, never a person, which is why it may be stored.
 */
export const DestinationSchema = z
  .object({
    id: DestinationIdSchema,
    connectionId: Id,
    provider: ConnectionProviderSchema,
    kind: DestinationKindSchema,
    name: text(120),
    /** The CMS fields an article maps onto; absent for social, repo and analytics. */
    fields: z.array(DestinationFieldSchema).max(DESTINATION_FIELDS_MAX).optional(),
  })
  .refine(
    (destination) => parseDestinationId(destination.id)?.connectionId === destination.connectionId,
    {
      message: "Destination id must name its connection",
      path: ["id"],
    },
  );
export type Destination = z.infer<typeof DestinationSchema>;

/** The destination kind a publish item's channel delivers through; null when no adapter can carry it. */
export function destinationKindForChannel(channel: MarketingItemChannel): DestinationKind | null {
  switch (channel) {
    case "x":
    case "linkedin":
      return "social";
    case "cms":
      return "cms";
    case "repo":
      return "repo";
    default:
      return null;
  }
}

/**
 * Whether a destination can carry an item of this channel. A social post goes
 * only to its own network (or the development provider); cms and repo items
 * go to any destination of their kind.
 */
export function destinationAcceptsChannel(
  destination: Pick<Destination, "provider" | "kind">,
  channel: MarketingItemChannel,
): boolean {
  const kind = destinationKindForChannel(channel);
  if (!kind || destination.kind !== kind) return false;
  return kind !== "social" || destination.provider === channel || destination.provider === "fake";
}

/**
 * A standing grant lets a scheduled run act at one destination without a
 * card, for a bounded time and rate: a publish card grants drafts or pull
 * requests, and an autopilot mandate (`autopilot.ts`) lets X posts and live
 * articles go out after their wait. Grants never cover replies, comments,
 * outreach, LinkedIn, Reddit or Hacker News.
 */
export const CARD_GRANT_SCOPES = ["cms_drafts", "repo_prs"] as const;
export const CardGrantScopeSchema = z.enum(CARD_GRANT_SCOPES);
export type CardGrantScope = z.infer<typeof CardGrantScopeSchema>;
export const STANDING_GRANT_SCOPES = [...CARD_GRANT_SCOPES, ...AUTOPILOT_SCOPES] as const;
export const StandingGrantScopeSchema = z.enum(STANDING_GRANT_SCOPES);
export type StandingGrantScope = z.infer<typeof StandingGrantScopeSchema>;
const CARD_SCOPES: ReadonlySet<string> = new Set(CARD_GRANT_SCOPES);
/** A scope a publish card may grant; the rest come only from an autopilot Allow. */
export function isCardGrantScope(scope: string): scope is CardGrantScope {
  return CARD_SCOPES.has(scope);
}
/** The one channel each scope covers. */
export const STANDING_GRANT_CHANNELS: Record<StandingGrantScope, MarketingItemChannel> = {
  cms_drafts: "cms",
  repo_prs: "repo",
  x_posts: "x",
  cms_publish: "cms",
};
export const STANDING_GRANT_DAYS_MAX = 30;
export const STANDING_GRANT_CAP_MAX = 50;
const DAY_MS = 86_400_000;

/**
 * What an owner grants on a publish card; `days` and `cap` are per grant, per
 * day. Stored in message blocks, so it keeps the card scopes only.
 */
export const StandingGrantRequestSchema = z.object({
  scope: CardGrantScopeSchema,
  destinationId: DestinationIdSchema,
  days: z.number().int().min(1).max(STANDING_GRANT_DAYS_MAX),
  cap: z.number().int().min(1).max(STANDING_GRANT_CAP_MAX),
});
export type StandingGrantRequest = z.infer<typeof StandingGrantRequestSchema>;

/** Wire grant — never carries userId. */
export const StandingGrantSchema = z
  .object({
    id: Id,
    botId: Id,
    scope: StandingGrantScopeSchema,
    destinationId: DestinationIdSchema,
    /** Items per day. */
    cap: z.number().int().min(1).max(STANDING_GRANT_CAP_MAX),
    expiresAt: IsoDate,
    createdAt: IsoDate,
    revokedAt: IsoDate.nullable(),
    /** Items it covered since midnight UTC; the server fills it on list. */
    usedToday: z.number().int().min(0).optional(),
    /**
     * Autopilot mandates only (absent on card grants). Storage bounds only:
     * the policy limits live in the Allow input, the database and core.
     */
    holdMinutes: z.number().int().min(0).max(10_080).optional(),
    minGapMinutes: z.number().int().min(0).max(10_080).optional(),
    /** X fees per rolling 30 days, in millicents; x_posts only. */
    feeCapMillicents: z.number().int().min(0).optional(),
    /** Set while a breaker holds the mandate. */
    pausedAt: IsoDate.optional(),
    pauseReason: PauseReasonSchema.optional(),
    /** The consent text version the owner allowed. */
    consentVersion: z.number().int().min(1).optional(),
  })
  .refine(
    (grant) => {
      const span = Date.parse(grant.expiresAt) - Date.parse(grant.createdAt);
      return span > 0 && span <= STANDING_GRANT_DAYS_MAX * DAY_MS;
    },
    { message: "A grant lasts at most 30 days", path: ["expiresAt"] },
  );
export type StandingGrant = z.infer<typeof StandingGrantSchema>;

/** A fixed message for a wrong or missing target, or null when it fits the provider. */
function targetIssue(input: { provider: ConnectionProvider; target?: string }): string | null {
  const needs = CONNECTION_PROVIDER_TARGETS[input.provider];
  if (!needs) return null;
  if (!input.target) return `${TARGET_LABELS[needs]} required`;
  if (needs === "site_url" && !HttpsUrlSchema.safeParse(input.target).success) {
    return "Must be an https URL";
  }
  if (needs === "shop_domain" && !HOSTNAME.test(input.target)) return "Must be a domain";
  return null;
}

const botTarget = z.object({ botId: Id });
const connectionTarget = botTarget.extend({ id: Id });
const grantTarget = botTarget.extend({ id: Id });

/** Starts a browser flow; `target` is the site URL WordPress needs, unused otherwise. */
export const BeginConnectionInput = botTarget
  .extend({
    provider: ConnectionProviderSchema,
    target: text(CONNECTION_TARGET_MAX_LENGTH).optional(),
  })
  .superRefine((input, ctx) => {
    if (!connectionFlows(input.provider).includes("browser")) {
      ctx.addIssue({ code: "custom", path: ["provider"], message: "Connects with a pasted key" });
    }
    const issue = targetIssue(input);
    if (issue) ctx.addIssue({ code: "custom", path: ["target"], message: issue });
  });
export type BeginConnectionInput = z.input<typeof BeginConnectionInput>;

/**
 * A pasted key: WordPress takes "login:application password"; the others take
 * the key their settings page issues. `secret` is verified with one read
 * call, then held only as ciphertext; it is never logged or echoed.
 */
export const ConnectTokenInput = botTarget
  .extend({
    provider: ConnectionProviderSchema,
    secret: text(CONNECTION_SECRET_MAX_LENGTH),
    target: text(CONNECTION_TARGET_MAX_LENGTH).optional(),
  })
  .superRefine((input, ctx) => {
    if (!connectionFlows(input.provider).includes("token")) {
      ctx.addIssue({ code: "custom", path: ["provider"], message: "Connects in the browser" });
    }
    const issue = targetIssue(input);
    if (issue) ctx.addIssue({ code: "custom", path: ["target"], message: issue });
  });
export type ConnectTokenInput = z.input<typeof ConnectTokenInput>;

/** The signed, single-use state `begin` issued; opaque to clients, bound to one owner, bot and provider. */
export const ConnectionStateInput = z.string().min(1).max(CONNECTION_STATE_MAX_LENGTH);

/** Plain HTTP routes beside the RPC: credentials travel only in a body, never in a query. */
export const CONNECTIONS_CALLBACK_PATH = "/connections/callback";
export const CONNECTIONS_WORDPRESS_PATH = "/connections/wordpress";

/**
 * Body of POST /connections/wordpress, sent by the desktop's hush:// handler
 * or the web's paste form. https only: the password is used against this site.
 */
export const ConnectWordPressInput = z.object({
  state: ConnectionStateInput,
  siteUrl: HttpsUrlSchema,
  login: text(200),
  password: text(200),
});
export type ConnectWordPressInput = z.input<typeof ConnectWordPressInput>;

/** Opened in the system browser or a new tab; http only for the development provider's own callback. */
export const AuthorizeUrlSchema = z
  .string()
  .url()
  .max(AUTHORIZE_URL_MAX_LENGTH)
  .refine((url) => /^https?:\/\//.test(url), "Must be an http(s) URL");

/**
 * Typed errors: every message is fixed text. `reason` on CONNECTION_FAILED is
 * one of the delivery failure codes, never the provider's own words.
 */
export const connectionErrors = {
  NOT_FOUND: { status: 404, message: "Connection not found" },
  /** No client credentials for this provider; system.status lists the ones the server has. */
  PROVIDER_UNAVAILABLE: { status: 412, message: "Provider not available" },
  CONNECTION_FAILED: {
    status: 502,
    message: "Connection failed",
    data: z.object({ reason: DeliveryFailureSchema }),
  },
};

const destinations = z.array(DestinationSchema);

/** Owner-scoped; never gated: a connection costs no compute. */
export const connectionsContract = {
  /** Every connection of the bot, revoked ones included, with the destinations of the connected ones. */
  list: oc
    .input(botTarget)
    .output(z.object({ connections: z.array(ConnectionSchema), destinations })),
  /** Issues a pending connection and the URL to open; the callback completes it. */
  begin: oc
    .errors(connectionErrors)
    .input(BeginConnectionInput)
    .output(z.object({ authorizeUrl: AuthorizeUrlSchema })),
  connectToken: oc
    .errors(connectionErrors)
    .input(ConnectTokenInput)
    .output(z.object({ connection: ConnectionSchema, destinations })),
  /**
   * One live read call. `label` is the provider's name for the account,
   * returned for display and never stored; null when the provider has none
   * or the check found the connection expired.
   */
  check: oc
    .errors(connectionErrors)
    .input(connectionTarget)
    .output(
      z.object({
        connection: ConnectionSchema,
        label: z.string().min(1).max(CONNECTION_LABEL_MAX_LENGTH).nullable(),
      }),
    ),
  /** Best-effort revoke at the provider, then the secret is deleted; idempotent. */
  revoke: oc
    .errors(connectionErrors)
    .input(connectionTarget)
    .output(z.object({ connection: ConnectionSchema })),
  /** Re-lists the connection's destinations from the provider. */
  destinations: oc
    .errors(connectionErrors)
    .input(connectionTarget)
    .output(z.object({ destinations })),
};

export const grantsContract = {
  /**
   * Every card grant of the bot, revoked and expired ones included, with
   * `usedToday` filled. Autopilot mandates are read through `autopilot.get`.
   */
  list: oc.input(botTarget).output(z.object({ grants: z.array(StandingGrantSchema) })),
  revoke: oc
    .errors({ NOT_FOUND: { status: 404, message: "Grant not found" } })
    .input(grantTarget)
    .output(z.object({ grant: StandingGrantSchema })),
};
