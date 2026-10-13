import { createHash } from "node:crypto";
import type { BotTemplateId, CmoRole } from "@hush/contracts";
import {
  CMO_PAGE_ROLES,
  CMO_PRIOR_KIT_BODIES,
  findBotTemplate,
  SPACES_PER_WORKSPACE_MAX,
} from "@hush/contracts";
import { BotNotFoundError, requireBot } from "./chat.js";
import { findRolePage } from "./cmo-space.js";
import { cmoStructurePages } from "./cmo-structure.js";
import type { Bot, BotSkill, Page, Space } from "./domain.js";
import { briefFacts, voiceNeverSay } from "./draft-lint.js";
import type { BotLocks } from "./locks.js";
import type { Repos } from "./repos.js";
import { requireWorkspace, spacesLock } from "./spaces.js";

type TemplateDeps = { repos: Repos; now: () => Date; locks: BotLocks };

/** How much of the brief's summary rides along in every run's instructions. */
export const BRIEF_DIGEST_MAX_LENGTH = 1500;
/** The most competitor names a run reads, and their bounds (A§6.2). */
export const COMPETITORS_MAX = 20;
export const COMPETITOR_NAME_MIN_LENGTH = 2;
export const COMPETITOR_NAME_MAX_LENGTH = 40;

/** Reserved identifiers survive retries without storing the caller's nonce. */
export function templateSpaceId(botId: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["hush-template-space", botId]))
    .digest("hex");
}

/**
 * Setup is optional after bot creation. Failure leaves the owned bot pending,
 * ready for an explicit retry. The repository commits the kit and ready flag
 * together, so no retry overwrites pages or re-enables a removed skill.
 */
export async function retryBotTemplateSetup(
  deps: TemplateDeps,
  input: { userId: string; botId: string },
): Promise<Bot> {
  const bot = await requireBot(deps, input.userId, input.botId);
  const template = bot.templateId ? findBotTemplate(bot.templateId) : null;
  if (!template || bot.parentBotId || !bot.templateSpaceId) throw new BotNotFoundError();
  if (bot.templateSetup === "ready") return bot;
  try {
    const team = await requireWorkspace(deps, input.userId);
    return await deps.locks.withLock(spacesLock(team.id), async () => {
      const current = await requireBot(deps, input.userId, bot.id);
      if (current.templateSetup === "ready") return current;
      const spaces = await deps.repos.spaces.listByTeamId(team.id);
      if (spaces.length >= SPACES_PER_WORKSPACE_MAX) return current;
      const now = deps.now();
      const space: Space = {
        id: bot.templateSpaceId!,
        teamId: team.id,
        name: `${bot.name.slice(0, 34)} · Marketing`,
        createdAt: now,
        updatedAt: now,
      };
      // The CMO is the only template: its Space starts in its structure, the
      // four sections first (parents before children), then its fixed pages.
      const pages = cmoStructurePages({ teamId: team.id, spaceId: space.id, at: now });
      // Every template skill, on, with no starter kit: the Space above is theirs.
      const skills: BotSkill[] = template.skillIds.map((skillId) => ({
        botId: bot.id,
        skillId,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      }));
      return deps.repos.bots.completeTemplateSetup({
        botId: bot.id,
        userId: input.userId,
        space,
        pages,
        skills,
      });
    });
  } catch {
    // A commit may have succeeded before its response was lost. Read it back
    // when possible; never expose a storage error that could contain content.
    return (await deps.repos.bots.findById(bot.id).catch(() => null)) ?? bot;
  }
}

export type BotTemplateContext = {
  id: BotTemplateId;
  spaceId: string | null;
  /** The Product brief page as this run found it; absent when the Space has none. */
  briefPage?: { id: string; revision: number };
  /**
   * The Product brief, Campaign and Results pages all still read exactly as
   * the template (today's or an earlier kit) wrote them: a new Space with
   * nothing in it to read, whose brief a write cannot lose anything from.
   * Absent once anyone changed one of them, and whenever one is missing or
   * the pages could not be read.
   */
  fresh?: true;
  /** The Product brief's ## Summary, cut to BRIEF_DIGEST_MAX_LENGTH; absent when empty. */
  brief?: string;
  /** The Voice page's "## Never say" phrases, for the draft lint; absent when none. */
  neverSay?: readonly string[];
  /**
   * The Product brief's supported claims, one per line, for the draft lint's
   * figures check; absent when the Space has no brief page. Present (even
   * empty), every figure in publish copy needs a claim that backs it.
   */
  facts?: readonly string[];
  /** The Competitors page's names, for autopilot's sensitive screen; absent when none. */
  competitors?: readonly string[];
};

/**
 * The text under `## Summary` up to the next H2, blank runs collapsed and cut
 * to the cap with an ellipsis. Empty when the page has no such section.
 */
