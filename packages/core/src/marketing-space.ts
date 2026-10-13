import type {
  ArticleDraft,
  MarketingItemChannel,
  MarketingItemStatus,
  PageDraft,
  SlotRun,
} from "@hush/contracts";
import {
  ARTICLE_OPENING_MAX_LENGTH,
  channelSkill,
  findCmoSlot,
  isCmoSectionKey,
  isPostInfo,
  MARKETING_SPACE_ARCHIVED_MAX,
  MARKETING_SPACE_ARTICLES_MAX,
  MARKETING_SPACE_DRAFTS_MAX,
  MARKETING_SPACE_RUN_DAYS,
  MARKETING_SPACE_RUNS_MAX,
  POST_FENCES_PER_PAGE_MAX,
  parseMarkdown,
  postFenceOf,
} from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { BotNotFoundError, requireBot } from "./chat.js";
import { ensureCmoStructure } from "./cmo-space.js";
import { cmoKeyOf, cmoPageId } from "./cmo-structure.js";
import type { Bot, MarketingItem, Page, Schedule } from "./domain.js";
import { marketingBodyHash } from "./marketing-items.js";
import { nextOccurrence } from "./schedules.js";

/**
 * The CMO Space's Library beside the Feed (S§7): post drafts kept on its
 * pages, article and video pages under Media no item has taken up, the
 * archive of skipped, expired and outdated items, and the slot runs ahead.
 * What needs the owner, what is going out and what shipped are never read
 * here: the Library takes those from `feed.get`, so the two always agree.
 * Reads only, apart from the structure check; never logs, and nothing of a
 * page reaches an error.
 */

/** The ledger rows read to tell which drafts and pages an item already took up. */
const SCANNED_ITEMS_MAX = 500;
const ARCHIVED_STATUSES: readonly MarketingItemStatus[] = ["skipped", "expired", "stale"];
const RUN_HORIZON_MS = MARKETING_SPACE_RUN_DAYS * 86_400_000;
/** A page whose body never mentions a post block is not parsed at all. */
const POST_MARK = "```post";
const ARTICLE_PREFIX = "Articles/";
const VIDEO_PREFIX = "Video/";

export interface MarketingSpaceSnapshot {
  spaceId: string;
  /** Newest page first, at most MARKETING_SPACE_DRAFTS_MAX. */
  drafts: PageDraft[];
  /** Newest first, at most MARKETING_SPACE_ARTICLES_MAX. */
  articles: ArticleDraft[];
  /** Skipped, expired and outdated items, newest first, at most MARKETING_SPACE_ARCHIVED_MAX. */
  archived: MarketingItem[];
  /** Soonest first, at most MARKETING_SPACE_RUNS_MAX. */
  runs: SlotRun[];
  /** Set while a slot waits for the owner to pick a plan. */
  runsBlocked?: "needs_plan";
}

/** Where a post lands, as drafts and items both name it: the network, or an article or email. */
type PostPlace = "x" | "linkedin" | "reddit" | "hacker_news" | "article" | "mail" | "video";

const SKILL_PLACES: Readonly<Record<string, PostPlace>> = {
  x: "x",
  linkedin: "linkedin",
  reddit: "reddit",
  hacker_news: "hacker_news",
  articles: "article",
  ugc_video: "video",
};

const ITEM_PLACES: Readonly<Partial<Record<MarketingItemChannel, PostPlace>>> = {
  x: "x",
  linkedin: "linkedin",
  reddit: "reddit",
  hacker_news: "hacker_news",
  cms: "article",
  site: "article",
  mail: "mail",
  video: "video",
};

const MAIL_WORDS = new Set(["mail", "email", "newsletter"]);

/** A draft's free-text channel ("X / Twitter", "r/SaaS") as a place; null when it names none. */
function draftPlace(label: string): PostPlace | null {
  const whole = channelSkill(label);
  if (whole) return SKILL_PLACES[whole] ?? null;
  for (const word of label.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!word) continue;
    if (MAIL_WORDS.has(word)) return "mail";
    const skill = channelSkill(word);
    if (skill) return SKILL_PLACES[skill] ?? null;
  }
  return null;
}

