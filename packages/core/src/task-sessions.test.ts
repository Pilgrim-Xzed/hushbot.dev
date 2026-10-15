import { BOT_SESSION_LIMIT, DEFAULT_TASK_SESSION_NAME } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime } from "./agent.js";
import { BotNotFoundError, getChat, SendMismatchError, sendMessage } from "./chat.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor } from "./executor.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createBot, createBotSession } from "./services.js";
import { executeSkillTool } from "./skill-tools.js";
import { addSkill, enabledSkills, listSkills, setSkillEnabled } from "./skills.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-01-02T00:00:00.000Z");

async function setup() {
  const repos = createMemoryRepos();
  const locks = createBotLocks();
  const deps = { repos, locks, now };
  await seedEntitlement(repos, "owner", { planId: "classified" });
  const parent = await createBot(deps, {
    userId: "owner",
    name: "Helper",
    description: "Keep work concise.",
    character: "scout",
  });
  const create = (name: string) =>
    createBotSession(deps, {
      userId: "owner",
      botId: parent.id,
      name,
      task: `Draft a ${name} plan.`,
    });
  return { ...deps, deps, parent, create };
}

describe("bot task sessions", () => {
  it("stores a separate conversation identity with inherited bot settings and a bounded task", async () => {
    const { deps, parent } = await setup();
    const session = await createBotSession(deps, {
      userId: "owner",
      botId: parent.id,
      name: "  Instagram  ",
      task: "  Draft content ideas.  ",
    });
    expect(session).toMatchObject({
      parentBotId: parent.id,
      name: "Instagram",
      task: "Draft content ideas.",
      description: parent.description,
      character: parent.character,
    });
    expect(session.id).not.toBe(parent.id);
    expect(await deps.repos.bots.findById(session.id)).toEqual(session);
    for (const task of [" ", "a".repeat(4001)]) {
      await expect(
        createBotSession(deps, {
          userId: "owner",
          botId: parent.id,
          name: "Invalid",
          task,
        }),
      ).rejects.toThrow("Invalid task settings");
    }
    expect(await deps.repos.bots.listByUserId("owner")).toHaveLength(2);
  });

  it("rejects missing, foreign and nested parents before creating anything", async () => {
    const { deps, parent, create } = await setup();
    const child = await create("Instagram");
    for (const [userId, botId] of [
      ["other", parent.id],
      ["owner", "missing"],
      ["owner", child.id],
    ]) {
      await expect(
        createBotSession(deps, {
          userId: userId!,
          botId: botId!,
          name: "Task",
          task: "Draft ideas.",
        }),
      ).rejects.toBeInstanceOf(BotNotFoundError);
    }
    expect(await deps.repos.bots.listAll()).toHaveLength(2);
  });

  it("checks the current subscription", async () => {
    const { repos, create } = await setup();
    const subscription = (await repos.subscriptions.findByTeamId("team-owner"))!;
    await repos.subscriptions.save({ ...subscription, currentPeriodEnd: now() });
    await expect(create("Instagram")).rejects.toMatchObject({ reason: "expired" });
    expect(await repos.bots.listAll()).toHaveLength(1);
  });

  it("holds the task-session limit against concurrent creates", async () => {
    const { repos, create } = await setup();
    const results = await Promise.allSettled(
      Array.from({ length: BOT_SESSION_LIMIT + 3 }, (_, index) => create(`Task ${index}`)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      BOT_SESSION_LIMIT,
    );
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toMatchObject({ limit: "sessions" });
    }
    expect(await repos.bots.listAll()).toHaveLength(BOT_SESSION_LIMIT + 1);
  });

  it("does not count task sessions as additional subscribed bots", async () => {
    const { deps, create } = await setup();
    await Promise.all([create("Instagram"), create("Facebook"), create("X"), create("Google Ads")]);
    for (let index = 0; index < 4; index += 1) {
      await createBot(deps, { userId: "owner", name: `Helper ${index}` });
    }
    await expect(
      createBot(deps, {
        userId: "owner",
        name: "Over limit",
      }),
    ).rejects.toMatchObject({ reason: "bot_limit" });
    await expect(create("Another task")).resolves.toHaveProperty("parentBotId");
  });

  it("uses the parent's current skills in every session and skill_read", async () => {
    const { deps, parent, create } = await setup();
    const first = await create("Instagram");
    const second = await create("Facebook");
    await addSkill(deps, { userId: "owner", botId: first.id, skillId: "researcher" });
    expect(await deps.repos.skills.listByBot(first.id)).toEqual([]);
    expect(await listSkills(deps, { userId: "owner", botId: second.id })).toEqual(
      await listSkills(deps, { userId: "owner", botId: parent.id }),
    );
    const skills = await enabledSkills(deps, second.id);
    expect(skills.map((skill) => skill.id)).toEqual(["researcher"]);
    expect(
      executeSkillTool(skills, "skill_read", { skillId: "researcher" }).isError,
    ).toBeUndefined();
    await setSkillEnabled(deps, {
      userId: "owner",
      botId: first.id,
      skillId: "researcher",
      enabled: false,
    });
    expect(await enabledSkills(deps, second.id)).toEqual([]);
    await deps.repos.bots.create({ ...first, id: "invalid-child", userId: "other" });
    await expect(enabledSkills(deps, "invalid-child")).rejects.toBeInstanceOf(BotNotFoundError);
  });

  it("runs sibling tasks concurrently and isolates history, events, nonces and cancellation", async () => {
    const { deps, repos, parent, create } = await setup();
    const first = await create("Instagram");
    const second = await create("Facebook");
    await repos.messages.append(parent.id, (seq) => ({
      botId: parent.id,
      seq,
      id: "main-message",
      role: "user",
      blocks: [{ kind: "text", text: "Main conversation only." }],
      createdAt: now(),
    }));
    const events = createBotEvents(repos.events);
    const control = createComputerControl({ events });
    const boots = createComputerBoots({ events, control });
    const requests: AgentRunRequest[] = [];
    const releases = new Map<string, () => void>();
    let started!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        const pending = new Promise<void>((resolve) => {
          releases.set(request.runId, resolve);
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        if (requests.length === 2) started();
        await pending;
        yield { type: "done", text: `${request.prompt} complete.` };
      },
    };
    const liveRuns = createLiveRuns();
    const executor = createRunExecutor({
      ...deps,
      events,
      liveRuns,
      control,
      boots,
      runtime,
      computers: null,
      localComputers: null,
    });
    const chatDeps = { ...deps, events, liveRuns };
    const [runA, runB] = await Promise.all(
      [first, second].map((session) =>
        sendMessage(chatDeps, {
          userId: "owner",
          botId: session.id,
          text: session.name,
          clientNonce: "shared-nonce",
        }),
      ),
    );
    expect(runA!.runId).not.toBe(runB!.runId);
    executor.start(runA!.runId);
    executor.start(runB!.runId);
    await bothStarted;
    expect(requests.map((request) => request.history)).toEqual([[], []]);
    expect(
      requests.every((request) => request.system.includes(`Draft a ${request.prompt} plan.`)),
    ).toBe(true);
    expect((await repos.runs.findActiveByBot(first.id))?.status).toBe("running");
    expect((await repos.runs.findActiveByBot(second.id))?.status).toBe("running");
    await executor.stop(first.id);
    expect((await repos.runs.findById(runA!.runId))?.status).toBe("cancelled");
    expect((await repos.runs.findById(runB!.runId))?.status).toBe("running");
    releases.get(runB!.runId)!();
    await executor.wait(runB!.runId);
    // The model's own "Facebook complete." with its own end of turn: achieved.
    expect(await repos.runs.findById(runB!.runId)).toMatchObject({
      status: "done",
      outcome: "achieved",
      reason: "reply",
    });
    const chat = await getChat(chatDeps, { userId: "owner", botId: second.id });
    expect(chat.messages.map((message) => message.blocks)).toEqual([
      [{ kind: "text", text: "Facebook" }],
      [{ kind: "text", id: expect.any(String), text: "Facebook complete.", status: "done" }],
    ]);
    expect(await repos.messages.listByBot(parent.id)).toHaveLength(1);
    for (const [session, expected] of [
      [first, runA!],
      [second, runB!],
    ] as const) {
      const stream = await repos.events.listSince(session.id, 0);
      expect(
        stream
          .filter((event) => "runId" in event)
          .every((event) => "runId" in event && event.runId === expected.runId),
      ).toBe(true);
    }
    expect(await repos.events.listSince(parent.id, 0)).toEqual([]);
  });
});

