import * as z from "zod";
import { Id, IsoDate } from "./domain.js";
import { MarketingNeedCodeSchema } from "./marketing-needs.js";
import { WeeklyPlanSchema, WeeklyReviewSchema } from "./marketing-plan.js";
import { X_THREAD_PARTS_MAX } from "./x-thread.js";

/**
 * The CMO bot's work ledger: one row per thing it proposed, the owner
 * authorized, and a receipt or liveness check later confirmed. Code measures,
 * the model decides; a row never claims "published" without a receipt.
 */
export const MARKETING_ITEM_KINDS = [
  "post",
  "article",
  "comment",
  "fix",
  "pr",
  "video",
  "outreach",
  "reply",
] as const;
export const MARKETING_ITEM_CHANNELS = [
  "x",
  "linkedin",
  "reddit",
  "hacker_news",
  "site",
  "cms",
  "repo",
  "video",
  "mail",
] as const;
export const MARKETING_ITEM_STATUSES = [
  "proposed",
  "waiting",
  "authorized",
  "scheduled",
  "delivering",
  "published",
  "draft",
  "failed",
  "stale",
  "expired",
  "skipped",
  "removed",
] as const;
/** How an item reaches its destination: an adapter, the bot's own browser, or the owner's hands. */
export const MARKETING_ITEM_PATHS = ["api", "browser", "handoff"] as const;

export const MarketingItemKindSchema = z.enum(MARKETING_ITEM_KINDS);
export type MarketingItemKind = z.infer<typeof MarketingItemKindSchema>;
export const MarketingItemChannelSchema = z.enum(MARKETING_ITEM_CHANNELS);
export type MarketingItemChannel = z.infer<typeof MarketingItemChannelSchema>;
export const MarketingItemStatusSchema = z.enum(MARKETING_ITEM_STATUSES);
export type MarketingItemStatus = z.infer<typeof MarketingItemStatusSchema>;
export const MarketingItemPathSchema = z.enum(MARKETING_ITEM_PATHS);
export type MarketingItemPath = z.infer<typeof MarketingItemPathSchema>;

/** Why a provider call failed: fixed codes, never the provider's own text. */
export const DELIVERY_FAILURES = ["auth", "rate_limit", "provider", "network"] as const;
export const DeliveryFailureSchema = z.enum(DELIVERY_FAILURES);
export type DeliveryFailure = z.infer<typeof DeliveryFailureSchema>;
const DELIVERY_FAILURE_LABELS: Record<DeliveryFailure, string> = {
  auth: "Reconnect needed",
  rate_limit: "Rate limited",
  provider: "Provider refused",
  network: "Could not reach",
};
/** Fixed owner-facing text for a failure code, shared by the Feed and the Connections view. */
export function deliveryFailureLabel(failure: DeliveryFailure): string {
  return DELIVERY_FAILURE_LABELS[failure];
}

/** A connected destination's opaque id, `<connectionId>:<targetId>`; `connections.ts` makes and splits them. */
export const DESTINATION_ID_MAX_LENGTH = 120;
export const DestinationIdSchema = z.string().min(3).max(DESTINATION_ID_MAX_LENGTH);

export const MARKETING_ITEM_TITLE_MAX_LENGTH = 120;
export const MARKETING_ITEM_BODY_MAX_LENGTH = 4000;
/**
 * The longest LinkedIn post, in characters (code points): what lint holds a
 * draft to and what the Feed's editor and the server allow an owner's edit.
 */
export const LINKEDIN_POST_MAX_LENGTH = 3000;
export const MARKETING_ITEM_RULE_MAX_LENGTH = 300;
export const MARKETING_ITEM_REMOTE_ID_MAX_LENGTH = 200;
export const MARKETING_ITEM_URL_MAX_LENGTH = 500;
/** The owner's own site or a destination: https only, so a model never plants a script or data URL. */
export const HttpsUrlSchema = z
  .string()
  .url()
  .max(MARKETING_ITEM_URL_MAX_LENGTH)
  .refine((url) => url.startsWith("https://"), "Must be an https URL");
export const MARKETING_ITEM_CHECKS_MAX = 10;
export const MARKETING_ITEM_METRICS_MAX = 10;
/** The most items one list or feed section returns, newest first. */
export const MARKETING_ITEMS_LIST_MAX = 100;
export const MARKETING_FEED_SHIPPED_MAX = 50;
/** Scheduled and attended runs a CMO bot may start per day. */
export const MARKETING_RUNS_CAP = 40;

