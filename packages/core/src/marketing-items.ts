import { createHash } from "node:crypto";
import type {
  ItemNeed,
  MarketingCard,
  MarketingFeedBrand,
  MarketingItemStatus,
  MarketingResponse,
  StandingGrantRequest,
  WeeklyPlan,
  WeeklyReview,
  MarketingItem as WireMarketingItem,
  StandingGrant as WireStandingGrant,
} from "@hush/contracts";
import {
  destinationAcceptsChannel,
  HttpsUrlSchema,
  isAutopilotScope,
  isCardGrantScope,
  isOwnSiteChannel,
  isUnpublishProvider,
  MARKETING_FEED_SHIPPED_MAX,
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_REMOTE_ID_MAX_LENGTH,
  MARKETING_ITEM_TITLE_MAX_LENGTH,
  MARKETING_ITEMS_LIST_MAX,
  MARKETING_RUNS_CAP,
  MarketingItemFixSchema,
  MarketingNeedCodeSchema,
  marketingItemUrl,
  parseDestinationId,
  parseMarketingItemUrl,
  REDDIT_COMMUNITY,
  scopeForItem,
  splitXThread,
  WeeklyPlanSchema,
  WeeklyReviewSchema,
  X_THREAD_PARTS_MAX,
} from "@hush/contracts";
import type { AutopilotDeps } from "./autopilot-service.js";
import { endMandate, tripOnStop } from "./autopilot-service.js";
import type { ChatDeps } from "./chat.js";
import { requireBot } from "./chat.js";
import type { ConnectionDeps } from "./connections.js";
import { findConnectedDestination, listConnections, withFreshToken } from "./connections.js";
import type { MarketingItem, Message, Page, StandingGrant } from "./domain.js";
import { DRAFT_LINT_BODY_MAX } from "./draft-lint.js";
import { deliveryReasonOf, TakeDownError } from "./errors.js";
import type { JobQueue } from "./jobs.js";
import type { BotLocks } from "./locks.js";
import { appendVoiceEdit } from "./marketing-answer.js";
import type { Repos } from "./repos.js";
import { MarketingItemConflictError } from "./repos.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Thrown when the item does not exist or belongs to another bot. */
export class MarketingItemNotFoundError extends Error {
  constructor() {
    super("Item not found");
    this.name = "MarketingItemNotFoundError";
  }
}

/** Thrown when an item's status does not allow the requested move. */
export class MarketingItemTransitionError extends Error {
  constructor() {
    super("Item cannot change that way");
    this.name = "MarketingItemTransitionError";
  }
}

/** Thrown when a pasted link is not one of the item's channel. The link is never repeated. */
export class MarketingItemUrlError extends Error {
  constructor() {
    super("That link is not the item's channel");
    this.name = "MarketingItemUrlError";
  }
}

/**
 * The ledger's state machine. Only a receipt moves a row to "published" or
 * "draft" (a CMS draft under a standing grant); a delivery presumed dead
 * whose page moved on goes stale like an authorized one. "scheduled" is an
 * autopilot item waiting in Going out: the gate puts a proposal there, and
 * from there it is claimed for delivery, sent now by the owner (authorized),
 * returned to the owner (proposed), goes stale with its page, or fails
 * before its claim.
 */
const TRANSITIONS: Readonly<Record<MarketingItemStatus, readonly MarketingItemStatus[]>> = {
  proposed: ["waiting", "authorized", "scheduled", "skipped", "expired", "stale"],
  waiting: ["published", "skipped", "expired", "stale"],
  authorized: ["delivering", "published", "failed", "stale", "skipped"],
  delivering: ["published", "draft", "failed", "stale"],
  published: ["removed"],
  failed: ["authorized", "skipped"],
  scheduled: ["delivering", "authorized", "proposed", "stale", "failed"],
  draft: [],
  stale: [],
  expired: [],
  skipped: [],
  removed: [],
};

export function canMarketingItemTransition(
  from: MarketingItemStatus,
  to: MarketingItemStatus,
): boolean {
  return TRANSITIONS[from].includes(to);
}

const PATCH_KEYS = [
  "remoteId",
  "url",
  "publishedAt",
  "verifiedAt",
  "failure",
  "needs",
  "stoppedAt",
  "takenDownAt",
  "chargedMillicents",
  "remoteParts",
] as const;

export type MarketingItemPatch = Partial<Pick<MarketingItem, (typeof PATCH_KEYS)[number]>>;

/**
 * The item after moving to `to`, as a new object; the stored version is left
 * for the repository to bump. A move to "published" or "draft" stamps
 * `publishedAt` unless the patch brings one; a move anywhere but "failed"
 * clears the last failure, and any move clears the count of deliveries that
 * broke before reaching the provider. A hold code (`needs`) lives only on a
 * proposed item: every move drops it, and only a move to "proposed" sets it
 * from the patch. Throws MarketingItemTransitionError.
 */
export function transitionMarketingItem(
  item: MarketingItem,
  to: MarketingItemStatus,
  now: Date,
  patch: MarketingItemPatch = {},
): MarketingItem {
  if (!canMarketingItemTransition(item.status, to)) throw new MarketingItemTransitionError();
  // Left out rather than set undefined: a store that skips undefined would keep the old code.
  const { failure: _cleared, deliveryAttempts: _reset, needs: _held, ...kept } = item;
  const next: MarketingItem = { ...kept, status: to, updatedAt: now };
  for (const key of PATCH_KEYS) {
    const value = patch[key];
    if (value === undefined || (key === "needs" && to !== "proposed")) continue;
    // Each key's type matches the item's; the loop only keeps the spread short.
    (next as Record<typeof key, typeof value>)[key] = value;
  }
  if ((to === "published" || to === "draft") && !next.publishedAt) next.publishedAt = now;
  return next;
}

/**
 * An autopilot item handed back to the owner (A§3.4 "return"): "scheduled" →
 * "proposed" with `needs` as given (absent: no chip), its time dropped so the
 * owner's Post sends it now, its `grantId` kept. Throws
 * MarketingItemTransitionError for any other status.
 */
export function returnMarketingItem(
  item: MarketingItem,
  now: Date,
  needs?: ItemNeed,
): MarketingItem {
  const { scheduledFor: _dropped, ...rest } = transitionMarketingItem(
    item,
    "proposed",
    now,
    needs ? { needs } : {},
  );
  return rest;
}

/** When the liveness checks run, after `publishedAt`; three in all. */
export const MARKETING_CHECK_DELAYS_MS: readonly number[] = [DAY_MS, 7 * DAY_MS, 30 * DAY_MS];
/** A late check never doubles up with the next one: at least this long apart. */
const CHECK_MIN_GAP_MS = HOUR_MS;

/**
 * When the item's next liveness check is due: null for anything but a
 * published item with a `publishedAt` that still has checks to come.
 */
