import { CMO_SLOTS, SCHEDULES_PER_BOT_MAX, slotInstruction, slotTime } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import { cmoTimeZone, ensureCmoSlots, planChannelSkills } from "./cmo-slots.js";
import type { Bot } from "./domain.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createSchedule, updateSchedule } from "./schedules.js";
import { setSkillEnabled } from "./skills.js";
import { seedEntitlement } from "./test-support.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const bot: Bot = {
  id: "bot",
  userId: "owner",
  name: "CMO",
  description: "",
  character: "hush",
  templateId: "cmo",
  templateSpaceId: "space",
  templateSetup: "ready",
  createdAt: NOW,
};

async function setup() {
  const repos = createMemoryRepos();
  await seedEntitlement(repos, "owner");
  await repos.bots.create(bot);
  return { repos, deps: { repos, now: () => NOW, locks: createBotLocks() } };
}

describe("planChannelSkills", () => {
  it("maps a plan's channel ids to channel skills, each once, in order", () => {
    expect(
      planChannelSkills([
        { id: "X" },
        { id: "Reddit" },
        { id: "newsletter" },
        { id: "twitter" },
        { id: "Show HN" },
      ]),
    ).toEqual(["x", "reddit", "hacker_news"]);
    expect(planChannelSkills([])).toEqual([]);
  });
});

describe("ensureCmoSlots", () => {
  it("turns the plan's skills on and creates the five slots, on where their skills are", async () => {
    const { repos, deps } = await setup();
    const earlier = new Date("2026-10-01T00:00:00.000Z");
    await repos.skills.upsert({
      botId: "bot",
      skillId: "reddit",
      enabled: false,
      createdAt: earlier,
      updatedAt: earlier,
    });
    await repos.skills.upsert({
      botId: "bot",
      skillId: "product_marketing",
      enabled: true,
      createdAt: earlier,
      updatedAt: earlier,
    });
    const schedules = await ensureCmoSlots(deps, bot, ["x", "reddit", "x"], "Europe/London");
    expect(schedules.map((schedule) => [schedule.slot, schedule.enabled])).toEqual([
      ["measure", true],
      ["search", false],
      ["communities", true],
      ["social", true],
      ["content", false],
    ]);
    const stored = await repos.schedules.listByBot("bot");
    expect(stored).toHaveLength(CMO_SLOTS.length);
    for (const slot of CMO_SLOTS) {
      const schedule = stored.find((candidate) => candidate.slot === slot.id)!;
      expect(schedule).toMatchObject({
        instruction: slotInstruction(slot, ["x", "reddit"]),
        days: [...slot.days],
        time: slotTime(slot, "owner"),
        timeZone: "Europe/London",
        useComputer: slot.useComputer,
        freshStart: true,
        effort: slot.effort,
      });
      expect(schedule.nextRunAt === null).toBe(!schedule.enabled);
    }
    expect(
      (await repos.skills.listByBot("bot")).map((skill) => [skill.skillId, skill.enabled]),
    ).toEqual([
      ["product_marketing", true],
      ["reddit", true],
      ["x", true],
    ]);
    expect((await repos.skills.find("bot", "reddit"))?.updatedAt).toEqual(NOW);
    expect((await repos.skills.find("bot", "product_marketing"))?.updatedAt).toEqual(earlier);
  });

  it("quiets a slot whose channel a later plan dropped, keeping its skill on", async () => {
    const { repos, deps } = await setup();
    await ensureCmoSlots(deps, bot, ["x", "reddit"], "UTC");
    const before = await repos.schedules.listByBot("bot");
    const after = await ensureCmoSlots(deps, bot, ["x"], "UTC");
    expect(after.map((schedule) => schedule.id).sort()).toEqual(
      before.map((schedule) => schedule.id).sort(),
    );
    expect(after.find((schedule) => schedule.slot === "communities")).toMatchObject({
      enabled: false,
      nextRunAt: null,
      instruction: slotInstruction(CMO_SLOTS[2]!, ["x"]),
    });
    expect(after.find((schedule) => schedule.slot === "social")).toMatchObject({ enabled: true });
    expect(await repos.skills.find("bot", "reddit")).toMatchObject({ enabled: true });
    expect(await repos.schedules.listByBot("bot")).toHaveLength(CMO_SLOTS.length);
  });

  it("retries partial initial setup without overwriting the owner's skill or slot changes", async () => {
    const { repos, deps } = await setup();
    const create = repos.schedules.create.bind(repos.schedules);
    let calls = 0;
    vi.spyOn(repos.schedules, "create").mockImplementation(async (schedule) => {
      calls += 1;
      if (calls === 2) throw new Error("Second slot write failed");
      return create(schedule);
    });
    const initial = { preserveExisting: true };
    await expect(ensureCmoSlots(deps, bot, ["x", "reddit"], "UTC", initial)).rejects.toThrow(
      "Second slot write failed",
    );
    const [first] = await repos.schedules.listByBot(bot.id);
    expect(first).toMatchObject({ slot: "measure", enabled: true });
    expect(await repos.schedules.listByBot(bot.id)).toHaveLength(1);
    // The plan receipt has not committed. The owner changes the effects
    // that already exist before the agent retries presenting that plan.
    const ownerSlot = await updateSchedule(deps, {
      userId: bot.userId,
      botId: bot.id,
      scheduleId: first!.id,
      enabled: false,
      days: ["fri"],
      time: "17:30",
      timeZone: "Asia/Tokyo",
      instruction: "Keep this owner instruction.",
      useComputer: false,
      freshStart: false,
      effort: "high",
      model: "example/owner-model",
    });
    const ownerSkill = await setSkillEnabled(deps, {
      userId: bot.userId,
      botId: bot.id,
      skillId: "x",
      enabled: false,
    });
    const unchangedReddit = await repos.skills.find(bot.id, "reddit");
    const recovered = await ensureCmoSlots(deps, bot, ["x", "reddit"], "UTC", initial);
    expect(recovered).toHaveLength(CMO_SLOTS.length);
    expect(recovered.find((schedule) => schedule.id === first!.id)).toEqual(ownerSlot);
    expect(await repos.skills.find(bot.id, "x")).toEqual(ownerSkill);
    expect(await repos.skills.find(bot.id, "reddit")).toEqual(unchangedReddit);
    expect(recovered.find((schedule) => schedule.slot === "social")).toMatchObject({
      enabled: false,
      nextRunAt: null,
    });
    expect(recovered.find((schedule) => schedule.slot === "communities")).toMatchObject({
      enabled: true,
    });
    expect(await ensureCmoSlots(deps, bot, ["x", "reddit"], "Europe/London", initial)).toEqual(
      recovered,
    );
    // A fresh, explicit owner confirmation retains the established behavior.
    const confirmed = await ensureCmoSlots(deps, bot, ["x"], "Europe/London");
    expect(await repos.skills.find(bot.id, "x")).toMatchObject({ enabled: true });
    expect(confirmed.find((schedule) => schedule.slot === "social")).toMatchObject({
      enabled: true,
      timeZone: "Europe/London",
    });
    expect(confirmed.find((schedule) => schedule.slot === "communities")).toMatchObject({
      enabled: false,
    });
  });

  it("falls back to UTC for an unknown zone, and slots sit outside the owner's cap", async () => {
    const { deps } = await setup();
    const zoned = await ensureCmoSlots(deps, bot, [], "Mars/Olympus");
    expect(zoned.every((schedule) => schedule.timeZone === "UTC")).toBe(true);
    expect(zoned.map((schedule) => schedule.enabled)).toEqual([true, false, false, false, false]);
    const full = await setup();
    for (let index = 0; index < SCHEDULES_PER_BOT_MAX; index += 1) {
      await createSchedule(full.deps, {
        userId: "owner",
        botId: "bot",
        instruction: `Task ${index}`,
        days: ["mon"],
        time: "09:00",
        timeZone: "UTC",
      });
    }
    const slots = await ensureCmoSlots(full.deps, bot, ["linkedin"], "UTC");
    expect(slots.map((schedule) => schedule.enabled)).toEqual([true, false, false, true, false]);
    expect(await full.repos.skills.find("bot", "linkedin")).toMatchObject({ enabled: true });
    expect(await full.repos.schedules.listByBot("bot")).toHaveLength(SCHEDULES_PER_BOT_MAX + 5);
  });
});

