import { createHash } from "node:crypto";
import type { DeliveryFailure, Destination } from "@hush/contracts";
import {
  AI_DISCLOSURE_LINE,
  destinationAcceptsChannel,
  destinationKindForChannel,
  MARKETING_ITEM_REMOTE_ID_MAX_LENGTH,
  MARKETING_ITEM_URL_MAX_LENGTH,
  markdownToHtml,
  parseDestinationId,
  scopeForItem,
  splitXThread,
  X_THREAD_PARTS_MAX,
  xPostMillicents,
} from "@hush/contracts";
import type { AutopilotDeps } from "../autopilot-service.js";
import { autopilotJobDeps, checkAtSend, tripMandate, tripOnFailure } from "../autopilot-service.js";
import type { ConnectionDeps } from "../connections.js";
import { findConnectedDestination, withFreshToken } from "../connections.js";
import type { Connection, MarketingItem, Page } from "../domain.js";
import { DeliveryError, deliveryFailureOf, partialPublishOf } from "../errors.js";
import type {
  Article,
  CmsPublisher,
  FieldMapping,
  SocialPublisher,
} from "../integrations/index.js";
import type { JobDeps, JobPayload } from "../jobs.js";
import type { MarketingItemPatch } from "../marketing-items.js";
import {
  DELIVERY_STUCK_MS,
  deliversAsDraft,
  returnMarketingItem,
  transitionMarketingItem,
} from "../marketing-items.js";
import { MarketingItemConflictError } from "../repos.js";
import type { SecretRef } from "../secret-vault.js";

/** Channels whose provider cannot tell whether an interrupted send went out. */
const UNCONFIRMABLE_CHANNELS: ReadonlySet<string> = new Set(["x", "linkedin"]);

/**
 * Delivers an authorized api item through the owner's connection: a social
 * post to X (a long body as the thread the preview showed) or LinkedIn, an
 * article to a CMS as HTML. An autopilot item (scheduled) is checked first,
 * at its time (`checkAtSend`): it waits, goes back to the owner, moves to a
 * later time, or goes. The item is claimed by a compare-and-set (authorized
 * or scheduled → delivering) before the one provider call, made under the
 * connection's lock with its token refreshed first, and carrying an
 * idempotency key derived from the item id so a retried job never posts
 * twice. It ends published (or draft, under a drafts grant) with the
 * provider's receipt, or failed with a fixed reason code; a thread whose
 * head went out but a later part did not ends published with the head as
 * its receipt and a "provider" failure, so nothing re-posts it. A stale item
 * (its source page moved on) is refused and marked so. A failed mandate item
 * trips the breakers. Nothing here sees a token: adapters read the vault
 * themselves from the opaque ref, and a failure is recorded by its code,
 * never by the provider's words.
 */

/**
 * Deliveries in a row that may break before the provider call (a read that
 * failed) before the item fails with "provider"; each one waits for the
 * ledger scan's next look.
 */
export const DELIVERY_ATTEMPTS_MAX = 3;
const SLUG_MAX_LENGTH = 80;

/** One key per item, so the provider sees a retry as the same post. */
export function deliveryIdempotencyKey(itemId: string): string {
  return createHash("sha256").update(itemId).digest("hex");
}

/**
 * The slug an article publishes under: its title's, numbered when an earlier
 * article of the bot already made the same one. A CMS adapter publishes a
 * slug once (a retry finds the post by it), so two articles with one title
 * must not share it; earlier items keep their place whatever becomes of
 * them, so a retry derives the same slug again.
 */