export function nextMarketingCheckAt(
  item: Pick<MarketingItem, "status" | "publishedAt" | "checks">,
): Date | null {
  const delay = MARKETING_CHECK_DELAYS_MS[item.checks.length];
  if (item.status !== "published" || !item.publishedAt || delay === undefined) return null;
  const due = item.publishedAt.getTime() + delay;
  const last = item.checks.at(-1);
  return new Date(last ? Math.max(due, last.at.getTime() + CHECK_MIN_GAP_MS) : due);
}

/**
 * How long an authorized api item may sit without a delivery before the scan
 * queues it again: the in-process queue forgets jobs on a restart, and the
 * deliver job is idempotent, so a second enqueue costs nothing. A delivery
 * that broke before reaching the provider rewrites the row, so the next look
 * comes this long after it.
 */
export const MARKETING_DELIVERY_RESCAN_MS = 10 * MINUTE_MS;

/**
 * How long a delivery may stay "delivering" before it is presumed dead (the
 * process stopped mid-call) and tried again under the same idempotency key.
 */
export const DELIVERY_STUCK_MS = 60 * MINUTE_MS;

/**
 * When the scan should next pick the item up: an authorized or scheduled
 * (autopilot) api item's delivery (at `scheduledFor`, or
 * MARKETING_DELIVERY_RESCAN_MS after its last write; after a delivery that
 * broke, never sooner than that, whatever its time), a delivering one's
 * retry once DELIVERY_STUCK_MS passed since its last write (so a crash
 * mid-delivery never leaves it sending for ever), or a published item's next
 * liveness check; null otherwise.
 */
export function nextMarketingScanAt(
  item: Pick<
    MarketingItem,
    | "status"
    | "path"
    | "destinationId"
    | "scheduledFor"
    | "updatedAt"
    | "publishedAt"
    | "checks"
    | "deliveryAttempts"
  >,
): Date | null {
  if (item.path === "api" && item.destinationId) {
    if (item.status === "authorized" || item.status === "scheduled") {
      const rescan = new Date(item.updatedAt.getTime() + MARKETING_DELIVERY_RESCAN_MS);
      if (!item.scheduledFor) return rescan;
      return item.deliveryAttempts && item.scheduledFor < rescan ? rescan : item.scheduledFor;
    }
    if (item.status === "delivering") {
      return new Date(item.updatedAt.getTime() + DELIVERY_STUCK_MS);
    }
  }
  return nextMarketingCheckAt(item);
}

/** How long a proposed or waiting item stays open before the Measure slot expires it. */
export const MARKETING_ITEM_EXPIRY_MS = 7 * DAY_MS;
/** A social post, comment or reply is news for days, not a week: it expires sooner. */
export const MARKETING_POST_EXPIRY_MS = 3 * DAY_MS;

const POST_KINDS: ReadonlySet<string> = new Set(["post", "comment", "reply"]);
const POST_CHANNELS: ReadonlySet<string> = new Set(["x", "linkedin", "reddit"]);

/** How long this item stays open: 3 days for a post on x, linkedin or reddit, 7 for anything else. */
export function marketingItemExpiryMs(item: Pick<MarketingItem, "kind" | "channel">): number {
  return POST_KINDS.has(item.kind) && POST_CHANNELS.has(item.channel)
    ? MARKETING_POST_EXPIRY_MS
    : MARKETING_ITEM_EXPIRY_MS;
}

export function isMarketingItemExpired(
  item: Pick<MarketingItem, "status" | "createdAt" | "kind" | "channel">,
  now: Date,
): boolean {
  return (
    (item.status === "proposed" || item.status === "waiting") &&
    item.createdAt.getTime() + marketingItemExpiryMs(item) <= now.getTime()
  );
}

export function marketingBodyHash(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

/** Stable per card entry, so a replayed decision finds its items instead of doubling them. */
export function marketingItemId(botId: string, blockId: string, entryId: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["hush-marketing-item", botId, blockId, entryId]))
    .digest("hex");
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

/**
 * The ledger rows an owner's decision creates: one per selected publish item
 * (authorize) or fix (apply); none for any other decision. A handoff item
 * waits for the owner's receipt; a browser item is the bot's to post; an api
 * item names the connected destination (the owner's pick, already applied to
 * the snapshot) an adapter delivers it to. An api item without one is handed
 * off; one whose connection turns out not to be connected is downgraded by
 * the caller before it is stored. Given the card as the bot presented it, a
 * publish row keeps the hash of that original body as `proposedHash`. A fix
 * row keeps its change as `fix` (kind, before, after, why), so it can be
 * previewed as a search result; no other row has one.
 */
