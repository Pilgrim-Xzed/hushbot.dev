import type { CmoSlot, SkillId } from "@hush/contracts";
import {
  CMO_DIGEST_HEADING,
  CMO_NOTHING_DUE,
  ITEM_NEEDS,
  isValidTimeZone,
  MARKETING_ITEMS_LIST_MAX,
  marketingNeedLabel,
} from "@hush/contracts";
import { cmoPageId } from "./cmo-structure.js";
import type { Bot, MarketingItem } from "./domain.js";
import type { ProposeChannel } from "./item-tools.js";
import {
  PROPOSE_DAILY_LIMITS,
  PROPOSE_REDDIT_PER_COMMUNITY,
  PROPOSE_WAITING_MAX,
  proposedOnDay,
  waitingProposals,
} from "./item-tools.js";
import { snapshotChangeLines, snapshotCheckedAt } from "./jobs/site-snapshot.js";
import type { Repos } from "./repos.js";

/**
 * What a CMO slot run reads at the end of its message: built by code from
 * the ledger and the Site snapshot, so the model never has to decide from
 * empty pages whether there is work. Counts and fixed words only, never an
 * item's title or body.
 */
export const CMO_DIGEST_MAX_LENGTH = 1600;
/** Lines of the Site snapshot's changes the digest carries. */
export const CMO_DIGEST_SITE_LINES_MAX = 8;
/** At this many proposals waiting on the owner, a channel proposes nothing more (propose_post refuses it too). */
export const CMO_DIGEST_WAITING_FULL = PROPOSE_WAITING_MAX.x;
const SITE_LINE_MAX_LENGTH = 160;

/** The ledger channel each posting skill proposes on. */
const SKILL_CHANNELS: Readonly<Partial<Record<SkillId, ProposeChannel>>> = {
  x: "x",
  linkedin: "linkedin",
  reddit: "reddit",
  articles: "cms",
};

const SKILL_NAMES: Readonly<Partial<Record<SkillId, string>>> = {
  seo: "Search",
  geo: "AI visibility",
  reddit: "Reddit",
  hacker_news: "Hacker News",
  x: "X",
  linkedin: "LinkedIn",
  articles: "Articles",
  site_fixes: "Site fixes",
  ugc_video: "Video",
  influencer: "Creators",
};

export interface SlotDigestInput {
  bot: Pick<Bot, "id" | "userId" | "templateSpaceId" | "templateSetup">;
  slot: Pick<CmoSlot, "skills">;
  /** The bot's enabled skills; the slot's own that are among them get a line. */
  enabledSkills: readonly SkillId[];
  /** The slot's previous occurrence: the ledger lines count from here. */
  since: Date;
  now: Date;
  /** The owner's zone, from the slot's schedule: days are their local days. */
  timeZone: string;
  /**
   * The channels under a live mandate, from the Autopilot view: its daily
   * cap, what it sent today and holds queued, and whether it (or the bot) is
   * paused. A channel left out keeps slice 1's lines.
   */
  autopilot?: readonly DigestAutopilot[];
}

/** One channel under the owner's autopilot, as the digest counts it. */
export interface DigestAutopilot {
  channel: Extract<ProposeChannel, "x" | "cms">;
  cap: number;
  sentToday: number;
  queued: number;
  paused: boolean;
}

interface SkillLine {
  due: boolean;
  text: string;
}

const clip = (value: string, max: number) =>
  value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/**
 * The Site snapshot's changes since `since`: empty unless the snapshot job
 * itself wrote them since (its Checked line, not the page's `updatedAt`,
 * which the vitals job and the owner move too), or when it found none.
 */
async function siteChanges(
  deps: { repos: Pick<Repos, "teams" | "pages"> },
  input: SlotDigestInput,
): Promise<string[]> {
  const { bot } = input;
  if (!bot.templateSpaceId || bot.templateSetup !== "ready") return [];
  const team = await deps.repos.teams.findByOwnerId(bot.userId);
  if (!team) return [];
  const found = await deps.repos.pages.findById(team.id, cmoPageId(bot.templateSpaceId, "site"));
  const page = found?.spaceId === bot.templateSpaceId ? found : null;
  const checkedAt = page ? snapshotCheckedAt(page.body) : null;
  if (!page || !checkedAt || checkedAt.getTime() < input.since.getTime()) return [];
  return snapshotChangeLines(page.body);
}

