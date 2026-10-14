import { createHash } from "node:crypto";
import { SCHEDULES_PER_BOT_MAX, TimeZoneSchema } from "@hush/contracts";
import { requireBot } from "./chat.js";
import { cmoTimeZone } from "./cmo-slots.js";
import type { Schedule } from "./domain.js";
import { requireEntitlement } from "./entitlements.js";
import { LimitReachedError } from "./errors.js";
import type { ScheduleDeps } from "./schedules.js";
import { nextOccurrence, scheduleLock } from "./schedules.js";

export function seoScheduleId(botId: string): string {
  return `seo-${createHash("sha256").update(botId).digest("hex").slice(0, 32)}`;
}
export const SEO_SCHEDULE_INSTRUCTION =
  "Review repository SEO for this product. Use seo_get to read the selected repository, existing fixes and authority. The server refreshes the bound public site's snapshot before this run when public fetch is available. Read Site snapshot, Product brief and repository instructions. Reuse existing work. Use seo_read at a pinned commit and seo_prepare for at most one focused, evidence-backed improvement. Saved SEO autopilot alone decides whether a routine draft pull request opens. Show a present_seo review only for new work needing attention; do not repeat existing access requests. Never merge, deploy, publish to social platforms or expand access. If there is no useful change, stop with a short status.";

export async function getSeoSchedule(deps: Pick<ScheduleDeps, "repos">, botId: string) {
  const schedule = await deps.repos.schedules.findById(botId, seoScheduleId(botId));
  return schedule
    ? {
        id: schedule.id,
        enabled: schedule.enabled,
        days: schedule.days,
        time: schedule.time,
        timeZone: schedule.timeZone,
        nextRunAt: schedule.nextRunAt?.toISOString() ?? null,
      }
    : null;
}

/** A single recurring task, created only by the owner's SEO autopilot consent. */
export async function syncSeoSchedule(
  deps: ScheduleDeps,
  input: { userId: string; botId: string; enabled: boolean; timeZone?: string },
): Promise<void> {
  const bot = await requireBot(deps, input.userId, input.botId);
  if (bot.templateId !== "cmo" || bot.parentBotId) throw new Error("SEO requires a product CMO");
  await deps.locks.withLock(scheduleLock(bot.id), async () => {
    const existing = await deps.repos.schedules.findById(bot.id, seoScheduleId(bot.id));
    if (!input.enabled && !existing) return;
    if (input.enabled) await requireEntitlement(deps, input.userId, { kind: "send" });
    if (
      !existing &&
      (await deps.repos.schedules.listByBot(bot.id)).filter((schedule) => !schedule.slot).length >=
        SCHEDULES_PER_BOT_MAX
    )
      throw new LimitReachedError("schedules");
    const timeZone =
      existing?.timeZone ??
      (await cmoTimeZone(
        deps,
        bot.id,
        input.timeZone ? TimeZoneSchema.parse(input.timeZone) : "UTC",
      ));
    const now = deps.now();
    const rule = {
      days: existing?.days ?? ["mon" as const],
      time: existing?.time ?? "09:00",
      timeZone,
    };
    const schedule: Schedule = {
      ...(existing ?? {
        id: seoScheduleId(bot.id),
        botId: bot.id,
        lastRunAt: null,
        lastOutcome: null,
        createdAt: now,
      }),
      ...rule,
      instruction: SEO_SCHEDULE_INSTRUCTION,
      enabled: input.enabled,
      nextRunAt: input.enabled
        ? existing?.enabled && existing.nextRunAt
          ? existing.nextRunAt
          : nextOccurrence(rule, now)
        : null,
      useComputer: false,
      freshStart: true,
      effort: existing?.effort ?? "medium",
      updatedAt: now,
    };
    if (existing) await deps.repos.schedules.update(schedule);
    else await deps.repos.schedules.create(schedule);
    if (input.enabled)
      for (const skillId of ["seo", "site_fixes"] as const) {
        const skill = await deps.repos.skills.find(bot.id, skillId);
        if (!skill)
          await deps.repos.skills.upsert({
            botId: bot.id,
            skillId,
            enabled: true,
            createdAt: now,
            updatedAt: now,
          });
        else if (!skill.enabled)
          await deps.repos.skills.update({ ...skill, enabled: true, updatedAt: now });
      }
  });
}
