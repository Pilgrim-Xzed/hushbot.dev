import type { MarketingItemChannel } from "@hush/contracts";
import {
  LINKEDIN_POST_MAX_LENGTH,
  plainLength,
  postLinks,
  splitPostThread,
  splitXThread,
  X_LINK_POST_CENTS,
  X_POST_WEIGHT_MAX,
  xPostCents,
  xWeightedLength,
} from "@hush/contracts";
import { formatCents } from "./item-urls";
import type { SerpMeterState } from "./serp";
import { hostOf, meterState, siteNameFor } from "./serp";

/*
 * A post as its network would show it: the pure rules behind the post
 * previews in a document pane. What X counts and how a long body becomes a
 * thread are the contract's rules, shared with the X adapter.
 */

export const POST_PLATFORMS = [
  "x",
  "linkedin",
  "reddit",
  "hacker_news",
  "instagram",
  "threads",
  "mail",
  "article",
] as const;
export type PostPlatform = (typeof POST_PLATFORMS)[number];

/** Each network's limits, in characters unless named otherwise. */
export const POST_LIMITS = {
  x: X_POST_WEIGHT_MAX,
  threads: 500,
  linkedin: LINKEDIN_POST_MAX_LENGTH,
  redditTitle: 300,
  hackerNewsTitle: 80,
  instagramCaption: 2200,
  instagramHashtags: 30,
  /** Past this, inboxes may cut the subject; nothing refuses it. */
  mailSubject: 60,
} as const;

/** Where a network folds a long body behind "see more" / "more". */
export type PostFold = { chars: number; lines: number };
export const LINKEDIN_FOLD: PostFold = { chars: 210, lines: 3 };
export const INSTAGRAM_FOLD: PostFold = { chars: 125, lines: 2 };

/** The name a brand shows when the document knows neither a product nor a site. */
export const POST_BRAND_FALLBACK = "Your brand";
const BRAND_MAX_LENGTH = 60;

/** A subreddit as Reddit spells one. */
const SUBREDDIT = /\br\/[A-Za-z0-9_]{2,21}\b/;
const HASHTAG = /(?<![\p{L}\p{N}_&#])#(?=[\p{N}_]*\p{L})[\p{L}\p{N}_]+/gu;
const MENTION = /(?<![\p{L}\p{N}_@])@[A-Za-z0-9_]{1,15}(?![A-Za-z0-9_@])/gu;
const COMMUNITY = /(?<![\p{L}\p{N}_/])[ru]\/[A-Za-z0-9_]{2,21}(?![A-Za-z0-9_])/gu;

const words = (label: string) =>
  label
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * The network a draft's free-text channel names ("X / Twitter", "r/SaaS",
 * "Show HN", "Email newsletter"), or a publish item's channel; null for one
 * that has no post preview.
 */
export function platformOf(channel: string): PostPlatform | null {
  const label = channel.trim().toLowerCase();
  if (!label) return null;
  const said = new Set(words(label));
  const has = (...names: string[]) => names.some((name) => said.has(name));
  if (SUBREDDIT.test(label) || has("reddit", "subreddit")) return "reddit";
  if (has("hn", "hackernews") || /\bhacker[\s_-]*news\b/.test(label)) return "hacker_news";
  if (has("linkedin") || /\blinked[\s_-]+in\b/.test(label)) return "linkedin";
  if (has("instagram", "ig", "insta")) return "instagram";
  // "X thread" and "Twitter thread" are X; only Threads itself is Threads.
  if (has("x", "twitter", "tweet", "tweets")) return "x";
  if (has("threads")) return "threads";
  if (has("newsletter", "email", "mail")) return "mail";
  if (has("blog", "article", "cms")) return "article";
  return null;
}

/**
 * The preview a ledger item's channel takes: the networks as themselves, the
 * owner's site and CMS as an article, mail as an email; null for the rest.
 */
export function previewPlatform(channel: MarketingItemChannel): PostPlatform | null {
  switch (channel) {
    case "x":
    case "linkedin":
    case "reddit":
    case "hacker_news":
      return channel;
    case "cms":
    case "site":
      return "article";
    case "mail":
      return "mail";
    default:
      return null;
  }
}

/** Previews that print the item's title themselves, as a Reddit post's or an email's subject. */
const TITLED: ReadonlySet<PostPlatform> = new Set(["reddit", "hacker_news", "mail", "article"]);

/**
 * Whether an item answers a thread rather than starting one: a comment or a
 * reply, or anything that names the thread it answers.
 */
export function isComment(item: { kind: string; inReplyTo?: string | undefined }): boolean {
  return item.kind === "comment" || item.kind === "reply" || item.inReplyTo !== undefined;
}

/**
 * Whether a preview prints the item's title itself, so a heading over it
 * would say it twice. A Reddit comment has no title of its own.
 */
export function previewShowsTitle(platform: PostPlatform | null, comment: boolean): boolean {
  if (platform === null || !TITLED.has(platform)) return false;
  return !(comment && platform === "reddit");
}

/**
 * Who posts: the brief's product name when the document knows it, else the
 * site's name as a results page shows it, else a placeholder.
 */
export function postBrand(input: {
  product?: string | null;
  siteTitle?: string | null;
  siteUrl?: string | null;
}): string {
  const product = input.product?.trim().replace(/\s+/g, " ");
  if (product) return [...product].slice(0, BRAND_MAX_LENGTH).join("");
  const site = input.siteUrl?.trim();
  if (site && hostOf(site)) return siteNameFor(input.siteTitle ?? undefined, site);
  return POST_BRAND_FALLBACK;
}

/** The brand as a handle: lowercased, without spaces or punctuation ("Plume Co" → "plumeco"). */
export function postHandle(brand: string): string {
  return brand.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, "") || "brand";
}