const titleKey = (place: PostPlace, title: string) => `${place}\n${title.trim().toLowerCase()}`;

/**
 * The bot's CMO Space as the Library reads it beside `feed.get`. A task
 * session reads its parent's. Throws BotNotFoundError for another owner's
 * bot, and for a bot that is not a ready CMO with a Space. Brings the Space to
 * its structure first, best effort. Every list is sliced to its wire cap.
 */
export async function marketingSpace(
  deps: Pick<ChatDeps, "repos" | "now" | "locks"> & Partial<Pick<ChatDeps, "events">>,
  input: { userId: string; botId: string },
): Promise<MarketingSpaceSnapshot> {
  const asked = await requireBot(deps, input.userId, input.botId);
  const root = asked.parentBotId ? await deps.repos.bots.findById(asked.parentBotId) : asked;
  if (!root || root.userId !== input.userId || root.parentBotId) throw new BotNotFoundError();
  const spaceId = readySpaceOf(root);
  const team = await deps.repos.teams.findByOwnerId(root.userId);
  if (!team) throw new BotNotFoundError();
  await ensureCmoStructure(deps, root).catch(() => false);
  const [space, pages, scanned, archived, schedules] = await Promise.all([
    deps.repos.spaces.findById(team.id, spaceId),
    deps.repos.pages.listBySpace(team.id, spaceId),
    deps.repos.marketingItems.listByBot(root.id, {}, SCANNED_ITEMS_MAX),
    deps.repos.marketingItems.listByBot(
      root.id,
      { status: ARCHIVED_STATUSES },
      MARKETING_SPACE_ARCHIVED_MAX,
    ),
    deps.repos.schedules.listByBot(root.id),
  ]);
  if (!space) throw new BotNotFoundError();
  const now = deps.now();
  const slots = schedules.filter((schedule) => schedule.enabled && schedule.slot !== undefined);
  return {
    spaceId,
    drafts: pageDrafts(pages, scanned),
    articles: articleDrafts(spaceId, pages, scanned),
    archived: archived.slice(0, MARKETING_SPACE_ARCHIVED_MAX),
    runs: slotRuns(slots, now),
    ...(slots.some((schedule) => schedule.lastOutcome === "needs_plan")
      ? { runsBlocked: "needs_plan" as const }
      : {}),
  };
}

/** The Space a ready CMO works in; BotNotFoundError for any other bot. */
function readySpaceOf(bot: Pick<Bot, "templateId" | "templateSetup" | "templateSpaceId">): string {
  if (bot.templateId !== "cmo" || bot.templateSetup !== "ready" || !bot.templateSpaceId) {
    throw new BotNotFoundError();
  }
  return bot.templateSpaceId;
}

const newestFirst = (a: Page, b: Page) =>
  b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id);

/**
 * Post blocks on the Space's pages that no item has taken up: a block whose
 * body hashes to an item's body, or to the bot's original of an edited one,
 * is dropped, and so is one whose place and title an item already has.
 * Sections hold no drafts; at most POST_FENCES_PER_PAGE_MAX blocks are read
 * per page.
 */
function pageDrafts(pages: readonly Page[], scanned: readonly MarketingItem[]): PageDraft[] {
  const hashes = new Set<string>();
  const titled = new Set<string>();
  for (const item of scanned) {
    hashes.add(item.bodyHash);
    if (item.proposedHash) hashes.add(item.proposedHash);
    const place = ITEM_PLACES[item.channel];
    if (place) titled.add(titleKey(place, item.title));
  }
  const drafts: PageDraft[] = [];
  const ids = new Set<string>();
  for (const page of [...pages].sort(newestFirst)) {
    if (drafts.length >= MARKETING_SPACE_DRAFTS_MAX) break;
    const key = cmoKeyOf(page);
    if ((key && isCmoSectionKey(key)) || !page.body.includes(POST_MARK)) continue;
    let index = 0;
    for (const block of parseMarkdown(page.body)) {
      if (block.kind !== "code" || !isPostInfo(block.info)) continue;
      if (index >= POST_FENCES_PER_PAGE_MAX || drafts.length >= MARKETING_SPACE_DRAFTS_MAX) break;
      const position = index;
      index += 1;
      const fence = postFenceOf(block);
      if (!fence || hashes.has(marketingBodyHash(fence.body))) continue;
      const place = draftPlace(fence.channel);
      if (place && titled.has(titleKey(place, fence.title))) continue;
      const id = `${page.id}:${fence.id ?? position}`;
      if (ids.has(id)) continue;
      ids.add(id);
      drafts.push({
        id,
        pageId: page.id,
        pageTitle: page.title,
        channel: fence.channel,
        title: fence.title,
        body: fence.body,
        ...(fence.community ? { community: fence.community } : {}),
        approved: fence.status === "approved",
        updatedAt: page.updatedAt.toISOString(),
      });
    }
  }
  return drafts;
}