const text = (max: number) => z.string().trim().min(1).max(max);
const count = z.number().int().min(0);
/** CAS version; starts at 1 and bumps on every write. */
export const MarketingItemVersionSchema = z.number().int().min(1);

/** Channels whose rows may carry a URL: the owner's own site, never a third party. */
export const MARKETING_OWN_SITE_CHANNELS = ["site", "cms"] as const;
const OWN_SITE: ReadonlySet<string> = new Set(MARKETING_OWN_SITE_CHANNELS);
export function isOwnSiteChannel(channel: string): boolean {
  return OWN_SITE.has(channel);
}

/** Social networks: their sites ban scripted posting, so items reach them by API or the owner's hands, never the bot's browser. */
export const SOCIAL_CHANNELS = ["x", "linkedin", "reddit", "hacker_news"] as const;
const SOCIAL: ReadonlySet<string> = new Set(SOCIAL_CHANNELS);
export function isSocialChannel(channel: string): boolean {
  return SOCIAL.has(channel);
}

/** A public subreddit as Reddit names it: "r/" and 2 to 21 letters, digits or underscores. */
export const REDDIT_COMMUNITY = /^r\/[A-Za-z0-9_]{2,21}$/;
const HASH = z.string().regex(/^[0-9a-f]{64}$/);

export const MarketingItemCheckSchema = z.object({
  at: IsoDate,
  state: z.enum(["live", "removed", "unknown"]),
});
export type MarketingItemCheck = z.infer<typeof MarketingItemCheckSchema>;

export const MarketingItemMetricsSchema = z.object({
  at: IsoDate,
  source: text(40),
  values: z.record(z.string().max(40), z.number()),
});
export type MarketingItemMetrics = z.infer<typeof MarketingItemMetricsSchema>;

/** What a site fix changes on a page; `marketing.ts` re-exports this same list for the fixes card. */
export const MARKETING_FIX_KINDS = [
  "title",
  "meta",
  "h1",
  "canonical",
  "schema",
  "alt",
  "link",
  "other",
] as const;
export const MARKETING_FIX_VALUE_MAX_LENGTH = 1000;
export const MARKETING_FIX_WHY_MAX_LENGTH = 300;
/** A fix row's change as the card showed it, so it can be previewed as a search result. */
export const MarketingItemFixSchema = z.object({
  kind: z.enum(MARKETING_FIX_KINDS),
  before: text(MARKETING_FIX_VALUE_MAX_LENGTH),
  after: text(MARKETING_FIX_VALUE_MAX_LENGTH),
  why: text(MARKETING_FIX_WHY_MAX_LENGTH).optional(),
});
export type MarketingItemFix = z.infer<typeof MarketingItemFixSchema>;

