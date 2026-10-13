import type {
  Destination,
  MarketingItemChannel,
  MarketingItemKind,
  MarketingItemStatus,
  PlanChannel,
  ScheduleDay,
  WeeklyPlan,
} from "@hush/contracts";
import {
  campaignTag,
  DESTINATION_ID_MAX_LENGTH,
  destinationAcceptsChannel,
  EXPERIMENT_CHANGE_MAX_LENGTH,
  EXPERIMENT_MIN_POSTS,
  IsoDate,
  isOwnSiteChannel,
  isValidTimeZone,
  LINKEDIN_POST_MAX_LENGTH,
  localDateKey,
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_REMOTE_ID_MAX_LENGTH,
  MARKETING_ITEM_RULE_MAX_LENGTH,
  MARKETING_ITEM_STATUSES,
  MARKETING_ITEM_TITLE_MAX_LENGTH,
  MARKETING_ITEM_URL_MAX_LENGTH,
  MARKETING_ITEMS_LIST_MAX,
  MarketingItemStatusSchema,
  marketingItemUrl,
  marketingNeedLabel,
  PLAN_CHANNEL_NAMES,
  PLAN_CHANNELS,
  PLAN_TOPIC_MAX_LENGTH,
  PLAN_TOPICS_MAX,
  parseMarketingItemUrl,
  REDDIT_COMMUNITY,
  REVIEW_LEARNED_MAX_LENGTH,
  REVIEW_OWNER_ASK_MAX_LENGTH,
  scopeForItem,
  splitXThread,
  stripUtm,
  tagOwnLinks,
} from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef, AgentToolResult } from "./agent.js";
import type { Route } from "./autopilot.js";
import { covers, routeProposal } from "./autopilot-service.js";
import type { ChatDeps } from "./chat.js";
import { ensureCmoStructures } from "./cmo-space.js";
import { isCmoSpace, isUnderMedia } from "./cmo-structure.js";
import type { ConnectionDeps } from "./connections.js";
import { findConnectedDestination, listConnections } from "./connections.js";
import type { Bot, MarketingItem, Page, StandingGrant } from "./domain.js";
import {
  daysLeftInWeek,
  planInForce,
  planQuota,
  planSlotDays,
  recordReview,
  reviewFacts,
  reviewWindow,
} from "./growth.js";
import type { JobQueue } from "./jobs.js";
import type { BotLocks } from "./locks.js";
import {
  activeStandingGrants,
  canMarketingItemTransition,
  enqueueMarketingDelivery,
  isMarketingItemExpired,
  marketingBodyHash,
  marketingItemExpiryMs,
  marketingItemId,
  transitionMarketingItem,
} from "./marketing-items.js";
import type { ProposalReview, PublishCard } from "./proposal-review.js";
import type { Repos } from "./repos.js";
import { MarketingItemConflictError } from "./repos.js";
import { useStandingGrant } from "./standing-grants.js";
import { isAllowedUrl } from "./url-policy.js";

/** Items one items_list call returns, newest first. */
export const ITEMS_LIST_MAX = 20;
export const ITEM_NOTE_MAX_LENGTH = 200;

/** What the bot may set itself: only after it posted from its own browser, or gave up. */
export const ITEM_UPDATE_STATUSES = ["published", "failed", "skipped"] as const;

/** The channels propose_post takes: the social posts the owner sends from the Feed or posts by hand. */
export const PROPOSE_POST_CHANNELS = ["x", "linkedin", "reddit"] as const;
export type ProposeChannel = (typeof PROPOSE_POST_CHANNELS)[number] | "cms";

/**
 * How many proposals a channel takes in one of the owner's local days, the
 * playbooks' own numbers: X 3, LinkedIn 1, Reddit 2 (1 per subreddit), and
 * one article; under a live, unpaused mandate the mandate's cap when it is
 * higher (A§3.1). Counted over the bot's proposals, whatever became of them
 * since, except copy that went stale and never went out.
 */
export const PROPOSE_DAILY_LIMITS: Readonly<Record<ProposeChannel, number>> = {
  x: 3,
  linkedin: 1,
  reddit: 2,
  cms: 1,
};
export const PROPOSE_REDDIT_PER_COMMUNITY = 1;
/**
 * How many of a channel's proposals may wait on the owner at once; at this
 * many the channel takes no more until they decide (the digest says "full").
 * An article waits alone. Under a live, unpaused mandate the queue bound
 * (its cap) stands instead.
 */
export const PROPOSE_WAITING_MAX: Readonly<Record<ProposeChannel, number>> = {
  x: 3,
  linkedin: 3,
  reddit: 3,
  cms: 1,
};
const DAY_MS = 86_400_000;
/** Proposals at or above this similarity to a recent one on the channel are refused. */
export const PROPOSE_DUPLICATE_SIMILARITY = 0.6;
/** How far back the duplicate guard looks. */
export const PROPOSE_DUPLICATE_WINDOW_MS = 30 * DAY_MS;

const CHANNEL_NAMES: Readonly<Record<ProposeChannel, string>> = {
  x: "X",
  linkedin: "LinkedIn",
  reddit: "Reddit",
  cms: "articles",
};

/**
 * One of the bot's own proposals: no card block, and the copy it proposed
 * kept (`proposedHash`). Autopilot's scheduled rows are proposals too; a
 * grant's draft carries no proposed copy, so it is not one.
 */
export function isProposal(item: Pick<MarketingItem, "blockId" | "proposedHash">): boolean {
  return !item.blockId && item.proposedHash !== undefined;
}

/**
 * The bot's proposals on `channel` made on `now`'s local day in `timeZone`;
 * stale copy that never went out does not count.
 */
export function proposedOnDay(
  items: readonly MarketingItem[],
  channel: MarketingItemChannel,
  now: Date,
  timeZone: string,
): MarketingItem[] {
  const today = localDateKey(now, timeZone);
  return items.filter(
    (item) =>
      item.channel === channel &&
      isProposal(item) &&
      item.status !== "stale" &&
      localDateKey(item.createdAt, timeZone) === today,
  );
}

/**
 * The bot's proposals on `channel` that still wait on the owner: proposed for
 * their tap, or waiting for their hands, and not yet past their expiry.
 */
export function waitingProposals(
  items: readonly MarketingItem[],
  channel: MarketingItemChannel,
  now: Date,
): MarketingItem[] {
  return items.filter(
    (item) =>
      item.channel === channel &&
      isProposal(item) &&
      (item.status === "proposed" || item.status === "waiting") &&
      !isMarketingItemExpired(item, now),
  );
}

