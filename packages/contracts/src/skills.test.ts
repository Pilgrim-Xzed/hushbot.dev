import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type * as z from "zod";
import {
  AddSkillInput,
  AddSkillResultSchema,
  appContract,
  BotSkillSchema,
  CreateScheduleInput,
  findSkill,
  PAGE_TITLE_MAX_LENGTH,
  PAGES_PER_SPACE_MAX,
  PageBodyInput,
  PageTitleInput,
  SCHEDULE_DAYS,
  SCHEDULE_INSTRUCTION_MAX_LENGTH,
  SCHEDULES_PER_BOT_MAX,
  ScheduleDaysSchema,
  ScheduleInstructionInput,
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_IDS,
  SKILL_STARTER_SKIPS,
  SKILL_STARTER_TASKS_MAX,
  SKILL_USES,
  SKILLS,
  SkillIdSchema,
  SPACE_NAME_MAX_LENGTH,
  SpaceNameInput,
  TimeOfDaySchema,
} from "./index.js";

/** The zod input schema a contract procedure validates with. */
function inputOf(procedure: unknown) {
  return (procedure as { "~orpc": { inputSchema: z.ZodType } })["~orpc"].inputSchema;
}

/** The zod output schema a contract procedure validates with. */
function outputOf(procedure: unknown) {
  return (procedure as { "~orpc": { outputSchema: z.ZodType } })["~orpc"].outputSchema;
}

function source(file: string): string {
  return readFileSync(new URL(file, import.meta.url), "utf8");
}

const PLAYBOOK_SECTIONS = [
  "## When to use",
  "## How to work",
  "## What to keep in Spaces",
  "## Ask first",
  "## How to reply",
];