/** Wire item — never carries userId. Absent optional fields mean "not yet", never null. */
export const MarketingItemSchema = z
  .object({
    id: Id,
    botId: Id,
    kind: MarketingItemKindSchema,
    channel: MarketingItemChannelSchema,
    status: MarketingItemStatusSchema,
    path: MarketingItemPathSchema,
    /** The connected destination of an "api" item; absent for browser and handoff. */
    destinationId: DestinationIdSchema.optional(),
    title: text(MARKETING_ITEM_TITLE_MAX_LENGTH),
    body: text(MARKETING_ITEM_BODY_MAX_LENGTH),
    /** The Space page the body came from, and its revision then; a newer revision makes the item stale. */
    pageId: Id.optional(),
    revision: z.number().int().min(1).optional(),
    /** sha256 of `body`, lowercase hex. */
    bodyHash: HASH,
    /** The card block the owner answered to create it. */
    blockId: z.string().min(1).max(64).optional(),
    /** The community rule the card showed. */
    rule: text(MARKETING_ITEM_RULE_MAX_LENGTH).optional(),
    scheduledFor: IsoDate.optional(),
    /** The destination's own id, in the shape `marketingItemUrl` expects for the channel. */
    remoteId: text(MARKETING_ITEM_REMOTE_ID_MAX_LENGTH).optional(),
    /** Only for "site" and "cms": a page on the owner's own site. */
    url: HttpsUrlSchema.optional(),
    publishedAt: IsoDate.optional(),
    verifiedAt: IsoDate.optional(),
    checks: z.array(MarketingItemCheckSchema).max(MARKETING_ITEM_CHECKS_MAX),
    metrics: z.array(MarketingItemMetricsSchema).max(MARKETING_ITEM_METRICS_MAX),
    estimateCents: count.optional(),
    chargedCents: count.optional(),
    /** Why the last delivery failed; a retry clears it. */
    failure: DeliveryFailureSchema.optional(),
    /** The standing grant it went out under; absent for an item the owner approved. */
    grantId: Id.optional(),
    /** When the owner tapped Post or Publish in the Feed. */
    approvedAt: IsoDate.optional(),
    /** sha256 of the body the bot proposed; differs from `bodyHash` once the owner edited it. */
    proposedHash: HASH.optional(),
    /** Reddit only: the public community it goes to, e.g. "r/SaaS". */
    community: z.string().regex(REDDIT_COMMUNITY).optional(),
    /** Reddit only: the thread or comment it answers, in the channel's remote id shape. */
    inReplyTo: text(MARKETING_ITEM_REMOTE_ID_MAX_LENGTH).optional(),
    /**
     * Why a proposal waits for the owner (`marketing-needs.ts`); absent for a
     * plain proposal. This and the autopilot fields below carry storage
     * bounds only, with no refine: the server sends `needs` only while
     * proposed and `remoteParts` only on x.
     */
    needs: MarketingNeedCodeSchema.optional(),
    /** When the owner last stopped it in Going out. */
    stoppedAt: IsoDate.optional(),
    /** When the owner took it down; a removal a check found leaves it unset. */
    takenDownAt: IsoDate.optional(),
    /** What the X posts actually sent cost, in millicents. */
    chargedMillicents: count.optional(),
    /** An X thread's reply ids after the head (`remoteId`), in order, so it can be taken down. */
    remoteParts: z
      .array(text(MARKETING_ITEM_REMOTE_ID_MAX_LENGTH))
      .max(X_THREAD_PARTS_MAX - 1)
      .optional(),
    /** A site fix's change. Storage bounds only: the server sends it only on kind "fix". */
    fix: MarketingItemFixSchema.optional(),
    version: MarketingItemVersionSchema,
    createdAt: IsoDate,
    updatedAt: IsoDate,
  })
  .refine((item) => !item.url || isOwnSiteChannel(item.channel), {
    message: "Only site and cms items carry a URL",
    path: ["url"],
  })
  .refine((item) => item.community === undefined || item.channel === "reddit", {
    message: "Only reddit items name a community",
    path: ["community"],
  })
  // The same check as marketingItemUrl({ channel: "reddit", remoteId: inReplyTo }) !== null.
  .refine(
    (item) =>
      item.inReplyTo === undefined ||
      (item.channel === "reddit" && redditParts(item.inReplyTo) !== null),
    { message: "Only reddit items answer a thread, by its id", path: ["inReplyTo"] },
  );
export type MarketingItem = z.infer<typeof MarketingItemSchema>;

export const ListMarketingItemsInput = z.object({
  botId: Id,
  status: z
    .array(MarketingItemStatusSchema)
    .min(1)
    .max(MARKETING_ITEM_STATUSES.length)
    .refine((statuses) => new Set(statuses).size === statuses.length, "Statuses must be unique")
    .optional(),
});
export type ListMarketingItemsInput = z.input<typeof ListMarketingItemsInput>;

/** The owner's "I posted it": the destination URL, parsed per channel; CONFLICT on a stale version. */
export const MarkMarketingItemPostedInput = z.object({
  botId: Id,
  id: Id,
  url: text(MARKETING_ITEM_URL_MAX_LENGTH),
  version: MarketingItemVersionSchema,
});
export type MarkMarketingItemPostedInput = z.input<typeof MarkMarketingItemPostedInput>;

/** "Not now": waiting or proposed → skipped. */
export const DismissMarketingItemInput = z.object({
  botId: Id,
  id: Id,
  version: MarketingItemVersionSchema,
});
export type DismissMarketingItemInput = z.input<typeof DismissMarketingItemInput>;

/** "Try again": failed → authorized, and delivery is queued again. CONFLICT on a stale version. */
export const RetryMarketingItemInput = z.object({
  botId: Id,
  id: Id,
  version: MarketingItemVersionSchema,
});
export type RetryMarketingItemInput = z.input<typeof RetryMarketingItemInput>;

/**
 * The owner's Post or Publish in the Feed: a proposed api item → authorized,
 * and delivery is queued. CONFLICT on a stale version.
 */
export const ApproveMarketingItemInput = z.object({
  botId: Id,
  id: Id,
  version: MarketingItemVersionSchema,
});
export type ApproveMarketingItemInput = z.input<typeof ApproveMarketingItemInput>;