/** A body's words, lowercased, as a set: what the duplicate guard compares. */
function tokens(body: string): Set<string> {
  return new Set(body.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/** Jaccard similarity of two bodies' normalized word sets, 0..1. */
export function bodySimilarity(a: string, b: string): number {
  const left = tokens(a);
  const right = tokens(b);
  if (left.size === 0 && right.size === 0) return 1;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/**
 * The most posts a week plan_review takes per channel, whatever the owner's
 * limits (A§4.2); `planCeiling` holds each channel to the owner's own below.
 */
export const PLAN_REVIEW_WEEKLY_MAX: Readonly<Record<PlanChannel, number>> = {
  x: 35,
  linkedin: 7,
  reddit: 14,
  cms: 7,
};

const ITEM_TOOL_SCHEMAS = {
  items_list: z.object({
    status: z
      .array(MarketingItemStatusSchema)
      .min(1)
      .max(MARKETING_ITEM_STATUSES.length)
      .optional()
      .describe("Only items in these statuses; every status when left out"),
  }),
  item_update: z.object({
    id: z.string().trim().min(1).max(64).describe("An item id from items_list"),
    version: z.number().int().min(1).describe("The item's version from items_list"),
    status: z
      .enum(ITEM_UPDATE_STATUSES)
      .describe("published only after you saw the post live; failed or skipped otherwise"),
    remoteId: z
      .string()
      .trim()
      .min(1)
      .max(MARKETING_ITEM_REMOTE_ID_MAX_LENGTH)
      .optional()
      .describe(
        "The destination's id of what you posted: x status id, reddit <post>[/<comment>], hacker_news item id, linkedin urn, repo owner/name#number",
      ),
    url: z
      .string()
      .trim()
      .url()
      .max(MARKETING_ITEM_URL_MAX_LENGTH)
      .optional()
      .describe("For site and cms items only: the page on the owner's own site"),
    note: z
      .string()
      .trim()
      .min(1)
      .max(ITEM_NOTE_MAX_LENGTH)
      .optional()
      .describe("Why it failed or was skipped; echoed back to you, not stored"),
  }),
  site_snapshot: z.object({
    url: z
      .string()
      .trim()
      .url()
      .max(MARKETING_ITEM_URL_MAX_LENGTH)
      .describe("The site's home page, from the Product brief"),
  }),
  publish_draft: z.object({
    pageId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .describe("The article's page in your Space, written and saved first"),
    title: z
      .string()
      .trim()
      .min(1)
      .max(MARKETING_ITEM_TITLE_MAX_LENGTH)
      .optional()
      .describe("The article's title; the page's title when left out"),
    destinationId: z
      .string()
      .trim()
      .min(1)
      .max(DESTINATION_ID_MAX_LENGTH)
      .optional()
      .describe("Which granted destination; needed only when you hold more than one grant"),
  }),
  propose_post: z.object({
    channel: z.enum(PROPOSE_POST_CHANNELS),
    kind: z.enum(["post", "comment", "reply"]),
    title: z
      .string()
      .trim()
      .min(1)
      .max(MARKETING_ITEM_TITLE_MAX_LENGTH)
      .describe("A short label for your owner; Reddit's post title for a new thread"),
    body: z
      .string()
      .trim()
      .min(1)
      .max(MARKETING_ITEM_BODY_MAX_LENGTH)
      .describe("Exactly what goes out. On X a body over 280 becomes a thread at paragraph breaks"),
    community: z
      .string()
      .trim()
      .regex(REDDIT_COMMUNITY)
      .optional()
      .describe("Reddit only: r/<name>"),
    rule: z
      .string()
      .trim()
      .min(1)
      .max(MARKETING_ITEM_RULE_MAX_LENGTH)
      .optional()
      .describe("Reddit only: the subreddit's self-promotion rule, quoted"),
    inReplyTo: z
      .string()
      .trim()
      .min(1)
      .max(MARKETING_ITEM_URL_MAX_LENGTH)
      .optional()
      .describe("Reddit comment: the thread id from its link, <post> or <post>/<comment>"),
    destinationId: z
      .string()
      .trim()
      .min(1)
      .max(DESTINATION_ID_MAX_LENGTH)
      .optional()
      .describe("Which connected account, when there is more than one"),
    scheduledFor: IsoDate.optional().describe(
      "When it should go out once approved: within the next 3 days",
    ),
  }),
  propose_article: z.object({
    pageId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .describe("The article's page in your Space, written and saved first"),
    title: z
      .string()
      .trim()
      .min(1)
      .max(MARKETING_ITEM_TITLE_MAX_LENGTH)
      .optional()
      .describe("The article's title; the page's title when left out"),
    destinationId: z
      .string()
      .trim()
      .min(1)
      .max(DESTINATION_ID_MAX_LENGTH)
      .optional()
      .describe("Which connected CMS, when there is more than one"),
    scheduledFor: IsoDate.optional().describe(
      "When it should go live once approved: within the next 7 days",
    ),
  }),
  plan_review: z.object({
    learned: z
      .string()
      .trim()
      .min(1)
      .max(REVIEW_LEARNED_MAX_LENGTH)
      .describe("What last week taught, in one line"),
    experiment: z
      .object({ change: z.string().trim().min(1).max(EXPERIMENT_CHANGE_MAX_LENGTH) })
      .nullable()
      .describe("This week's one change on X, or null for none"),
    cadence: z
      .object({
        x: z.number().int().min(0).max(PLAN_REVIEW_WEEKLY_MAX.x).optional(),
        linkedin: z.number().int().min(0).max(PLAN_REVIEW_WEEKLY_MAX.linkedin).optional(),
        reddit: z.number().int().min(0).max(PLAN_REVIEW_WEEKLY_MAX.reddit).optional(),
        cms: z.number().int().min(0).max(PLAN_REVIEW_WEEKLY_MAX.cms).optional(),
      })
      .describe(
        "Posts this week per channel (cms is articles); a channel left out keeps its number",
      ),
    topics: z
      .array(z.string().trim().min(1).max(PLAN_TOPIC_MAX_LENGTH))
      .min(1)
      .max(PLAN_TOPICS_MAX)
      .describe("Up to five topics for the week"),
    ownerAsk: z
      .string()
      .trim()
      .min(1)
      .max(REVIEW_OWNER_ASK_MAX_LENGTH)
      .optional()
      .describe("What only your owner can change, such as a new channel or a higher limit"),
  }),
} as const;

export type ItemToolName = keyof typeof ITEM_TOOL_SCHEMAS;

export function isItemToolName(name: string): name is ItemToolName {
  return Object.hasOwn(ITEM_TOOL_SCHEMAS, name);
}

/**
 * The ledger tools. items_list and site_snapshot go on every CMO run;
 * item_update only where the bot posts itself (attended root runs and
 * scheduled runs with the computer), since it records a receipt;
 * publish_draft only on a scheduled run whose owner granted it drafts at a
 * CMS, since it sends an article out without a card; propose_post and
 * propose_article only on a scheduled root run, which cannot show a card:
 * they put work in the owner's Feed, where it waits for their tap or, under
 * their autopilot, goes out after a wait they can stop; plan_review only on
 * a scheduled root run of the Measure slot while the weekly review is due.
 */
export function itemToolDefs(options: {
  update: boolean;
  drafts?: boolean;
  propose?: boolean;
  planReview?: boolean;
}): AgentToolDef[] {
  return [
    {
      name: "items_list",
      description:
        "List your work ledger: what was proposed, what waits on your owner, what they posted and what you may post yourself. Newest first.",
      inputSchema: ITEM_TOOL_SCHEMAS.items_list,
    },
    ...(options.update
      ? [
          {
            name: "item_update",
            description:
              "Record the receipt for an authorized item you posted from your own browser (status published, with the destination's id), or mark it failed or skipped. Only authorized or delivering browser items; never an item your owner posts by hand or an adapter delivers.",
            inputSchema: ITEM_TOOL_SCHEMAS.item_update,
          },
        ]
      : []),
    {
      name: "site_snapshot",
      description:
        "Queue a crawl of the owner's site, with its search, traffic and web vitals reads; the Site snapshot and Results pages update when they finish. Ask once per run, in the Measure slot.",
      inputSchema: ITEM_TOOL_SCHEMAS.site_snapshot,
    },
    ...(options.drafts
      ? [
          {
            name: "publish_draft",
            description:
              "Send an article page to the CMS as a draft under your owner's standing grant: never live, within the grant's daily cap. Write and save the page first; the item then shows on the Feed with its receipt.",
            inputSchema: ITEM_TOOL_SCHEMAS.publish_draft,
          },
        ]
      : []),
    ...(options.propose
      ? [
          {
            name: "propose_post",
            description:
              "Propose one post for your owner's Feed: they see it as it will appear and send it with one tap, or post it themselves. Under your owner's autopilot it goes out after a wait they can stop; otherwise it waits for their tap. X: kind post, a body over 280 becomes a thread; LinkedIn: kind post; Reddit: community and rule, and inReplyTo for a comment. Copy is checked first; fix what the reasons name. Within the day's limits; never repeat yourself.",
            inputSchema: ITEM_TOOL_SCHEMAS.propose_post,
          },
          {
            name: "propose_article",
            description:
              "Propose a finished article page for your owner's Feed: they publish it to their CMS with one tap, or post it themselves; under their autopilot it goes live after a wait they can stop. Write and save the page first; if the page changes before it goes out, the proposal follows it. One a day.",
            inputSchema: ITEM_TOOL_SCHEMAS.propose_article,
          },
        ]
      : []),
    ...(options.planReview
      ? [
          {
            name: "plan_review",
            description:
              "Record this week's review once, when the digest says it is due: what last week taught, this week's one X experiment or null, each channel's posts for the week (a channel left out keeps its number) and up to five topics. Code keeps the numbers and writes Results, Experiments and Campaign › This week. Only channels in your owner's plan, within their limits; a new channel or a higher limit goes in ownerAsk.",
            inputSchema: ITEM_TOOL_SCHEMAS.plan_review,
          },
        ]
      : []),
  ];
}

/**
 * Takes the jobs a CMO run asks for: the site crawl with its analytics and
 * vitals reads, and a draft's delivery. The API wires its queue, jobs run it.
 */
export type SiteSnapshotQueue = Pick<JobQueue, "enqueue">;

export interface ItemToolDeps {
  repos: Repos;
  now: () => Date;
  /** Null when no queue runs (then site_snapshot says so). */
  jobs: SiteSnapshotQueue | null;
  /** Shared with the hub, so a grant's last daily slot is taken once. */
  locks: BotLocks;
  /** Announces a Space the article check had to heal; absent, the heal goes unannounced. */
  events?: ChatDeps["events"];
  /** The connections hub, for the autopilot gate; absent where none runs. */
  connections?: ConnectionDeps | null;
}

/**
 * The CMS destinations the bot may draft at under a live grant, named as
 * the connection lists them, oldest grant first. Empty when nothing is
 * granted or a grant's connection is gone. A destination under a live
 * cms_publish mandate is left out: there articles go live through the
 * bot's proposals, never as drafts (R18).
 */
export async function draftGrantDestinations(
  deps: Pick<ItemToolDeps, "repos" | "now">,
  botId: string,
): Promise<{ grant: StandingGrant; name: string }[]> {
  const live = await activeStandingGrants(deps, botId, deps.now());
  const mandated = new Set(
    live.filter((grant) => grant.scope === "cms_publish").map((grant) => grant.destinationId),
  );
  const grants = live.filter(
    (grant) => grant.scope === "cms_drafts" && !mandated.has(grant.destinationId),
  );
  const named: { grant: StandingGrant; name: string }[] = [];
  for (const grant of grants) {
    const target = await findConnectedDestination(deps, {
      botId,
      destinationId: grant.destinationId,
    });
    if (target?.destination.kind === "cms") named.push({ grant, name: target.destination.name });
  }
  return named;
}

function text(value: string): AgentToolResult {
  return { parts: [{ type: "text", text: value }] };
}

function failure(message: string): AgentToolResult {
  return { parts: [{ type: "text", text: message }], isError: true };
}

/** One line per item, body left out: the model reads titles, never a wall of copy. */
function itemLine(item: MarketingItem): string {
  const where = item.remoteId ?? item.url ?? marketingItemUrl(item) ?? "-";
  return `${item.id} · v${item.version} · ${item.kind} · ${item.channel} · ${item.status} · ${item.path} · ${item.title} · ${where}`;
}

/** What a run that offers the propose tools hands them. */
export interface ProposeOptions {
  /** The owner's zone, from the slot's schedule: daily limits count their local day. */
  timeZone?: string;
  /**
   * The run's lint and critic over the copy; absent, copy goes in unchecked
   * and never `sure`, so autopilot holds it for the owner (tests).
   */
  review?: (card: PublishCard) => Promise<ProposalReview>;
  /** The Competitors page's names, for the autopilot gate's sensitive screen. */
  competitors?: readonly string[];
  /**
   * The owner's own site's host, from their chat: links to it in an X or
   * LinkedIn post are tagged for their analytics (A§4.1). Absent, nothing is.
   */
  siteHost?: string;
}

export interface ItemToolOptions extends ProposeOptions {
  update?: boolean;
  drafts?: boolean;
  propose?: boolean;
  /** The weekly review is due in this Measure run: plan_review is offered. */
  planReview?: boolean;
}

/**
 * Validates input and runs one ledger tool for the bot; never throws. The
 * update, draft and propose tools are refused unless the run offered them.
 * Results go only to the model, never into events or logs.
 */
export async function executeItemTool(
  deps: ItemToolDeps,
  bot: Pick<Bot, "id" | "userId" | "templateSpaceId">,
  name: ItemToolName,
  input: unknown,
  options: ItemToolOptions = {},
): Promise<AgentToolResult> {
  const parsed = ITEM_TOOL_SCHEMAS[name].safeParse(input ?? {});
  if (!parsed.success) {
    return failure(`Invalid ${name} input: ${parsed.error.issues[0]?.message ?? "bad shape"}`);
  }
  try {
    switch (name) {
      case "items_list": {
        const { status } = parsed.data as z.infer<typeof ITEM_TOOL_SCHEMAS.items_list>;
        const items = await deps.repos.marketingItems.listByBot(
          bot.id,
          status ? { status } : {},
          ITEMS_LIST_MAX,
        );
        if (items.length === 0) return text("No items.");
        return text(
          [
            "id · version · kind · channel · status · path · title · where",
            ...items.map(itemLine),
          ].join("\n"),
        );
      }
      case "item_update": {
        if (!options.update) return failure(`Unknown tool: ${name}`);
        const { id, version, status, remoteId, url, note } = parsed.data as z.infer<
          typeof ITEM_TOOL_SCHEMAS.item_update
        >;
        const item = await deps.repos.marketingItems.findById(id);
        if (!item || item.botId !== bot.id) return failure("Item not found.");
        if (item.version !== version) return failure(changed());
        if (item.status !== "authorized" && item.status !== "delivering") {
          return failure(
            `Only an authorized or delivering item can be updated; this one is ${item.status}.`,
          );
        }
        // An adapter carries an api item: its receipt comes from the provider,
        // never from the model, and a delivery in progress is not its to end.
        if (item.path === "api") {
          return failure("An adapter delivers this item; the receipt comes from the provider.");
        }
        if (!canMarketingItemTransition(item.status, status)) {
          return failure(`A ${item.status} item cannot become ${status}.`);
        }
        if (url && !isOwnSiteChannel(item.channel)) {
          return failure("Only site and cms items take a url; give remoteId instead.");
        }
        const now = deps.now();
        let next: MarketingItem;
        if (status === "published") {
          if (isOwnSiteChannel(item.channel)) {
            if (!url) return failure("A published site or cms item needs its url.");
            next = transitionMarketingItem(item, "published", now, { url, publishedAt: now });
          } else {
            if (!remoteId || marketingItemUrl({ channel: item.channel, remoteId }) === null) {
              return failure(
                `A published ${item.channel} item needs the destination's id in remoteId, in the shape the tool describes.`,
              );
            }
            next = transitionMarketingItem(item, "published", now, { remoteId, publishedAt: now });
          }
        } else {
          next = transitionMarketingItem(item, status, now);
        }
        const saved = await deps.repos.marketingItems.update(next);
        return text(
          `Item ${saved.id} is now ${saved.status} (version ${saved.version}).${note ? ` Noted: ${note}` : ""}`,
        );
      }
      case "site_snapshot": {
        const { url } = parsed.data as z.infer<typeof ITEM_TOOL_SCHEMAS.site_snapshot>;
        if (!deps.jobs) return failure("Site snapshots are unavailable right now.");
        // The job applies the same policy; refusing here tells the model at once.
        if (!isAllowedUrl(url)) return failure("Only public http(s) sites.");
        await deps.jobs.enqueue("site.snapshot", { botId: bot.id, url });
        // The measured reads ride along; each does nothing without its connection.
        await deps.jobs.enqueue("analytics.pull", { botId: bot.id });
        await deps.jobs.enqueue("cwv.pull", { botId: bot.id, url });
        return text("Queued. The Site snapshot page updates when the crawl finishes.");
      }
      case "publish_draft": {
        if (!options.drafts) return failure(`Unknown tool: ${name}`);
        return publishDraft(
          deps,
          bot,
          parsed.data as z.infer<typeof ITEM_TOOL_SCHEMAS.publish_draft>,
        );
      }
      case "propose_post": {
        if (!options.propose) return failure(`Unknown tool: ${name}`);
        const input = parsed.data as ProposePostInput;
        return proposalText(
          await proposeItem(deps, bot, input, options),
          options.timeZone ?? "UTC",
        );
      }
      case "propose_article": {
        if (!options.propose) return failure(`Unknown tool: ${name}`);
        const input = parsed.data as z.infer<typeof ITEM_TOOL_SCHEMAS.propose_article>;
        return proposalText(
          await proposeItem(deps, bot, { ...input, channel: "cms" }, options),
          options.timeZone ?? "UTC",
        );
      }
      case "plan_review": {
        if (!options.planReview) return failure(`Unknown tool: ${name}`);
        return planReview(
          deps,
          bot,
          parsed.data as z.infer<typeof ITEM_TOOL_SCHEMAS.plan_review>,
          options.timeZone ?? "UTC",
        );
      }
    }
  } catch (error) {
    if (error instanceof MarketingItemConflictError) return failure(changed());
    return failure("Your items are unavailable right now. Try again later.");
  }
}

/** How a grant item's body is clipped for the ledger; the page itself is what gets published. */
function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

/**
 * The destination a draft goes to: the one named, or the bot's one granted
 * CMS when none is. A fixed message otherwise.
 */
function draftDestination(
  granted: readonly { grant: StandingGrant; name: string }[],
  destinationId: string | undefined,
): { destinationId: string } | { error: string } {
  if (granted.length === 0) return { error: "Your owner has not granted drafts anywhere." };
  if (destinationId) {
    return granted.some((entry) => entry.grant.destinationId === destinationId)
      ? { destinationId }
      : { error: "No standing grant covers that destination." };
  }
  if (granted.length > 1) {
    return {
      error: `Name the destination: your grants cover ${granted
        .map((entry) => `${entry.name} (${entry.grant.destinationId})`)
        .join(", ")}.`,
    };
  }
  return { destinationId: (granted[0] as { grant: StandingGrant }).grant.destinationId };
}

const NOT_IN_SPACE = "That page is not in your Space. Save the article there first.";
const NOT_UNDER_MEDIA = "Save the article as its own page under Media first.";

/**
 * In a product Space an article is its own page under Media. A page that is
 * not gets one more look after the Space's structure heals (which files a
 * root article page under Media); null when the page may go out. The bot's
 * own template Space is a product Space even before any page marks it.
 */
async function articlePageProblem(
  deps: ItemToolDeps,
  bot: Pick<Bot, "userId" | "templateSpaceId">,
  page: Page,
): Promise<string | null> {
  const pages = await deps.repos.pages.listBySpace(page.teamId, page.spaceId);
  const product = page.spaceId === bot.templateSpaceId || isCmoSpace(page.spaceId, pages);
  if (!product || isUnderMedia(page.spaceId, pages, page.id)) return null;
  await ensureCmoStructures(deps, bot.userId).catch(() => {});
  const healed = await deps.repos.pages.listBySpace(page.teamId, page.spaceId);
  return isUnderMedia(page.spaceId, healed, page.id) ? null : NOT_UNDER_MEDIA;
}

/** The page in the bot's own Space, or null when it is elsewhere or gone. */
async function spacePage(
  deps: Pick<ItemToolDeps, "repos">,
  bot: Pick<Bot, "userId" | "templateSpaceId">,
  pageId: string,
): Promise<Page | null> {
  const team = await deps.repos.teams.findByOwnerId(bot.userId);
  const page = team ? await deps.repos.pages.findById(team.id, pageId) : null;
  if (!page || (bot.templateSpaceId && page.spaceId !== bot.templateSpaceId)) return null;
  return page;
}

/**
 * An article page goes out as a CMS draft under a standing grant: the item
 * is created authorized at the grant's destination, bound to the page's
 * revision, and its delivery queued. Idempotent per page revision; the
 * grant's daily slot is taken under the hub's lock.
 */
async function publishDraft(
  deps: ItemToolDeps,
  bot: Pick<Bot, "id" | "userId" | "templateSpaceId">,
  input: { pageId: string; title?: string; destinationId?: string },
): Promise<AgentToolResult> {
  const chosen = draftDestination(await draftGrantDestinations(deps, bot.id), input.destinationId);
  if ("error" in chosen) return failure(chosen.error);
  const page = await spacePage(deps, bot, input.pageId);
  if (!page) return failure(NOT_IN_SPACE);
  const misplaced = await articlePageProblem(deps, bot, page);
  if (misplaced) return failure(misplaced);
  const id = marketingItemId(
    bot.id,
    `grant:${chosen.destinationId}`,
    `${page.id}:${page.revision}`,
  );
  const existing = await deps.repos.marketingItems.findById(id);
  if (existing) {
    return text(
      `Already sent: item ${existing.id} is ${existing.status} (version ${existing.version}).`,
    );
  }
  const jobs = deps.jobs;
  if (!jobs) return failure("Drafts cannot be delivered right now.");
  const use = await useStandingGrant(
    deps,
    { botId: bot.id, scope: "cms_drafts", destinationId: chosen.destinationId },
    async (grant) => {
      const now = deps.now();
      const item: MarketingItem = {
        id,
        botId: bot.id,
        kind: "article",
        channel: "cms",
        status: "authorized",
        path: "api",
        destinationId: grant.destinationId,
        // The grant's use, and what makes delivery a draft rather than live.
        grantId: grant.id,
        title: clip(input.title ?? page.title, MARKETING_ITEM_TITLE_MAX_LENGTH),
        body: clip(page.body, MARKETING_ITEM_BODY_MAX_LENGTH),
        pageId: page.id,
        revision: page.revision,
        bodyHash: marketingBodyHash(page.body),
        checks: [],
        metrics: [],
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      await deps.repos.marketingItems.create(item);
      await enqueueMarketingDelivery(jobs, item, now);
      return item;
    },
  );
  switch (use.status) {
    case "used":
      return text(`Queued as a draft: item ${use.value.id} (version ${use.value.version}).`);
    case "capped":
      return failure(`The grant's daily cap of ${use.grant.cap} is reached. Try again tomorrow.`);
    case "disconnected":
      return failure("That destination is no longer connected.");
    case "none":
      return failure("Your owner has not granted drafts anywhere.");
  }
}

function changed(): string {
  return "The item changed since you listed it. Call items_list, then try again.";
}

/**
 * Where a proposal goes: the connected destination named (it must be one that
 * takes the channel), the only one, or none (a handoff the owner posts). A
 * fixed message naming the choices when there are several and none is named.
 */
function proposalDestination(
  connected: readonly Destination[],
  destinationId: string | undefined,
  noun: "account" | "destination",
): { destinationId?: string } | { error: string } {
  const choices = () =>
    `Name the ${noun}: ${connected.map((entry) => `${entry.name} (${entry.id})`).join(", ")}.`;
  if (connected.length === 0) return {};
  if (destinationId) {
    return connected.some((entry) => entry.id === destinationId)
      ? { destinationId }
      : { error: choices() };
  }
  if (connected.length > 1) return { error: choices() };
  return { destinationId: (connected[0] as Destination).id };
}

/** The bot's connected destinations that can carry the channel. */
async function connectedFor(
  deps: Pick<ItemToolDeps, "repos" | "now">,
  bot: Pick<Bot, "id" | "userId">,
  channel: MarketingItemChannel,
): Promise<Destination[]> {
  const { destinations } = await listConnections(deps, { userId: bot.userId, botId: bot.id });
  return destinations.filter((entry) => destinationAcceptsChannel(entry, channel));
}

/** The day's limit on the channel, as the model reads it. */
function limitReached(channel: ProposeChannel, limit: number): string {
  return channel === "cms"
    ? `Today's limit for articles is reached (${limit}). Propose no more articles today.`
    : `Today's limit for ${CHANNEL_NAMES[channel]} is reached (${limit}). Propose nothing more on ${CHANNEL_NAMES[channel]} today.`;
}

/** The channel is full of proposals waiting on the owner, as the model reads it. */
function waitingFull(channel: ProposeChannel, waiting: number): string {
  return channel === "cms"
    ? "An article already waits for your owner. Propose no more articles until they decide."
    : `${CHANNEL_NAMES[channel]} is full: ${waiting} wait for your owner. Propose nothing more on ${CHANNEL_NAMES[channel]} until they decide.`;
}

/**
 * Statuses of an item that went out, or is on its way, or failed on the way
 * (the owner's Try again sends it): a page with one is not proposed again.
 */
const SENT_STATUSES: ReadonlySet<MarketingItemStatus> = new Set([
  "authorized",
  "scheduled",
  "delivering",
  "published",
  "draft",
  "failed",
  "removed",
]);

/**
 * A recent item on the channel the body repeats: the newest one at or above
 * PROPOSE_DUPLICATE_SIMILARITY, or null, compared without `utm_*` tags (code
 * adds them, so they never make copy new). `skip` leaves out rows that are
 * the same work (an article's own earlier proposals).
 */
function duplicateOf(
  recent: readonly MarketingItem[],
  body: string,
  skip: (item: MarketingItem) => boolean = () => false,
): MarketingItem | null {
  const plain = stripUtm(body);
  return (
    recent.find(
      (item) =>
        !skip(item) && bodySimilarity(stripUtm(item.body), plain) >= PROPOSE_DUPLICATE_SIMILARITY,
    ) ?? null
  );
}

/** Today's share of the week's plan on one channel. */
export interface PlanAllowance {
  /** The week's number. */
  target: number;
  /** The channel's proposals this local week so far, today's included. */
  done: number;
  /** How many today takes in all, never above the day's own limit. */
  quota: number;
}

/**
 * Today's share of the week's plan on a channel (A§4.3): what the week still
 * needs after the proposals before today (stale copy left out), spread over
 * the slot `days` left from today to Sunday, within `dailyMax`, the day's
 * own limit. Null when the plan sets no number for the channel, or is no
 * longer in force (`planInForce`): then the day's limits stand alone. The
 * plan is the stored one, never a page's text.
 */
export function planAllowance(input: {
  plan: WeeklyPlan | undefined;
  channel: ProposeChannel;
  items: readonly MarketingItem[];
  days: readonly ScheduleDay[];
  now: Date;
  timeZone: string;
  dailyMax: number;
}): PlanAllowance | null {
  const window = reviewWindow(input.now, input.timeZone);
  const target = planInForce(input.plan, window)?.cadence[input.channel];
  if (target === undefined) return null;
  const { today, thisMonday } = window;
  let before = 0;
  let todays = 0;
  for (const item of input.items) {
    if (item.channel !== input.channel || !isProposal(item) || item.status === "stale") continue;
    const day = localDateKey(item.createdAt, input.timeZone);
    if (day < thisMonday || day > today) continue;
    if (day < today) before += 1;
    else todays += 1;
  }
  return {
    target,
    done: before + todays,
    quota: planQuota({
      target,
      done: before,
      daysLeft: daysLeftInWeek(input.days, today),
      dailyMax: input.dailyMax,
    }),
  };
}

/** The allowance from the bot's stored plan and the channel's slot days; null without a plan or a read. */
async function storedAllowance(
  deps: Pick<ItemToolDeps, "repos">,
  botId: string,
  input: Omit<Parameters<typeof planAllowance>[0], "plan" | "days">,
): Promise<PlanAllowance | null> {
  try {
    const [row, schedules] = await Promise.all([
      deps.repos.marketingAutopilot.find(botId),
      deps.repos.schedules.listByBot(botId),
    ]);
    if (!row?.plan) return null;
    return planAllowance({
      ...input,
      plan: row.plan,
      days: planSlotDays(schedules, input.channel),
    });
  } catch {
    // Without the plan, the day's limits stand: they are the owner's anyway.
    return null;
  }
}

/**
 * The post with its links to the owner's own site tagged for their
 * analytics (A§4.1): X and LinkedIn only, `utm_source` the channel and
 * `utm_campaign` the item's campaign tag. Left as written when there is no
 * own link, or the tagged post would no longer fit the channel as written.
 */
function taggedPost(
  channel: ProposeChannel,
  body: string,
  itemId: string,
  host: string | undefined,
): string {
  if (!host || (channel !== "x" && channel !== "linkedin")) return body;
  const tagged = tagOwnLinks(body, { host, source: channel, campaign: campaignTag(itemId) });
  if (tagged === body || tagged.length > MARKETING_ITEM_BODY_MAX_LENGTH) return body;
  const fits =
    channel === "x"
      ? splitXThread(tagged).length === splitXThread(body).length
      : tagged.length <= LINKEDIN_POST_MAX_LENGTH;
  return fits ? tagged : body;
}

const tooClose = (item: MarketingItem, timeZone: string) =>
  `Too close to a post from ${localDateKey(item.createdAt, timeZone)}; say something new.`;

/**
 * Why a proposal's time cannot be kept, for the model; null when it can (or
 * none is given). The time must still be ahead and within the proposal's
 * expiry, 3 days for a post and 7 for an article: past that, the proposal is
 * gone before it could go out.
 */
function scheduleProblem(
  scheduledFor: string | undefined,
  item: Pick<MarketingItem, "kind" | "channel">,
  now: Date,
): string | null {
  if (scheduledFor === undefined) return null;
  const at = Date.parse(scheduledFor);
  const window = marketingItemExpiryMs(item);
  if (at > now.getTime() && at <= now.getTime() + window) return null;
  return `Pick a time within the next ${Math.round(window / DAY_MS)} days.`;
}

/** A send time as the model reads it, on the owner's clock: "Tue 2:30 PM". */
function sendTimeLabel(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: isValidTimeZone(timeZone) ? timeZone : "UTC",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(at)
    .replace(/\s+/g, " ");
}

/**
 * The proposal's text for the model, by where it waits (A§3.2): going out
 * under the owner's autopilot, held for them with its chip, waiting for
 * their tap, or ready for their hands.
 */
function proposed(item: MarketingItem, timeZone: string): string {
  if (item.status === "scheduled" && item.scheduledFor) {
    return `Scheduled ${item.id}; it goes out ${sendTimeLabel(item.scheduledFor, timeZone)} unless your owner stops it.`;
  }
  const chip = item.needs ? marketingNeedLabel(item.needs) : null;
  if (chip) return `Proposed ${item.id}; it waits for your owner (${chip}).`;
  return item.path === "api"
    ? `Proposed ${item.id}; it waits for your owner in the Feed.`
    : `Ready for your owner to post: ${item.id}.`;
}

/**
 * The thread or comment a Reddit reply answers, as Reddit's own id
 * (`<post>` or `<post>/<comment>`); a pasted link is read for it. Null when
 * neither shape holds.
 */
function redditThread(value: string): string | null {
  if (
    value.length <= MARKETING_ITEM_REMOTE_ID_MAX_LENGTH &&
    marketingItemUrl({ channel: "reddit", remoteId: value }) !== null
  ) {
    return value;
  }
  return parseMarketingItemUrl("reddit", value);
}

/** A propose_post input: a post, or a Reddit comment or reply. */
export type ProposePostInput = z.infer<typeof ITEM_TOOL_SCHEMAS.propose_post>;
/** A propose_article input, named by its channel. */
export type ProposeArticleInput = z.infer<typeof ITEM_TOOL_SCHEMAS.propose_article> & {
  channel: "cms";
};
/** One proposal: a post on a social channel, or an article page for the CMS. */
export type ProposalInput = ProposePostInput | ProposeArticleInput;

/**
 * What became of a proposal: a new row (`existing` false), the row that
 * already stands for it ("proposed": the same copy today, or the page's open
 * proposal; "sent": the page already went out or is on its way), or why it
 * was refused, as the model reads it.
 */
export type ProposeResult =
  | { ok: true; item: MarketingItem; existing: false | "proposed" | "sent" }
  | { ok: false; error: string };

/** A proposal once its input is read, before the channel's lock. */
interface ProposalDraft {
  channel: ProposeChannel;
  kind: Extract<MarketingItemKind, "post" | "comment" | "reply" | "article">;
  title: string;
  /** What the row carries: the post as written, or the page clipped to the ledger's bound. */
  body: string;
  /** The full copy the hash and the duplicate guard read. */
  copy: string;
  /** The article's page; absent for a post. */
  page?: Page;
  /** Reddit's rule, community and thread answered, or the article's page and revision. */
  fields: Pick<MarketingItem, "rule" | "community" | "inReplyTo" | "pageId" | "revision">;
}

const refused = (error: string): ProposeResult => ({ ok: false, error });

/**
 * A post's input checked: X and LinkedIn take posts only; Reddit needs its
 * community and rule, and a comment the thread it answers. A fixed message
 * otherwise.
 */
function postDraft(input: ProposePostInput): ProposalDraft | { error: string } {
  const { channel, kind } = input;
  const reddit = channel === "reddit";
  if (!reddit && kind !== "post") {
    return { error: `On ${CHANNEL_NAMES[channel]} propose posts only: kind "post".` };
  }
  if (!reddit && (input.community || input.rule || input.inReplyTo)) {
    return { error: "community, rule and inReplyTo are for Reddit only." };
  }
  let inReplyTo: string | undefined;
  if (reddit) {
    if (!input.community || !input.rule) {
      return {
        error:
          'A Reddit item needs community ("r/<name>") and rule (the subreddit\'s self-promotion rule, quoted).',
      };
    }
    if (kind === "post" && input.inReplyTo) {
      return {
        error: "A new Reddit post answers no thread: leave inReplyTo out, or propose a comment.",
      };
    }
    if (kind !== "post") {
      inReplyTo = input.inReplyTo ? (redditThread(input.inReplyTo) ?? undefined) : undefined;
      if (!inReplyTo) {
        return {
          error:
            "A Reddit comment needs inReplyTo: the thread id from its link, <post> or <post>/<comment>.",
        };
      }
    }
  }
  return {
    channel,
    kind,
    title: input.title,
    body: input.body,
    copy: input.body,
    fields: {
      ...(input.rule ? { rule: input.rule } : {}),
      ...(reddit && input.community ? { community: input.community } : {}),
      ...(inReplyTo ? { inReplyTo } : {}),
    },
  };
}

/**
 * An article's page checked: in the bot's own Space, its own page under
 * Media in a product Space (after the structure heals), and not empty. A
 * fixed message otherwise.
 */
async function articleDraft(
  deps: ItemToolDeps,
  bot: Pick<Bot, "id" | "userId" | "templateSpaceId">,
  input: ProposeArticleInput,
): Promise<ProposalDraft | { error: string }> {
  const page = await spacePage(deps, bot, input.pageId);
  if (!page) return { error: NOT_IN_SPACE };
  const misplaced = await articlePageProblem(deps, bot, page);
  if (misplaced) return { error: misplaced };
  if (!page.body.trim()) return { error: "That page is empty. Write the article first." };
  return {
    channel: "cms",
    kind: "article",
    title: clip(input.title ?? page.title, MARKETING_ITEM_TITLE_MAX_LENGTH),
    body: clip(page.body, MARKETING_ITEM_BODY_MAX_LENGTH),
    copy: page.body,
    page,
    fields: { pageId: page.id, revision: page.revision },
  };
}

/**
 * The one way a bot puts a post or an article into the ledger (R1): the
 * propose_post and propose_article tools, and, later, decided publish cards.
 * A post's input is read first (its channel's kinds; Reddit's community,
 * rule and thread). Then, in R1's order, each refusal a result with the
 * model's words:
 * 1. the destination: the one named, or the only connected one; none, and
 *    always on Reddit, makes a handoff the owner posts;
 * 2. an article's page: in the bot's own Space, its own page under Media
 *    (after the structure heals), and not empty;
 * then, under `propose:{botId}:{channel}`, a replay (the same copy on the
 * same local day, or the same page revision) and an article page's open or
 * sent row resolve to that row, and:
 * 3. the day's limit on `options.timeZone`'s day: PROPOSE_DAILY_LIMITS, or
 *    the mandate's cap when autopilot covers the destination and it is
 *    higher (`covers`), lowered to today's share of the week's plan when the
 *    stored plan sets a number for the channel (`planAllowance`);
 * 4. the waiting cap (PROPOSE_WAITING_MAX), unless covered;
 * 5. the 30-day duplicate guard, `utm_*` tags aside;
 * 6. the time window;
 * 7. Reddit's one per community.
 * The run's review reads the whole copy (an article's page, not the
 * ledger's clip of it). An X or LinkedIn post's links to the owner's site
 * (`options.siteHost`) are then tagged for their analytics, while it still
 * fits; the row's id stays the copy's, so a replay finds it. Then, for an X
 * post or an article at a connected destination:
 * 8. the autopilot gate (`routeProposal`, which takes `autopilot:{botId}`
 *    inside this lock and screens the whole copy too): "auto" creates the
 *    row "scheduled" under the mandate (`grantId`, `scheduledFor`) and
 *    queues its delivery at that time, both before the gate's lock lets go;
 *    "ask" creates it "proposed", with its hold code when it has one;
 *    "refuse" creates nothing. Everything else is created "proposed" for the
 *    owner's tap (api), or "waiting" (handoff). No bot decision ever sets
 *    `approvedAt`.
 *
 * Throws only when the repositories fail (MarketingItemConflictError
 * included), or when an "auto" route comes back without the gate having
 * written its row (then nothing goes out).
 */
export async function proposeItem(
  deps: ItemToolDeps,
  bot: Pick<Bot, "id" | "userId" | "templateSpaceId">,
  input: ProposalInput,
  options: ProposeOptions = {},
): Promise<ProposeResult> {
  // A post's own rules first; then where it goes (1); then an article's page (2).
  const post = input.channel === "cms" ? null : postDraft(input);
  if (post && "error" in post) return refused(post.error);
  const target =
    input.channel === "reddit"
      ? {}
      : proposalDestination(
          await connectedFor(deps, bot, input.channel),
          input.destinationId,
          input.channel === "cms" ? "destination" : "account",
        );
  if ("error" in target) return refused(target.error);
  const draft = input.channel === "cms" ? await articleDraft(deps, bot, input) : post;
  if (!draft || "error" in draft) return refused(draft?.error ?? NOT_IN_SPACE);
  const { channel, kind, title, body, copy, page } = draft;
  const timeZone = options.timeZone ?? "UTC";
  const destinationId = target.destinationId;
  const path = destinationId !== undefined ? ("api" as const) : ("handoff" as const);
  // Only an X post or an article that an adapter carries can go out under a mandate.
  const gated = destinationId !== undefined && scopeForItem({ channel, kind }) !== null;
  return deps.locks.withLock(`propose:${bot.id}:${channel}`, async (): Promise<ProposeResult> => {
    const now = deps.now();
    const bodyHash = marketingBodyHash(copy);
    // A post is one per copy and local day; an article one per page revision.
    const id = page
      ? marketingItemId(bot.id, "propose:cms", `${page.id}:${page.revision}`)
      : marketingItemId(bot.id, `propose:${channel}:${localDateKey(now, timeZone)}`, bodyHash);
    const existing = await deps.repos.marketingItems.findById(id);
    if (existing?.botId === bot.id) return { ok: true, item: existing, existing: "proposed" };
    const recent = await deps.repos.marketingItems.listByBot(
      bot.id,
      { channel, createdSince: new Date(now.getTime() - PROPOSE_DUPLICATE_WINDOW_MS) },
      MARKETING_ITEMS_LIST_MAX,
    );
    if (page) {
      // An open proposal of this page follows it already.
      const open = recent.find(
        (item) =>
          item.pageId === page.id &&
          isProposal(item) &&
          (item.status === "proposed" || item.status === "waiting"),
      );
      if (open) return { ok: true, item: open, existing: "proposed" };
      // A page already out (or on its way) is never sent a second time as a new article.
      const sent = recent.find((item) => item.pageId === page.id && SENT_STATUSES.has(item.status));
      if (sent) return { ok: true, item: sent, existing: "sent" };
    }
    const cover =
      gated && destinationId !== undefined
        ? await covers(deps, { botId: bot.id, channel, destinationId })
        : { covered: false, cap: 0 };
    const dailyMax = cover.covered
      ? Math.max(PROPOSE_DAILY_LIMITS[channel], cover.cap)
      : PROPOSE_DAILY_LIMITS[channel];
    // The week's plan only ever lowers the day's limit, never raises it.
    const allowance = await storedAllowance(deps, bot.id, {
      channel,
      items: recent,
      now,
      timeZone,
      dailyMax,
    });
    const limit = allowance ? Math.min(dailyMax, allowance.quota) : dailyMax;
    const today = proposedOnDay(recent, channel, now, timeZone);
    if (today.length >= limit) return refused(limitReached(channel, limit));
    // Under a mandate the queue bounds the channel, not what waits for the owner.
    if (!cover.covered) {
      const waiting = waitingProposals(recent, channel, now).length;
      if (waiting >= PROPOSE_WAITING_MAX[channel]) return refused(waitingFull(channel, waiting));
    }
    // For an article a stale row is copy that never went out; anything else, this page's own included, counts.
    const twin = duplicateOf(recent, copy, page ? (item) => item.status === "stale" : undefined);
    if (twin) return refused(tooClose(twin, timeZone));
    const late = scheduleProblem(input.scheduledFor, { kind, channel }, now);
    if (late) return refused(late);
    const { community } = draft.fields;
    if (
      channel === "reddit" &&
      today.filter((item) => item.community === community).length >= PROPOSE_REDDIT_PER_COMMUNITY
    ) {
      return refused(
        `Today's limit for ${community} is reached (${PROPOSE_REDDIT_PER_COMMUNITY}). Propose nothing more there today.`,
      );
    }
    // The checks read the whole copy that goes out: an article's page, not the ledger's clip of it.
    const reviewed = await options.review?.({
      type: "publish",
      objective: title,
      items: [
        {
          id: "p1",
          kind,
          channel,
          title,
          body: copy,
          path,
          ...(draft.fields.rule ? { rule: draft.fields.rule } : {}),
          ...(page ? { pageId: page.id, revision: page.revision } : {}),
        },
      ],
    });
    if (reviewed && !reviewed.ok) return refused(reviewed.error);
    // What goes out: a post's own links tagged after every check (A§4.1); the id keeps the copy's.
    const sent = page ? body : taggedPost(channel, body, id, options.siteHost);
    const sentHash = sent === body ? bodyHash : marketingBodyHash(sent);
    const item: MarketingItem = {
      id,
      botId: bot.id,
      kind,
      channel,
      status: path === "api" ? "proposed" : "waiting",
      path,
      ...(destinationId !== undefined ? { destinationId } : {}),
      title,
      body: sent,
      ...draft.fields,
      bodyHash: sentHash,
      proposedHash: sentHash,
      ...(input.scheduledFor ? { scheduledFor: new Date(input.scheduledFor) } : {}),
      checks: [],
      metrics: [],
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    const queued: { item?: MarketingItem } = {};
    const route: Route = gated
      ? await routeProposal(deps, {
          bot,
          // The sensitive screen reads all of it too: a live article is the whole page.
          draft: { ...item, body: page ? copy : sent },
          criticPassed: reviewed?.ok === true && reviewed.sure,
          competitors: options.competitors ?? [],
          // Written before the gate lets go, so no pause, Turn off, re-gate or
          // other proposal slips between the slot it picked and this row.
          onAuto: async (auto) => {
            const scheduled: MarketingItem = {
              ...item,
              status: "scheduled",
              grantId: auto.grant.id,
              scheduledFor: auto.scheduledFor,
            };
            await deps.repos.marketingItems.create(scheduled);
            await enqueueMarketingDelivery(deps.jobs, scheduled, now);
            queued.item = scheduled;
          },
        })
      : { kind: "ask" };
    if (route.kind === "refuse") return refused(route.message);
    // Paused since `covers` looked: not covered after all, so the waiting cap stands.
    if (route.kind === "ask" && route.needs === "paused" && cover.covered) {
      const waiting = waitingProposals(recent, channel, now).length;
      if (waiting >= PROPOSE_WAITING_MAX[channel]) return refused(waitingFull(channel, waiting));
    }
    if (route.kind === "auto") {
      // Only the gate writes a scheduled row; one it did not write never goes out.
      if (!queued.item) throw new Error("Autopilot route without its row");
      return { ok: true, item: queued.item, existing: false };
    }
    const held: MarketingItem = route.needs ? { ...item, needs: route.needs } : item;
    await deps.repos.marketingItems.create(held);
    return { ok: true, item: held, existing: false };
  });
}

const REVIEW_RECORDED = "This week's review is already recorded.";

/**
 * plan_review (A§4.2): the weekly review the Measure run records once a
 * week. Refused, with fixed words, when this week's is recorded already, for
 * a channel outside the owner's plan (their skill is off: the review never
 * adds one, it asks), for a number above the channel's ceiling within the
 * owner's limits (never above a mandate), and for an experiment without X
 * at EXPERIMENT_MIN_POSTS or more this week. Otherwise code records it:
 * the numbers are code's, the pages are written from the stored record.
 */
async function planReview(
  deps: ItemToolDeps,
  bot: Pick<Bot, "id">,
  input: z.infer<typeof ITEM_TOOL_SCHEMAS.plan_review>,
  timeZone: string,
): Promise<AgentToolResult> {
  const facts = await reviewFacts(deps, {
    botId: bot.id,
    timeZone,
    daily: PROPOSE_DAILY_LIMITS,
  });
  if (!facts.due) return failure(REVIEW_RECORDED);
  for (const channel of PLAN_CHANNELS) {
    const count = input.cadence[channel];
    if (count === undefined) continue;
    const name = PLAN_CHANNEL_NAMES[channel];
    const ceiling = facts.ceilings[channel];
    if (ceiling === undefined) return failure(`${name} isn't in your owner's plan; leave it out.`);
    if (count > ceiling) {
      return failure(`${name} takes at most ${ceiling} a week within your owner's limits.`);
    }
  }
  if (input.experiment) {
    const x = input.cadence.x ?? facts.row.plan?.cadence.x;
    const ceiling = facts.ceilings.x;
    if (x === undefined || ceiling === undefined || Math.min(x, ceiling) < EXPERIMENT_MIN_POSTS) {
      return failure(
        `An experiment needs X with at least ${EXPERIMENT_MIN_POSTS} posts this week.`,
      );
    }
  }
  const recorded = await recordReview(deps, { botId: bot.id, facts, decision: input });
  if (!recorded.recorded) return failure(REVIEW_RECORDED);
  return text(
    recorded.pages
      ? "Recorded. Campaign › This week and Results are updated."
      : "Recorded. Some Space pages could not be updated.",
  );
}

/** A proposal's outcome as the propose tools say it to the model. */
function proposalText(result: ProposeResult, timeZone: string): AgentToolResult {
  if (!result.ok) return failure(result.error);
  const { item, existing } = result;
  if (existing === "sent") return text(`Already sent: item ${item.id} is ${item.status}.`);
  if (existing === "proposed") return text(`Already proposed: ${item.id}.`);
  return text(proposed(item, timeZone));
}
