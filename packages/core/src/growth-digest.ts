import type { CmoBrowserChannel } from "@hush/contracts";
import {
  CMO_DIGEST_HEADING,
  CMO_PAGE_TITLES,
  findBotTemplate,
  findSocialPlatform,
  localDateKey,
} from "@hush/contracts";
import type { BrowserActivityEntry } from "./browser-activity.js";
import {
  blockWords,
  browserActivityBlocks,
  browserActivityEntries,
  browserCopyPageId,
} from "./browser-activity.js";
import { findCmoPage } from "./cmo-space.js";
import type { Bot } from "./domain.js";
import { sectionLines } from "./draft-lint.js";
import type { Repos } from "./repos.js";

/**
 * What a Growth or Follow-up run reads at the end of its message, built by
 * code from the browser-activity journal and the Campaign page, so the run
 * spends its steps on the platforms rather than on rediscovering its own
 * state: per selected platform what went out since the last run and today,
 * what to reconcile first, where to follow up, the page ids it will need and
 * its last checkpoint. Counts, public content links and the bot's own
 * checkpoint words only; never copy, handles or anything from the audience.
 */
export const GROWTH_DIGEST_MAX_LENGTH = 2400;
/** Confirmed work this recent is worth revisiting for replies. */
export const GROWTH_FOLLOW_UP_WINDOW_MS = 72 * 3_600_000;
const FOLLOW_UP_PER_PLATFORM = 2;
const RECONCILE_MAX = 4;
const CHECKPOINT_MAX_LENGTH = 320;
const NEXT_ACTIONS_MAX_LENGTH = 240;
/** Lines of Campaign ## Next, Communities ## Watchlist and ## Discord the digest carries, and their length. */
const STATE_LINES_MAX = 6;
const STATE_LINE_MAX_LENGTH = 160;
/** A Blocked line dated this recently still holds; older ones are stale and read as cleared. */
const BLOCKED_WINDOW_MS = 24 * 3_600_000;
const DATE_IN_LINE = /\b(20\d{2}-\d{2}-\d{2})\b/;
const PAGE_ROLES = ["campaign", "voice", "social", "communities", "results"] as const;
const PAGE_NAMES: Record<(typeof PAGE_ROLES)[number], string> = {
  campaign: "Campaign",
  voice: "Voice",
  social: "Social",
  communities: "Communities",
  results: "Results",
};
/** The Campaign template's placeholder: no checkpoint was ever written. */
const CHECKPOINT_UNSET = /^not started\.?$/i;

export interface GrowthDigestInput {
  bot: Pick<Bot, "id">;
  /** The slot's authorized platforms, from its saved instruction. */
  platforms: readonly CmoBrowserChannel[];
  /** The slot's previous occurrence. */
  since: Date;
  now: Date;
  /** The owner's zone: "today" is their day. */
  timeZone: string;
}

type Deps = { repos: Pick<Repos, "bots" | "teams" | "pages"> };

const clip = (value: string, max: number) =>
  value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

function ago(from: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - from) / 60_000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

const UNRESOLVED = new Set(["reserved", "uncertain"]);
const CONVERSATION = new Set(["post", "reply", "comment"]);