export type PostTokenKind = "text" | "link" | "tag" | "mention";
export type PostToken = { kind: PostTokenKind; text: string };

/**
 * A body cut into the runs a network colours: links (the contract's, so the
 * preview links what X counts as one), hashtags, and @mentions; with
 * `communities`, Reddit's r/ and u/ names too. Text stays text: nothing here
 * is markup.
 */
export function postTokens(text: string, options: { communities?: boolean } = {}): PostToken[] {
  const marks: { start: number; end: number; kind: PostTokenKind }[] = [];
  const taken = (start: number, end: number) =>
    marks.some((mark) => start < mark.end && end > mark.start);
  for (const link of postLinks(text)) marks.push({ ...link, kind: "link" });
  const patterns: [RegExp, PostTokenKind][] = [
    [HASHTAG, "tag"],
    [MENTION, "mention"],
    ...(options.communities ? ([[COMMUNITY, "mention"]] as [RegExp, PostTokenKind][]) : []),
  ];
  for (const [pattern, kind] of patterns) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!taken(start, end)) marks.push({ start, end, kind });
    }
  }
  marks.sort((a, b) => a.start - b.start);
  const tokens: PostToken[] = [];
  let at = 0;
  for (const mark of marks) {
    if (mark.start > at) tokens.push({ kind: "text", text: text.slice(at, mark.start) });
    tokens.push({ kind: mark.kind, text: text.slice(mark.start, mark.end) });
    at = mark.end;
  }
  if (at < text.length) tokens.push({ kind: "text", text: text.slice(at) });
  return tokens;
}

/** A link as X and Threads print it: no scheme or "www.", cut at 25 characters. */
export function displayUrl(url: string): string {
  const bare = url.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  const chars = [...bare];
  return chars.length > 25 ? `${chars.slice(0, 24).join("")}…` : bare;
}

/** A link's host without "www.", lowercased; null when it names none. */
export function linkHost(url: string): string | null {
  return hostOf(url)?.replace(/^www\./, "") ?? null;
}

/** The last link in a text: the one X and Threads turn into a card. */
export function cardLink(text: string): string | null {
  return postLinks(text).at(-1)?.url ?? null;
}

/** The first link in a text: the one a Hacker News submission points at. */
export function firstLink(text: string): string | null {
  return postLinks(text)[0]?.url ?? null;
}

export type PostLimitUnit = "characters" | "hashtags";
export type PostLimit = {
  label: string;
  count: number;
  limit: number;
  unit: PostLimitUnit;
  state: SerpMeterState;
};

/**
 * One meter in a preview's limits strip. A network that refuses what is over
 * its limit (`hard`) turns red past it; a soft limit, where only a display
 * cuts, follows the search meters: amber within 10% over, red beyond.
 */
export function postLimit(
  label: string,
  count: number,
  limit: number,
  options: { hard: boolean; unit?: PostLimitUnit },
): PostLimit {
  const state: SerpMeterState = options.hard
    ? count <= limit
      ? "ok"
      : "over"
    : meterState(count, limit);
  return { label, count, limit, unit: options.unit ?? "characters", state };
}