export function briefDigest(body: string): string {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+Summary\s*$/i.test(line));
  if (start < 0) return "";
  const section: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    section.push(line.trimEnd());
  }
  const text = section
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text.length <= BRIEF_DIGEST_MAX_LENGTH) return text;
  return `${text.slice(0, BRIEF_DIGEST_MAX_LENGTH - 1).trimEnd()}…`;
}

/** Where a competitor's name ends on its bullet: a dash, a colon, a parenthesis or a comma. */
const NAME_END = /\s[—–-]\s|[:(,]/;

/**
 * The names under the Competitors page's `## Competitors` bullets: each
 * top-level bullet's text up to the first " — ", " - ", ":", "(" or ",",
 * emphasis and link markup dropped; 2–40 characters, each once (ignoring
 * case), at most COMPETITORS_MAX. Sub-bullets and prose are notes, not names.
 */
export function competitorNames(body: string): string[] {
  const rows = body.split(/\r?\n/);
  const start = rows.findIndex((row) => /^##\s+Competitors\s*$/i.test(row.trim()));
  if (start < 0) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const row of rows.slice(start + 1)) {
    if (/^##\s/.test(row)) break;
    const bullet = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(row);
    if (!bullet) continue;
    const text = (bullet[1] ?? "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "");
    const name = text.split(NAME_END)[0]?.trim() ?? "";
    if (name.length < COMPETITOR_NAME_MIN_LENGTH || name.length > COMPETITOR_NAME_MAX_LENGTH) {
      continue;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    if (names.length >= COMPETITORS_MAX) break;
  }
  return names;
}

/** How the kit's Product brief reads before the owner or the bot has written one. */
const BRIEF_UNSET = /^not set\b/i;

/** Whether the Product brief is still the page template's placeholder, or missing altogether. */
export function isBriefUnset(brief: string | undefined): boolean {
  return !brief || BRIEF_UNSET.test(brief);
}

/** The pages a run reads before using product facts; while all read as written, it need not. */
const FRESH_PAGE_ROLES = ["brief", "campaign", "results"] as const satisfies readonly CmoRole[];

/** A page body compared as text: line endings and the whitespace around it don't count. */
const asWritten = (body: string): string => body.replace(/\r\n?/g, "\n").trim();

/** Root settings are authoritative for task sessions, including after setup retries. */
export async function botTemplateContext(
  deps: Pick<TemplateDeps, "repos">,
  bot: Bot,
): Promise<BotTemplateContext | undefined> {
  const parent = bot.parentBotId ? await deps.repos.bots.findById(bot.parentBotId) : bot;
  if (!parent || parent.userId !== bot.userId || parent.parentBotId) {
    throw new BotNotFoundError();
  }
  if (!parent.templateId) return undefined;
  const unavailable: BotTemplateContext = { id: parent.templateId, spaceId: null };
  if (parent.templateSetup !== "ready" || !parent.templateSpaceId) return unavailable;
  const team = await deps.repos.teams.findByOwnerId(bot.userId);
  if (!team) return unavailable;
  const space = await deps.repos.spaces.findById(team.id, parent.templateSpaceId);
  if (!space) return unavailable;
  // Read once per run; a page listing that fails leaves the brief out, nothing else.
  const pages = await deps.repos.pages.listBySpace(team.id, space.id).catch(() => [] as Page[]);
  // Fixed pages are found by role, wherever they sit and whatever they are titled.
  const rolePage = (role: CmoRole) => findRolePage(pages, space.id, role);
  const kit = findBotTemplate(parent.templateId);
  const kitBody = (role: CmoRole) => kit?.pages[CMO_PAGE_ROLES.indexOf(role)]?.body;
  const briefPage = rolePage("brief");
  const brief = briefDigest(briefPage?.body ?? "");
  const neverSay = voiceNeverSay(rolePage("voice")?.body ?? "");
  const competitors = competitorNames(rolePage("competitors")?.body ?? "");
  // The kit's own guidance under the claims heading is not a claim.
  const kitFacts = new Set(briefFacts(kitBody("brief") ?? ""));
  // A kit body of today's or any earlier kit: nothing anyone wrote.
  const priorBodies = new Set(CMO_PRIOR_KIT_BODIES.map(asWritten));
  const fresh = FRESH_PAGE_ROLES.every((role) => {
    const written = kitBody(role);
    const body = rolePage(role)?.body;
    if (written === undefined || body === undefined) return false;
    return asWritten(body) === asWritten(written) || priorBodies.has(asWritten(body));
  });
  return {
    id: parent.templateId,
    spaceId: space.id,
    ...(briefPage ? { briefPage: { id: briefPage.id, revision: briefPage.revision } } : {}),
    ...(fresh ? { fresh: true as const } : {}),
    ...(brief ? { brief } : {}),
    ...(neverSay.length ? { neverSay } : {}),
    ...(briefPage
      ? { facts: briefFacts(briefPage.body).filter((fact) => !kitFacts.has(fact)) }
      : {}),
    ...(competitors.length ? { competitors } : {}),
  };
}
