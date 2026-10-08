import { AsyncLocalStorage } from "node:async_hooks";
import type { Skill, SkillId } from "@hush/contracts";
import { findSkill, SCHEDULES_PER_BOT_MAX, SPACES_PER_WORKSPACE_MAX } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { BotNotFoundError } from "./chat.js";
import type { BotLocks } from "./locks.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createSchedule } from "./schedules.js";
import {
  addSkill,
  enabledSkills,
  listSkills,
  removeSkill,
  SkillNotFoundError,
  setSkillEnabled,
} from "./skills.js";
import { createSpace, listAllPages } from "./spaces.js";
import { seedEntitlement } from "./test-support.js";

const T0 = "2026-03-02T08:00:00.000Z";

async function setup(options: { plan?: "active" | "expired" | "none" } = {}) {
  const repos = createMemoryRepos();
  let current = Date.parse(T0);
  const bots = [
    { id: "bot-1", userId: "user-1", computerType: "confidential" },
    { id: "bot-free", userId: "user-1", computerType: "container" },
    { id: "bot-other", userId: "user-2", computerType: "confidential" },
  ] as const;
  for (const bot of bots) {
    await repos.bots.create({
      ...bot,
      name: "Testbot",
      description: "",
      character: "hush",
      createdAt: new Date(T0),
    });
  }
  const plan = options.plan ?? "active";
  if (plan === "none") {
    await repos.teams.create({
      id: "team-user-1",
      ownerId: "user-1",
      name: "Night Shift",
      createdAt: new Date(T0),
    });
  } else {
    await seedEntitlement(repos, "user-1", {
      ...(plan === "expired" ? { currentPeriodEnd: new Date(T0) } : {}),
    });
  }
  // Records every key taken, and fails at once (rather than hanging) when a
  // call takes a key its own caller holds: these locks are not reentrant.
  const lockKeys: string[] = [];
  const heldKeys = new AsyncLocalStorage<ReadonlySet<string>>();
  const inner = createBotLocks();
  const locks: BotLocks = {
    withLock(key, work) {
      lockKeys.push(key);
      const held = heldKeys.getStore() ?? new Set<string>();
      if (held.has(key)) return Promise.reject(new Error(`${key} taken while held`));
      return inner.withLock(key, () => heldKeys.run(new Set([...held, key]), work));
    },
  };
  const deps = { repos, now: () => new Date(current), locks };
  return {
    repos,
    deps,
    lockKeys,
    at: (iso: string) => {
      current = Date.parse(iso);
    },
  };
}

const owner = { userId: "user-1", botId: "bot-1" };

function librarySkill(id: string): Skill {
  const skill = findSkill(id);
  if (!skill) throw new Error(`no skill ${id}`);
  return skill;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
}