/**
 * "Stop" in Going out: an autopilot item → proposed, held "stopped". CONFLICT
 * on a stale version.
 */
export const StopMarketingItemInput = z.object({
  botId: Id,
  id: Id,
  version: MarketingItemVersionSchema,
});
export type StopMarketingItemInput = z.input<typeof StopMarketingItemInput>;

/** "Post now" in Going out: an autopilot item goes out now, as the owner's approval. CONFLICT on a stale version. */
export const PostNowMarketingItemInput = z.object({
  botId: Id,
  id: Id,
  version: MarketingItemVersionSchema,
});
export type PostNowMarketingItemInput = z.input<typeof PostNowMarketingItemInput>;

/**
 * "Take down" on a shipped item: an X post or thread is deleted, a live
 * article goes back to draft. CONFLICT on a stale version.
 */
export const TakeDownMarketingItemInput = z.object({
  botId: Id,
  id: Id,
  version: MarketingItemVersionSchema,
});
export type TakeDownMarketingItemInput = z.input<typeof TakeDownMarketingItemInput>;

/** Why a take down failed: reconnect the account, or the provider refused (or limited) it. */
export const TAKE_DOWN_FAILURES = ["auth", "provider"] as const;
export type TakeDownFailure = (typeof TAKE_DOWN_FAILURES)[number];
export const takeDownErrors = {
  TAKE_DOWN_FAILED: {
    status: 502,
    message: "Couldn’t take it down.",
    data: z.object({ reason: z.enum(TAKE_DOWN_FAILURES) }),
  },
};

/** The owner's edit of a proposed or waiting item that no page backs. CONFLICT on a stale version. */
export const EditMarketingItemInput = z.object({
  botId: Id,
  id: Id,
  version: MarketingItemVersionSchema,
  body: text(MARKETING_ITEM_BODY_MAX_LENGTH),
});
export type EditMarketingItemInput = z.input<typeof EditMarketingItemInput>;

/**
 * Who the Feed's previews show as the author: the product from the brief and
 * the owner's own site. Read fresh on every Feed read; nothing is stored.
 */
export const MarketingFeedBrandSchema = z.object({
  product: text(120).optional(),
  siteUrl: HttpsUrlSchema.optional(),
});
export type MarketingFeedBrand = z.infer<typeof MarketingFeedBrandSchema>;

/**
 * The Feed view: what waits on the owner, what shipped, and how much the bot
 * ran today. Additive only: a bundled desktop renderer reads the fields it
 * knows, so none is ever renamed or removed; older APIs omit the optional ones.
 */
export const MarketingFeedSchema = z.object({
  waiting: z.array(MarketingItemSchema).max(MARKETING_ITEMS_LIST_MAX),
  /** published, draft, removed or failed; newest first. */
  shipped: z.array(MarketingItemSchema).max(MARKETING_FEED_SHIPPED_MAX),
  runsToday: count,
  runsCap: z.number().int().min(1),
  /** Share of authorized items the owner did not edit, 0..1; null before any were authorized. */
  editFreeRate: z.number().min(0).max(1).nullable(),
  /** proposed and waiting items, newest first: what one tap sends or the owner posts. */
  needsYou: z.array(MarketingItemSchema).max(MARKETING_ITEMS_LIST_MAX).optional(),
  /** api items authorized, scheduled or delivering: on their way out. */
  goingOut: z.array(MarketingItemSchema).max(MARKETING_ITEMS_LIST_MAX).optional(),
  brand: MarketingFeedBrandSchema.optional(),
  /** The last weekly review; absent before the first one, or when the stored row is invalid. */
  review: WeeklyReviewSchema.optional(),
  /** The plan that review set for this week; absent likewise. */
  plan: WeeklyPlanSchema.optional(),
});
export type MarketingFeed = z.infer<typeof MarketingFeedSchema>;

const X_ID = /^\d{1,30}$/;
const HN_ID = /^\d{1,20}$/;
const REDDIT_ID = /^[a-z0-9]{1,16}$/;
const LINKEDIN_ID = /^urn:li:(?:activity|share|ugcPost):\d{1,30}$/;
const REPO_ID = /^([\w.-]+)\/([\w.-]+)#(\d{1,10})$/;
const X_HOSTS: ReadonlySet<string> = new Set(["x.com", "twitter.com", "mobile.twitter.com"]);
const LINKEDIN_HOSTS: ReadonlySet<string> = new Set(["linkedin.com"]);

const bare = (host: string) => host.replace(/^www\./, "");

