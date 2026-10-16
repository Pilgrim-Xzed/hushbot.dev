import type { MarketingCard } from "@hush/contracts";
import {
  channelSkill,
  findSocialPlatform,
  isOwnSiteChannel,
  LINKEDIN_POST_MAX_LENGTH,
  splitXThread,
  X_POST_WEIGHT_MAX,
  X_THREAD_PARTS_MAX,
  xWeightedLength,
} from "@hush/contracts";

/**
 * Deterministic checks on copy before a card reaches the owner. Code
 * measures; the model fixes what the reasons name and presents again. Every
 * reason goes to the model only, never into an event or a log.
 */
export interface DraftLintVoice {
  /** Phrases from the Voice page's "## Never say". */
  neverSay: readonly string[];
}

/**
 * Who the owner's posts speak for: the product's name from the brief and the
 * host of their site. Read fresh each run, never stored.
 */
export interface DraftLintBrand {
  product?: string;
  host?: string;
}

export type DraftLintResult = { ok: true } | { ok: false; reasons: string[] };

/**
 * Per-channel body caps; channels not listed have none here. X has none on
 * the whole body: a long one becomes a thread, checked post by post.
 * LinkedIn's is the contract's, shared with the Feed's editor.
 */
export const DRAFT_LINT_BODY_MAX: Readonly<Partial<Record<string, number>>> = {
  linkedin: LINKEDIN_POST_MAX_LENGTH,
  reddit: 10_000,
};
/** Reddit's own limit on a post title. */
export const DRAFT_LINT_REDDIT_TITLE_MAX = 300;
export const DRAFT_LINT_HASHTAGS_MAX = 3;
export const DRAFT_LINT_LINKS_MAX = 2;
/**
 * How a Reddit draft says the owner is behind the product: "I work on",
 * "I built", "I made", "I'm the founder", "I'm on the team", "Disclosure:".
 */
const AFFILIATION =
  /\b(?:I work on|I work at|I built|I made|I[’']m building|we build|we make|our product|I[’']m (?:one of )?the (?:founder|maker|team)|I[’']m on the team|I[’']m (?:its|their|the product[’']s|[A-Z][\w.-]*[’']s) (?:bot|assistant|CMO)|Disclosure:)/i;
/** The bot never says it is a person; the product's honesty rule, checked where the copy leaves. */
const HUMAN_CLAIM =
  /\b(?:I[’']m (?:a )?(?:human|real person|not a bot)|I am (?:a )?(?:human|real person|not a bot)|as a human\b|speaking as a human)/i;
/** How much of a flagged phrase or figure a reason quotes. */
const QUOTE_MAX = 60;

const HASHTAG = /(?:^|\s)#[\p{L}\p{N}_]+/gu;
const LINK = /https?:\/\/\S+/gi;
/** Percentages, multipliers, thousands and any number of four or more digits. */
const FIGURE = /\d[\d,]*(?:\.\d+)?\s?(?:%|percent\b|x\b)|\b\d{1,3}(?:,\d{3})+\b|\b\d{4,}\b/gi;
const YEAR = /^(?:19|20)\d{2}$/;
/** The product name as a plug: capitalised or shouted, outside double quotes. "hush now" is not one. */
const VENDOR = /\b(?:Hush|HUSH)\b/;
/** A brand whose product is Hush itself, by name or by site: naming it is the subject, not a plug. */
const HUSH_BRAND = /\bhush/i;
const QUOTED = /"[^"]*"|“[^”]*”/g;

interface Entry {
  id: string;
  channel: string;
  title: string;
  body: string;
}

/** A draft's free-text channel ("X / Twitter") as a channel skill id, or lowercased as given. */
function draftChannel(label: string): string {
  const whole = channelSkill(label);
  if (whole) return whole;
  for (const word of label.split(/[^\p{L}\p{N}]+/u)) {
    const skill = word ? channelSkill(word) : null;
    if (skill) return skill;
  }
  return label.trim().toLowerCase();
}

/** The entries with bodies: drafts (channel named freely) and publish items (channel fixed). */
function entries(card: MarketingCard): Entry[] {
  switch (card.type) {
    case "drafts":
      return card.drafts.map((draft) => ({
        id: draft.id,
        channel: draftChannel(draft.channel),
        title: draft.title,
        body: draft.body,
      }));
    case "publish":
      return card.items.map((item) => ({
        id: item.id,
        channel: item.channel,
        title: item.title,
        body: item.body,
      }));
    default:
      return [];
  }
}

function quote(value: string): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length <= QUOTE_MAX ? flat : `${flat.slice(0, QUOTE_MAX - 1).trimEnd()}…`;
}