export function marketingItemsFromResponse(input: {
  botId: string;
  blockId: string;
  response: MarketingResponse;
  now: Date;
  /** The card as presented, before the owner's edits. */
  card?: MarketingCard;
  /**
   * The product Space's sections and fixed pages: an item naming one is
   * stored unbound (no page, no revision), since it is no article page.
   */
  fixedPageIds?: ReadonlySet<string>;
}): MarketingItem[] {
  const { botId, blockId, response, now } = input;
  const bound = (pageId: string | undefined): pageId is string =>
    pageId !== undefined && !input.fixedPageIds?.has(pageId);
  const originals = new Map(
    input.card?.type === "publish" ? input.card.items.map((item) => [item.id, item.body]) : [],
  );
  const base = (entryId: string) => ({
    id: marketingItemId(botId, blockId, entryId),
    botId,
    blockId,
    checks: [],
    metrics: [],
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  if (response.action === "authorize" && response.snapshot.type === "publish") {
    return response.snapshot.items.map((item) => ({
      ...base(item.id),
      kind: item.kind,
      channel: item.channel,
      ...(item.path === "api" && item.destinationId
        ? { status: "authorized" as const, path: "api" as const, destinationId: item.destinationId }
        : item.path === "browser"
          ? { status: "authorized" as const, path: "browser" as const }
          : { status: "waiting" as const, path: "handoff" as const }),
      title: item.title,
      body: item.body,
      bodyHash: marketingBodyHash(item.body),
      ...(originals.has(item.id)
        ? { proposedHash: marketingBodyHash(originals.get(item.id) ?? item.body) }
        : {}),
      ...(bound(item.pageId) ? { pageId: item.pageId } : {}),
      ...(item.revision !== undefined && (!item.pageId || bound(item.pageId))
        ? { revision: item.revision }
        : {}),
      ...(item.rule ? { rule: item.rule } : {}),
      ...(item.scheduledFor ? { scheduledFor: new Date(item.scheduledFor) } : {}),
      ...(item.estimateCents !== undefined ? { estimateCents: item.estimateCents } : {}),
    }));
  }
  if (response.action === "apply" && response.snapshot.type === "fixes") {
    return response.snapshot.fixes.map((fix) => {
      const body = clip(
        `${fix.kind} on ${fix.url}: ${fix.before} → ${fix.after}`,
        MARKETING_ITEM_BODY_MAX_LENGTH,
      );
      return {
        ...base(fix.id),
        kind: "fix",
        channel: "site",
        status: "waiting",
        path: "handoff",
        title: clip(`${fix.kind} on ${fix.url}`, MARKETING_ITEM_TITLE_MAX_LENGTH),
        body,
        bodyHash: marketingBodyHash(body),
        url: fix.url,
        fix: { kind: fix.kind, before: fix.before, after: fix.after, why: fix.why },
      };
    });
  }
  return [];
}

export type MarketingItemDeps = Pick<ChatDeps, "repos" | "now">;

/**
 * An api item that no adapter can carry becomes a handoff the owner posts by
 * hand. Not a transition: it leaves any hold code and Stop behind with the
 * destination.
 */
export function handoffMarketingItem(item: MarketingItem): MarketingItem {
  const { destinationId: _dropped, needs: _held, stoppedAt: _stopped, ...rest } = item;
  return { ...rest, status: "waiting", path: "handoff" };
}

/** Hold codes that lift on their own (A§3.9): the copy behind them already passed the content checks. */
const REGATED_NEEDS: ReadonlySet<string> = new Set<ItemNeed>(["first_post", "paused", "budget"]);

/**
 * A proposal (or an autopilot item in Going out) that follows its page: the
 * body, its hash and the revision become the page's, and so does the title
 * when the item took its title from the page (it reads as `previousTitle`,
 * the page's title before the write); a title the bot chose stays. A rewrite
 * by the bot is its proposal anew; the owner's keeps the bot's original as
 * `proposedHash`, so it counts as an edit. Not a transition: the status, a
 * scheduled item's time and its grant stay. A hold code stays only on a
 * proposal; a code that would lift on its own becomes "check" when the bot
 * rewrote the copy, so code never sends copy no check has read.
 */
function reboundToPage(
  item: MarketingItem,
  page: Pick<Page, "revision" | "body"> & Partial<Pick<Page, "updatedBy" | "title">>,
  now: Date,
  previousTitle?: string,
): MarketingItem {
  const bodyHash = marketingBodyHash(page.body);
  const title = page.title?.trim() ? clip(page.title, MARKETING_ITEM_TITLE_MAX_LENGTH) : null;
  const namedAfterPage =
    previousTitle !== undefined &&
    item.title === clip(previousTitle, MARKETING_ITEM_TITLE_MAX_LENGTH);
  const { needs, ...rest } = item;
  const kept =
    item.status !== "proposed" || !needs
      ? undefined
      : page.updatedBy === "bot" && REGATED_NEEDS.has(needs)
        ? "check"
        : needs;
  return {
    ...rest,
    ...(kept ? { needs: kept } : {}),
    ...(title && namedAfterPage ? { title } : {}),
    body: clip(page.body, MARKETING_ITEM_BODY_MAX_LENGTH),
    bodyHash,
    revision: page.revision,
    proposedHash: page.updatedBy === "bot" ? bodyHash : (item.proposedHash ?? item.bodyHash),
    updatedAt: now,
  };
}

/**
 * Brings the bot's open items that came from `page` at an older revision up
 * to date. A proposal waiting on the owner's tap (proposed) follows the page:
 * its body and revision become the page's. An autopilot item in Going out
 * (scheduled) follows the owner's own edit the same way, keeping its time,
 * and goes stale when the bot rewrote the page: autopilot never sends copy
 * the gate didn't read. Anything further along (waiting on a handoff, or
 * authorized) goes stale: the owner agreed to other copy. Given
 * `previousTitle` (the page's title before the write), an item named after
 * the page takes its new title, so a rename reaches the CMS. Call after any
 * write to a page of the bot's Space. Returns how many moved; a row that
 * changed meanwhile is left alone.
 */
export async function markMarketingItemsStale(
  deps: MarketingItemDeps,
  botId: string,
  page: Pick<Page, "id" | "revision" | "body"> & Partial<Pick<Page, "updatedBy" | "title">>,
  previousTitle?: string,
): Promise<number> {
  const open = await deps.repos.marketingItems.listByBot(botId, {
    status: ["proposed", "waiting", "authorized", "scheduled"],
  });
  let moved = 0;
  for (const item of open) {
    if (item.pageId !== page.id || item.revision === undefined || item.revision >= page.revision)
      continue;
    const now = deps.now();
    const follows =
      page.body.trim() !== "" &&
      (item.status === "proposed" || (item.status === "scheduled" && page.updatedBy === "owner"));
    try {
      await deps.repos.marketingItems.update(
        follows
          ? reboundToPage(item, page, now, previousTitle)
          : transitionMarketingItem(item, "stale", now),
      );
      moved += 1;
    } catch (error) {
      if (!(error instanceof MarketingItemConflictError)) throw error;
    }
  }
  return moved;
}

/** Expires the bot's proposed and waiting items older than their expiry (`marketingItemExpiryMs`). */
export async function expireMarketingItems(
  deps: MarketingItemDeps,
  botId: string,
): Promise<number> {
  const now = deps.now();
  const open = await deps.repos.marketingItems.listByBot(botId, {
    status: ["proposed", "waiting"],
  });
  let moved = 0;
  for (const item of open) {
    if (!isMarketingItemExpired(item, now)) continue;
    try {
      await deps.repos.marketingItems.update(transitionMarketingItem(item, "expired", now));
      moved += 1;
    } catch (error) {
      if (!(error instanceof MarketingItemConflictError)) throw error;
    }
  }
  return moved;
}

/** A thread's reply ids as the wire takes them: at most five, each a short non-blank id. */
function wireRemoteParts(parts: readonly string[]): boolean {
  return (
    parts.length <= X_THREAD_PARTS_MAX - 1 &&
    parts.every(
      (part) => part.trim() !== "" && part.trim().length <= MARKETING_ITEM_REMOTE_ID_MAX_LENGTH,
    )
  );
}

/** A fix row's change as the wire takes it; nothing for any other kind, or a change out of shape. */
function wireFix(item: Pick<MarketingItem, "kind" | "fix">): { fix?: WireMarketingItem["fix"] } {
  if (item.kind !== "fix" || item.fix === undefined) return {};
  const fix = MarketingItemFixSchema.safeParse(item.fix);
  return fix.success ? { fix: fix.data } : {};
}

/** Wire item: dates as ISO strings, unset optionals left out (the schema refuses null). */
export function wireMarketingItem(item: MarketingItem): WireMarketingItem {
  return {
    id: item.id,
    botId: item.botId,
    kind: item.kind,
    channel: item.channel,
    status: item.status,
    path: item.path,
    ...(item.destinationId ? { destinationId: item.destinationId } : {}),
    title: item.title,
    body: item.body,
    ...(item.pageId ? { pageId: item.pageId } : {}),
    ...(item.revision !== undefined ? { revision: item.revision } : {}),
    bodyHash: item.bodyHash,
    ...(item.blockId ? { blockId: item.blockId } : {}),
    ...(item.rule ? { rule: item.rule } : {}),
    ...(item.scheduledFor ? { scheduledFor: item.scheduledFor.toISOString() } : {}),
    ...(item.remoteId ? { remoteId: item.remoteId } : {}),
    ...(item.url ? { url: item.url } : {}),
    ...(item.publishedAt ? { publishedAt: item.publishedAt.toISOString() } : {}),
    ...(item.verifiedAt ? { verifiedAt: item.verifiedAt.toISOString() } : {}),
    checks: item.checks.map((check) => ({ at: check.at.toISOString(), state: check.state })),
    metrics: item.metrics.map((entry) => ({
      at: entry.at.toISOString(),
      source: entry.source,
      values: { ...entry.values },
    })),
    ...(item.estimateCents !== undefined ? { estimateCents: item.estimateCents } : {}),
    ...(item.chargedCents !== undefined ? { chargedCents: item.chargedCents } : {}),
    ...(item.failure ? { failure: item.failure } : {}),
    ...(item.grantId ? { grantId: item.grantId } : {}),
    ...(item.approvedAt ? { approvedAt: item.approvedAt.toISOString() } : {}),
    ...(item.proposedHash ? { proposedHash: item.proposedHash } : {}),
    // Reddit's alone, and only in their shapes: the wire refuses anything else,
    // and one odd row must never fail a whole list or Feed read.
    ...(item.channel === "reddit" && item.community && REDDIT_COMMUNITY.test(item.community)
      ? { community: item.community }
      : {}),
    ...(item.channel === "reddit" &&
    item.inReplyTo &&
    marketingItemUrl({ channel: "reddit", remoteId: item.inReplyTo }) !== null
      ? { inReplyTo: item.inReplyTo }
      : {}),
    // Autopilot's fields, likewise only in valid shapes: a hold code only
    // while proposed, a thread's reply ids only on X and at most five.
    ...(item.status === "proposed" &&
    item.needs &&
    MarketingNeedCodeSchema.safeParse(item.needs).success
      ? { needs: item.needs }
      : {}),
    ...(item.stoppedAt ? { stoppedAt: item.stoppedAt.toISOString() } : {}),
    ...(item.takenDownAt ? { takenDownAt: item.takenDownAt.toISOString() } : {}),
    ...(item.chargedMillicents !== undefined &&
    Number.isInteger(item.chargedMillicents) &&
    item.chargedMillicents >= 0
      ? { chargedMillicents: item.chargedMillicents }
      : {}),
    ...(item.channel === "x" && item.remoteParts && wireRemoteParts(item.remoteParts)
      ? { remoteParts: [...item.remoteParts] }
      : {}),
    // A fix's change only on a fix row, and only in its shape.
    ...wireFix(item),
    version: item.version,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

/** The bot's items, newest first, at most MARKETING_ITEMS_LIST_MAX. Throws BotNotFoundError. */
export async function listMarketingItems(
  deps: Pick<MarketingItemDeps, "repos">,
  input: { userId: string; botId: string; status?: readonly MarketingItemStatus[] },
): Promise<MarketingItem[]> {
  await requireBot(deps, input.userId, input.botId);
  return deps.repos.marketingItems.listByBot(
    input.botId,
    input.status ? { status: input.status } : {},
    MARKETING_ITEMS_LIST_MAX,
  );
}

/** The owner's item at the version they saw. Throws BotNotFoundError, MarketingItemNotFoundError or MarketingItemConflictError. */
async function ownItem(
  deps: Pick<MarketingItemDeps, "repos">,
  input: { userId: string; botId: string; id: string; version: number },
): Promise<MarketingItem> {
  await requireBot(deps, input.userId, input.botId);
  const item = await deps.repos.marketingItems.findById(input.id);
  if (!item || item.botId !== input.botId) throw new MarketingItemNotFoundError();
  if (item.version !== input.version) throw new MarketingItemConflictError();
  return item;
}

/**
 * The owner's "I posted it": the link becomes the item's remote id (or stays
 * the URL for the owner's own site) and a waiting or authorized item is
 * published now, unverified until a check runs. Throws BotNotFoundError,
 * MarketingItemNotFoundError, MarketingItemConflictError (stale version),
 * MarketingItemUrlError (not the channel's link) or MarketingItemTransitionError.
 */
export async function markMarketingItemPosted(
  deps: MarketingItemDeps,
  input: { userId: string; botId: string; id: string; url: string; version: number },
): Promise<MarketingItem> {
  const item = await ownItem(deps, input);
  const parsed = parseMarketingItemUrl(item.channel, input.url);
  if (!parsed) throw new MarketingItemUrlError();
  if (item.status !== "waiting" && item.status !== "authorized")
    throw new MarketingItemTransitionError();
  const now = deps.now();
  const next = transitionMarketingItem(item, "published", now, {
    ...(isOwnSiteChannel(item.channel) ? { url: parsed } : { remoteId: parsed }),
    publishedAt: now,
  });
  // Never verified by the owner's word: a check confirms it later.
  const { verifiedAt: _unverified, ...unverified } = next;
  return deps.repos.marketingItems.update(unverified);
}

/** "Not now": a waiting or proposed item is skipped. Throws as markMarketingItemPosted does. */
export async function dismissMarketingItem(
  deps: MarketingItemDeps,
  input: { userId: string; botId: string; id: string; version: number },
): Promise<MarketingItem> {
  const item = await ownItem(deps, input);
  if (item.status !== "waiting" && item.status !== "proposed")
    throw new MarketingItemTransitionError();
  return deps.repos.marketingItems.update(transitionMarketingItem(item, "skipped", deps.now()));
}

/** Queues the adapter delivery of an api item; now, or at `scheduledFor` when that is ahead. */
export async function enqueueMarketingDelivery(
  jobs: Pick<JobQueue, "enqueue"> | null | undefined,
  item: Pick<MarketingItem, "id" | "botId" | "scheduledFor">,
  now: Date,
): Promise<void> {
  if (!jobs) return;
  const runAt =
    item.scheduledFor && item.scheduledFor.getTime() > now.getTime()
      ? item.scheduledFor
      : undefined;
  await jobs.enqueue("publish.deliver", { botId: item.botId, itemId: item.id }, runAt);
}

/**
 * "Try again": a failed api item is authorized once more, its failure
 * cleared, and its delivery queued again. An item autopilot sent goes again
 * as the owner's own tap (`approvedAt`), as Post now does: it skips the
 * gate's spacing and fee check, so it never reads or counts as autopilot's.
 * Throws BotNotFoundError, MarketingItemNotFoundError,
 * MarketingItemConflictError (stale version) or MarketingItemTransitionError
 * (not a failed api item).
 */
export async function retryMarketingItem(
  deps: MarketingItemDeps & { jobs?: Pick<JobQueue, "enqueue"> | null },
  input: { userId: string; botId: string; id: string; version: number },
): Promise<MarketingItem> {
  const item = await ownItem(deps, input);
  if (item.status !== "failed" || item.path !== "api" || !item.destinationId)
    throw new MarketingItemTransitionError();
  const now = deps.now();
  const grant =
    item.grantId && !item.approvedAt
      ? await deps.repos.standingGrants.findById(item.botId, item.grantId)
      : null;
  const mandated = grant !== null && isAutopilotScope(grant.scope);
  const saved = await deps.repos.marketingItems.update({
    ...transitionMarketingItem(item, "authorized", now),
    ...(mandated ? { approvedAt: now } : {}),
  });
  await enqueueMarketingDelivery(deps.jobs, saved, now);
  return saved;
}

/**
 * The owner's Stop in Going out: an autopilot item (scheduled) goes back to
 * Needs you, held "stopped", its time dropped (Post then sends it now) and
 * its grant kept. A third Stop under one mandate within a week sends the
 * channel back to Ask (`tripOnStop`). Nothing to undo: the item is there to
 * Post. Throws BotNotFoundError, MarketingItemNotFoundError,
 * MarketingItemConflictError (stale version) or MarketingItemTransitionError
 * (not in Going out under autopilot).
 */
export async function stopMarketingItem(
  deps: AutopilotDeps,
  input: { userId: string; botId: string; id: string; version: number },
): Promise<MarketingItem> {
  const item = await ownItem(deps, input);
  if (item.status !== "scheduled") throw new MarketingItemTransitionError();
  const now = deps.now();
  const saved = await deps.repos.marketingItems.update({
    ...returnMarketingItem(item, now, "stopped"),
    stoppedAt: now,
  });
  const scope = scopeForItem(saved);
  if (scope) await tripOnStop(deps, input.botId, scope);
  return saved;
}

/**
 * The owner's Post now (Publish now for an article) in Going out: an
 * autopilot item is authorized now as the owner's own approval
 * (`approvedAt`), its time dropped, and its delivery queued at once. A
 * destination no longer connected gives way as for Post. Throws as
 * stopMarketingItem does.
 */
export async function postNowMarketingItem(
  deps: MarketingItemDeps & { jobs?: Pick<JobQueue, "enqueue"> | null },
  input: { userId: string; botId: string; id: string; version: number },
): Promise<MarketingItem> {
  const item = await ownItem(deps, input);
  if (item.status !== "scheduled" || item.path !== "api" || !item.destinationId)
    throw new MarketingItemTransitionError();
  const now = deps.now();
  const destinationId = await approvedDestination(deps, input.userId, item, item.destinationId);
  if (!destinationId) {
    const { scheduledFor: _dropped, ...unscheduled } = handoffMarketingItem(item);
    return deps.repos.marketingItems.update({ ...unscheduled, updatedAt: now });
  }
  const { scheduledFor: _now, ...authorized } = transitionMarketingItem(item, "authorized", now);
  const saved = await deps.repos.marketingItems.update({
    ...authorized,
    destinationId,
    approvedAt: now,
  });
  await enqueueMarketingDelivery(deps.jobs, saved, now);
  return saved;
}

/**
 * Whether the owner can take the item down (A§2.5): a published api item
 * with its receipt, not taken down yet; on X, only when every id of the
 * thread is known (a single post, a full thread's reply ids, or a broken
 * thread's sent ones), so a slice-1 thread is never half deleted; a CMS
 * article only where the provider can unpublish (checked by the caller).
 */
export function canTakeDownMarketingItem(item: MarketingItem): boolean {
  if (item.status !== "published" || item.path !== "api") return false;
  if (!item.destinationId || !item.remoteId || item.takenDownAt) return false;
  if (item.channel === "cms") return true;
  if (item.channel !== "x") return false;
  const posts = splitXThread(item.body).length;
  if (item.remoteParts === undefined) return posts <= 1;
  return item.remoteParts.length === posts - 1 || item.failure === "provider";
}

/**
 * The owner's Take down of a shipped item, under the connection's lock with
 * its token refreshed first: on X, each reply of the thread is deleted from
 * the last, then the head; a live article goes back to draft. Then the item
 * is "removed" with `takenDownAt`, so the removal breaker never trips on it.
 * Fails with TakeDownError: "auth" when the account needs reconnecting (a
 * refused token expires the connection), "provider" for anything else the
 * provider answered, a rate limit included, or no adapter that can. Throws
 * BotNotFoundError, MarketingItemNotFoundError, MarketingItemConflictError
 * (stale version) or MarketingItemTransitionError (nothing to take down: a
 * second take down included).
 */
export async function takeDownMarketingItem(
  deps: MarketingItemDeps & { connections?: ConnectionDeps | null },
  input: { userId: string; botId: string; id: string; version: number },
): Promise<MarketingItem> {
  const item = await ownItem(deps, input);
  if (!canTakeDownMarketingItem(item)) throw new MarketingItemTransitionError();
  const parsed = parseDestinationId(item.destinationId ?? "");
  const connection = parsed
    ? await deps.repos.connections.findById(item.botId, parsed.connectionId)
    : null;
  if (!parsed || !connection) throw new MarketingItemTransitionError();
  if (item.channel === "cms" && !isUnpublishProvider(connection.provider))
    throw new MarketingItemTransitionError();
  const hub = deps.connections ?? null;
  const social = item.channel === "x" ? hub?.providers.social[connection.provider] : undefined;
  const cms = item.channel === "cms" ? hub?.providers.cms[connection.provider] : undefined;
  if (!hub || !(social?.remove || cms?.unpublish)) throw new TakeDownError("provider");
  if (
    !(await findConnectedDestination(hub, {
      botId: item.botId,
      destinationId: item.destinationId ?? "",
    }))
  )
    throw new TakeDownError("auth");
  const remoteId = item.remoteId ?? "";
  try {
    await withFreshToken(hub, connection, async (_row, secret) => {
      if (social?.remove) {
        for (const part of [...(item.remoteParts ?? [])].reverse()) {
          await social.remove({ connection: secret, remoteId: part });
        }
        await social.remove({ connection: secret, remoteId });
      } else if (cms?.unpublish) {
        await cms.unpublish({ connection: secret, destination: parsed.targetId, remoteId });
      }
    });
  } catch (error) {
    throw new TakeDownError(deliveryReasonOf(error) === "auth" ? "auth" : "provider");
  }
  return storeTakenDown(deps, item, deps.now());
}

/**
 * Records a take down that happened: the provider was called, so the ledger
 * must say so even when the row moved meanwhile (a check wrote it). Re-read
 * once on a conflict; a row a check already found removed only gains
 * `takenDownAt`.
 */
async function storeTakenDown(
  deps: Pick<MarketingItemDeps, "repos">,
  item: MarketingItem,
  now: Date,
): Promise<MarketingItem> {
  const mark = (current: MarketingItem): MarketingItem =>
    current.status === "published"
      ? transitionMarketingItem(current, "removed", now, { takenDownAt: now })
      : { ...current, takenDownAt: now, updatedAt: now };
  try {
    return await deps.repos.marketingItems.update(mark(item));
  } catch (error) {
    if (!(error instanceof MarketingItemConflictError)) throw error;
    const current = await deps.repos.marketingItems.findById(item.id);
    if (!current || (current.status !== "published" && current.status !== "removed")) throw error;
    if (current.takenDownAt) return current;
    return deps.repos.marketingItems.update(mark(current));
  }
}

/**
 * The page a page-bound item was drafted from, when the item names both the
 * page and the revision; null for an unbound item, and for a page that is
 * gone. Read in the owner's workspace.
 */
async function boundPage(
  deps: Pick<MarketingItemDeps, "repos">,
  userId: string,
  item: MarketingItem,
): Promise<{ bound: boolean; page: Page | null }> {
  if (!item.pageId || item.revision === undefined) return { bound: false, page: null };
  const team = await deps.repos.teams.findByOwnerId(userId);
  const page = team ? await deps.repos.pages.findById(team.id, item.pageId) : null;
  return { bound: true, page };
}

/**
 * A proposal past its expiry, marked expired on the owner's tap: the Measure
 * slot expires items lazily, so a tap may reach one first. Throws
 * MarketingItemTransitionError when it was; returns quietly otherwise.
 */
async function refuseExpired(
  deps: MarketingItemDeps,
  item: MarketingItem,
  now: Date,
): Promise<void> {
  if (!isMarketingItemExpired(item, now)) return;
  await deps.repos.marketingItems.update(transitionMarketingItem(item, "expired", now));
  throw new MarketingItemTransitionError();
}

/**
 * Where an approved item goes: the destination it names, while that is
 * connected and carries the channel; otherwise (after a reconnect, the old
 * connection is gone) the one connected destination that carries it. Null
 * when there is none, or several to choose between: the owner posts it.
 */
async function approvedDestination(
  deps: Pick<MarketingItemDeps, "repos" | "now">,
  userId: string,
  item: Pick<MarketingItem, "botId" | "channel">,
  destinationId: string,
): Promise<string | null> {
  const named = await findConnectedDestination(deps, { botId: item.botId, destinationId });
  if (named && destinationAcceptsChannel(named.destination, item.channel)) return destinationId;
  const { destinations } = await listConnections(deps, { userId, botId: item.botId });
  const carriers = destinations.filter((each) => destinationAcceptsChannel(each, item.channel));
  return carriers.length === 1 ? (carriers[0]?.id ?? null) : null;
}

/**
 * The owner's Post or Publish in the Feed: a proposed api item is
 * authorized, `approvedAt` stamped, and its delivery queued (now, or at its
 * `scheduledFor`). A destination that is no longer connected, or cannot carry
 * the channel, gives way to the one connected destination that can (a
 * reconnect makes a new connection); with none, or several, the item goes to
 * the owner instead (waiting, handoff). A proposal past its expiry is marked
 * expired and refused. A page-bound item whose page moved on without it
 * follows the page now and is refused as changed
 * (the owner sees the new copy before a tap sends it); one whose page went or
 * was emptied is marked stale and refused. Throws BotNotFoundError,
 * MarketingItemNotFoundError, MarketingItemConflictError (stale version, or
 * the page moved on) or MarketingItemTransitionError.
 */
export async function approveMarketingItem(
  deps: MarketingItemDeps & { jobs?: Pick<JobQueue, "enqueue"> | null },
  input: { userId: string; botId: string; id: string; version: number },
): Promise<MarketingItem> {
  const item = await ownItem(deps, input);
  if (item.status !== "proposed" || item.path !== "api" || !item.destinationId)
    throw new MarketingItemTransitionError();
  const now = deps.now();
  await refuseExpired(deps, item, now);
  const { bound, page } = await boundPage(deps, input.userId, item);
  if (bound && page?.revision !== item.revision) {
    if (page && page.body.trim() !== "" && page.revision > (item.revision ?? 0)) {
      await deps.repos.marketingItems.update(reboundToPage(item, page, now));
      throw new MarketingItemConflictError();
    }
    await deps.repos.marketingItems.update(transitionMarketingItem(item, "stale", now));
    throw new MarketingItemTransitionError();
  }
  // Only "not connected" hands the item off; a failed read is an error, never a downgrade.
  const destinationId = await approvedDestination(deps, input.userId, item, item.destinationId);
  if (!destinationId) {
    return deps.repos.marketingItems.update({ ...handoffMarketingItem(item), updatedAt: now });
  }
  const saved = await deps.repos.marketingItems.update({
    ...transitionMarketingItem(item, "authorized", now),
    destinationId,
    approvedAt: now,
  });
  await enqueueMarketingDelivery(deps.jobs, saved, now);
  return saved;
}

/**
 * Whether an owner's body fits the item's network as the Feed's editor allows
 * it: X as a thread of at most X_THREAD_PARTS_MAX posts, LinkedIn within its
 * post length. Other channels take any body within the item's cap.
 */
function fitsChannel(channel: MarketingItem["channel"], body: string): boolean {
  if (channel === "x") return splitXThread(body).length <= X_THREAD_PARTS_MAX;
  const max = DRAFT_LINT_BODY_MAX[channel];
  return max === undefined || [...body].length <= max;
}

/**
 * The owner's edit of a proposed or waiting item, or an autopilot item in
 * Going out (scheduled), that no page backs (a page-bound one is edited on
 * its page): the new body and its hash, the bot's original kept as
 * `proposedHash`. A scheduled item stays in Going out with its time and its
 * grant, still stoppable. The edit then notes a line on the Voice page, best
 * effort: a missing page or a failed write never undoes the edit. The same
 * body again changes nothing; a proposal past its expiry is expired instead.
 * Throws BotNotFoundError, MarketingItemNotFoundError,
 * MarketingItemConflictError (stale version) or MarketingItemTransitionError
 * (any other status, a bound or expired item, or a body that is empty, too
 * long, or more than its network takes).
 */
export async function editMarketingItem(
  deps: ChatDeps,
  input: { userId: string; botId: string; id: string; version: number; body: string },
): Promise<MarketingItem> {
  const item = await ownItem(deps, input);
  if (
    (item.status !== "proposed" && item.status !== "waiting" && item.status !== "scheduled") ||
    item.pageId
  )
    throw new MarketingItemTransitionError();
  const body = input.body.trim();
  if (!body || body.length > MARKETING_ITEM_BODY_MAX_LENGTH || !fitsChannel(item.channel, body))
    throw new MarketingItemTransitionError();
  if (body === item.body) return item;
  await refuseExpired(deps, item, deps.now());
  const saved = await deps.repos.marketingItems.update({
    ...item,
    body,
    bodyHash: marketingBodyHash(body),
    proposedHash: item.proposedHash ?? item.bodyHash,
    updatedAt: deps.now(),
  });
  try {
    const bot = await requireBot(deps, input.userId, input.botId);
    await appendVoiceEdit(deps, bot, [
      { channel: item.channel, title: item.title, before: item.body, after: body },
    ]);
  } catch {
    // The edit stands; the Voice note waits for the next one.
  }
  return saved;
}

/**
 * Whether the item went out under a standing grant: it carries the grant's
 * id, a card grant's (drafts) or an autopilot mandate's. A card grant's
 * daily use is counted from them. An item the owner approved on a card
 * carries none; one the owner sent from Going out or after autopilot handed
 * it back keeps its mandate's.
 */
export function isGrantMarketingItem(item: Pick<MarketingItem, "grantId">): boolean {
  return item.grantId !== undefined;
}

/**
 * Whether a CMS delivery goes out as a draft rather than live: an item under
 * any grant but an autopilot `cms_publish` mandate (its grant as read by
 * `item.grantId`; a grant that can't be read counts as a drafts grant, so a
 * missing row never makes an article live). Items with no grant, the owner's
 * and the cards', go live.
 */
export function deliversAsDraft(
  item: Pick<MarketingItem, "grantId">,
  grant: Pick<StandingGrant, "scope"> | null,
): boolean {
  return item.grantId !== undefined && grant?.scope !== "cms_publish";
}

/** Thrown when the grant does not exist or belongs to another bot. */
export class StandingGrantNotFoundError extends Error {
  constructor() {
    super("Grant not found");
    this.name = "StandingGrantNotFoundError";
  }
}

/** Stable per card, so a replayed authorization finds its grant instead of doubling it. */
export function standingGrantId(botId: string, blockId: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["hush-standing-grant", botId, blockId]))
    .digest("hex");
}

/** The grant row an owner's authorization creates; `expiresAt` is `days` after `now`. */
export function standingGrantFromRequest(input: {
  botId: string;
  blockId: string;
  request: StandingGrantRequest;
  now: Date;
}): StandingGrant {
  const { botId, blockId, request, now } = input;
  return {
    id: standingGrantId(botId, blockId),
    botId,
    scope: request.scope,
    destinationId: request.destinationId,
    cap: request.cap,
    expiresAt: new Date(now.getTime() + request.days * DAY_MS),
    createdAt: now,
    revokedAt: null,
  };
}

/** Live: not revoked and not past its expiry. */
export function isStandingGrantActive(
  grant: Pick<StandingGrant, "revokedAt" | "expiresAt">,
  now: Date,
): boolean {
  return grant.revokedAt === null && grant.expiresAt.getTime() > now.getTime();
}

/** The bot's live grants, oldest first. */
export async function activeStandingGrants(
  deps: { repos: Pick<Repos, "standingGrants"> },
  botId: string,
  now: Date,
): Promise<StandingGrant[]> {
  const grants = await deps.repos.standingGrants.listByBot(botId);
  return grants
    .filter((grant) => isStandingGrantActive(grant, now))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
}

/**
 * Wire grant with `usedToday` filled: dates as ISO strings, never a user id.
 * A mandate carries its autopilot fields; a cleared pause is left out.
 */
export function wireStandingGrant(grant: StandingGrant, usedToday?: number): WireStandingGrant {
  return {
    id: grant.id,
    botId: grant.botId,
    scope: grant.scope,
    destinationId: grant.destinationId,
    cap: grant.cap,
    expiresAt: grant.expiresAt.toISOString(),
    createdAt: grant.createdAt.toISOString(),
    revokedAt: grant.revokedAt ? grant.revokedAt.toISOString() : null,
    ...(usedToday !== undefined ? { usedToday } : {}),
    ...(grant.holdMinutes !== undefined ? { holdMinutes: grant.holdMinutes } : {}),
    ...(grant.minGapMinutes !== undefined ? { minGapMinutes: grant.minGapMinutes } : {}),
    ...(grant.feeCapMillicents !== undefined ? { feeCapMillicents: grant.feeCapMillicents } : {}),
    ...(grant.pausedAt ? { pausedAt: grant.pausedAt.toISOString() } : {}),
    ...(grant.pauseReason ? { pauseReason: grant.pauseReason } : {}),
    ...(grant.consentVersion !== undefined ? { consentVersion: grant.consentVersion } : {}),
  };
}

/**
 * The bot's card grants (drafts, pull requests) as the Feed lists them,
 * newest first, with today's use counted from the items made under each.
 * Autopilot mandates are never listed here: they go through `autopilot.*`,
 * so an older renderer never meets a scope it can't name. Throws
 * BotNotFoundError.
 */
export async function listStandingGrants(
  deps: Pick<MarketingItemDeps, "repos" | "now">,
  input: { userId: string; botId: string },
): Promise<WireStandingGrant[]> {
  await requireBot(deps, input.userId, input.botId);
  const now = deps.now();
  const grants = (await deps.repos.standingGrants.listByBot(input.botId)).filter((grant) =>
    isCardGrantScope(grant.scope),
  );
  return Promise.all(
    grants.map(async (grant) =>
      wireStandingGrant(grant, await deps.repos.standingGrants.countUsedToday(grant, now)),
    ),
  );
}

/**
 * The owner's Revoke: ends the grant now, with a targeted write that never
 * touches its other columns; idempotent. On a live autopilot mandate it is
 * the channel's Turn off (under the autopilot lock, its queued items back to
 * the owner with no chip). Returns the grant as stored. Throws
 * BotNotFoundError or StandingGrantNotFoundError.
 */
export async function revokeStandingGrant(
  deps: Pick<MarketingItemDeps, "repos" | "now"> & { locks: BotLocks },
  input: { userId: string; botId: string; id: string },
): Promise<StandingGrant> {
  await requireBot(deps, input.userId, input.botId);
  const grant = await deps.repos.standingGrants.findById(input.botId, input.id);
  if (!grant) throw new StandingGrantNotFoundError();
  if (grant.revokedAt) return grant;
  if (isAutopilotScope(grant.scope)) {
    await endMandate(deps, input.botId, grant.id);
  } else {
    await deps.repos.standingGrants.revoke(input.botId, grant.id, deps.now());
  }
  return (await deps.repos.standingGrants.findById(input.botId, input.id)) ?? grant;
}

/** Statuses the Feed's "Shipped" section shows. */
export const MARKETING_SHIPPED_STATUSES: readonly MarketingItemStatus[] = [
  "published",
  "draft",
  "removed",
  "failed",
];

/**
 * Statuses an api item holds between its authorization and its receipt: the
 * Feed shows these as "Delivering" or "Scheduled" beside what waits on the
 * owner. A browser item in them is the bot's to post and shows nowhere.
 */
export const MARKETING_IN_FLIGHT_STATUSES: readonly MarketingItemStatus[] = [
  "authorized",
  "scheduled",
  "delivering",
];

interface EditCounts {
  authorized: number;
  edited: number;
}

/** Items authorized by the chat's authorize decisions, and how many of them the owner edited. */
function cardEditCounts(messages: readonly Pick<Message, "blocks">[]): EditCounts {
  let authorized = 0;
  let edited = 0;
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.kind !== "marketing" || block.response?.action !== "authorize") continue;
      const { response } = block;
      if (response.snapshot.type !== "publish") continue;
      authorized += response.snapshot.items.length;
      edited += response.edits?.length ?? 0;
    }
  }
  return { authorized, edited };
}

