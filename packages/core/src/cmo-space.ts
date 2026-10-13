import type { CmoRole } from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { cmoPageId, cmoPlanNeedsLedger, planCmoStructure } from "./cmo-structure.js";
import type { Bot, Page } from "./domain.js";
import type { Repos } from "./repos.js";
import { announceSpaceChange, spacesLock } from "./spaces.js";

/**
 * Keeps a CMO's Space in its structure: old flat Spaces upgrade themselves
 * the first time anything reads them, and a Space knocked out of shape heals
 * at the next check. Best effort, serialized on the workspace's spaces lock,
 * and checked at most once per CMO_STRUCTURE_RECHECK_MS per Space in this
 * process. Moves and title restores keep each page's revision, body, editor
 * and time: they are not edits.
 */
export const CMO_STRUCTURE_RECHECK_MS = 10 * 60_000;

/** The ledger rows read for page bindings while a Space is first structured. */
const BOUND_ITEMS_MAX = 500;
const BOUND_CHANNELS = new Set(["cms", "site", "video"]);

type StructureDeps = Pick<ChatDeps, "repos" | "now" | "locks"> & Partial<Pick<ChatDeps, "events">>;

/** When each Space was last found structured, per repository (so per process). */
const verifiedAt = new WeakMap<object, Map<string, number>>();

function verified(repos: Repos): Map<string, number> {
  let spaces = verifiedAt.get(repos);
  if (!spaces) {
    spaces = new Map();
    verifiedAt.set(repos, spaces);
  }
  return spaces;
}

/**
 * Brings the bot's (or its root's) CMO Space to its structure. True when the
 * Space is structured afterwards, or was checked recently; false for a bot
 * that is not a ready CMO, a missing Space, or a write that lost a race
 * (nothing is recorded then, so the next call tries again). Never logs.
 */
export async function ensureCmoStructure(
  deps: StructureDeps,
  bot: Pick<
    Bot,
    "id" | "userId" | "parentBotId" | "templateId" | "templateSetup" | "templateSpaceId"
  >,
): Promise<boolean> {
  const root = bot.parentBotId ? await deps.repos.bots.findById(bot.parentBotId) : bot;
  if (
    !root ||
    root.userId !== bot.userId ||
    root.parentBotId ||
    root.templateId !== "cmo" ||
    root.templateSetup !== "ready" ||
    !root.templateSpaceId
  ) {
    return false;
  }
  const spaceId = root.templateSpaceId;
  const checks = verified(deps.repos);
  const last = checks.get(spaceId);
  if (last !== undefined && deps.now().getTime() - last < CMO_STRUCTURE_RECHECK_MS) return true;
  const team = await deps.repos.teams.findByOwnerId(root.userId);
  if (!team) return false;
  const outcome = await deps.locks.withLock(spacesLock(team.id), async () => {
    const space = await deps.repos.spaces.findById(team.id, spaceId);
    if (!space) return "missing" as const;
    const pages = await deps.repos.pages.listBySpace(team.id, spaceId);
    const boundPageIds = new Set<string>();
    if (cmoPlanNeedsLedger(spaceId, pages)) {
      const items = await deps.repos.marketingItems.listByBot(root.id, {}, BOUND_ITEMS_MAX);
      for (const item of items) {
        if (item.pageId && BOUND_CHANNELS.has(item.channel)) boundPageIds.add(item.pageId);
      }
    }
    const plan = planCmoStructure({
      teamId: team.id,
      spaceId,
      spaceCreatedAt: space.createdAt,
      pages,
      boundPageIds,
    });
    for (const page of plan.create) await deps.repos.pages.create(page);
    // One write per page, its move and title together, at the revision it has.
    const next = new Map<string, Page>();
    for (const { page, parentId, position } of plan.move) {
      next.set(page.id, { ...page, parentId, position });
    }
    for (const { page, title } of plan.retitle) {
      next.set(page.id, { ...(next.get(page.id) ?? page), title });
    }
    for (const page of next.values()) {
      if (!(await deps.repos.pages.update(page, page.revision))) return "lost" as const;
    }
    return plan.create.length + next.size > 0 ? ("changed" as const) : ("unchanged" as const);
  });
  if (outcome === "missing" || outcome === "lost") return false;
  checks.set(spaceId, deps.now().getTime());
  if (outcome === "changed" && deps.events) {
    await announceSpaceChange({ repos: deps.repos, events: deps.events }, root.userId, spaceId);
  }
  return true;
}

/** Every ready root CMO of the owner, one after another; failures are swallowed. */
export async function ensureCmoStructures(deps: StructureDeps, userId: string): Promise<void> {
  const bots = await deps.repos.bots.listByUserId(userId);
  for (const bot of bots) {
    if (bot.parentBotId || bot.templateId !== "cmo" || bot.templateSetup !== "ready") continue;
    await ensureCmoStructure(deps, bot).catch(() => false);
  }
}

/** The Space's fixed page for `role`, found by its id among `pages`. */
export function findRolePage<T extends Pick<Page, "id">>(
  pages: readonly T[],
  spaceId: string,
  role: CmoRole,
): T | null {
  const id = cmoPageId(spaceId, role);
  return pages.find((page) => page.id === id) ?? null;
}

/** The bot's fixed page for `role`, or null when the bot has no ready Space or the page is gone. */
export async function findCmoPage(
  deps: { repos: Pick<Repos, "bots" | "teams" | "pages"> },
  botId: string,
  role: CmoRole,
): Promise<Page | null> {
  const bot = await deps.repos.bots.findById(botId);
  if (!bot?.templateSpaceId || bot.templateSetup !== "ready") return null;
  const team = await deps.repos.teams.findByOwnerId(bot.userId);
  if (!team) return null;
  const page = await deps.repos.pages.findById(team.id, cmoPageId(bot.templateSpaceId, role));
  return page?.spaceId === bot.templateSpaceId ? page : null;
}
