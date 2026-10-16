import { CMO_PAGE_TITLES } from "./bot-templates.js";
import type { ScheduleEffort } from "./effort.js";
import type { ScheduleDay } from "./schedules.js";
import type { SkillId } from "./skills-catalog.js";

/**
 * The CMO bot's daily slots: template-owned schedules the owner's plan
 * confirmation creates and enables. Pure data; core upserts the schedules.
 */
export const CMO_SLOT_IDS = [
  "measure",
  "search",
  "communities",
  "social",
  "content",
  "growth",
  "engagement",
] as const;
export type CmoSlotId = (typeof CMO_SLOT_IDS)[number];

export type CmoSlot = {
  id: CmoSlotId;
  name: string;
  /** "HH:MM" in the owner's zone, before the per-owner minute offset. */
  time: string;
  days: readonly ScheduleDay[];
  effort: ScheduleEffort;
  useComputer: boolean;
  freshStart: true;
  /** Skills that run in this slot; empty for Measure, which only looks. */
  skills: readonly SkillId[];
  /** Requires the owner's explicit plan publishing choice, separate from Feed preparation. */
  browserExecution?: true;
};

const EVERY_DAY: readonly ScheduleDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export const CMO_SLOTS: readonly CmoSlot[] = [
  {
    id: "measure",
    name: "Measure",
    time: "07:00",
    days: EVERY_DAY,
    effort: "low",
    useComputer: false,
    freshStart: true,
    skills: [],
  },
  {
    id: "search",
    name: "Search",
    time: "07:30",
    days: EVERY_DAY,
    effort: "medium",
    useComputer: false,
    freshStart: true,
    skills: ["seo", "geo"],
  },
  {
    id: "communities",
    name: "Communities",
    time: "08:00",
    days: EVERY_DAY,
    effort: "medium",
    useComputer: true,
    freshStart: true,
    skills: ["reddit", "hacker_news"],
  },
  {
    id: "social",
    name: "Social",
    time: "08:30",
    days: EVERY_DAY,
    // Up to 3 posts per skill, each through lint and the critic, does not fit low's step budget.
    effort: "medium",
    useComputer: false,
    freshStart: true,
    skills: ["x", "linkedin"],
  },
  {
    id: "content",
    name: "Content",
    time: "09:00",
    days: ["tue", "thu", "sat"],
    effort: "high",
    useComputer: true,
    freshStart: true,
    skills: ["articles"],
  },
  {
    id: "growth",
    name: "Growth",
    time: "10:00",
    days: EVERY_DAY,
    effort: "high",
    useComputer: true,
    freshStart: true,
    skills: ["social_growth"],
    browserExecution: true,
  },
  {
    id: "engagement",
    name: "Follow-up",
    time: "16:00",
    days: EVERY_DAY,
    effort: "high",
    useComputer: true,
    freshStart: true,
    skills: ["social_growth"],
    browserExecution: true,
  },
];

export function findCmoSlot(id: string): CmoSlot | null {
  return CMO_SLOTS.find((slot) => slot.id === id) ?? null;
}

/** The Space page each channel skill reads and writes. */
export const CMO_SKILL_PAGES: Readonly<Record<string, string>> = {
  seo: CMO_PAGE_TITLES.search,
  geo: CMO_PAGE_TITLES.geo,
  reddit: CMO_PAGE_TITLES.communities,
  hacker_news: CMO_PAGE_TITLES.communities,
  x: CMO_PAGE_TITLES.social,
  linkedin: CMO_PAGE_TITLES.social,
  articles: CMO_PAGE_TITLES.media,
  site_fixes: CMO_PAGE_TITLES.fixes,
  ugc_video: CMO_PAGE_TITLES.media,
  influencer: CMO_PAGE_TITLES.creators,
  social_growth: CMO_PAGE_TITLES.social,
};