const editFreeShare = ({ authorized, edited }: EditCounts): number | null =>
  authorized === 0 ? null : Math.max(0, authorized - edited) / authorized;

/**
 * The share of authorized items the owner sent out unedited, from the chat's
 * authorize decisions; null before any. Edits apply only to selected items,
 * so each edit counts against exactly one authorized item.
 */
export function authorizedEditFreeRate(
  messages: readonly Pick<Message, "blocks">[],
): number | null {
  return editFreeShare(cardEditCounts(messages));
}

/**
 * The edit-free rate across both ways the owner approves: card decisions,
 * and Feed approvals (an item with `approvedAt` and `proposedHash`, edited
 * when its body no longer hashes to what the bot proposed). Each item is
 * counted once, by id; card items carry no `approvedAt`, so none counts twice.
 */
export function feedEditFreeRate(
  messages: readonly Pick<Message, "blocks">[],
  items: readonly Pick<MarketingItem, "id" | "approvedAt" | "proposedHash" | "bodyHash">[],
): number | null {
  const counts = cardEditCounts(messages);
  const seen = new Set<string>();
  for (const item of items) {
    if (!item.approvedAt || !item.proposedHash || seen.has(item.id)) continue;
    seen.add(item.id);
    counts.authorized += 1;
    if (item.bodyHash !== item.proposedHash) counts.edited += 1;
  }
  return editFreeShare(counts);
}

