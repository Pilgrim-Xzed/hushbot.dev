import type {
  ArticleDraft,
  Destination,
  MarketingFeed,
  MarketingItem,
  MarketingSpace,
  PageDraft,
  PageSummary,
  Space,
} from "@hush/contracts";
import {
  CMO_SECTIONS,
  isCmoSectionKey,
  isValidTimeZone,
  marketingNeedLabel,
} from "@hush/contracts";
import { destinationName } from "./connections";
import {
  clockLabel,
  consentOf,
  goesOutAt,
  goingOutOf,
  needsYouOf,
  receiptBadge,
  shippedOf,
  xCostLabel,
} from "./feed";
import type { FixPage } from "./fix-pages";
import { fixOf, fixPageKey, fixUrlOf, pageLabel } from "./fix-pages";
import { channelName } from "./item-urls";
import type { PostPlatform } from "./post-preview";
import { platformOf, previewPlatform } from "./post-preview";
import { deviceTimeZone } from "./schedule-format";
import { byRecent, childPages, descendantIds } from "./space-tree";

/*
 * The CMO Space's views as data: which view is open, the Library's entries
 * (the Feed's own ledger sections, plus drafts and the archive the Space
 * read adds), their filters, and the words each entry shows. Pure: the
 * components draw what these return, and the Feed and the Library share
 * every status word through `receiptBadge`.
 */

/** The marketing views of a CMO Space, in the order its switch offers them. */
export const CMO_VIEWS = ["pages", "library", "calendar", "results"] as const;
export type CmoView = (typeof CMO_VIEWS)[number];
export const CMO_VIEW_NAMES: Record<CmoView, string> = {
  pages: "Pages",
  library: "Library",
  calendar: "Calendar",
  results: "Results",
};

export function isCmoView(value: unknown): value is CmoView {
  return CMO_VIEWS.some((view) => view === value);
}

/** The Library's groups, in the order they show. */
export const CONTENT_GROUP_ORDER = ["needs", "going", "drafts", "shipped", "archived"] as const;
export type ContentGroup = (typeof CONTENT_GROUP_ORDER)[number];
export const CONTENT_GROUP_NAMES: Record<ContentGroup, string> = {
  needs: "Needs you",
  going: "Going out",
  drafts: "Drafts",
  shipped: "Shipped",
  archived: "Archived",
};
/** The groups only the Space read fills: hidden, with their chips, when it is missing. */
export const SPACE_GROUPS: ReadonlySet<ContentGroup> = new Set(["drafts", "archived"]);

/** The channels the Library filters by, in the order its menu lists them. */
export const CONTENT_CHANNELS = [
  "x",
  "linkedin",
  "reddit",
  "hacker_news",
  "threads",
  "instagram",
  "mail",
  "articles",
  "fixes",
  "video",
  "other",
] as const;
export type ContentChannel = (typeof CONTENT_CHANNELS)[number];
export const CONTENT_CHANNEL_NAMES: Record<ContentChannel, string> = {
  x: "X",
  linkedin: "LinkedIn",
  reddit: "Reddit",
  hacker_news: "Hacker News",
  threads: "Threads",
  instagram: "Instagram",
  mail: "Email",
  articles: "Articles",
  fixes: "Site fixes",
  video: "Video",
  other: "Other",
};

/** Each group shows this many cards before `Show {n} more`. */
export const GROUP_PAGE = 12;

type EntryBase = {
  /** `item:{id}`, `draft:{id}`, `article:{pageId}` or `fixes:{pageKey}`: stable across reads. */
  key: string;
  group: ContentGroup;
  channel: ContentChannel;
  title: string;
  /** When it went out, goes out, or last changed: what the group sorts by and the list shows. */
  at: string;
};

/**
 * One thing the Library shows: a ledger row, a post block on a page, an
 * article page, or a page of the owner's site with the fixes that change it
 * (in the group of its most pressing fix; `lead` is the row that put it
 * there, its fixes run oldest first).
 */
export type ContentEntry =
  | (EntryBase & { kind: "item"; item: MarketingItem })
  | (EntryBase & { kind: "draft"; draft: PageDraft })
  | (EntryBase & { kind: "article"; article: ArticleDraft })
  | (EntryBase & { kind: "fixes"; page: FixPage<MarketingItem>; lead: MarketingItem });

