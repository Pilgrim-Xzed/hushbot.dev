import { CMO_PAGE_TITLES } from "./bot-templates.js";
import type { ScheduleEffort } from "./effort.js";
import type { ScheduleDay } from "./schedules.js";
import type { SkillId } from "./skills-catalog.js";

/**
 * The CMO bot's daily slots: template-owned schedules the owner's plan
 * confirmation creates and enables. Pure data; core upserts the schedules.
 */
export const CMO_SLOT_IDS = ["measure", "search", "communities", "social", "content"] as const;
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
};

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
/** How the digest line that has a Measure run call plan_review starts: "Weekly review due (week of 5 Oct)." */
export const CMO_REVIEW_DUE = "Weekly review due";

/**
 * The schedule instruction for a slot with these enabled skills. A skill slot
 * reads the digest code appends to the run's message, and proposes into the
 * owner's Feed with the propose tools; it never presents cards or writes posts
 * on pages. Measure refreshes the site snapshot and, when the digest says the
 * weekly review is due, records it with plan_review; code writes the pages.
 * At most 4000 characters, the schedule instruction cap.
 */
export function slotInstruction(slot: CmoSlot, enabledSkills: readonly SkillId[]): string {
  const skills = slot.skills.filter((skill) => enabledSkills.includes(skill));
  if (slot.skills.length === 0) {
    return [
      `Slot ${slot.name}.`,
      `Read the ${CMO_PAGE_TITLES.brief}'s ## Summary for the site URL and call site_snapshot with it; the ${CMO_PAGE_TITLES.site} page updates on its own.`,
      `If the digest at the end of this message says "${CMO_REVIEW_DUE}", read the ${CMO_PAGE_TITLES.campaign} page, then call plan_review once: what last week taught, this week's X experiment or none, each channel's posts for the week and up to five topics.`,
      "Otherwise end the run. Do not propose posts and do not present cards. Claim saved only after a tool confirmed it.",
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