const PRODUCT_MAX_LENGTH = 120;

/**
 * The owner's own https site, when the wire's own schema takes it; anything
 * else is left out, so one odd site block never fails the whole Feed's read.
 */
function brandSiteUrl(url: string): string | undefined {
  return HttpsUrlSchema.safeParse(url).success ? url : undefined;
}

/**
 * Who the previews show as the author, read from the chat as it stands: the
 * product named on the newest brief card, and the newest site the owner
 * handed the bot. Nothing is stored; either is absent until the chat has one.
 */
export function brandFromMessages(
  messages: readonly Pick<Message, "blocks" | "seq">[],
): MarketingFeedBrand {
  let product: string | undefined;
  let siteUrl: string | undefined;
  const newestFirst = [...messages].sort((a, b) => b.seq - a.seq);
  for (const message of newestFirst) {
    for (const block of [...message.blocks].reverse()) {
      if (!product && block.kind === "marketing" && block.card.type === "brief") {
        const name = block.card.product.trim();
        if (name) product = clip(name, PRODUCT_MAX_LENGTH);
      }
      if (!siteUrl && block.kind === "site") siteUrl = brandSiteUrl(block.url);
    }
    if (product && siteUrl) break;
  }
  return { ...(product ? { product } : {}), ...(siteUrl ? { siteUrl } : {}) };
}