/**
 * The key of the entry a ledger row shows under: a site fix whose page and
 * change read joins its page's `fixes:{pageKey}`; every other row is its own
 * `item:{id}`. The Calendar opens rows by it too.
 */
export function itemEntryKey(
  item: Pick<MarketingItem, "id" | "kind" | "body" | "fix" | "url">,
): string {
  const url = fixOf(item) ? fixUrlOf(item) : null;
  return url ? `fixes:${fixPageKey(url)}` : `item:${item.id}`;
}

export type StatusFilter = "all" | ContentGroup;
export type ChannelFilter = "all" | ContentChannel;
export type LibraryFilter = { status: StatusFilter; channel: ChannelFilter };
export const NO_FILTER: LibraryFilter = { status: "all", channel: "all" };

const VIDEO_WORDS = /\b(?:video|youtube|tiktok|shorts|reels?)\b/i;

/** The Library's channel for a ledger row: the networks as themselves, the owner's site by what it carries. */
export function itemChannel(item: Pick<MarketingItem, "channel" | "kind">): ContentChannel {
  switch (item.channel) {
    case "x":
    case "linkedin":
    case "reddit":
    case "hacker_news":
    case "mail":
      return item.channel;
    case "cms":
      return "articles";
    case "site":
      return item.kind === "article" ? "articles" : "fixes";
    case "repo":
      return "fixes";
    case "video":
      return "video";
  }
}

/** The Library's channel for a post block's free-text label ("X / Twitter", "r/SaaS"). */
export function draftChannel(label: string): ContentChannel {
  const platform = platformOf(label);
  if (platform === "article") return "articles";
  if (platform) return platform;
  return VIDEO_WORDS.test(label) ? "video" : "other";
}

/**
 * The network an entry previews as; null for a plain card. Fixes, pull
 * requests, video, outreach and anything without a network of its own are
 * plain; an article page is an article; a draft goes by its label.
 */
export function entryPlatform(entry: ContentEntry): PostPlatform | null {
  if (entry.kind === "fixes") return null;
  if (entry.kind === "article") return entry.article.kind === "article" ? "article" : null;
  if (entry.kind === "draft") return platformOf(entry.draft.channel);
  const { item } = entry;
  if (
    item.kind === "fix" ||
    item.kind === "pr" ||
    item.kind === "video" ||
    item.kind === "outreach"
  )
    return null;
  return previewPlatform(item.channel);
}

const byAt = (direction: 1 | -1) => (a: ContentEntry, b: ContentEntry) =>
  direction * (Date.parse(a.at) - Date.parse(b.at)) || a.key.localeCompare(b.key);

function itemEntry(item: MarketingItem, group: ContentGroup, at: string | undefined): ContentEntry {
  return {
    key: `item:${item.id}`,
    kind: "item",
    group,
    channel: itemChannel(item),
    title: item.title,
    at: at ?? item.updatedAt,
    item,
  };
}

/**
 * Every entry the Library shows. Needs you, Going out and Shipped are the
 * Feed's own sections, so the Feed and the Library always agree (an expired
 * proposal the Feed hides is absent here too). Drafts and Archived come from
 * the Space read, when there is one. Each group is in its own order: Needs
 * you newest first, Going out soonest first (sending before anything timed),
 * Drafts by the newest page edit, Shipped by when it went out, Archived by
 * the latest change.
 */