/** Monday in the owner's zone: the page skills' weekly look, changed site or not. */
function isWeekStart(now: Date, timeZone: string): boolean {
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  return (
    new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short" }).format(now) === "Mon"
  );
}

/**
 * A posting skill's lines under the owner's autopilot (A§6.2), the rules the
 * propose tools enforce: while covered, up to `min(limit − today, cap −
 * queued)` more, the limit the mandate's cap when higher; nothing once the
 * queue is full; then how many wait for the owner, with their chips. While
 * paused, it says so and slice 1's line applies.
 */
function autopilotLines(
  name: string,
  autopilot: DigestAutopilot,
  items: readonly MarketingItem[],
  input: SlotDigestInput,
): SkillLine[] {
  const { channel } = autopilot;
  if (autopilot.paused) {
    return [
      { due: false, text: `${name}: autopilot paused; proposals wait for your owner.` },
      postingLine(name, channel, items, input),
    ];
  }
  const lines: SkillLine[] = [];
  if (autopilot.queued >= autopilot.cap) {
    lines.push({
      due: false,
      text: `${name}: autopilot full, ${autopilot.queued} queued; propose nothing.`,
    });
  } else {
    const today = proposedOnDay(items, channel, input.now, input.timeZone).length;
    const limit = Math.max(PROPOSE_DAILY_LIMITS[channel], autopilot.cap);
    const n = Math.min(limit - today, autopilot.cap - autopilot.queued);
    lines.push(
      n > 0
        ? {
            due: true,
            text: `${name}: autopilot, ${autopilot.sentToday} of ${autopilot.cap} today, ${autopilot.queued} queued; propose up to ${n}.`,
          }
        : { due: false, text: `${name}: not due, ${today} proposed today.` },
    );
  }
  const waiting = waitingProposals(items, channel, input.now);
  if (waiting.length > 0) {
    const held = new Set(waiting.map((item) => item.needs));
    const chips = ITEM_NEEDS.filter((code) => held.has(code))
      .map((code) => marketingNeedLabel(code))
      .filter((chip): chip is string => chip !== null);
    const count = `${waiting.length} ${plural(waiting.length, "waits", "wait")} for your owner`;
    lines.push({
      due: false,
      text: `${name}: ${count}${chips.length > 0 ? ` (${chips.join(", ")})` : ""}.`,
    });
  }
  return lines;
}

/**
 * A posting skill's line: due while today's proposals are under the limit and
 * fewer than PROPOSE_WAITING_MAX wait (three posts, one article), the same
 * rules the propose tools enforce. A proposal past its expiry waits no more.
 */
function postingLine(
  name: string,
  channel: ProposeChannel,
  items: readonly MarketingItem[],
  input: SlotDigestInput,
): SkillLine {
  const waiting = waitingProposals(items, channel, input.now).length;
  const today = proposedOnDay(items, channel, input.now, input.timeZone).length;
  const limit = PROPOSE_DAILY_LIMITS[channel];
  if (channel === "cms") {
    if (waiting >= PROPOSE_WAITING_MAX.cms) {
      return {
        due: false,
        text: `${name}: not due, ${waiting} ${plural(waiting, "waits", "wait")} for your owner.`,
      };
    }
    if (today >= limit) return { due: false, text: `${name}: not due, ${today} proposed today.` };
    return { due: true, text: `${name}: due, up to ${limit - today} today.` };
  }
  if (waiting >= PROPOSE_WAITING_MAX[channel]) {
    return {
      due: false,
      text: `${name}: full, ${waiting} wait for your owner; propose nothing.`,
    };
  }
  if (today >= limit) return { due: false, text: `${name}: not due, ${today} proposed today.` };
  const each = channel === "reddit" ? `, ${PROPOSE_REDDIT_PER_COMMUNITY} per subreddit` : "";
  return { due: true, text: `${name}: due, up to ${limit - today} today${each}.` };
}

/** A page skill's line: due when the site changed since the last run, and on the week's first day. */
function pageLine(
  name: string,
  skill: SkillId,
  siteChanged: boolean,
  weekStart: boolean,
): SkillLine {
  const due = siteChanged || weekStart;
  if (skill === "hacker_news") {
    return due
      ? { due, text: `${name}: due, a checklist only; no text to post.` }
      : { due, text: `${name}: not due.` };
  }
  return due
    ? { due, text: `${name}: due.` }
    : { due, text: `${name}: not due, the site did not change.` };
}