describe("skills", () => {
  it("adds a skill with the starter tasks and space its owner picked", async () => {
    const { repos, deps, lockKeys } = await setup();
    const chief = librarySkill("chief_of_staff");
    const task = chief.starter.tasks[0];
    const kit = chief.starter.space;

    const added = await addSkill(deps, {
      ...owner,
      skillId: "chief_of_staff",
      starter: { tasks: [0], space: true },
      timeZone: "europe/lisbon",
    });

    expect(added).toEqual({
      skill: {
        botId: "bot-1",
        skillId: "chief_of_staff",
        enabled: true,
        createdAt: new Date(T0),
        updatedAt: new Date(T0),
      },
      created: { tasks: 1, pages: 2 },
      skipped: null,
    });
    // Through the schedule service: canonical zone and a next run. A skill
    // that never uses the computer gets tasks that leave it alone.
    expect(await repos.schedules.listByBot("bot-1")).toMatchObject([
      {
        instruction: task?.instruction,
        days: task?.days,
        time: task?.time,
        timeZone: "Europe/Lisbon",
        enabled: true,
        nextRunAt: expect.any(Date),
        useComputer: false,
      },
    ]);
    const [space] = await repos.spaces.listByTeamId("team-user-1");
    expect(space?.name).toBe(kit?.name);
    const pages = await repos.pages.listBySpace("team-user-1", space?.id ?? "");
    expect(
      pages.map(({ title, body, parentId, updatedBy }) => ({
        title,
        body,
        parentId,
        updatedBy,
      })),
    ).toEqual(kit?.pages.map((page) => ({ ...page, parentId: null, updatedBy: "owner" })));
    // Each service takes its own key under the skills one; none is taken twice at once.
    expect(lockKeys).toEqual([
      "skills:bot-1",
      "schedules:bot-1",
      "spaces:team-user-1",
      "spaces:team-user-1",
      "spaces:team-user-1",
    ]);
    expect(await listSkills(deps, owner)).toEqual([added.skill]);
  });

  it("creates only what was picked, ignoring tasks past the end of the kit", async () => {
    const { repos, deps } = await setup();
    const sales = await addSkill(deps, {
      ...owner,
      skillId: "sales_outbound",
      starter: { tasks: [0, 4], space: false },
      timeZone: "UTC",
    });
    expect(sales).toMatchObject({ created: { tasks: 1, pages: 0 }, skipped: null });
    // A skill that uses the computer keeps it for its tasks.
    expect(await repos.schedules.listByBot("bot-1")).toMatchObject([{ useComputer: true }]);

    const researcher = await addSkill(deps, {
      ...owner,
      skillId: "researcher",
      starter: { tasks: [0], space: false },
      timeZone: "UTC",
    });
    expect(researcher).toMatchObject({ created: { tasks: 0, pages: 0 }, skipped: null });
    const notes = await addSkill(deps, { ...owner, skillId: "note_keeper" });
    expect(notes).toMatchObject({ created: { tasks: 0, pages: 0 }, skipped: null });
    expect(await repos.schedules.listByBot("bot-1")).toHaveLength(1);
    expect(await repos.spaces.listByTeamId("team-user-1")).toEqual([]);
  });

  it("adds a skill once: adding it again creates nothing and turns it back on", async () => {
    const { repos, deps, at } = await setup();
    const input = {
      ...owner,
      skillId: "note_keeper" as const,
      starter: { tasks: [0], space: true },
      timeZone: "UTC",
    };
    const first = await addSkill(deps, input);
    at("2026-03-02T09:00:00.000Z");
    expect(await addSkill(deps, input)).toEqual({
      skill: first.skill,
      created: { tasks: 0, pages: 0 },
      skipped: null,
    });

    const off = await setSkillEnabled(deps, { ...owner, skillId: "note_keeper", enabled: false });
    at("2026-03-02T10:00:00.000Z");
    const again = await addSkill(deps, input);
    expect(again.skill).toEqual({
      ...off,
      enabled: true,
      updatedAt: new Date("2026-03-02T10:00:00.000Z"),
    });
    expect(again.created).toEqual({ tasks: 0, pages: 0 });
    expect(await repos.schedules.listByBot("bot-1")).toHaveLength(1);
    expect(await repos.spaces.listByTeamId("team-user-1")).toHaveLength(1);
  });

  it("creates the starter kit once when the same skill is added twice at once", async () => {
    const { repos, deps } = await setup();
    const input = {
      ...owner,
      skillId: "bug_triage" as const,
      starter: { tasks: [0], space: true },
      timeZone: "UTC",
    };
    const results = await Promise.all([addSkill(deps, input), addSkill(deps, input)]);
    expect(results.map((result) => result.created)).toEqual([
      { tasks: 1, pages: 2 },
      { tasks: 0, pages: 0 },
    ]);
    expect(await repos.schedules.listByBot("bot-1")).toHaveLength(1);
    expect(await repos.spaces.listByTeamId("team-user-1")).toHaveLength(1);
  });

  it("adds the skill without the tasks a bot's lapsed plan can't run", async () => {
    const { repos, deps } = await setup({ plan: "expired" });
    const added = await addSkill(deps, {
      ...owner,
      skillId: "bug_triage",
      starter: { tasks: [0], space: true },
      timeZone: "UTC",
    });
    // Spaces cost no compute, so the space is still created.
    expect(added).toMatchObject({
      skill: { skillId: "bug_triage", enabled: true },
      created: { tasks: 0, pages: 2 },
      skipped: "needs_plan",
    });
    expect(await repos.schedules.listByBot("bot-1")).toEqual([]);
    expect(await repos.spaces.listByTeamId("team-user-1")).toHaveLength(1);
    expect(await repos.skills.find("bot-1", "bug_triage")).not.toBeNull();
  });

  it("adds container skills without runnable starter tasks when there is no plan", async () => {
    const { repos, deps } = await setup({ plan: "none" });
    const free = { userId: "user-1", botId: "bot-free" };
    const added = await addSkill(deps, {
      ...free,
      skillId: "note_keeper",
      starter: { tasks: [0], space: false },
      timeZone: "UTC",
    });
    expect(added).toMatchObject({ created: { tasks: 0, pages: 0 }, skipped: "needs_plan" });
    expect(await repos.schedules.listByBot("bot-free")).toEqual([]);
    // Every computer type has the same prerequisite for runnable tasks.
    expect(
      await addSkill(deps, {
        ...owner,
        skillId: "note_keeper",
        starter: { tasks: [0], space: false },
        timeZone: "UTC",
      }),
    ).toMatchObject({ created: { tasks: 0, pages: 0 }, skipped: "needs_plan" });
  });

  it("adds the skill without the starter items the bot has no room for", async () => {
    const { repos, deps } = await setup();
    for (let index = 0; index < SCHEDULES_PER_BOT_MAX; index += 1) {
      await createSchedule(deps, {
        ...owner,
        instruction: `Fake task ${index}`,
        days: ["mon"],
        time: "09:00",
        timeZone: "UTC",
      });
    }
    const tasksFull = await addSkill(deps, {
      ...owner,
      skillId: "paid_media",
      starter: { tasks: [0], space: true },
      timeZone: "UTC",
    });
    expect(tasksFull).toMatchObject({ created: { tasks: 0, pages: 2 }, skipped: "limit" });

    for (let index = 1; index < SPACES_PER_WORKSPACE_MAX; index += 1) {
      await createSpace(deps, { ...owner, name: `Fake space ${index}` });
    }
    const spacesFull = await addSkill(deps, {
      ...owner,
      skillId: "researcher",
      starter: { tasks: [], space: true },
    });
    expect(spacesFull).toMatchObject({
      skill: { skillId: "researcher", enabled: true },
      created: { tasks: 0, pages: 0 },
      skipped: "limit",
    });
    expect(await repos.spaces.listByTeamId("team-user-1")).toHaveLength(SPACES_PER_WORKSPACE_MAX);
  });

  it("lists, turns off and on, and removes skills, keeping what their kits made", async () => {
    const { repos, deps, at } = await setup();
    const first = await addSkill(deps, {
      ...owner,
      skillId: "account_manager",
      starter: { tasks: [0], space: true },
      timeZone: "UTC",
    });
    at("2026-03-02T08:00:01.000Z");
    const second = await addSkill(deps, { ...owner, skillId: "researcher" });
    expect(await listSkills(deps, owner)).toEqual([first.skill, second.skill]);
    expect((await enabledSkills(deps, "bot-1")).map((skill) => skill.id)).toEqual([
      "account_manager",
      "researcher",
    ]);

    at("2026-03-02T08:00:02.000Z");
    const off = await setSkillEnabled(deps, {
      ...owner,
      skillId: "account_manager",
      enabled: false,
    });
    expect(off).toEqual({
      ...first.skill,
      enabled: false,
      updatedAt: new Date("2026-03-02T08:00:02.000Z"),
    });
    // Unchanged when it already is as asked.
    expect(
      await setSkillEnabled(deps, { ...owner, skillId: "account_manager", enabled: false }),
    ).toEqual(off);
    expect(await listSkills(deps, owner)).toEqual([off, second.skill]);
    expect(await enabledSkills(deps, "bot-1")).toEqual([librarySkill("researcher")]);

    await removeSkill(deps, { ...owner, skillId: "account_manager" });
    await removeSkill(deps, { ...owner, skillId: "account_manager" });
    expect(await listSkills(deps, owner)).toEqual([second.skill]);
    expect(await repos.schedules.listByBot("bot-1")).toHaveLength(1);
    const [space] = await repos.spaces.listByTeamId("team-user-1");
    expect(await repos.pages.countBySpace("team-user-1", space?.id ?? "")).toBe(2);
    expect(
      await rejection(
        setSkillEnabled(deps, { ...owner, skillId: "account_manager", enabled: true }),
      ),
    ).toBeInstanceOf(SkillNotFoundError);
  });

  it("keeps skills to their own bot and owner", async () => {
    const { repos, deps } = await setup();
    await addSkill(deps, { ...owner, skillId: "researcher" });
    const stranger = { userId: "user-2", botId: "bot-1" };
    for (const call of [
      () => listSkills(deps, stranger),
      () => addSkill(deps, { ...stranger, skillId: "researcher" }),
      () => setSkillEnabled(deps, { ...stranger, skillId: "researcher", enabled: false }),
      () => removeSkill(deps, { ...stranger, skillId: "researcher" }),
      () => listSkills(deps, { userId: "user-1", botId: "missing" }),
    ]) {
      expect(await rejection(call())).toBeInstanceOf(BotNotFoundError);
    }
    // The owner's other bot doesn't have it.
    const sibling = { userId: "user-1", botId: "bot-free" };
    expect(await listSkills(deps, sibling)).toEqual([]);
    expect(
      await rejection(setSkillEnabled(deps, { ...sibling, skillId: "researcher", enabled: false })),
    ).toBeInstanceOf(SkillNotFoundError);
    await removeSkill(deps, { ...sibling, skillId: "researcher" });
    expect(await repos.skills.find("bot-1", "researcher")).toMatchObject({ enabled: true });
  });

  it("rejects an unknown skill and starter tasks without a time zone, storing nothing", async () => {
    const { repos, deps } = await setup();
    const invalid = [
      { ...owner, skillId: "mystery_skill" },
      { ...owner, skillId: "note_keeper", starter: { tasks: [0], space: false } },
      { ...owner, skillId: "note_keeper", starter: { tasks: [0, 0], space: false } },
      { ...owner, skillId: "note_keeper", timeZone: "Mars/Olympus" },
    ];
    for (const input of invalid) {
      expect(await rejection(addSkill(deps, input as Parameters<typeof addSkill>[1]))).toEqual(
        new Error("Invalid skill"),
      );
    }
    expect(await repos.skills.listByBot("bot-1")).toEqual([]);
    expect(await repos.schedules.listByBot("bot-1")).toEqual([]);
  });

  it("leaves out stored skills the library no longer has", async () => {
    const { repos, deps } = await setup();
    const stored = {
      botId: "bot-1",
      enabled: true,
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
    };
    await repos.skills.upsert({ ...stored, skillId: "researcher" });
    await repos.skills.upsert({
      ...stored,
      skillId: "retired_skill" as string as SkillId,
    });
    expect((await listSkills(deps, owner)).map((skill) => skill.skillId)).toEqual(["researcher"]);
    expect((await enabledSkills(deps, "bot-1")).map((skill) => skill.id)).toEqual(["researcher"]);
  });
});

it("puts starter pages from different bots in the same workspace while tasks remain with their bot", async () => {
  const { repos, deps } = await setup();
  await addSkill(deps, {
    ...owner,
    skillId: "chief_of_staff",
    starter: { tasks: [0], space: true },
    timeZone: "UTC",
  });
  await addSkill(deps, {
    userId: owner.userId,
    botId: "bot-free",
    skillId: "chief_of_staff",
    starter: { tasks: [0], space: true },
    timeZone: "UTC",
  });
  const spaces = await repos.spaces.listByTeamId("team-user-1");
  expect(spaces).toHaveLength(2);
  expect(spaces.every((space) => space.teamId === "team-user-1")).toBe(true);
  expect(await listAllPages(deps, { userId: owner.userId })).toHaveLength(4);
  expect(await repos.schedules.listByBot(owner.botId)).toHaveLength(1);
  expect(await repos.schedules.listByBot("bot-free")).toHaveLength(1);
});
