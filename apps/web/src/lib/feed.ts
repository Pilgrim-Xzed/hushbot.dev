import type {
  Destination,
  MarketingFeed,
  MarketingItem,
  MarketingItemStatus,
} from "@hush/contracts";
import {
  isOwnSiteChannel,
  isUnpublishProvider,
  isValidTimeZone,
  LINKEDIN_POST_MAX_LENGTH,
  localDateKey,
  MARKETING_FEED_SHIPPED_MAX,
  MARKETING_ITEMS_LIST_MAX,
  splitXThread,
  X_THREAD_PARTS_MAX,
  xThreadCents,
} from "@hush/contracts";
import { inFlight } from "./connections";
import type { PostPlatform } from "./post-preview";
import { xThread } from "./post-preview";
import { deviceTimeZone, formatNextRun } from "./schedule-format";

/*
 * The Feed's sections from what `feed.get` returned, and the words its rows
 * show. An older API sends only `waiting` and `shipped`; the sections then
 * fall back to them, so a bundled renderer reads either shape.
 */

const NEEDS_YOU: ReadonlySet<MarketingItemStatus> = new Set(["proposed", "waiting"]);
const SHIPPED: ReadonlySet<MarketingItemStatus> = new Set([
  "published",
  "draft",
  "removed",
  "failed",
]);
const IN_FLIGHT: ReadonlySet<MarketingItemStatus> = new Set([
  "authorized",
  "scheduled",
  "delivering",
]);

/** What waits on the owner: proposals to send and copy to post; an older API's waiting copy. */
export function needsYouOf(feed: MarketingFeed): MarketingItem[] {
  return feed.needsYou ?? feed.waiting.filter((item) => !inFlight(item));
}