/** "1 post · 2 replies · 1 follow (1 unresolved)" or "nothing". */
function describe(entries: readonly BrowserActivityEntry[]): string {
  const count = (test: (entry: BrowserActivityEntry) => boolean) => entries.filter(test).length;
  const parts = [
    [count((entry) => entry.action === "post"), "post", "posts"],
    [count((entry) => entry.action === "reply" || entry.action === "comment"), "reply", "replies"],
    [count((entry) => entry.action === "reaction"), "reaction", "reactions"],
    [count((entry) => entry.action === "follow"), "follow", "follows"],
    [count((entry) => entry.action === "moderation"), "moderation action", "moderation actions"],
  ] as const;
  const named = parts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  if (named.length === 0) return "nothing";
  const unresolved = count((entry) => UNRESOLVED.has(entry.status));
  const failed = count((entry) => entry.status === "failed");
  const notes = [
    unresolved > 0 ? `${unresolved} unresolved` : "",
    failed > 0 ? `${failed} failed` : "",
  ].filter(Boolean);
  return `${named.join(" · ")}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
}

/** "1/3 posts · 2/10 replies · 1/10 reactions": today's use against the platform's caps. */
function todayAgainstCaps(
  platform: CmoBrowserChannel,
  todays: readonly BrowserActivityEntry[],
): string {
  const caps = findSocialPlatform(platform)?.cadence;
  if (!caps) return describe(todays);
  const live = todays.filter((entry) => entry.status !== "failed");
  const used = (test: (entry: BrowserActivityEntry) => boolean) => live.filter(test).length;
  const posts = used((entry) => entry.action === "post");
  const replies = used((entry) => entry.action === "reply" || entry.action === "comment");
  const reactions = used((entry) => entry.action === "reaction");
  const follows = used((entry) => entry.action === "follow");
  const parts = [
    `${posts}/${caps.posts} posts`,
    `${replies}/${caps.replies} replies`,
    ...(reactions > 0 ? [`${reactions}/${caps.reactions} reactions`] : []),
    ...(follows > 0 ? [`${follows}/${caps.follows} follows`] : []),
  ];
  const unresolved = used((entry) => UNRESOLVED.has(entry.status));
  return `${parts.join(" · ")}${unresolved > 0 ? ` (${unresolved} unresolved)` : ""}`;
}

/** "next post from 11:30" when the platform's gap since its last post still runs. */
function nextPost(
  platform: CmoBrowserChannel,
  mine: readonly BrowserActivityEntry[],
  now: number,
  zone: string,
): string | null {
  const gap = findSocialPlatform(platform)?.cadence.gapMinutes ?? 0;
  if (gap === 0) return null;
  const last = Math.max(
    0,
    ...mine
      .filter((entry) => entry.action === "post" && entry.status !== "failed")
      .map((entry) => entry.createdAt),
  );
  const at = last + gap * 60_000;
  if (last === 0 || at <= now) return null;
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
  return `next post from ${time}`;
}

function link(entry: BrowserActivityEntry): string | null {
  return entry.reference?.url ?? entry.target?.url ?? null;
}

/**
 * The digest, headed CMO_DIGEST_HEADING, at most GROWTH_DIGEST_MAX_LENGTH
 * characters: the platform lines and the page ids always; then, as room
 * allows, what to reconcile, the checkpoint, where to follow up and the
 * Social page's next actions. An unreadable journal says so instead of
 * counting, so the run inspects before it sends.
 */
export async function growthDigest(deps: Deps, input: GrowthDigestInput): Promise<string> {
  const now = input.now.getTime();
  const sinceMs = input.since.getTime();
  const zone = input.timeZone;
  const today = localDateKey(input.now, zone);
  const entries = await browserActivityEntries(deps, input.bot.id);
  const scoped = (entries ?? []).filter((entry) =>
    (input.platforms as readonly string[]).includes(entry.platform),
  );
  const required: string[] = [];
  const optional: string[] = [];

  if (entries === null) {
    required.push(
      "Journal: unreadable or missing. Call browser_activity_list and inspect the destinations before sending anything.",
    );
  }
  for (const platform of input.platforms) {
    const mine = scoped.filter((entry) => entry.platform === platform);
    const recent = mine.filter((entry) => entry.createdAt >= sinceMs);
    const todays = mine.filter((entry) => localDateKey(new Date(entry.createdAt), zone) === today);
    const pacing = nextPost(platform, mine, now, zone);
    required.push(
      recent.length + todays.length === 0
        ? `${platform}: nothing since the last run.`
        : `${platform}: since the last run ${describe(recent)}; today ${todayAgainstCaps(platform, todays)}${pacing ? `; ${pacing}` : ""}.`,
    );
  }

  const pages = (
    await Promise.all(
      PAGE_ROLES.map(async (role) => {
        const page = await findCmoPage(deps, input.bot.id, role).catch(() => null);
        return page ? { role, page } : null;
      }),
    )
  ).filter(
    (
      entry,
    ): entry is { role: (typeof PAGE_ROLES)[number]; page: NonNullable<typeof entry>["page"] } =>
      entry !== null,
  );
  if (pages.length > 0) {
    const campaignPage = pages.find((entry) => entry.role === "campaign")?.page;
    const copy =
      campaignPage &&
      (await deps.repos.pages
        .findById(campaignPage.teamId, browserCopyPageId(campaignPage.spaceId))
        .catch(() => null));
    required.push(
      `Pages: ${pages.map(({ role, page }) => `${PAGE_NAMES[role]} ${page.id}`).join(" · ")}${copy ? ` · Browser copy ${copy.id}` : ""}`,
    );
  }

  const unresolved = (entries ?? [])
    .filter((entry) => UNRESOLVED.has(entry.status))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, RECONCILE_MAX)
    .map((entry) => {
      const where = link(entry);
      return `${entry.platform} ${entry.action}${where ? ` ${where}` : ""} (${entry.status} ${ago(entry.updatedAt, now)}${where ? "" : ", see the journal"})`;
    });
  if (unresolved.length > 0) optional.push(`Reconcile first: ${unresolved.join(" · ")}`);

  const campaign = pages.find((entry) => entry.role === "campaign")?.page;
  if (campaign) {
    const checkpoint = sectionLines(campaign.body, "## Checkpoint").join(" ");
    optional.push(
      !checkpoint || CHECKPOINT_UNSET.test(checkpoint)
        ? "Checkpoint: none yet; write one under Campaign ## Checkpoint before this run ends."
        : `Checkpoint: ${clip(checkpoint, CHECKPOINT_MAX_LENGTH)}`,
    );
  }

  const perPlatform = new Map<string, number>();
  const followUps = scoped
    .filter(
      (entry) =>
        entry.status === "confirmed" &&
        CONVERSATION.has(entry.action) &&
        entry.updatedAt >= now - GROWTH_FOLLOW_UP_WINDOW_MS &&
        link(entry) !== null,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((entry) => {
      const seen = perPlatform.get(entry.platform) ?? 0;
      perPlatform.set(entry.platform, seen + 1);
      return seen < FOLLOW_UP_PER_PLATFORM;
    })
    .map(
      (entry) => `${entry.platform} ${entry.action} ${link(entry)} (${ago(entry.updatedAt, now)})`,
    );
  if (followUps.length > 0) optional.push(`Follow up: ${followUps.join(" · ")}`);

  // The campaign's own state, in the bot's words: what to revisit, what is
  // blocked today, the communities it watches and the Discord scope.
  // The kit's own one-line purpose under a heading is the template, not state.
  const kit = findBotTemplate("cmo");
  const kitLines = (title: string, heading: string): Set<string> =>
    new Set(sectionLines(kit?.pages.find((page) => page.title === title)?.body ?? "", heading));
  const stateLines = (body: string | undefined, title: string, heading: string): string[] => {
    if (!body) return [];
    const placeholders = kitLines(title, heading);
    return sectionLines(body, heading)
      .filter((line) => !placeholders.has(line))
      .slice(0, STATE_LINES_MAX)
      .map((line) => clip(line, STATE_LINE_MAX_LENGTH));
  };
  const journalBlocks = (await browserActivityBlocks(deps, input.bot.id, input.now).catch(() => []))
    .filter((block) => (input.platforms as readonly string[]).includes(block.platform))
    .map((block) => blockWords(block, zone));
  const blocked = stateLines(campaign?.body, CMO_PAGE_TITLES.campaign, "## Blocked").filter(
    (line) => {
      const dated = DATE_IN_LINE.exec(line)?.[1];
      if (!dated) return false;
      const at = Date.parse(`${dated}T00:00:00Z`);
      return Number.isFinite(at) && now - at <= BLOCKED_WINDOW_MS + 86_400_000;
    },
  );
  const skipped = [...journalBlocks, ...blocked];
  if (skipped.length > 0) optional.splice(0, 0, `Blocked (skip today): ${skipped.join(" · ")}`);
  const next = stateLines(campaign?.body, CMO_PAGE_TITLES.campaign, "## Next");
  if (next.length > 0) optional.push(`Next: ${next.join(" · ")}`);
  const communities = pages.find((entry) => entry.role === "communities")?.page;
  const watch = stateLines(communities?.body, CMO_PAGE_TITLES.communities, "## Watchlist");
  if (watch.length > 0) optional.push(`Watch: ${watch.join(" · ")}`);
  if ((input.platforms as readonly string[]).includes("discord")) {
    const discord = stateLines(communities?.body, CMO_PAGE_TITLES.communities, "## Discord");
    if (discord.length > 0) optional.push(`Discord: ${discord.join(" · ")}`);
  }
  const social = pages.find((entry) => entry.role === "social")?.page;
  if (social) {
    const nextActions = sectionLines(social.body, "## Next actions").join(" ");
    if (nextActions) optional.push(`Next actions: ${clip(nextActions, NEXT_ACTIONS_MAX_LENGTH)}`);
  }

  const render = (lines: readonly string[]) =>
    `${CMO_DIGEST_HEADING}:\n${lines.map((line) => `- ${line}`).join("\n")}`;
  const kept = [...required];
  for (const line of optional) {
    if (render([...kept, line]).length > GROWTH_DIGEST_MAX_LENGTH) continue;
    kept.push(line);
  }
  return clip(render(kept), GROWTH_DIGEST_MAX_LENGTH);
}