/** What happened to the ledger since the last run, in counts; null when nothing did. */
function ledgerLine(items: readonly MarketingItem[], since: Date): string | null {
  const after = (at: Date | undefined) => at !== undefined && at.getTime() >= since.getTime();
  const published = items.filter((item) => after(item.publishedAt)).length;
  const removed = items.filter(
    (item) =>
      (item.status === "removed" && after(item.updatedAt)) ||
      item.checks.some((check) => check.state === "removed" && after(check.at)),
  ).length;
  const skipped = items.filter(
    (item) => item.status === "skipped" && item.path !== "browser" && after(item.updatedAt),
  ).length;
  if (published + removed + skipped === 0) return null;
  return `${published} published · ${removed} removed · ${skipped} skipped by your owner`;
}

/** How many proposals the owner rewrote since the last run; null when none. */
function editsLine(items: readonly MarketingItem[], since: Date): string | null {
  const edited = items.filter(
    (item) =>
      item.proposedHash !== undefined &&
      item.proposedHash !== item.bodyHash &&
      item.updatedAt.getTime() >= since.getTime(),
  ).length;
  if (edited === 0) return null;
  return `Your owner edited ${edited} ${plural(edited, "post", "posts")}; read Voice.`;
}

/**
 * The digest appended to a skill slot's message, headed CMO_DIGEST_HEADING:
 * up to eight of the Site snapshot's changes, a due / not due / full line
 * for each of the slot's enabled skills (under the owner's autopilot, its
 * limits, queue and holds instead), what happened to the ledger since the
 * last run, and how many proposals the owner edited. CMO_NOTHING_DUE alone
 * when no skill is due and the site did not change. At most
 * CMO_DIGEST_MAX_LENGTH characters; counts and fixed words only, never an
 * item's title or body.
 */
export async function slotWork(
  deps: { repos: Pick<Repos, "marketingItems" | "teams" | "pages"> },
  input: SlotDigestInput,
): Promise<{ due: boolean; digest: string }> {
  const [items, changes] = await Promise.all([
    deps.repos.marketingItems.listByBot(input.bot.id, {}, MARKETING_ITEMS_LIST_MAX),
    siteChanges(deps, input),
  ]);
  const siteChanged = changes.length > 0;
  const weekStart = isWeekStart(input.now, input.timeZone);
  const skills = input.slot.skills.filter((skill) => input.enabledSkills.includes(skill));
  const lines = skills.flatMap((skill) => {
    const name = SKILL_NAMES[skill] ?? skill;
    const channel = SKILL_CHANNELS[skill];
    if (!channel) return [pageLine(name, skill, siteChanged, weekStart)];
    const autopilot = input.autopilot?.find((entry) => entry.channel === channel);
    return autopilot
      ? autopilotLines(name, autopilot, items, input)
      : [postingLine(name, channel, items, input)];
  });
  if (!siteChanged && !lines.some((line) => line.due)) {
    return { due: false, digest: `${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}` };
  }
  const tail = [
    ...lines.map((line) => line.text),
    ledgerLine(items, input.since),
    editsLine(items, input.since),
  ].filter((line): line is string => line !== null);
  const site = changes
    .slice(0, CMO_DIGEST_SITE_LINES_MAX)
    .map((line) => clip(`Site: ${line}`, SITE_LINE_MAX_LENGTH));
  const render = (siteLines: readonly string[]) =>
    `${CMO_DIGEST_HEADING}:\n${[...siteLines, ...tail].map((line) => `- ${line}`).join("\n")}`;
  // Site lines give way first; the skill lines are what the run acts on.
  let kept = site.length;
  let digest = render(site);
  while (digest.length > CMO_DIGEST_MAX_LENGTH && kept > 0) {
    kept -= 1;
    digest = render(site.slice(0, kept));
  }
  return { due: true, digest: clip(digest, CMO_DIGEST_MAX_LENGTH) };
}

/** Text projection for callers that do not run the work. */
export async function slotDigest(
  deps: { repos: Pick<Repos, "marketingItems" | "teams" | "pages"> },
  input: SlotDigestInput,
): Promise<string> {
  return (await slotWork(deps, input)).digest;
}
