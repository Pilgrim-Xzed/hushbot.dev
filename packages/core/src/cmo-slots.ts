import type { SkillId } from "@hush/contracts";
import { channelSkill } from "@hush/contracts";
import type { Bot, Schedule } from "./domain.js";
import type { Repos } from "./repos.js";
import type { ScheduleDeps } from "./schedules.js";
import { upsertCmoSlotSchedules } from "./schedules.js";

/** The channel skills a confirmed plan's channels name, each once, in card order. */
export function planChannelSkills(channels: readonly { id: string }[]): SkillId[] {
  const skills: SkillId[] = [];
  for (const channel of channels) {
    const skill = channelSkill(channel.id);
    if (skill && !skills.includes(skill)) skills.push(skill);
  }
  return skills;
}

/**
 * The owner's plan confirmation, applied: the named skills go on the bot
 * (turned on, no starter kits; a skill already there stays as it is) and the
 * five slot schedules are created or refreshed, each on only while one of
 * its skills is enabled by this plan (Measure always). The model never
 * creates schedules; this does, from the owner's decision. Without a zone (a
 * decision recovered after a crash) the slots stay where they already sit,
 * UTC before any. Slots that find no room among the bot's schedules are left
 * for later, so the confirmation itself never fails on the cap.
 */
export async function ensureCmoSlots(
  deps: ScheduleDeps,
  bot: Bot,
  enabledSkillIds: readonly SkillId[],
  timeZone?: string,
): Promise<Schedule[]> {
  const now = deps.now();
  const skills = [...new Set(enabledSkillIds)];
  for (const skillId of skills) {
    const current = await deps.repos.skills.find(bot.id, skillId);
    if (!current) {
      await deps.repos.skills.upsert({
        botId: bot.id,
        skillId,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      });
    } else if (!current.enabled) {
      await deps.repos.skills.update({ ...current, enabled: true, updatedAt: now });
    }
  }
  // Slot schedules sit outside the owner's cap: there are five and the template owns them.
  return await upsertCmoSlotSchedules(deps, {
    userId: bot.userId,
    botId: bot.id,
    enabledSkills: skills,
    timeZone: timeZone ?? (await cmoTimeZone(deps, bot.id)),
  });
}

/**
 * The CMO's one zone (R7): the one its slots already sit in, else
 * `fallback`, else UTC. Quiet hours, daily caps and "today" counts, proposal
 * days, the weekly review's window and Results weeks all count in it, so
 * they agree. Coarse location: never logged.
 */
export async function cmoTimeZone(
  deps: { repos: Pick<Repos, "schedules"> },
  botId: string,
  fallback?: string,
): Promise<string> {
  const placed = (await deps.repos.schedules.listByBot(botId)).find((schedule) => schedule.slot);
  return placed?.timeZone ?? fallback ?? "UTC";
}