/** The bot's brand as the Feed reads it (`brandFromMessages` over its chat). */
export async function feedBrand(
  deps: { repos: Pick<Repos, "messages"> },
  botId: string,
): Promise<MarketingFeedBrand> {
  return brandFromMessages(await deps.repos.messages.listByBot(botId));
}

export interface MarketingFeedSnapshot {
  /** Exactly as before `needsYou`: waiting items and api items on their way. */
  waiting: MarketingItem[];
  /** Proposed and waiting items, newest first: what one tap sends or the owner posts. */
  needsYou: MarketingItem[];
  /** Api items authorized, scheduled or delivering, newest first. */
  goingOut: MarketingItem[];
  shipped: MarketingItem[];
  runsToday: number;
  runsCap: number;
  editFreeRate: number | null;
  brand: MarketingFeedBrand;
  /** The last weekly review; absent before the first, or when the stored one is invalid. */
  review?: WeeklyReview;
  /** The plan that review set; absent likewise. */
  plan?: WeeklyPlan;
}

/** Midnight of the current UTC day: "today" for a count that no zone is stored for. */
function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

const IN_FLIGHT: ReadonlySet<MarketingItemStatus> = new Set(MARKETING_IN_FLIGHT_STATUSES);

/**
 * The Feed view's one read. `needsYou` holds what waits on the owner (a
 * proposal one tap sends, or a handoff they post, until its expiry),
 * `goingOut` the api items on their way, `brand` who the previews show as the
 * author, `review` and `plan` the growth loop's latest, each read with its
 * schema and left out when absent or invalid (one bad row never fails the
 * Feed). `waiting` stays as older clients read it: waiting items and the api
 * items on their way. Proposals are read on their own, so however many the
 * bot makes they never push an item on its way out of either list.
 * Throws BotNotFoundError.
 */