export function contentEntries(
  feed: MarketingFeed,
  space: MarketingSpace | null,
  now: Date,
): ContentEntry[] {
  const groups: ContentEntry[][] = [
    needsYouOf(feed)
      .map((item) => itemEntry(item, "needs", item.createdAt))
      .sort(byAt(-1)),
    goingOutOf(feed)
      .map((item) => itemEntry(item, "going", goesOutAt(item, now) ?? item.updatedAt))
      .sort(byAt(1)),
  ];
  if (space) {
    groups.push(
      [
        ...space.drafts.map(
          (draft): ContentEntry => ({
            key: `draft:${draft.id}`,
            kind: "draft",
            group: "drafts",
            channel: draftChannel(draft.channel),
            title: draft.title,
            at: draft.updatedAt,
            draft,
          }),
        ),
        ...space.articles.map(
          (article): ContentEntry => ({
            key: `article:${article.pageId}`,
            kind: "article",
            group: "drafts",
            channel: article.kind === "video" ? "video" : "articles",
            title: article.title,
            at: article.updatedAt,
            article,
          }),
        ),
      ].sort(byAt(-1)),
    );
  }
  groups.push(
    shippedOf(feed)
      .map((item) => itemEntry(item, "shipped", item.publishedAt))
      .sort(byAt(-1)),
  );
  if (space) {
    groups.push(
      space.archived.map((item) => itemEntry(item, "archived", undefined)).sort(byAt(-1)),
    );
  }
  // A row the server listed twice shows once, in the first group that has it; a
  // site fix joins its page, which stands where its first fix (in group order) would.
  const seen = new Set<string>();
  const pages = new Map<string, Extract<ContentEntry, { kind: "fixes" }>>();
  const shown: ContentEntry[] = [];
  for (const entry of groups.flat()) {
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    if (entry.kind !== "item") {
      shown.push(entry);
      continue;
    }
    const key = itemEntryKey(entry.item);
    const url = key.startsWith("fixes:") ? fixUrlOf(entry.item) : null;
    if (!url) {
      shown.push(entry);
      continue;
    }
    const page = pages.get(key);
    if (page) {
      page.page.fixes.push(entry.item);
      continue;
    }
    const added: Extract<ContentEntry, { kind: "fixes" }> = {
      key,
      kind: "fixes",
      group: entry.group,
      channel: "fixes",
      title: pageLabel(url),
      at: entry.at,
      page: { key: fixPageKey(url), url, fixes: [entry.item] },
      lead: entry.item,
    };
    pages.set(key, added);
    shown.push(added);
  }
  for (const page of pages.values()) {
    page.page.fixes.sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
    );
  }
  return shown;
}

export function filterEntries(
  entries: readonly ContentEntry[],
  filter: LibraryFilter,
): ContentEntry[] {
  return entries.filter(
    (entry) =>
      (filter.status === "all" || entry.group === filter.status) &&
      (filter.channel === "all" || entry.channel === filter.channel),
  );
}

/** How many entries each group holds, under the channel filter. */
export function groupCounts(
  entries: readonly ContentEntry[],
  channel: ChannelFilter,
): Record<ContentGroup, number> {
  const counts: Record<ContentGroup, number> = {
    needs: 0,
    going: 0,
    drafts: 0,
    shipped: 0,
    archived: 0,
  };
  for (const entry of entries) {
    if (channel === "all" || entry.channel === channel) counts[entry.group] += 1;
  }
  return counts;
}

/** The channels the entries carry, in the menu's order. */
export function channelsPresent(entries: readonly ContentEntry[]): ContentChannel[] {
  const present = new Set(entries.map((entry) => entry.channel));
  return CONTENT_CHANNELS.filter((channel) => present.has(channel));
}

type WordOptions = { now: Date; timeZone: string };

/**
 * The badge an entry wears: a ledger row's from `receiptBadge`, the one
 * source of status words; a page entry is a Draft, or a Video plan.
 */
export function statusWord(entry: ContentEntry, options: WordOptions): string {
  if (entry.kind === "draft") return "Draft";
  if (entry.kind === "article") return entry.article.kind === "video" ? "Video plan" : "Draft";
  return receiptBadge(entry.kind === "fixes" ? entry.lead : entry.item, options) ?? "";
}

/**
 * Why a row waits for the owner, as the Feed's chip says it
 * (`marketingNeedLabel`); null for a plain proposal and any code this
 * renderer doesn't know.
 */
export function needChip(entry: ContentEntry): string | null {
  const code =
    entry.kind === "item" && entry.item.status === "proposed" ? entry.item.needs : undefined;
  return code ? marketingNeedLabel(code) : null;
}

/** Where a row goes, as the Feed's one-tap line says it: the blog's name, or the network's. */
function whereTo(item: MarketingItem, destinations: readonly Destination[]): string {
  const named =
    item.channel === "cms" || item.channel === "site"
      ? destinationName(destinations, item.destinationId)
      : null;
  return named ?? channelName(item.channel);
}

/** The latest liveness check of a shipped row, in words. */
function liveness(item: MarketingItem): string | null {
  const last = item.checks.at(-1);
  if (!last || last.state === "unknown") return null;
  return last.state === "live" ? "Live" : "Removed";
}

/**
 * The quiet line under an entry's title: where a proposal goes and what it
 * costs, that the owner posts it, where it is going, when it went out and
 * whether it is still up, or the page a draft sits on.
 */