const CHANNEL_SKILLS: Readonly<Record<string, SkillId>> = {
  x: "x",
  twitter: "x",
  linkedin: "linkedin",
  reddit: "reddit",
  hacker_news: "hacker_news",
  hackernews: "hacker_news",
  hn: "hacker_news",
  show_hn: "hacker_news",
  articles: "articles",
  article: "articles",
  blog: "articles",
  content: "articles",
  seo_content: "articles",
  seo: "seo",
  geo: "geo",
  ai_visibility: "geo",
  ai_search: "geo",
  site_fixes: "site_fixes",
  coding: "site_fixes",
  technical_seo: "site_fixes",
  ugc: "ugc_video",
  video: "ugc_video",
  ugc_video: "ugc_video",
  influencer: "influencer",
  influencers: "influencer",
  creators: "influencer",
  threads: "social_growth",
  instagram: "social_growth",
  discord: "social_growth",
  facebook: "social_growth",
  tiktok: "social_growth",
  youtube: "social_growth",
  social_growth: "social_growth",
};

/** Only selected, recognizable platforms can receive a recurring browser mandate. */
export const CMO_BROWSER_CHANNELS = [
  "x",
  "linkedin",
  "reddit",
  "threads",
  "instagram",
  "discord",
  "facebook",
  "tiktok",
  "youtube",
] as const;
export type CmoBrowserChannel = (typeof CMO_BROWSER_CHANNELS)[number];

export function cmoBrowserChannels(channels: readonly { id: string }[]): CmoBrowserChannel[] {
  const selected = channels
    .map(({ id }) => id.trim().toLowerCase())
    .map((id) => (id === "twitter" ? "x" : id));
  return CMO_BROWSER_CHANNELS.filter((channel) => selected.includes(channel));
}

const SCOPE_SENTENCE = /\bon these channels only: ([a-z, ]+)\./;

/**
 * The platforms a saved browser-slot instruction authorizes, read back from
 * the sentence `slotInstruction` wrote: the schedule's text is the one place
 * the owner's scope persists, and the executor already requires it unchanged.
 * Empty for any other instruction, so nothing is authorized by accident.
 */
export function slotInstructionChannels(instruction: string): CmoBrowserChannel[] {
  const match = SCOPE_SENTENCE.exec(instruction);
  if (!match?.[1]) return [];
  const named = new Set(match[1].split(",").map((channel) => channel.trim()));
  return CMO_BROWSER_CHANNELS.filter((channel) => named.has(channel));
}

/** The channel skill a plan card's channel id maps to; null when no skill covers it. */
export function channelSkill(channelId: string): SkillId | null {
  const key = channelId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return Object.hasOwn(CHANNEL_SKILLS, key) ? (CHANNEL_SKILLS[key] ?? null) : null;
}

/** Minutes a slot is pushed back for one owner, so a zone's owners do not all boot at once. */
export const CMO_SLOT_OFFSET_MINUTES = 20;

/** A stable 0..19 from the owner's opaque id (FNV-1a); the id itself is never used otherwise. */
export function slotMinuteOffset(userId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < userId.length; index += 1) {
    hash ^= userId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % CMO_SLOT_OFFSET_MINUTES;
}