export async function marketingFeed(
  deps: Pick<MarketingItemDeps, "repos" | "now">,
  input: { userId: string; botId: string },
): Promise<MarketingFeedSnapshot> {
  await requireBot(deps, input.userId, input.botId);
  const repos: Repos = deps.repos;
  const [open, waitingOnOwner, shipped, runsToday, messages, autopilot] = await Promise.all([
    // The read older clients' `waiting` always came from, proposals left out.
    repos.marketingItems.listByBot(
      input.botId,
      { status: ["waiting", ...MARKETING_IN_FLIGHT_STATUSES] },
      MARKETING_ITEMS_LIST_MAX,
    ),
    repos.marketingItems.listByBot(
      input.botId,
      { status: ["proposed", "waiting"] },
      MARKETING_ITEMS_LIST_MAX,
    ),
    repos.marketingItems.listByBot(
      input.botId,
      { status: MARKETING_SHIPPED_STATUSES },
      MARKETING_FEED_SHIPPED_MAX,
    ),
    repos.runs.countByBotSince(input.botId, startOfUtcDay(deps.now())),
    repos.messages.listByBot(input.botId),
    repos.marketingAutopilot.find(input.botId),
  ]);
  const now = deps.now();
  const goingOut = open.filter((item) => item.path === "api" && IN_FLIGHT.has(item.status));
  // Read again here: the wire refuses an invalid value, so one must never reach it.
  const review = WeeklyReviewSchema.safeParse(autopilot?.review);
  const plan = WeeklyPlanSchema.safeParse(autopilot?.plan);
  return {
    waiting: open.filter(
      (item) => item.status === "waiting" || (item.path === "api" && IN_FLIGHT.has(item.status)),
    ),
    // Past its expiry, an item no longer needs the owner, though the Measure slot has yet to mark it.
    needsYou: waitingOnOwner.filter((item) => !isMarketingItemExpired(item, now)),
    goingOut,
    shipped,
    runsToday,
    runsCap: MARKETING_RUNS_CAP,
    editFreeRate: feedEditFreeRate(messages, [...goingOut, ...shipped]),
    brand: brandFromMessages(messages),
    ...(review.success ? { review: review.data } : {}),
    ...(plan.success ? { plan: plan.data } : {}),
  };
}