function count(body: string, pattern: RegExp): number {
  return body.match(pattern)?.length ?? 0;
}

/** Digits only, so "10,000" matches "10000 users" and "40%" matches "40 percent". */
function digits(figure: string): string {
  return figure.replace(/[^\d.]/g, "").replace(/\.$/, "");
}

/**
 * The lines under a markdown H2, bullets stripped, blanks dropped; empty
 * when the page has no such section.
 */
export function sectionLines(body: string, heading: string): string[] {
  const rows = body.split(/\r?\n/);
  const start = rows.findIndex((row) => row.trim() === heading);
  if (start < 0) return [];
  const lines: string[] = [];
  for (const row of rows.slice(start + 1)) {
    if (/^##\s/.test(row)) break;
    const line = row.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
    if (line) lines.push(line);
  }
  return lines;
}

/** The Voice page's "## Never say" phrases. */
export function voiceNeverSay(voicePageBody: string): string[] {
  return sectionLines(voicePageBody, "## Never say");
}

/** The Product brief's supported claims, one per line. */
export function briefFacts(briefPageBody: string): string[] {
  return sectionLines(briefPageBody, "## Supported claims and sources");
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `text` names `name` as a whole word or phrase, ignoring case. */
function names(text: string, name: string): boolean {
  const wanted = name.trim();
  if (!wanted) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(wanted)}(?![\\p{L}\\p{N}])`, "iu").test(
    text,
  );
}

/** The owner markets Hush itself (the product's name or its site says so), so its name is no vendor plug. */
function marketsHush(brand: DraftLintBrand | undefined): boolean {
  return HUSH_BRAND.test(brand?.product ?? "") || HUSH_BRAND.test(brand?.host ?? "");
}

/** X: each post of the thread the body becomes, by X's own weighting, and the thread's length. */
function xReasons(id: string, body: string): string[] {
  const parts = splitXThread(body);
  const reasons: string[] = [];
  if (parts.length > X_THREAD_PARTS_MAX) {
    reasons.push(`${id}: a thread of ${parts.length} posts; keep to ${X_THREAD_PARTS_MAX}.`);
  }
  parts.forEach((part, index) => {
    const weight = xWeightedLength(part);
    if (weight > X_POST_WEIGHT_MAX) {
      reasons.push(`${id}: post ${index + 1} is ${weight} of ${X_POST_WEIGHT_MAX}.`);
    }
  });
  return reasons;
}

/** Reddit: the title fits, and a draft that names the product says who wrote it. */
function redditReasons(
  id: string,
  title: string,
  body: string,
  brand: DraftLintBrand | undefined,
): string[] {
  const reasons: string[] = [];
  if (title.length > DRAFT_LINT_REDDIT_TITLE_MAX) {
    reasons.push(
      `${id}: the title is ${title.length} characters; Reddit allows ${DRAFT_LINT_REDDIT_TITLE_MAX}.`,
    );
  }
  const product = brand?.product?.trim();
  const host = brand?.host?.trim().toLowerCase();
  const named =
    (product && names(body, product)) || (host && body.toLowerCase().includes(host))
      ? (product ?? host)
      : null;
  if (named && !AFFILIATION.test(body)) {
    reasons.push(
      `${id}: names ${quote(named)} without saying you work on it; add a line such as "I work on ${quote(named)}."`,
    );
  }
  return reasons;
}

/**
 * Lints a card's copy: per-channel length (X post by post, as its thread),
 * hashtags and links on posts, the Voice page's never-say phrases, the
 * product plugged by name outside quotes, bodies repeated across entries
 * and, when `facts` is given, figures no fact backs. Reddit copy that names
 * the owner's product (`brand`) must say they work on it; Hacker News takes
 * no generated text at all. Cards without copy pass.
 */
export function lintMarketingCard(
  card: MarketingCard,
  voice: DraftLintVoice,
  facts?: readonly string[],
  brand?: DraftLintBrand,
): DraftLintResult {
  const reasons: string[] = [];
  const phrases = voice.neverSay.map((phrase) => phrase.trim()).filter(Boolean);
  const known = facts?.map((fact) => digits(fact.replace(/,/g, "")));
  const seen = new Map<string, string>();
  for (const { id, channel, title, body } of entries(card)) {
    if (channel === "hacker_news") {
      reasons.push(
        `${id}: Hacker News bans generated text. Write a launch checklist on the Communities page instead.`,
      );
      continue;
    }
    const max = DRAFT_LINT_BODY_MAX[channel];
    if (max !== undefined && body.length > max) {
      reasons.push(`${id}: ${body.length} characters; ${channel} allows ${max}.`);
    }
    if (channel === "x") reasons.push(...xReasons(id, body));
    if (channel === "reddit") reasons.push(...redditReasons(id, title, body, brand));
    // An article on the owner's own site links and tags as it needs.
    if (!isOwnSiteChannel(channel)) {
      const hashtags = count(body, HASHTAG);
      if (hashtags > DRAFT_LINT_HASHTAGS_MAX) {
        reasons.push(`${id}: ${hashtags} hashtags; keep to ${DRAFT_LINT_HASHTAGS_MAX}.`);
      }
      const links = count(body, LINK);
      if (links > DRAFT_LINT_LINKS_MAX) {
        reasons.push(`${id}: ${links} links; keep to ${DRAFT_LINT_LINKS_MAX}.`);
      }
    }
    const lower = body.toLowerCase();
    for (const phrase of phrases) {
      if (lower.includes(phrase.toLowerCase())) {
        reasons.push(`${id}: says "${quote(phrase)}", listed under Never say on the Voice page.`);
      }
    }
    if (!marketsHush(brand) && VENDOR.test(body.replace(QUOTED, ""))) {
      reasons.push(`${id}: names Hush outside quotes; the owner's product is the subject.`);
    }
    if (known) {
      for (const figure of new Set(body.match(FIGURE) ?? [])) {
        const value = digits(figure);
        if (!value || YEAR.test(value)) continue;
        if (!known.some((fact) => fact.includes(value))) {
          reasons.push(
            `${id}: "${quote(figure)}" is not among the brief's facts; cite one or drop it.`,
          );
        }
      }
    }
    const key = body.replace(/\s+/g, " ").trim().toLowerCase();
    const twin = seen.get(key);
    if (twin) reasons.push(`${twin} and ${id} have the same body.`);
    else seen.set(key, id);
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

export interface BrowserCopyLintInput {
  platform: string;
  action: string;
  content: string;
  voice: DraftLintVoice;
  brand?: DraftLintBrand;
}

/**
 * The same deterministic checks for copy the bot is about to type into a
 * signed-in browser, before the journal reserves it: the platform's own
 * length (X by its weighting, one post at a time; a thread is reserved post
 * by post), its hashtag habit, at most two links (Discord answers may link
 * freely), the Voice page's never-say phrases, and on Reddit the affiliation
 * line whenever the product is named. Reactions, follows and moderation
 * carry no copy to check.
 */
export function lintBrowserCopy(input: BrowserCopyLintInput): DraftLintResult {
  if (!["post", "reply", "comment"].includes(input.action)) return { ok: true };
  const platform = findSocialPlatform(input.platform);
  if (!platform) return { ok: true };
  const reasons: string[] = [];
  const body = input.content;
  const length = platform.id === "x" ? xWeightedLength(body) : body.length;
  if (length > platform.postMaxLength) {
    reasons.push(
      platform.id === "x"
        ? `${length} weighted characters; X allows ${platform.postMaxLength} a post. For a thread, reserve the first part as a post and each next part as a reply to the part before.`
        : `${length} characters; ${platform.name} allows ${platform.postMaxLength}.`,
    );
  }
  const hashtags = count(body, HASHTAG);
  if (hashtags > platform.hashtagsMax) {
    reasons.push(
      platform.hashtagsMax === 0
        ? `${hashtags} ${hashtags === 1 ? "hashtag" : "hashtags"}; none on ${platform.name}.`
        : `${hashtags} hashtags; keep to ${platform.hashtagsMax} on ${platform.name}.`,
    );
  }
  const links = count(body, LINK);
  if (platform.id !== "discord" && links > DRAFT_LINT_LINKS_MAX) {
    reasons.push(`${links} links; keep to ${DRAFT_LINT_LINKS_MAX}.`);
  }
  const lower = body.toLowerCase();
  for (const phrase of input.voice.neverSay.map((entry) => entry.trim()).filter(Boolean)) {
    if (lower.includes(phrase.toLowerCase())) {
      reasons.push(`says "${quote(phrase)}", listed under Never say on the Voice page.`);
    }
  }
  const human = HUMAN_CLAIM.exec(body);
  if (human) {
    reasons.push(
      `says "${quote(human[0])}": never claim to be a person; say you work on the product, or that you are its bot, when it comes up.`,
    );
  }
  if (platform.id === "reddit") {
    reasons.push(
      ...redditReasons("copy", "", body, input.brand).map((reason) =>
        reason.replace(/^copy: /, ""),
      ),
    );
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
