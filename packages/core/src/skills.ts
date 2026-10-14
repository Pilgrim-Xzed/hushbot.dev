import type {
  AddSkillResult,
  Skill,
  AddSkillInput as SkillAdditionInput,
  SkillId,
  SkillStarterSkip,
} from "@hush/contracts";
import { AddSkillInput, findSkill } from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { BotNotFoundError, requireBot } from "./chat.js";
import type { BotSkill } from "./domain.js";
import { SubscriptionRequiredError } from "./entitlements.js";
import { LimitReachedError } from "./errors.js";
import { createSchedule } from "./schedules.js";
import { createPage, createSpace } from "./spaces.js";

/** Thrown when the bot doesn't have the skill. */
export class SkillNotFoundError extends Error {
  constructor() {
    super("Skill not found");
    this.name = "SkillNotFoundError";
  }
}

export type SkillDeps = Pick<ChatDeps, "repos" | "now" | "locks">;

/** What adding a skill did: the skill on the bot, and its starter items. */
export type AddedSkill = Omit<AddSkillResult, "skill"> & { skill: BotSkill };

/**
 * Skill writes for a bot hold this key, never the bare bot id (the run lock).
 * A starter kit is created through the schedule and space services, which
 * take their own `schedules:` and `spaces:` keys inside it, so no key nests.
 */
export function skillsLock(botId: string): string {
  return `skills:${botId}`;
}

/** Sessions share the parent's live skill selection; validate the relationship before use. */
async function skillOwner(deps: Pick<SkillDeps, "repos">, userId: string, botId: string) {
  const bot = await requireBot(deps, userId, botId);
  if (!bot.parentBotId) return bot;
  const parent = await requireBot(deps, userId, bot.parentBotId);
  if (parent.parentBotId) throw new BotNotFoundError();
  return parent;
}

/** The bot's skills the library still has, in the order they were added. Throws BotNotFoundError. */
export async function listSkills(
  deps: Pick<SkillDeps, "repos">,
  input: { userId: string; botId: string },
): Promise<BotSkill[]> {
  const bot = await skillOwner(deps, input.userId, input.botId);
  const skills = await deps.repos.skills.listByBot(bot.id);
  return skills.filter((skill) => findSkill(skill.skillId) !== null);
}

/**
 * The library entries of the bot's enabled skills, in the order they were
 * added, for its runs. Sessions inherit their verified parent's selection.
 */
export async function enabledSkills(
  deps: Pick<SkillDeps, "repos">,
  botId: string,
): Promise<Skill[]> {
  const bot = await deps.repos.bots.findById(botId);
  if (!bot) throw new BotNotFoundError();
  const owner = await skillOwner(deps, bot.userId, botId);
  const skills = await deps.repos.skills.listByBot(owner.id);
  return skills.flatMap((skill) => {
    const entry = skill.enabled ? findSkill(skill.skillId) : null;
    return entry ? [entry] : [];
  });
}

/**
 * Adds a library skill to the bot, turned on, and creates the starter items
 * the owner picked: tasks by index into the skill's suggestions (others are
 * ignored), and its space with the starter pages. A skill already on the bot
 * is turned on and returned; nothing is created again. Starter items the bot
 * has no plan or no room for are skipped, but the skill is added anyway.
 * What the kit creates is the owner's from then on. Throws BotNotFoundError.
 */
export async function addSkill(
  deps: SkillDeps,
  input: { userId: string } & SkillAdditionInput,
): Promise<AddedSkill> {
  const bot = await skillOwner(deps, input.userId, input.botId);
  const parsed = AddSkillInput.safeParse(input);
  const entry = parsed.success ? findSkill(parsed.data.skillId) : null;
  if (!parsed.success || !entry) throw new Error("Invalid skill");
  const { starter, timeZone } = parsed.data;
  return deps.locks.withLock(skillsLock(bot.id), async () => {
    const now = deps.now();
    const existing = await deps.repos.skills.find(bot.id, entry.id);
    if (existing) {
      const skill = existing.enabled ? existing : { ...existing, enabled: true, updatedAt: now };
      if (skill !== existing) await deps.repos.skills.update(skill);
      return { skill, created: { tasks: 0, pages: 0 }, skipped: null };
    }
    const skill: BotSkill = {
      botId: bot.id,
      skillId: entry.id,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
    await deps.repos.skills.upsert(skill);

    const created = { tasks: 0, pages: 0 };
    let skipped: SkillStarterSkip | null = null;
    const owner = { userId: input.userId, botId: bot.id };
    const tasks = entry.starter.tasks.filter((_, index) => starter.tasks.includes(index));
    for (const task of tasks) {
      // Guaranteed by AddSkillInput whenever tasks are chosen.
      if (timeZone === undefined) break;
      try {
        await createSchedule(deps, {
          ...owner,
          instruction: task.instruction,
          days: [...task.days],
          time: task.time,
          timeZone,
          // A skill that never uses the computer never boots it on its own.
          useComputer: entry.uses.includes("computer"),
        });
        created.tasks += 1;
      } catch (error) {
        skipped = starterSkip(error);
        // Once one task is refused, the rest would be too.
        break;
      }
    }
    if (starter.space && entry.starter.space) {
      try {
        const space = await createSpace(deps, {
          userId: input.userId,
          name: entry.starter.space.name,
        });
        for (const page of entry.starter.space.pages) {
          await createPage(deps, { userId: input.userId, spaceId: space.id, ...page });
          created.pages += 1;
        }
      } catch (error) {
        const skip = starterSkip(error);
        skipped ??= skip;
      }
    }
    return { skill, created, skipped };
  });
}

/** Why a starter item was refused; anything else is a real failure and propagates. */
function starterSkip(error: unknown): SkillStarterSkip {
  if (error instanceof SubscriptionRequiredError) return "needs_plan";
  if (error instanceof LimitReachedError) return "limit";
  throw error;
}

/**
 * Turns the bot's skill on or off; the bot sees it from its next run. Throws
 * BotNotFoundError or SkillNotFoundError.
 */
export async function setSkillEnabled(
  deps: SkillDeps,
  input: { userId: string; botId: string; skillId: SkillId; enabled: boolean },
): Promise<BotSkill> {
  const bot = await skillOwner(deps, input.userId, input.botId);
  return deps.locks.withLock(skillsLock(bot.id), async () => {
    const current = await deps.repos.skills.find(bot.id, input.skillId);
    if (!current || !findSkill(current.skillId)) throw new SkillNotFoundError();
    if (current.enabled === input.enabled) return current;
    const next: BotSkill = { ...current, enabled: input.enabled, updatedAt: deps.now() };
    await deps.repos.skills.update(next);
    return next;
  });
}

/**
 * Removes the skill from the bot; the tasks and pages its starter kit created
 * stay. A no-op when the bot doesn't have it. Throws BotNotFoundError.
 */
export async function removeSkill(
  deps: SkillDeps,
  input: { userId: string; botId: string; skillId: SkillId },
): Promise<void> {
  const bot = await skillOwner(deps, input.userId, input.botId);
  await deps.locks.withLock(skillsLock(bot.id), () =>
    deps.repos.skills.delete(bot.id, input.skillId),
  );
}