/** What an adapter holds on its way out, each once; an older API lists it among the rest. */
export function goingOutOf(feed: MarketingFeed): MarketingItem[] {
  if (feed.goingOut) return feed.goingOut;
  const seen = new Set<string>();
  return [...feed.waiting, ...feed.shipped].filter((item) => {
    if (!inFlight(item) || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function shippedOf(feed: MarketingFeed): MarketingItem[] {
  return feed.shipped.filter((item) => !inFlight(item));
}

/** Where a row belongs once it changed, as the server would list it. */
const belongs = {
  needsYou: (item: MarketingItem) => NEEDS_YOU.has(item.status),
  goingOut: (item: MarketingItem) => inFlight(item),
  // `waiting` keeps its old meaning: the owner's copy, and every api item still on its way.
  waiting: (item: MarketingItem) =>
    item.status === "waiting" || (item.path === "api" && IN_FLIGHT.has(item.status)),
  shipped: (item: MarketingItem) => SHIPPED.has(item.status),
};

/** A list with `item` replaced where it stood, added in front when new, or taken out. */
function place(
  list: readonly MarketingItem[],
  item: MarketingItem,
  member: boolean,
  max: number,
): MarketingItem[] {
  const at = list.findIndex((entry) => entry.id === item.id);
  if (!member) return at === -1 ? [...list] : list.filter((entry) => entry.id !== item.id);
  if (at === -1) return [item, ...list].slice(0, max);
  return list.map((entry) => (entry.id === item.id ? item : entry));
}

/**
 * The feed with one row as the server returned it after an action: in every
 * section it now belongs to, in place when it was there, and out of the rest.
 * Sections an older API never sent stay absent.
 */
export function placeItem(feed: MarketingFeed, item: MarketingItem): MarketingFeed {
  return {
    ...feed,
    waiting: place(feed.waiting, item, belongs.waiting(item), MARKETING_ITEMS_LIST_MAX),
    shipped: place(feed.shipped, item, belongs.shipped(item), MARKETING_FEED_SHIPPED_MAX),
    ...(feed.needsYou
      ? {
          needsYou: place(feed.needsYou, item, belongs.needsYou(item), MARKETING_ITEMS_LIST_MAX),
        }
      : {}),
    ...(feed.goingOut
      ? {
          goingOut: place(feed.goingOut, item, belongs.goingOut(item), MARKETING_ITEMS_LIST_MAX),
        }
      : {}),
  };
}

/** The feed without a row: dismissed, or gone from every section. */
export function dropItem(feed: MarketingFeed, id: string): MarketingFeed {
  const drop = (list: readonly MarketingItem[]) => list.filter((entry) => entry.id !== id);
  return {
    ...feed,
    waiting: drop(feed.waiting),
    shipped: drop(feed.shipped),
    ...(feed.needsYou ? { needsYou: drop(feed.needsYou) } : {}),
    ...(feed.goingOut ? { goingOut: drop(feed.goingOut) } : {}),
  };
}

/** Whether any section the feed shows still lists the row. */
export function feedHas(feed: MarketingFeed, id: string): boolean {
  return [needsYouOf(feed), goingOutOf(feed), shippedOf(feed)].some((list) =>
    list.some((entry) => entry.id === id),
  );
}

/** "About $0.02": what an X body costs as it posts, rounded up to the cent. */
export function xCostLabel(body: string): string {
  const cents = Math.ceil(xThreadCents(body) - 1e-9);
  return `About $${(cents / 100).toFixed(2)}`;
}

/**
 * A time as the app writes every other, in the owner's zone, 12-hour and in
 * the reader's locale: "10:30 AM" today, and with its date on any other day,
 * "Tue 13 Oct, 9:05 AM" (`formatNextRun`). A zone this runtime doesn't know
 * reads as the device's.
 */
export function clockLabel(
  at: string,
  options: { timeZone: string; now: Date; locale?: string | undefined },
): string {
  const zone = isValidTimeZone(options.timeZone) ? options.timeZone : deviceTimeZone();
  const when = new Date(at);
  if (localDateKey(when, zone) !== localDateKey(options.now, zone)) {
    return formatNextRun(when, { timeZone: zone, now: options.now, locale: options.locale });
  }
  return new Intl.DateTimeFormat(options.locale, {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(when);
}

/**
 * When an item an adapter holds goes out, while that is still ahead: an
 * approved proposal that carries a time, or a held one. Null once it is due
 * or sending, and for anything else.
 */
export function goesOutAt(item: MarketingItem, now: Date): string | null {
  if (item.path !== "api" || (item.status !== "authorized" && item.status !== "scheduled"))
    return null;
  const at = item.scheduledFor;
  return at && Date.parse(at) > now.getTime() ? at : null;
}

/** A thread whose head went out and a later post did not: its receipt is the head. */
export function threadIncomplete(item: MarketingItem): boolean {
  return item.channel === "x" && item.status === "published" && item.failure === "provider";
}

/**
 * The one word a ledger row shows for where it stands: the Feed's receipts
 * and every other view of the ledger read it here. An "api" item on its way
 * says when it goes out while that is ahead, and Sending… once it is due; a
 * thread whose head went out and a later post did not says so; what the
 * owner took down says when. The owner's own published post needs no word:
 * its link and time say it.
 */
export function receiptBadge(
  item: MarketingItem,
  options: { now: Date; timeZone: string },
): string | null {
  const at = goesOutAt(item, options.now);
  if (at) return `Goes out ${clockLabel(at, options)}`;
  if (item.status === "removed" && item.takenDownAt)
    return `Taken down ${clockLabel(item.takenDownAt, options)}`;
  switch (item.status) {
    case "proposed":
      return "Needs you";
    case "waiting":
      return item.path === "handoff" ? "You post it" : "Needs you";
    case "authorized":
    case "scheduled":
    case "delivering":
      // A draft sent under a standing grant (never proposed) is being saved, not sent.
      return item.grantId !== undefined && item.proposedHash === undefined
        ? "Saving as a draft…"
        : "Sending…";
    case "published":
      if (threadIncomplete(item)) return "Posted · thread incomplete";
      // Social posts are "Posted" however they went out; the owner's own site "Published".
      return isOwnSiteChannel(item.channel) ? "Published" : "Posted";
    case "draft":
      return "CMS draft";
    case "failed":
      return "Failed";
    case "removed":
      return "Removed";
    case "skipped":
      return "Skipped";
    case "expired":
      return "Expired";
    case "stale":
      return "Outdated";
  }
}

/**
 * Who let a ledger row out (R4), the one vocabulary for the Feed's receipts,
 * the Library's pane line and a decided card's badges:
 * - "autopilot": the bot proposed it and the owner's mandate sent it, no tap;
 * - "owner": the owner approved it (Post, Post now, Authorize);
 * - "card": an "api" item a card the owner answered sent;
 * - "grant": a draft the drafts grant saved, never proposed;
 * - null: copy the owner posts, and everything else.
 */
export type ItemConsent = "autopilot" | "owner" | "card" | "grant";

type ConsentFields = Pick<
  MarketingItem,
  "path" | "grantId" | "blockId" | "proposedHash" | "approvedAt"
>;

export function consentOf(item: ConsentFields): ItemConsent | null {
  if (item.approvedAt !== undefined) return "owner";
  if (item.path !== "api") return null;
  if (item.grantId !== undefined) return item.proposedHash !== undefined ? "autopilot" : "grant";
  return item.blockId !== undefined ? "card" : null;
}

/** The word a receipt adds after when it went out: the grant's draft has its own badge instead. */
export function consentWord(item: ConsentFields): string | null {
  const consent = consentOf(item);
  if (consent === "autopilot") return "autopilot";
  return consent === "owner" || consent === "card" ? "you approved" : null;
}

/** An autopilot item waiting out its hold in Going out: the owner can still stop it. */
export function autopilotQueued(item: ConsentFields & Pick<MarketingItem, "status">): boolean {
  return item.status === "scheduled" && consentOf(item) === "autopilot";
}

/** Which row draws an item: what the owner acts on is a post, everything else a receipt. */
export type FeedRowKind = "post" | "receipt";

/** A post for what needs the owner and for an autopilot item they can still stop; else a receipt. */
export function feedRowKind(item: ConsentFields & Pick<MarketingItem, "status">): FeedRowKind {
  return NEEDS_YOU.has(item.status) || autopilotQueued(item) ? "post" : "receipt";
}

/**
 * Whether the owner can take a shipped item down: an "api" X post whose ids
 * are all known (one post, a whole thread's replies, or what a partial thread
 * sent), or a live article at a CMS that can put it back to draft. Never twice.
 */
export function canTakeDown(item: MarketingItem, destinations: readonly Destination[]): boolean {
  if (
    item.takenDownAt ||
    item.status !== "published" ||
    item.path !== "api" ||
    !item.remoteId ||
    !item.destinationId
  )
    return false;
  if (item.channel === "x") {
    const parts = splitXThread(item.body).length;
    if (parts <= 1) return true;
    if (!item.remoteParts) return false;
    return item.remoteParts.length === parts - 1 || threadIncomplete(item);
  }
  if (item.channel !== "cms") return false;
  const destination = destinations.find((each) => each.id === item.destinationId);
  return destination !== undefined && isUnpublishProvider(destination.provider);
}

/** Why a row's last action did not land, shown on the row. */
export type ItemFailure = "link" | "changed" | "refused" | "computer" | "failed";

export const FAILURE_COPY: Record<ItemFailure, string> = {
  link: "That link is not for this channel.",
  changed: "That changed elsewhere. Showing the latest.",
  refused: "That item can’t change that way.",
  computer: "Finish private sign-in, then try again.",
  failed: "Something went wrong.",
};

/**
 * Why an edited body cannot go out as it stands on its network; null when it
 * can. X cuts a long body into a thread of at most six posts; LinkedIn stops
 * at 3,000 characters.
 */
export function editProblem(platform: PostPlatform | null, body: string): string | null {
  if (platform === "x" && xThread(body).length > X_THREAD_PARTS_MAX)
    return `Too long for X: keep it to ${X_THREAD_PARTS_MAX} posts.`;
  if (platform === "linkedin" && [...body.trim()].length > LINKEDIN_POST_MAX_LENGTH)
    return "Too long for LinkedIn.";
  return null;
}
