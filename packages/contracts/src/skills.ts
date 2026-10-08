import * as z from "zod";
import { Id, IsoDate } from "./domain.js";
import { TimeZoneSchema } from "./schedules.js";
import { SKILL_IDS, SKILL_STARTER_TASKS_MAX } from "./skills-catalog.js";

export const SkillIdSchema = z.enum(SKILL_IDS);

/**
 * Wire skill on a bot — never carries botId or userId. A disabled skill stays
 * on the bot, but the bot doesn't see it until it is turned back on.
 */
export const BotSkillSchema = z.object({
  skillId: SkillIdSchema,
  enabled: z.boolean(),
  addedAt: IsoDate,
});
export type BotSkill = z.infer<typeof BotSkillSchema>;

/**
 * Which starter items to create with the skill: indexes into its suggested
 * tasks, and whether to create its space with the starter pages.
 */
export const SkillStarterInput = z.object({
  tasks: z
    .array(
      z
        .number()
        .int()
        .min(0)
        .max(SKILL_STARTER_TASKS_MAX - 1),
    )
    .max(SKILL_STARTER_TASKS_MAX)
    .refine((tasks) => new Set(tasks).size === tasks.length, "Tasks must be unique")
    .default([]),
  space: z.boolean().default(false),
});

/** Adding a skill already on the bot returns it and creates no starter items. */
export const AddSkillInput = z
  .object({
    botId: Id,
    skillId: SkillIdSchema,
    starter: SkillStarterInput.default({ tasks: [], space: false }),
    /** The owner's zone for starter tasks; required when any are chosen. Never logged. */
    timeZone: TimeZoneSchema.optional(),
  })
  .refine((input) => input.starter.tasks.length === 0 || input.timeZone !== undefined, {
    error: "Starter tasks need a time zone",
    path: ["timeZone"],
  });
export type AddSkillInput = z.input<typeof AddSkillInput>;

/**
 * Why chosen starter items were not created: the bot needs a plan to run
 * tasks, or it has no room left for more tasks, spaces or pages.
 */
export const SKILL_STARTER_SKIPS = ["needs_plan", "limit"] as const;
export const SkillStarterSkipSchema = z.enum(SKILL_STARTER_SKIPS);
export type SkillStarterSkip = z.infer<typeof SkillStarterSkipSchema>;

/** The skill is added even when starter items are skipped. */
export const AddSkillResultSchema = z.object({
  skill: BotSkillSchema,
  /** Starter items created by this call; none when the skill was already on the bot. */
  created: z.object({ tasks: z.number().int().min(0), pages: z.number().int().min(0) }),
  skipped: SkillStarterSkipSchema.nullable(),
});
export type AddSkillResult = z.infer<typeof AddSkillResultSchema>;