describe("skill library", () => {
  it("lists all ten skills once, in library order", () => {
    expect(SKILL_IDS).toHaveLength(10);
    expect(SKILLS.map((skill) => skill.id)).toEqual([...SKILL_IDS]);
    expect(new Set(SKILLS.map((skill) => skill.name)).size).toBe(SKILLS.length);
  });

  it("names and describes each skill in at most two short lines", () => {
    expect(SKILL_DESCRIPTION_MAX_LENGTH).toBe(110);
    for (const skill of SKILLS) {
      expect(skill.name.trim()).toBe(skill.name);
      expect(skill.name.length).toBeGreaterThan(0);
      expect(skill.name.length).toBeLessThanOrEqual(24);
      expect(skill.description.trim()).toBe(skill.description);
      expect(skill.description.length).toBeGreaterThan(0);
      expect(skill.description.length).toBeLessThanOrEqual(SKILL_DESCRIPTION_MAX_LENGTH);
      expect(skill.description).not.toContain("\n");
      expect(skill.description.endsWith(".")).toBe(true);
    }
  });

  it("names what each skill uses, in chip order, matching its starter kit", () => {
    expect(SKILL_USES).toEqual(["computer", "spaces", "schedule", "asks_you"]);
    for (const skill of SKILLS) {
      expect(skill.uses.length).toBeGreaterThan(0);
      expect(skill.uses).toEqual(SKILL_USES.filter((use) => skill.uses.includes(use)));
      expect(new Set(skill.uses).size).toBe(skill.uses.length);
      expect(skill.uses.includes("schedule")).toBe(skill.starter.tasks.length > 0);
      expect(skill.uses.includes("spaces")).toBe(skill.starter.space !== null);
    }
  });

  it("writes every playbook as markdown with the same sections", () => {
    for (const skill of SKILLS) {
      const { playbook } = skill;
      expect(playbook.startsWith(`# ${skill.name}\n\n`)).toBe(true);
      expect(playbook.trim()).toBe(playbook);
      expect(playbook.length).toBeGreaterThan(1000);
      expect(playbook.length).toBeLessThan(3500);
      const positions = PLAYBOOK_SECTIONS.map((section) => playbook.indexOf(`\n${section}\n`));
      expect(positions.every((position) => position > 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    }
  });

  it("suggests starter tasks a schedule accepts", () => {
    for (const skill of SKILLS) {
      expect(skill.starter.tasks.length).toBeLessThanOrEqual(SKILL_STARTER_TASKS_MAX);
      expect(skill.starter.tasks.length).toBeLessThanOrEqual(SCHEDULES_PER_BOT_MAX);
      for (const task of skill.starter.tasks) {
        expect(ScheduleInstructionInput.parse(task.instruction)).toBe(task.instruction);
        expect(task.instruction.length).toBeLessThanOrEqual(SCHEDULE_INSTRUCTION_MAX_LENGTH);
        const [label = ""] = task.instruction.split("\n");
        expect(label.trim()).toBe(label);
        expect(label.length).toBeGreaterThan(0);
        expect(label.length).toBeLessThanOrEqual(48);
        expect(ScheduleDaysSchema.parse(task.days)).toEqual(task.days);
        expect(task.days).toEqual(SCHEDULE_DAYS.filter((day) => task.days.includes(day)));
        expect(TimeOfDaySchema.parse(task.time)).toBe(task.time);
        const create = {
          botId: "b1",
          instruction: task.instruction,
          days: [...task.days],
          time: task.time,
          timeZone: "UTC",
        };
        expect(CreateScheduleInput.safeParse(create).success).toBe(true);
      }
    }
  });

  it("offers starter spaces and pages that fit the limits", () => {
    const spaces = SKILLS.flatMap((skill) => (skill.starter.space ? [skill.starter.space] : []));
    expect(new Set(spaces.map((space) => space.name)).size).toBe(spaces.length);
    for (const space of spaces) {
      expect(SpaceNameInput.parse(space.name)).toBe(space.name);
      expect(space.name.length).toBeLessThanOrEqual(SPACE_NAME_MAX_LENGTH);
      expect(space.pages.length).toBeGreaterThan(0);
      expect(space.pages.length).toBeLessThanOrEqual(PAGES_PER_SPACE_MAX);
      expect(new Set(space.pages.map((page) => page.title)).size).toBe(space.pages.length);
      for (const page of space.pages) {
        expect(PageTitleInput.parse(page.title)).toBe(page.title);
        expect(page.title.length).toBeLessThanOrEqual(PAGE_TITLE_MAX_LENGTH);
        expect(PageBodyInput.parse(page.body)).toBe(page.body);
        expect(page.body.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("keeps to skill vocabulary everywhere", () => {
    expect(JSON.stringify(SKILLS)).not.toMatch(/templat/i);
    expect(SKILL_IDS.join(" ")).not.toMatch(/templat/i);
    expect(source("./skills-catalog.ts")).not.toMatch(/templat/i);
    expect(source("./skills.ts")).not.toMatch(/templat/i);
  });

  it("finds skills by id and returns null for anything else", () => {
    for (const skill of SKILLS) {
      expect(findSkill(skill.id)).toBe(skill);
    }
    for (const id of ["", "nope", "Researcher", "researcher ", "__proto__", "toString"]) {
      expect(findSkill(id)).toBe(null);
    }
  });

  it("is importable as a zod-free subpath", async () => {
    const skills = await import("@hush/contracts/skills");
    expect(skills.SKILLS).toBe(SKILLS);
    const imports = source("./skills-catalog.ts")
      .split("\n")
      .filter((line) => line.startsWith("import "));
    expect(imports.every((line) => line.startsWith("import type "))).toBe(true);
  });
});

describe("SkillIdSchema", () => {
  it("accepts every library skill and nothing else", () => {
    for (const id of SKILL_IDS) {
      expect(SkillIdSchema.parse(id)).toBe(id);
    }
    for (const id of ["", "Researcher", "custom", "chief-of-staff", 1, null]) {
      expect(SkillIdSchema.safeParse(id).success).toBe(false);
    }
  });
});

describe("BotSkillSchema", () => {
  const skill = { skillId: "researcher", enabled: true, addedAt: "2026-01-02T03:04:05.000Z" };

  it("parses a wire skill, on or off", () => {
    expect(BotSkillSchema.parse(skill)).toEqual(skill);
    expect(BotSkillSchema.parse({ ...skill, enabled: false }).enabled).toBe(false);
  });

  it("never carries botId or userId on the wire", () => {
    const parsed = BotSkillSchema.parse({ ...skill, botId: "b1", userId: "u1" });
    expect("botId" in parsed).toBe(false);
    expect("userId" in parsed).toBe(false);
  });

  it("rejects unknown skills and malformed fields", () => {
    for (const bad of [
      { skillId: "custom" },
      { enabled: "yes" },
      { addedAt: "yesterday" },
      { addedAt: undefined },
    ]) {
      expect(BotSkillSchema.safeParse({ ...skill, ...bad }).success).toBe(false);
    }
  });
});

describe("AddSkillInput", () => {
  const add = { botId: "b1", skillId: "chief_of_staff" };

  it("adds the skill alone by default", () => {
    expect(AddSkillInput.parse(add)).toEqual({ ...add, starter: { tasks: [], space: false } });
    expect("timeZone" in AddSkillInput.parse(add)).toBe(false);
    expect(AddSkillInput.parse({ ...add, starter: { space: true } }).starter).toEqual({
      tasks: [],
      space: true,
    });
    expect(AddSkillInput.parse({ ...add, starter: {} }).starter).toEqual({
      tasks: [],
      space: false,
    });
  });

  it("needs a valid time zone only when starter tasks are chosen", () => {
    const tasks = { ...add, starter: { tasks: [0], space: true } };
    const missing = AddSkillInput.safeParse(tasks);
    expect(missing.success).toBe(false);
    expect(missing.error?.issues.map((issue) => issue.path)).toEqual([["timeZone"]]);
    expect(AddSkillInput.parse({ ...tasks, timeZone: "Europe/London" })).toEqual({
      ...tasks,
      timeZone: "Europe/London",
    });
    expect(AddSkillInput.parse({ ...add, starter: { tasks: [], space: true } }).timeZone).toBe(
      undefined,
    );
    for (const timeZone of ["", "Mars/Olympus_Mons"]) {
      expect(AddSkillInput.safeParse({ ...tasks, timeZone }).success).toBe(false);
      expect(AddSkillInput.safeParse({ ...add, timeZone }).success).toBe(false);
    }
  });

  it("picks starter tasks by unique index", () => {
    expect(SKILL_STARTER_TASKS_MAX).toBe(10);
    const all = Array.from({ length: SKILL_STARTER_TASKS_MAX }, (_, index) => index);
    const timeZone = "UTC";
    expect(AddSkillInput.parse({ ...add, timeZone, starter: { tasks: all } }).starter).toEqual({
      tasks: all,
      space: false,
    });
    for (const tasks of [[-1], [SKILL_STARTER_TASKS_MAX], [0.5], ["0"], [0, 0], [...all, 0], 0]) {
      expect(AddSkillInput.safeParse({ ...add, timeZone, starter: { tasks } }).success).toBe(false);
    }
    expect(AddSkillInput.safeParse({ ...add, starter: { space: "yes" } }).success).toBe(false);
  });

  it("requires a bot and a library skill", () => {
    for (const bad of [{ botId: "" }, { botId: undefined }, { skillId: "custom" }]) {
      expect(AddSkillInput.safeParse({ ...add, ...bad }).success).toBe(false);
    }
  });
});

describe("skill procedures", () => {
  const skill = { skillId: "bug_triage", enabled: true, addedAt: "2026-01-02T03:04:05.000Z" };

  it("adds with AddSkillInput and reports what the starter kit created or skipped", () => {
    expect(inputOf(appContract.skills.add)).toBe(AddSkillInput);
    expect(outputOf(appContract.skills.add)).toBe(AddSkillResultSchema);
    expect(SKILL_STARTER_SKIPS).toEqual(["needs_plan", "limit"]);
    const added = { skill, created: { tasks: 1, pages: 2 }, skipped: null };
    expect(AddSkillResultSchema.parse(added)).toEqual(added);
    for (const skipped of SKILL_STARTER_SKIPS) {
      const result = { skill, created: { tasks: 0, pages: 0 }, skipped };
      expect(AddSkillResultSchema.parse(result)).toEqual(result);
    }
    for (const bad of [
      { skipped: "busy" },
      { skipped: undefined },
      { created: { tasks: -1, pages: 0 } },
      { created: { tasks: 1 } },
    ]) {
      expect(AddSkillResultSchema.safeParse({ ...added, ...bad }).success).toBe(false);
    }
  });

  it("lists the bot's skills", () => {
    expect(inputOf(appContract.skills.list).parse({ botId: "b1", skillId: "x" })).toEqual({
      botId: "b1",
    });
    expect(outputOf(appContract.skills.list).parse({ skills: [skill] })).toEqual({
      skills: [skill],
    });
  });

  it("turns a skill on or off and removes it, scoped to a bot", () => {
    const update = inputOf(appContract.skills.update);
    const target = { botId: "b1", skillId: "bug_triage" };
    expect(update.parse({ ...target, enabled: false })).toEqual({ ...target, enabled: false });
    for (const bad of [
      { ...target },
      { ...target, enabled: "no" },
      { ...target, skillId: "custom", enabled: true },
      { skillId: "bug_triage", enabled: true },
    ]) {
      expect(update.safeParse(bad).success).toBe(false);
    }
    expect(outputOf(appContract.skills.update).parse({ skill })).toEqual({ skill });
    const remove = inputOf(appContract.skills.remove);
    expect(remove.parse(target)).toEqual(target);
    expect(remove.safeParse({ botId: "b1" }).success).toBe(false);
    expect(remove.safeParse({ skillId: "bug_triage" }).success).toBe(false);
  });
});