/** The slot's wall time for this owner, "HH:MM", offset by `slotMinuteOffset`. */
export function slotTime(slot: Pick<CmoSlot, "time">, userId: string): string {
  const [hours = 0, minutes = 0] = slot.time.split(":").map(Number);
  const total = (hours * 60 + minutes + slotMinuteOffset(userId)) % (24 * 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

const list = (values: readonly string[]) => values.join(", ");

/** The heading of the digest code appends to a slot run's message: what is due, in counts. */
export const CMO_DIGEST_HEADING = "Since your last run";
/** The digest's whole text when no channel is due and the site did not change. */
export const CMO_NOTHING_DUE = "Nothing is due.";

/**
 * The browser-slot sentences that did not change between the instruction
 * versions below: the first sentence is the scope `slotInstructionChannels`
 * parses, so it stays byte for byte.
 */
const browserScopeSentence = (slot: CmoSlot, browserChannels: readonly CmoBrowserChannel[]) =>
  `Slot ${slot.name}. Your owner authorized recurring publishing and replies for the approved campaign on these channels only: ${browserChannels.join(", ")}.`;
const browserPrioritySentence = (slot: CmoSlot) =>
  slot.id === "engagement"
    ? "Prioritize comments on our posts, unanswered product questions, and Discord community support. Resume pending conversations before discovering new ones."
    : "Prioritize qualified demand, relevant communities, useful native posts, product demonstrations and conversations that help people try the product.";
const BROWSER_RESERVE_SENTENCE =
  "Reserve each external submission with browser_activity_begin; submit only when sendAllowed is true. Verify the visible result and record it with browser_activity_record. Reconcile uncertain submissions before doing more; never blindly retry.";
const BROWSER_HONESTY_SENTENCE =
  "Respect current community rules and the owner's campaign constraints. Identify our product affiliation honestly; never invent customers, experiences or results. No paid spend or unsolicited bulk messages is authorized by this schedule.";
const BROWSER_FEED_SENTENCE =
  "The Feed is a separate workflow: never bypass its approvals or resend a queued item. Save a short checkpoint and aggregate outcomes in Campaign and Results; no audience profiles or personal details.";

function browserSlotInstruction(
  slot: CmoSlot,
  browserChannels: readonly CmoBrowserChannel[],
  read: string,
  blocked: string,
): string {
  if (browserChannels.length === 0)
    return `Slot ${slot.name}. No browser publishing is authorized; end the run.`;
  return [
    browserScopeSentence(slot, browserChannels),
    read,
    browserPrioritySentence(slot),
    BROWSER_RESERVE_SENTENCE,
    BROWSER_HONESTY_SENTENCE,
    `${BROWSER_FEED_SENTENCE} ${blocked}`,
  ].join(" ");
}

/**
 * The browser-slot instruction as `slotInstruction` wrote it before the
 * playbook and platform sheets moved into the system prompt and the digest
 * took over the journal reading, verbatim: core upgrades a stored schedule
 * whose instruction still equals this text and leaves an owner's edit alone.
 */
export function priorBrowserSlotInstruction(
  slot: CmoSlot,
  browserChannels: readonly CmoBrowserChannel[],
): string {
  return browserSlotInstruction(
    slot,
    browserChannels,
    "Read skill_read social_growth, then Product brief, Campaign, Voice and the browser activity journal before acting. Use the signed-in browser to carry out the campaign without per-action approval.",
    "Stay quiet when nothing useful changed. Stop on lost access or human checks and request the needed app once.",
  );
}

/**
 * Preparation slots follow the digest and propose into the Feed. Browser
 * execution slots carry owner-selected platform scope and use the journal.
 * At most 4000 characters, the schedule instruction cap.
 */
export function slotInstruction(
  slot: CmoSlot,
  enabledSkills: readonly SkillId[],
  browserChannels: readonly CmoBrowserChannel[] = [],
): string {
  if (slot.browserExecution) {
    return browserSlotInstruction(
      slot,
      browserChannels,
      "Your instructions carry the social_growth playbook and each platform's sheet; the digest at the end of this message carries your page ids, today's use against the caps, what to reconcile and where to follow up. Use the signed-in browser to carry out the campaign without per-action approval.",
      "If a platform is signed out or shows a human check, write it under Campaign ## Blocked and continue with the others; request the needed app once, at the end of the run.",
    );
  }
  const skills = slot.skills.filter((skill) => enabledSkills.includes(skill));
  if (slot.skills.length === 0) {
    return [
      `Slot ${slot.name}.`,
      `Read the ${CMO_PAGE_TITLES.brief}'s ## Summary for the site URL and call site_snapshot with it; the ${CMO_PAGE_TITLES.site} page updates on its own.`,
      `Call items_list for published items and note under ## Aggregate results on the ${CMO_PAGE_TITLES.results} page, with today's date, what shipped, what is still live and what was removed.`,
      "Do not propose new work and do not present cards. Claim saved only after a tool confirmed it.",
    ].join(" ");
  }
  if (skills.length === 0)
    return `Slot ${slot.name}. No skill is enabled for this slot; end the run.`;
  return [
    `Slot ${slot.name}. First read the ${CMO_PAGE_TITLES.brief}'s ## Summary and the ${CMO_PAGE_TITLES.voice} page.`,
    `Read "${CMO_DIGEST_HEADING}" at the end of this message; if it says "${CMO_NOTHING_DUE}", end the run.`,
    `Otherwise, for each of ${list(skills)} the digest marks due: skill_read it and follow its daily routine.`,
    "Propose each post with propose_post and each finished article with propose_article (under a drafts grant, publish_draft); never present a card and never write posts as page text. Stay within the limits the digest states.",
    "Claim saved, sent or published only after a tool confirmed it.",
  ].join(" ");
}