/** One post of a preview: its text, how long the network counts it, and the link it cards. */
export type PostPart = { text: string; length: number; link: string | null };

const parts = (texts: string[], measure: (text: string) => number): PostPart[] =>
  texts.map((text) => ({ text, length: measure(text), link: cardLink(text) }));

/** A body as X posts it: one post, or a thread, by the contract's split. */
export function xThread(body: string): PostPart[] {
  return parts(splitXThread(body), xWeightedLength);
}

/** A body as Threads posts it: 500 characters a post, cut the same way. */
export function threadsThread(body: string): PostPart[] {
  return parts(splitPostThread(body, POST_LIMITS.threads, plainLength), plainLength);
}

/** The meters under a thread: "Post" for one post, "Post 1", "Post 2"… for a thread. */
export function threadLimits(posts: readonly PostPart[], limit: number): PostLimit[] {
  return posts.map((post, index) =>
    postLimit(posts.length > 1 ? `Post ${index + 1}` : "Post", post.length, limit, {
      hard: true,
    }),
  );
}

/** What the item's estimate says under an X preview; null without an estimate. */
export function xCostNote(posts: readonly PostPart[], estimateCents: number | undefined) {
  const cost = formatCents(estimateCents);
  if (!cost) return null;
  const linked = posts.some((post) => xPostCents(post.text) === X_LINK_POST_CENTS);
  return linked ? `About ${cost} · a post with a link costs more` : `About ${cost}`;
}

/**
 * The part of a body a network shows before "see more": its first `lines`
 * lines, cut at a word near `chars`. `folded` says whether anything is hidden.
 */
export function foldText(text: string, fold: PostFold): { head: string; folded: boolean } {
  const body = text.trim();
  const lines = body.split("\n");
  let head = lines.slice(0, fold.lines).join("\n").trimEnd();
  let folded = lines.length > fold.lines;
  const chars = [...head];
  if (chars.length > fold.chars) {
    const cut = chars.slice(0, fold.chars).join("");
    const space = cut.search(/\s\S*$/);
    head = (space > fold.chars / 2 ? cut.slice(0, space) : cut).trimEnd();
    folded = true;
  }
  return { head, folded };
}

/**
 * The subreddit an item names: in a draft's channel ("r/SaaS"), its rule,
 * title or body; "r/community" when none does.
 */
export function subredditOf(item: {
  channel?: string | undefined;
  rule?: string | undefined;
  title?: string | undefined;
  body?: string | undefined;
}): string {
  for (const text of [item.channel, item.rule, item.title, item.body]) {
    const match = text ? SUBREDDIT.exec(text) : null;
    if (match) return `r/${match[0].slice(2)}`;
  }
  return "r/community";
}

/** A "Show HN" title with nothing to try: Show HN is for something people can use. */
export function needsShowHnLink(title: string, body: string): boolean {
  return /^show hn\b/i.test(title.trim()) && postLinks(body).length === 0;
}

export function hashtagCount(text: string): number {
  return [...text.matchAll(HASHTAG)].length;
}

/** A line with its markdown marks taken off: headings, quotes, bullets, emphasis, link syntax. */
function plainLine(line: string): string {
  return line
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .trim();
}

const isHeading = (line: string) => /^\s{0,3}#{1,6}\s/.test(line);

/** Paragraphs of prose, headings left out, markdown marks taken off. */
function paragraphs(body: string): string[] {
  return body
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((block) =>
      block
        .split("\n")
        .filter((line) => !isHeading(line))
        .map(plainLine)
        .filter(Boolean)
        .join(" "),
    )
    .filter(Boolean);
}

/** An email's preheader: the body's first line of text. */
export function preheaderOf(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const text = plainLine(line);
    if (text) return text;
  }
  return "";
}

/** An article's description on a results page: its first sentence. */
export function firstSentence(body: string): string {
  const opening = paragraphs(body)[0] ?? "";
  const match = /^.*?[.!?…](?=\s|$)/u.exec(opening);
  return (match?.[0] ?? opening).trim();
}

/** An article's opening, as a blog card shows it: its first two paragraphs. */
export function articleOpening(body: string): string[] {
  return paragraphs(body).slice(0, 2);
}