/** The reddit remote id `<postId>` or `<postId>/<commentId>`, split and checked. */
function redditParts(remoteId: string): [string, string | null] | null {
  const [post = "", comment, ...rest] = remoteId.split("/");
  if (rest.length > 0 || !REDDIT_ID.test(post)) return null;
  if (comment !== undefined && !REDDIT_ID.test(comment)) return null;
  return [post, comment ?? null];
}

/**
 * Where an item lives, derived from its channel and remote id; null when
 * nothing public can be derived (video, mail, an unknown id shape). Site and
 * cms items carry their own URL.
 */
export function marketingItemUrl(
  item: Pick<MarketingItem, "channel"> & Partial<Pick<MarketingItem, "remoteId" | "url">>,
): string | null {
  const remoteId = item.remoteId;
  switch (item.channel) {
    case "x":
      return remoteId && X_ID.test(remoteId) ? `https://x.com/i/status/${remoteId}` : null;
    case "linkedin":
      return remoteId && LINKEDIN_ID.test(remoteId)
        ? `https://www.linkedin.com/feed/update/${remoteId}`
        : null;
    case "reddit": {
      const parts = remoteId ? redditParts(remoteId) : null;
      if (!parts) return null;
      const [post, comment] = parts;
      return comment
        ? `https://www.reddit.com/comments/${post}/_/${comment}`
        : `https://www.reddit.com/comments/${post}`;
    }
    case "hacker_news":
      return remoteId && HN_ID.test(remoteId)
        ? `https://news.ycombinator.com/item?id=${remoteId}`
        : null;
    case "repo": {
      const match = remoteId ? REPO_ID.exec(remoteId) : null;
      return match ? `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}` : null;
    }
    case "site":
    case "cms":
      return item.url ?? null;
    case "video":
    case "mail":
      return null;
  }
}

/**
 * The inverse of `marketingItemUrl` for a pasted link: the remote id for x,
 * linkedin, reddit, hacker_news and repo; the URL itself for site and cms
 * (https only, no credentials); null for anything else. Handles in the link
 * are dropped: only the destination's id is kept.
 */
export function parseMarketingItemUrl(channel: MarketingItemChannel, url: string): string | null {
  const raw = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  const host = bare(parsed.hostname.toLowerCase());
  const segments = parsed.pathname.split("/").filter(Boolean);
  switch (channel) {
    case "x": {
      if (!X_HOSTS.has(host)) return null;
      const at = segments.indexOf("status");
      const id = at >= 0 ? segments[at + 1] : undefined;
      return id && X_ID.test(id) ? id : null;
    }
    case "linkedin": {
      if (!LINKEDIN_HOSTS.has(host)) return null;
      if (segments[0] === "feed" && segments[1] === "update") {
        const id = segments[2];
        return id && LINKEDIN_ID.test(id) ? id : null;
      }
      const activity =
        segments[0] === "posts" ? /activity-(\d{1,30})/.exec(segments[1] ?? "") : null;
      return activity ? `urn:li:activity:${activity[1]}` : null;
    }
    case "reddit": {
      if (host === "redd.it") {
        const post = segments[0];
        return post && REDDIT_ID.test(post) ? post : null;
      }
      if (host !== "reddit.com" && !host.endsWith(".reddit.com")) return null;
      const at = segments.indexOf("comments");
      const post = at >= 0 ? segments[at + 1] : undefined;
      if (!post || !REDDIT_ID.test(post)) return null;
      // `/comments/<post>/<slug>/<comment>` or `/comments/<post>/<slug>/comment/<comment>`.
      const after = segments[at + 2] === undefined ? [] : segments.slice(at + 3);
      const comment = after[0] === "comment" ? after[1] : after[0];
      if (comment === undefined) return post;
      return REDDIT_ID.test(comment) ? `${post}/${comment}` : null;
    }
    case "hacker_news": {
      if (host !== "news.ycombinator.com" || segments[0] !== "item") return null;
      const id = parsed.searchParams.get("id");
      return id && HN_ID.test(id) ? id : null;
    }
    case "repo": {
      if (host !== "github.com" || segments[2] !== "pull") return null;
      const [owner, name, , number] = segments;
      const id = owner && name && number ? `${owner}/${name}#${number}` : "";
      return REPO_ID.test(id) ? id : null;
    }
    case "site":
    case "cms":
      return raw.length <= MARKETING_ITEM_URL_MAX_LENGTH ? raw : null;
    case "video":
    case "mail":
      return null;
  }
}