describe("blank sub task conversations", () => {
  it("opens one blank child across uncertain and cross-instance retries, even after it is titled", async () => {
    const { deps, parent, repos } = await setup();
    const input = { userId: "owner", botId: parent.id, clientNonce: "open-once" };
    const [first, second] = await Promise.all([
      createBotSession(deps, input),
      createBotSession({ ...deps, locks: createBotLocks() }, input),
    ]);
    expect(first.id).toBe(second.id);
    expect(first.name).toBe(DEFAULT_TASK_SESSION_NAME);
    expect(first.task).toBeUndefined();
    expect(await repos.messages.listByBot(first.id)).toEqual([]);
    const sent = await sendMessage(
      { ...deps, events: createBotEvents(repos.events) },
      {
        userId: "owner",
        botId: first.id,
        clientNonce: "first-message",
        text: "Manage my Instagram account",
      },
    );
    expect(sent.bot).toMatchObject({
      name: "Manage my Instagram account",
      task: "Manage my Instagram account",
    });
    expect(await createBotSession(deps, input)).toMatchObject({
      id: first.id,
      name: "Manage my Instagram account",
    });
    expect(await repos.bots.listAll()).toHaveLength(2);
    await expect(createBotSession(deps, { ...input, name: "Changed request" })).rejects.toThrow(
      "Invalid task settings",
    );
  });

  it("takes title and task from only the first accepted message, with no model request", async () => {
    const { deps, repos, parent } = await setup();
    const child = await createBotSession(deps, { userId: "owner", botId: parent.id });
    const chat = { ...deps, events: createBotEvents(repos.events) };
    const first = await sendMessage(chat, {
      userId: "owner",
      botId: child.id,
      clientNonce: "one",
      text: "Plan a week of posts for my Instagram account",
    });
    expect(first.bot).toMatchObject({
      name: "Plan a week of posts for my Instagram",
      task: "Plan a week of posts for my Instagram account",
    });
    const run = (await repos.runs.findById(first.runId))!;
    await repos.runs.update({ ...run, status: "done", finishedAt: now() });
    // A retry under the first nonce with other words is refused, never a retitle.
    await expect(
      sendMessage(chat, {
        userId: "owner",
        botId: child.id,
        clientNonce: "one",
        text: "Different retry text",
      }),
    ).rejects.toBeInstanceOf(SendMismatchError);
    expect(await repos.bots.findById(child.id)).toEqual(first.bot);
    const replay = await sendMessage(chat, {
      userId: "owner",
      botId: child.id,
      clientNonce: "one",
      text: "Plan a week of posts for my Instagram account",
    });
    expect(replay.replayed).toBe(true);
    expect(replay.bot).toEqual(first.bot);
    const next = await sendMessage(chat, {
      userId: "owner",
      botId: child.id,
      clientNonce: "two",
      text: "Change everything",
    });
    expect(next.bot).toEqual(first.bot);
    expect(await repos.messages.listByBot(child.id)).toHaveLength(2);
  });

  it("uses the first meaningful sentence for the title while keeping the whole assignment", async () => {
    const { deps, repos, parent } = await setup();
    const child = await createBotSession(deps, { userId: "owner", botId: parent.id });
    const text =
      "\nSubtask check. Reply only with Ready. Do not use a computer.\nKeep this full assignment.";
    const result = await sendMessage(
      { ...deps, events: createBotEvents(repos.events) },
      {
        userId: "owner",
        botId: child.id,
        clientNonce: "sentence",
        text,
      },
    );
    expect(result.bot).toMatchObject({ name: "Subtask check", task: text.trim() });
  });

  it("never replaces custom titles/tasks and honors a manual title race", async () => {
    const { deps, repos, parent } = await setup();
    const chat = { ...deps, events: createBotEvents(repos.events) };
    for (const config of [{ name: "Custom title" }, { task: "A specific assignment" }]) {
      const child = await createBotSession(deps, { userId: "owner", botId: parent.id, ...config });
      await sendMessage(chat, {
        userId: "owner",
        botId: child.id,
        clientNonce: "one",
        text: "Should not rename",
      });
      expect(await repos.bots.findById(child.id)).toEqual(child);
    }
    const child = await createBotSession(deps, { userId: "owner", botId: parent.id });
    const initialize = repos.bots.initializeTaskSession.bind(repos.bots);
    vi.spyOn(repos.bots, "initializeTaskSession").mockImplementationOnce(async (id, name, task) => {
      await repos.bots.create({ ...child, name: "Manually renamed" });
      await initialize(id, name, task);
    });
    await sendMessage(chat, {
      userId: "owner",
      botId: child.id,
      clientNonce: "one",
      text: "Should not replace manual name",
    });
    expect((await repos.bots.findById(child.id))?.name).toBe("Manually renamed");
  });

  it("checks entitlement before assigning a title or appending the first message", async () => {
    const { deps, repos, parent } = await setup();
    const child = await createBotSession(deps, { userId: "owner", botId: parent.id });
    const sub = (await repos.subscriptions.findByTeamId("team-owner"))!;
    await repos.subscriptions.save({ ...sub, currentPeriodEnd: now() });
    await expect(
      sendMessage(
        { ...deps, events: createBotEvents(repos.events) },
        {
          userId: "owner",
          botId: child.id,
          clientNonce: "one",
          text: "Do not title yet",
        },
      ),
    ).rejects.toMatchObject({ reason: "expired" });
    expect(await repos.bots.findById(child.id)).toEqual(child);
    expect(await repos.messages.listByBot(child.id)).toEqual([]);
  });

  it("heals title initialization from the persisted first message after a failed write", async () => {
    const { deps, repos, parent } = await setup();
    const child = await createBotSession(deps, { userId: "owner", botId: parent.id });
    const chat = { ...deps, events: createBotEvents(repos.events) };
    vi.spyOn(repos.bots, "initializeTaskSession").mockRejectedValueOnce(new Error("Offline"));
    const input = {
      userId: "owner",
      botId: child.id,
      clientNonce: "one",
      text: "Original first message",
    };
    await expect(sendMessage(chat, input)).rejects.toThrow("Offline");
    // A retry with other words heals nothing: the nonce names the stored message.
    await expect(
      sendMessage(chat, { ...input, text: "Changed retry text" }),
    ).rejects.toBeInstanceOf(SendMismatchError);
    expect(await repos.bots.findById(child.id)).toEqual(child);
    const healed = await sendMessage(chat, input);
    expect(healed.replayed).toBe(false);
    expect(healed.bot).toMatchObject({
      name: "Original first message",
      task: "Original first message",
    });
    expect(await repos.messages.listByBot(child.id)).toHaveLength(1);
    expect((await repos.runs.findById(healed.runId))?.status).toBe("queued");
  });

  it("serializes competing first sends and bounds very long titles/tasks", async () => {
    const { deps, repos, parent } = await setup();
    const child = await createBotSession(deps, { userId: "owner", botId: parent.id });
    const chat = { ...deps, events: createBotEvents(repos.events) };
    const text = "Detailed ".repeat(800);
    const sends = await Promise.allSettled([
      sendMessage(chat, { userId: "owner", botId: child.id, clientNonce: "one", text }),
      sendMessage(chat, {
        userId: "owner",
        botId: child.id,
        clientNonce: "two",
        text: "Later title",
      }),
    ]);
    expect(sends.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    const bot = (await repos.bots.findById(child.id))!;
    expect(bot.name.length).toBeLessThanOrEqual(56);
    expect(bot.name).not.toBe("Later title");
    expect(bot.task).toHaveLength(4000);
  });
});