export async function uniqueArticleSlug(
  deps: Pick<JobDeps, "repos">,
  item: MarketingItem,
): Promise<string> {
  const slug = articleSlug(item.title);
  const earlier = (await deps.repos.marketingItems.listByBot(item.botId)).filter(
    (other) =>
      other.id !== item.id &&
      other.kind === "article" &&
      articleSlug(other.title) === slug &&
      (other.createdAt < item.createdAt ||
        (other.createdAt.getTime() === item.createdAt.getTime() && other.id < item.id)),
  ).length;
  if (earlier === 0) return slug;
  const suffix = `-${earlier + 1}`;
  return `${slug.slice(0, SLUG_MAX_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
}

/** A URL-safe slug from the article's title, for CMSs that want one. */
export function articleSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, "");
  return slug || "article";
}

/** Field ids a CMS commonly uses for each part of an article, in order of preference. */
const FIELD_ALIASES: Record<keyof FieldMapping & string, readonly string[]> = {
  title: ["title", "name", "headline"],
  slug: ["slug", "handle"],
  body: ["body", "content", "post-body", "post_body", "rich-text", "html"],
  summary: ["summary", "excerpt", "description", "post-summary", "meta_description"],
  image: ["image", "main-image", "featured_image", "feature_image", "cover"],
};

/**
 * Which destination field takes each part of an article, matched by the
 * field ids the destination lists; a destination without fields (WordPress,
 * Ghost) maps nothing and the adapter uses its own post shape.
 */
export function defaultFieldMapping(fields: Destination["fields"]): FieldMapping {
  const mapping: FieldMapping = {};
  if (!fields) return mapping;
  const byLowerId = new Map(fields.map((field) => [field.id.toLowerCase(), field.id]));
  for (const [part, aliases] of Object.entries(FIELD_ALIASES) as [
    keyof FieldMapping & string,
    readonly string[],
  ][]) {
    const hit = aliases.find((alias) => byLowerId.has(alias));
    if (hit) mapping[part] = byLowerId.get(hit);
  }
  return mapping;
}

/**
 * Whether the job should touch the item now: an authorized api item with a
 * destination, an autopilot one (scheduled) whose time came, or one whose
 * earlier delivery attempt went quiet long enough to be presumed dead (the
 * idempotency key keeps the retry safe).
 */
export function isDeliverable(item: MarketingItem, now: Date): boolean {
  if (item.path !== "api" || !item.destinationId) return false;
  if (item.status === "authorized") return true;
  if (item.status === "scheduled") {
    return !item.scheduledFor || item.scheduledFor.getTime() <= now.getTime();
  }
  return (
    item.status === "delivering" && item.updatedAt.getTime() + DELIVERY_STUCK_MS <= now.getTime()
  );
}

interface Target {
  connection: Connection;
  destination: Destination;
  /** The provider's own id for the destination: the part after the connection id. */
  targetId: string;
}

/**
 * The connected destination the item names; DeliveryError("auth") when the
 * connection is missing, pending, expired or revoked, or the destination is
 * not one of its own or cannot carry the item's channel.
 */
async function resolveTarget(deps: ConnectionDeps, item: MarketingItem): Promise<Target> {
  const parsed = item.destinationId ? parseDestinationId(item.destinationId) : null;
  const found = parsed
    ? await findConnectedDestination(deps, {
        botId: item.botId,
        destinationId: item.destinationId as string,
      })
    : null;
  if (!parsed || !found || !destinationAcceptsChannel(found.destination, item.channel)) {
    throw new DeliveryError("auth");
  }
  return { ...found, targetId: parsed.targetId };
}

/** The item's source page, or null when it has none. */
async function sourcePage(deps: Pick<JobDeps, "repos">, item: MarketingItem): Promise<Page | null> {
  if (!item.pageId) return null;
  const bot = await deps.repos.bots.findById(item.botId);
  if (!bot) return null;
  const team = await deps.repos.teams.findByOwnerId(bot.userId);
  if (!team) return null;
  return deps.repos.pages.findById(team.id, item.pageId);
}

/** Bound to a page: delivered from it, and stale once it moves on. Needs both the page and the revision read. */
function isPageBound(
  item: MarketingItem,
): item is MarketingItem & { pageId: string; revision: number } {
  return item.pageId !== undefined && item.revision !== undefined;
}

/**
 * A delivery that broke before the provider was called, with an error that
 * names no failure (a read that failed, say): the attempt is counted on the
 * row, whose write puts the scan's next look MARKETING_DELIVERY_RESCAN_MS
 * out (DELIVERY_STUCK_MS for one presumed dead mid-delivery), and the
 * DELIVERY_ATTEMPTS_MAX-th fails the item with "provider", so it never reads
 * as sending for ever. This try reached no provider, so the next is as safe
 * as any retry under the item's idempotency key.
 */
async function recordBrokenAttempt(
  deps: Pick<JobDeps, "repos">,
  item: MarketingItem,
  now: Date,
): Promise<MarketingItem | null> {
  const attempts = (item.deliveryAttempts ?? 0) + 1;
  // Not a transition: no hold code survives it (one lives only on a proposal).
  const { needs: _held, ...counted } = item;
  return store(
    deps,
    attempts >= DELIVERY_ATTEMPTS_MAX
      ? transitionMarketingItem(item, "failed", now, { failure: "provider" })
      : { ...counted, deliveryAttempts: attempts, updatedAt: now },
  );
}

/** Stores the row; null when someone else moved it meanwhile (their write stands). */
async function store(
  deps: Pick<JobDeps, "repos">,
  item: MarketingItem,
): Promise<MarketingItem | null> {
  try {
    return await deps.repos.marketingItems.update(item);
  } catch (error) {
    if (!(error instanceof MarketingItemConflictError)) throw error;
    return null;
  }
}

/**
 * Stores the receipt of a delivery that happened. A row moved meanwhile
 * (a retry of a delivery presumed dead claimed it) is re-read once and,
 * while still delivering, gets the receipt at its current version: the
 * provider was called, so the ledger must say so.
 */
async function storeReceipt(
  deps: Pick<JobDeps, "repos">,
  claimed: MarketingItem,
  receipt: Receipt,
  now: Date,
): Promise<void> {
  const patch: MarketingItemPatch = {
    remoteId: receipt.remoteId,
    ...(receipt.url ? { url: receipt.url } : {}),
    publishedAt: receipt.at,
    ...(receipt.failure ? { failure: receipt.failure } : {}),
    ...(receipt.parts ? { remoteParts: receipt.parts } : {}),
    ...(receipt.chargedMillicents !== undefined
      ? { chargedMillicents: receipt.chargedMillicents }
      : {}),
  };
  try {
    await deps.repos.marketingItems.update(
      transitionMarketingItem(claimed, receipt.status, now, patch),
    );
  } catch (error) {
    if (!(error instanceof MarketingItemConflictError)) throw error;
    const current = await deps.repos.marketingItems.findById(claimed.id);
    if (current?.status !== "delivering") return;
    await store(deps, transitionMarketingItem(current, receipt.status, now, patch));
  }
}

interface Receipt {
  status: "published" | "draft";
  remoteId: string;
  url?: string;
  at: Date;
  /** Set when only part went out: a thread whose head is live. */
  failure?: DeliveryFailure;
  /** An X thread's reply ids that went out after the head, so a take down finds them all. */
  parts?: string[];
  /** What the X posts that went out cost, in millicents. */
  chargedMillicents?: number;
}

/** Only the owner's own https pages are kept; anything else is no receipt URL. */
function receiptUrl(url: string | null | undefined): string | undefined {
  if (!url || url.length > MARKETING_ITEM_URL_MAX_LENGTH) return undefined;
  try {
    return new URL(url).protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

function checkedRemoteId(remoteId: unknown): string {
  if (
    typeof remoteId !== "string" ||
    !remoteId ||
    remoteId.length > MARKETING_ITEM_REMOTE_ID_MAX_LENGTH
  )
    throw new DeliveryError("provider");
  return remoteId;
}

/**
 * The posts a social item goes out as: on X the thread `splitXThread` makes
 * of the body, the same cut the owner's preview showed; elsewhere the body.
 */
export function socialPosts(item: Pick<MarketingItem, "channel" | "body">): {
  text: string;
  parts: string[];
} {
  if (item.channel !== "x") return { text: item.body, parts: [] };
  const [text, ...parts] = splitXThread(item.body);
  if (text === undefined) throw new DeliveryError("provider");
  return { text, parts };
}

/** Reply ids as the ledger keeps them: in order, each a real id, at most a thread's worth. */
function checkedParts(parts: readonly unknown[]): string[] | undefined {
  if (parts.length > X_THREAD_PARTS_MAX - 1) return undefined;
  try {
    return parts.map(checkedRemoteId);
  } catch {
    return undefined;
  }
}

/** What the X posts sent cost: the head and the replies that went out, in millicents. */
function xChargedMillicents(text: string, parts: readonly string[], sent: number): number {
  return parts
    .slice(0, sent)
    .reduce((sum, part) => sum + xPostMillicents(part), xPostMillicents(text));
}

async function publishSocial(
  publisher: SocialPublisher,
  secret: SecretRef,
  item: MarketingItem,
): Promise<Receipt> {
  const { text, parts } = socialPosts(item);
  const result = await publisher.publish({
    connection: secret,
    text,
    ...(parts.length > 0 ? { parts } : {}),
    idempotencyKey: deliveryIdempotencyKey(item.id),
  });
  const remoteParts = parts.length > 0 && result.parts ? checkedParts(result.parts) : undefined;
  // A receipt naming fewer replies than the thread went out in part: say so, and charge what went out.
  const short =
    item.channel === "x" && remoteParts !== undefined && remoteParts.length < parts.length;
  return {
    status: "published",
    remoteId: checkedRemoteId(result.remoteId),
    at: result.at,
    ...(short ? { failure: "provider" as const } : {}),
    ...(remoteParts ? { parts: remoteParts } : {}),
    ...(item.channel === "x"
      ? {
          chargedMillicents: xChargedMillicents(text, parts, remoteParts?.length ?? parts.length),
        }
      : {}),
  };
}

/**
 * The receipt of a thread that broke after its head went out: the head is
 * live, so the item is published under its id, with a "provider" failure,
 * and the replies that did go out as its parts. Null when the error is
 * anything else, or the head's id is not one.
 */
function partialReceipt(error: unknown, item: MarketingItem): Receipt | null {
  const partial = partialPublishOf(error);
  if (!partial) return null;
  try {
    const parts = item.channel === "x" ? checkedParts(partial.parts) : undefined;
    const { text, parts: thread } = socialPosts(item);
    return {
      status: "published",
      remoteId: checkedRemoteId(partial.remoteId),
      at: partial.at,
      failure: "provider",
      ...(parts ? { parts } : {}),
      ...(item.channel === "x"
        ? { chargedMillicents: xChargedMillicents(text, thread, parts?.length ?? 0) }
        : {}),
    };
  } catch {
    return null;
  }
}

async function publishCms(
  publisher: CmsPublisher,
  secret: SecretRef,
  target: Target,
  item: MarketingItem,
  article: Pick<Article, "slug" | "body">,
  draft: boolean,
  now: Date,
): Promise<Receipt> {
  const sent: Article = { title: item.title, ...article };
  const result = await publisher.publish({
    connection: secret,
    destination: target.targetId,
    article: sent,
    mapping: defaultFieldMapping(target.destination.fields),
    status: draft ? "draft" : "publish",
    idempotencyKey: deliveryIdempotencyKey(item.id),
  });
  const url = receiptUrl(result.url);
  return {
    status: draft ? "draft" : "published",
    remoteId: checkedRemoteId(result.remoteId),
    ...(url ? { url } : {}),
    at: now,
  };
}

/** What a delivery needs before its claim: the call to make, where and through which hub, or word that the item is stale. */
type Prepared =
  | { stale: true }
  | { hub: ConnectionDeps; target: Target; publish: (secret: SecretRef) => Promise<Receipt> };

/**
 * Everything before the claim, reads only: the source page, the connected
 * destination and its adapter, and for a CMS the HTML and the slug. Throws
 * DeliveryError for a failure that has a code, anything else for a read that
 * broke.
 */
async function prepareDelivery(deps: JobDeps, item: MarketingItem, now: Date): Promise<Prepared> {
  // A page-bound item carries its page's body as the owner approved it; the
  // page moving on (or going) makes it stale, even one presumed dead mid-delivery.
  const bound = isPageBound(item);
  const page = bound ? await sourcePage(deps, item) : null;
  if (bound && (!page || page.revision !== item.revision)) return { stale: true };
  const hub = deps.connections ?? null;
  if (!hub) throw new DeliveryError("auth");
  const target = await resolveTarget(hub, item);
  const kind = destinationKindForChannel(item.channel);
  const { provider } = target.connection;
  const social = kind === "social" ? hub.providers.social[provider] : undefined;
  const cms = kind === "cms" ? hub.providers.cms[provider] : undefined;
  if (social) return { hub, target, publish: (secret) => publishSocial(social, secret, item) };
  if (!cms) throw new DeliveryError("provider");
  // Live or a draft: only an autopilot mandate for live articles makes a grant's item live.
  const grant = item.grantId
    ? await deps.repos.standingGrants.findById(item.botId, item.grantId)
    : null;
  const draft = deliversAsDraft(item, grant);
  // CMSs take HTML: the article as the owner's preview rendered it, its title
  // said once, with no post drafts kept on its page (`markdownToHtml` leaves
  // them out), and, live, the AI line when the owner turned it on.
  const html = markdownToHtml(page?.body ?? item.body, { dropTitle: item.title });
  const disclose = !draft && (await deps.repos.marketingAutopilot.find(item.botId))?.discloseAi;
  const body = disclose ? `${html}\n${AI_DISCLOSURE_HTML}` : html;
  const slug = await uniqueArticleSlug(deps, item);
  return {
    hub,
    target,
    publish: (secret) => publishCms(cms, secret, target, item, { slug, body }, draft, now),
  };
}

/** The AI line a live article ends with when the owner turned it on: its own last paragraph. */
export const AI_DISCLOSURE_HTML = `<p><em>${AI_DISCLOSURE_LINE}</em></p>`;

export async function publishDeliverJob(deps: JobDeps, payload: JobPayload): Promise<void> {
  if (!payload.itemId) return;
  const item = await deps.repos.marketingItems.findById(payload.itemId);
  if (!item || item.botId !== payload.botId) return;
  const now = deps.now();
  if (!isDeliverable(item, now)) return;
  const autopilot = autopilotJobDeps(deps);
  // A post whose send was cut off mid-call may already be live: X and
  // LinkedIn cannot be asked whether it went out, so it is never sent again
  // on its own. It fails, and the owner checks the account before Retry.
  // (A CMS finds its post by slug, so an article is safe to send again.)
  if (item.status === "delivering" && UNCONFIRMABLE_CHANNELS.has(item.channel)) {
    const failed = await store(
      deps,
      transitionMarketingItem(item, "failed", now, { failure: "network" }),
    );
    if (failed) await tripOnFailure(autopilot, failed, "network", { providerCall: true });
    return;
  }
  // Early for its time: the queue brings it back at scheduledFor.
  if (item.scheduledFor && item.scheduledFor.getTime() > now.getTime()) return;
  // Autopilot's own: the gate looks again at its time, before anything is read.
  if (item.status === "scheduled" && !(await sendsNow(autopilot, item, now))) return;
  let prepared: Prepared;
  try {
    prepared = await prepareDelivery(deps, item, now);
  } catch (error) {
    // Nothing was sent. A failure with a code fails the item straight away; a
    // read that broke is counted, and the scan tries again later.
    const failed =
      error instanceof DeliveryError
        ? await store(deps, transitionMarketingItem(item, "failed", now, { failure: error.reason }))
        : await recordBrokenAttempt(deps, item, now);
    if (failed?.status === "failed" && failed.failure) {
      await tripOnFailure(autopilot, failed, failed.failure, { providerCall: false });
    }
    return;
  }
  if ("stale" in prepared) {
    await store(deps, transitionMarketingItem(item, "stale", now));
    return;
  }
  const { hub, target, publish } = prepared;
  // The claim: only this attempt proceeds from the version it read.
  let claimed: MarketingItem;
  try {
    claimed = await deps.repos.marketingItems.update(
      item.status === "authorized" || item.status === "scheduled"
        ? transitionMarketingItem(item, "delivering", now)
        : { ...item, updatedAt: now },
    );
  } catch (error) {
    if (error instanceof MarketingItemConflictError) return;
    throw error;
  }
  let receipt: Receipt;
  try {
    // Under the connection's lock, token refreshed first: a verify never
    // races this call, and a token the provider refuses expires the row.
    receipt = await withFreshToken(hub, target.connection, (_row, secret) => publish(secret));
  } catch (error) {
    const partial = partialReceipt(error, claimed);
    if (!partial) {
      const failure = deliveryFailureOf(error);
      const failed = await store(
        deps,
        transitionMarketingItem(claimed, "failed", now, { failure }),
      );
      if (failed) await tripOnFailure(autopilot, failed, failure, { providerCall: true });
      return;
    }
    receipt = partial;
  }
  await storeReceipt(deps, claimed, receipt, now);
}

/**
 * Applies the send-time check to an autopilot item that fell due: true when
 * it goes now. Otherwise it is left as it is (no hub), handed back to the
 * owner (tripping the breaker the check names), or moved to its later time,
 * where the scan picks it up again.
 */
async function sendsNow(deps: AutopilotDeps, item: MarketingItem, now: Date): Promise<boolean> {
  const decision = await checkAtSend(deps, item, now);
  switch (decision.kind) {
    case "send":
      return true;
    case "wait":
      return false;
    case "reschedule":
      await store(deps, { ...item, scheduledFor: decision.scheduledFor, updatedAt: now });
      return false;
    case "return": {
      await store(deps, returnMarketingItem(item, now, decision.needs));
      const scope = scopeForItem(item);
      if (decision.trip && scope) {
        await tripMandate(deps, { botId: item.botId, scope, reason: decision.trip });
      }
      return false;
    }
  }
}