describe("cmoTimeZone", () => {
  it("is the slots' zone, else the fallback, else UTC", async () => {
    const { repos, deps } = await setup();
    expect(await cmoTimeZone(deps, "bot")).toBe("UTC");
    expect(await cmoTimeZone(deps, "bot", "Asia/Tokyo")).toBe("Asia/Tokyo");
    // An owner's own schedule names no slot, so its zone never counts.
    await createSchedule(deps, {
      userId: "owner",
      botId: "bot",
      instruction: "Read the morning news.",
      days: ["mon"],
      time: "09:00",
      timeZone: "Europe/Paris",
    });
    expect(await cmoTimeZone(deps, "bot")).toBe("UTC");
    await ensureCmoSlots(deps, bot, ["x"], "America/New_York");
    expect(await cmoTimeZone(deps, "bot", "Asia/Tokyo")).toBe("America/New_York");
    // A plan confirmed without a zone (a recovered decision) keeps the slots where they sit.
    const kept = await ensureCmoSlots(deps, bot, ["x"]);
    expect(kept.every((schedule) => schedule.timeZone === "America/New_York")).toBe(true);
    expect(await cmoTimeZone(deps, "other-bot")).toBe("UTC");
    expect((await repos.schedules.listByBot("bot")).length).toBe(CMO_SLOTS.length + 1);
  });
});