/**
 * Pages below Media, not fixed ones, that have a body and that no item
 * names as its page: articles, and video plans (`Video/…` titles). The
 * prefixes are left off the title; the opening is the body's start.
 */
function articleDrafts(
  spaceId: string,
  pages: readonly Page[],
  scanned: readonly MarketingItem[],
): ArticleDraft[] {
  const bound = new Set(scanned.flatMap((item) => (item.pageId ? [item.pageId] : [])));
  const children = new Map<string, Page[]>();
  for (const page of pages) {
    if (page.parentId === null) continue;
    const siblings = children.get(page.parentId) ?? [];
    siblings.push(page);
    children.set(page.parentId, siblings);
  }
  // Media's subtree, breadth first; a page is visited once, so even a corrupt cycle ends.
  const below: Page[] = [];
  const seen = new Set<string>();
  const queue = [cmoPageId(spaceId, "media")];
  for (let parentId = queue.shift(); parentId !== undefined; parentId = queue.shift()) {
    for (const page of children.get(parentId) ?? []) {
      if (seen.has(page.id)) continue;
      seen.add(page.id);
      below.push(page);
      queue.push(page.id);
    }
  }
  return below
    .filter((page) => !cmoKeyOf(page) && page.body.trim() !== "" && !bound.has(page.id))
    .sort(newestFirst)
    .slice(0, MARKETING_SPACE_ARTICLES_MAX)
    .map((page) => {
      const video = page.title.startsWith(VIDEO_PREFIX);
      const prefix = video
        ? VIDEO_PREFIX
        : page.title.startsWith(ARTICLE_PREFIX)
          ? ARTICLE_PREFIX
          : "";
      const title = page.title.slice(prefix.length).trim() || page.title;
      return {
        pageId: page.id,
        title,
        kind: video ? ("video" as const) : ("article" as const),
        opening: opening(page.body),
        revision: page.revision,
        updatedBy: page.updatedBy,
        updatedAt: page.updatedAt.toISOString(),
      };
    });
}

/** The body's first ARTICLE_OPENING_MAX_LENGTH characters, never ending on half a surrogate pair. */
function opening(body: string): string {
  const start = body.slice(0, ARTICLE_OPENING_MAX_LENGTH);
  return /[\uD800-\uDBFF]$/.test(start) ? start.slice(0, -1) : start;
}

/**
 * Every run of the enabled slots in the next MARKETING_SPACE_RUN_DAYS days,
 * soonest first, stepped with `nextOccurrence` (so DST behaves as the
 * scheduler does). A slot whose rule cannot be read lists nothing.
 */
function slotRuns(slots: readonly Schedule[], now: Date): SlotRun[] {
  const horizon = now.getTime() + RUN_HORIZON_MS;
  const runs: { slot: string; name: string; at: Date }[] = [];
  for (const schedule of slots) {
    const slot = schedule.slot ?? "";
    const name = findCmoSlot(slot)?.name ?? slot;
    try {
      for (
        let at = nextOccurrence(schedule, now);
        at.getTime() < horizon;
        at = nextOccurrence(schedule, at)
      ) {
        runs.push({ slot, name, at });
      }
    } catch {
      // A rule with no days or an unknown zone has no runs to show.
    }
  }
  return runs
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.slot.localeCompare(b.slot))
    .slice(0, MARKETING_SPACE_RUNS_MAX)
    .map((run) => ({ slot: run.slot, name: run.name, at: run.at.toISOString() }));
}