export function metaLine(
  entry: ContentEntry,
  options: WordOptions & { destinations: readonly Destination[] },
): string {
  if (entry.kind === "fixes") {
    const count = entry.page.fixes.length;
    const lead = metaLine({ ...entry, kind: "item", item: entry.lead }, options);
    return count > 1 ? `${count} fixes · ${lead}` : lead;
  }
  if (entry.kind === "draft") {
    return `On ${entry.draft.pageTitle}${entry.draft.approved ? " · approved" : ""}`;
  }
  if (entry.kind === "article") return "On Media";
  const { item } = entry;
  switch (entry.group) {
    case "needs": {
      if (item.path === "handoff" || item.status === "waiting") return "You post it";
      const parts = [`To ${whereTo(item, options.destinations)}`];
      if (item.channel === "x") parts.push(xCostLabel(item.body));
      return parts.join(" · ");
    }
    case "going":
      return `To ${whereTo(item, options.destinations)}`;
    case "shipped": {
      const live = liveness(item);
      const when = clockLabel(item.publishedAt ?? item.updatedAt, options);
      return live ? `${when} · ${live}` : when;
    }
    default:
      return clockLabel(item.updatedAt, options);
  }
}

/**
 * Whose say-so a row went out under, as the item pane says it (R4's
 * vocabulary through `consentOf`); null for handoffs and the rest.
 */
export function consentLine(item: MarketingItem, options: WordOptions): string | null {
  switch (consentOf(item)) {
    case "autopilot":
      return "Under your autopilot";
    case "owner":
      return item.approvedAt ? `You approved ${clockLabel(item.approvedAt, options)}` : null;
    case "card":
      return "On a card";
    case "grant":
      return "Under your drafts grant";
    default:
      return null;
  }
}

/** "Oct 12": when a shipped post went out, as its network prints an older post's date. */
export function shortDate(
  at: string,
  options: WordOptions & { locale?: string | undefined },
): string {
  const zone = isValidTimeZone(options.timeZone) ? options.timeZone : deviceTimeZone();
  const when = new Date(at);
  const year = (date: Date) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric" }).format(date);
  return new Intl.DateTimeFormat(options.locale, {
    timeZone: zone,
    month: "short",
    day: "numeric",
    ...(year(when) === year(options.now) ? {} : { year: "numeric" }),
  }).format(when);
}

/** A section of a CMO Space's Pages view, or its other root pages. */
export type CmoPageGroup = {
  title: string;
  /** The section's purpose; null for the other pages. */
  purpose: string | null;
  /** The section page new pages go under; null for the other pages. */
  section: PageSummary | null;
  /** Its pages in order, each with how many pages sit under it. */
  pages: { page: PageSummary; count: number }[];
};

/**
 * A CMO Space's pages by section: each section's fixed pages in table order,
 * then its other pages by position; root pages that are no section last,
 * newest first. Null when no page carries a section's role (an older API),
 * so the library stays the flat list it always was.
 */
export function cmoPageGroups(space: Space, pages: readonly PageSummary[]): CmoPageGroup[] | null {
  const own = pages.filter((page) => page.spaceId === space.id);
  const ids = new Set(own.map((page) => page.id));
  const sections = own.filter((page) => page.role && isCmoSectionKey(page.role));
  if (sections.length === 0) return null;
  const counted = (page: PageSummary) => ({ page, count: descendantIds(own, page.id).length });
  const groups: CmoPageGroup[] = [];
  for (const section of CMO_SECTIONS) {
    const sectionPage = sections.find((page) => page.role === section.key);
    if (!sectionPage) continue;
    const children = childPages(own, sectionPage.id);
    const fixed = section.roles.flatMap((role) => children.filter((page) => page.role === role));
    const others = children.filter((page) => !fixed.includes(page));
    groups.push({
      title: section.title,
      purpose: section.purpose,
      section: sectionPage,
      pages: [...fixed, ...others].map(counted),
    });
  }
  const loose = byRecent(
    own.filter(
      (page) =>
        (page.parentId === null || !ids.has(page.parentId)) &&
        !(page.role && isCmoSectionKey(page.role)),
    ),
  );
  if (loose.length > 0) {
    groups.push({ title: "Other pages", purpose: null, section: null, pages: loose.map(counted) });
  }
  return groups;
}
