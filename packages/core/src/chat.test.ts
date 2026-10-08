import { describe, expect, it } from "vitest";
import {
  BotNotFoundError,
  enqueueUserMessage,
  getChat,
  RunActiveError,
  reconcileStaleRuns,
  requireComputerStart,
  sendMessage,
} from "./chat.js";
import { SubscriptionRequiredError } from "./entitlements.js";
import { createBotEvents, followBotEvents } from "./events.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import type { Repos } from "./repos.js";
import { seedEntitlement } from "./test-support.js";
import { ensureWorkspaceAssistant } from "./workspace-assistant.js";

const now = () => new Date("2026-01-02T03:04:05.000Z");

async function setup(): Promise<{ repos: Repos; deps: Parameters<typeof getChat>[0] }> {
  const repos = createMemoryRepos();
  await repos.users.create({
    id: "user-1",
    accountHash: "hash",
    createdAt: now(),
    backupConfirmedAt: null,
  });
  await seedEntitlement(repos, "user-1");
  await repos.bots.create({
    id: "bot-1",
    userId: "user-1",
    name: "Testbot",
    description: "",
    character: "hush",
    computerType: "confidential",
    createdAt: now(),
  });
  return {
    repos,
    deps: { repos, events: createBotEvents(repos.events), now, locks: createBotLocks() },
  };
}

describe("sendMessage", () => {
  it("stores the user message, creates a queued run, and announces it", async () => {
    const { repos, deps } = await setup();
    const { runId, replayed } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "hello",
      clientNonce: "n1",
    });
    expect(replayed).toBe(false);
    expect((await repos.runs.findById(runId))?.status).toBe("queued");
    const events = await repos.events.listSince("bot-1", 0);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("message.created");
  });

  it("records no schedule on a message its owner sent", async () => {
    const { repos, deps } = await setup();
    await sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "hi", clientNonce: "n1" });
    const [message] = await repos.messages.listByBot("bot-1");
    expect(message).not.toHaveProperty("scheduleId");
    const [event] = await repos.events.listSince("bot-1", 0);
    expect(event?.type).toBe("message.created");
    expect(event?.type === "message.created" && event.message).not.toHaveProperty("scheduleId");
  });

  it("is idempotent on clientNonce", async () => {
    const { deps, repos } = await setup();
    const first = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "hello",
      clientNonce: "n1",
    });
    const second = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "hello",
      clientNonce: "n1",
    });
    expect(second).toEqual({ runId: first.runId, replayed: true });
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
  });

  it("rejects a send while a run is active", async () => {
    const { deps } = await setup();
    await sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "a", clientNonce: "n1" });
    await expect(
      sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "b", clientNonce: "n2" }),
    ).rejects.toBeInstanceOf(RunActiveError);
  });

  it("recreates the run when a nonce replay finds the run row missing", async () => {
    // A send that crashed between message append and run creation leaves a
    // message whose runId points nowhere; the retry must heal it.
    const ghost = await setup();
    await ghost.deps.repos.messages.append("bot-1", (seq) => ({
      id: "m1",
      botId: "bot-1",
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "hello" }],
      runId: "ghost-run",
      clientNonce: "n1",
      createdAt: now(),
    }));
    const healed = await sendMessage(ghost.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "hello",
      clientNonce: "n1",
    });
    expect(healed).toEqual({ runId: "ghost-run", replayed: false });
    expect((await ghost.deps.repos.runs.findById("ghost-run"))?.status).toBe("queued");
  });

  it("reconcileStaleRuns cancels stranded runs and prunes their progress", async () => {
    const { deps, repos } = await setup();
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    const run = await repos.runs.findById(runId);
    if (run) {
      run.status = "running";
      await repos.runs.update(run);
    }
    await deps.events.append("bot-1", (seq) => ({
      type: "progress",
      seq,
      runId,
      delta: "half a reply",
    }));

    await reconcileStaleRuns(deps);

    expect((await repos.runs.findById(runId))?.status).toBe("cancelled");
    const events = await repos.events.listSince("bot-1", 0);
    expect(events.some((event) => event.type === "progress")).toBe(false);
    expect(events.at(-1)?.type).toBe("run.cancelled");
    // Fresh sends work again.
    await expect(
      sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "again", clientNonce: "n2" }),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("rejects other users' bots indistinguishably from missing ones", async () => {
    const { deps } = await setup();
    await expect(
      sendMessage(deps, { userId: "user-2", botId: "bot-1", text: "a", clientNonce: "n1" }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    await expect(getChat(deps, { userId: "user-1", botId: "missing" })).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
  });
});

describe("enqueueUserMessage", () => {
  it("marks a scheduled message and announces it with its schedule", async () => {
    const { repos, deps } = await setup();
    const bot = (await repos.bots.findById("bot-1"))!;
    const { runId, replayed } = await enqueueUserMessage(deps, {
      bot,
      text: "Summarize my inbox.",
      clientNonce: "sched:s1:1",
      scheduleId: "s1",
    });
    expect(replayed).toBe(false);
    expect((await repos.runs.findById(runId))?.status).toBe("queued");
    const [message] = await repos.messages.listByBot("bot-1");
    expect(message).toMatchObject({
      role: "user",
      runId,
      clientNonce: "sched:s1:1",
      scheduleId: "s1",
      blocks: [{ kind: "text", text: "Summarize my inbox." }],
    });
    const [event] = await repos.events.listSince("bot-1", 0);
    expect(event).toMatchObject({ type: "message.created", message: { runId, scheduleId: "s1" } });
  });
});

describe("plan gate", () => {
  const END = new Date("2026-01-03T00:00:00.000Z");

  /** A bot whose owner is on a plan ending at END, with a movable clock. */
  async function gated(options: { plan: boolean }) {
    const repos = createMemoryRepos();
    let current = now();
    await repos.users.create({
      id: "user-1",
      accountHash: "hash",
      createdAt: now(),
      backupConfirmedAt: null,
    });
    await repos.bots.create({
      id: "bot-1",
      userId: "user-1",
      name: "Testbot",
      description: "",
      character: "hush",
      computerType: "confidential",
      createdAt: now(),
    });
    if (options.plan) await seedEntitlement(repos, "user-1", { currentPeriodEnd: END });
    return {
      repos,
      deps: {
        repos,
        events: createBotEvents(repos.events),
        now: () => current,
        locks: createBotLocks(),
      },
      at: (date: Date) => {
        current = date;
      },
    };
  }

  async function nothingPersisted(repos: Repos): Promise<void> {
    expect(await repos.messages.listByBot("bot-1")).toEqual([]);
    expect(await repos.runs.findLatestByBot("bot-1")).toBeNull();
    expect(await repos.events.listSince("bot-1", 0)).toEqual([]);
  }

  async function reasonFor(promise: Promise<unknown>): Promise<string> {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(SubscriptionRequiredError);
    return (error as SubscriptionRequiredError).reason;
  }

  const send = { userId: "user-1", botId: "bot-1", text: "hello", clientNonce: "n1" };

  it("refuses a send without a plan and persists nothing", async () => {
    const { repos, deps } = await gated({ plan: false });
    expect(await reasonFor(sendMessage(deps, send))).toBe("no_team");
    await nothingPersisted(repos);
  });

  it("checks ownership before the plan", async () => {
    const { repos, deps } = await gated({ plan: false });
    await expect(sendMessage(deps, { ...send, userId: "user-2" })).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
    await expect(sendMessage(deps, { ...send, botId: "missing" })).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
    await nothingPersisted(repos);
  });

  it("refuses sends from the period end on", async () => {
    const { repos, deps, at } = await gated({ plan: true });
    at(END);
    expect(await reasonFor(sendMessage(deps, send))).toBe("expired");
    await nothingPersisted(repos);
  });

  it("gates a nonce replay too", async () => {
    const { repos, deps, at } = await gated({ plan: true });
    const first = await sendMessage(deps, send);
    expect(first.replayed).toBe(false);
    at(END);
    expect(await reasonFor(sendMessage(deps, send))).toBe("expired");
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
  });

  it("gates the heal path before recreating a missing run", async () => {
    const { repos, deps } = await gated({ plan: false });
    await repos.messages.append("bot-1", (seq) => ({
      id: "m1",
      botId: "bot-1",
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "hello" }],
      runId: "ghost-run",
      clientNonce: "n1",
      createdAt: now(),
    }));
    expect(await reasonFor(sendMessage(deps, send))).toBe("no_team");
    expect(await repos.runs.findById("ghost-run")).toBeNull();
  });

  it("gates a scheduled message on the bot owner's plan", async () => {
    const { repos, deps } = await gated({ plan: false });
    const bot = (await repos.bots.findById("bot-1"))!;
    expect(
      await reasonFor(
        enqueueUserMessage(deps, { bot, text: "hello", clientNonce: "n1", scheduleId: "s1" }),
      ),
    ).toBe("no_team");
    await nothingPersisted(repos);
  });

  it("does not gate reads", async () => {
    const { deps } = await gated({ plan: false });
    await expect(getChat(deps, { userId: "user-1", botId: "bot-1" })).resolves.toMatchObject({
      messages: [],
      run: null,
    });
  });

  it("blocks container and canonical assistant sends and starts without a subscription", async () => {
    const { repos, deps, at } = await gated({ plan: false });
    await repos.bots.create({
      id: "bot-2",
      userId: "user-1",
      name: "Boxed",
      description: "",
      character: "lens",
      computerType: "container",
      createdAt: now(),
    });
    expect(await reasonFor(sendMessage(deps, { ...send, botId: "bot-2" }))).toBe("no_team");
    await repos.teams.create({ id: "t1", ownerId: "user-1", name: "Blind Spot", createdAt: now() });
    const parent = await ensureWorkspaceAssistant(deps, "user-1");
    for (const botId of ["bot-1", "bot-2", parent.id]) {
      expect(await reasonFor(sendMessage(deps, { ...send, botId }))).toBe("no_subscription");
      expect(await reasonFor(requireComputerStart(deps, "user-1", botId))).toBe("no_subscription");
      expect(await repos.messages.listByBot(botId)).toEqual([]);
      expect(await repos.runs.findLatestByBot(botId)).toBeNull();
      await expect(getChat(deps, { userId: "user-1", botId })).resolves.toMatchObject({
        messages: [],
        run: null,
      });
    }
    await repos.subscriptions.save({
      teamId: "t1",
      planId: "restricted",
      term: "month",
      provider: "local",
      currentPeriodEnd: END,
      createdAt: now(),
      updatedAt: now(),
    });
    at(END);
    for (const botId of ["bot-2", parent.id]) {
      expect(await reasonFor(sendMessage(deps, { ...send, botId }))).toBe("expired");
      expect(await reasonFor(requireComputerStart(deps, "user-1", botId))).toBe("expired");
      expect(await repos.messages.listByBot(botId)).toEqual([]);
    }
  });

  it("requireComputerStart checks ownership, then the plan", async () => {
    const unplanned = await gated({ plan: false });
    await expect(requireComputerStart(unplanned.deps, "user-2", "bot-1")).rejects.toBeInstanceOf(
      BotNotFoundError,
    );
    expect(await reasonFor(requireComputerStart(unplanned.deps, "user-1", "bot-1"))).toBe(
      "no_team",
    );

    const planned = await gated({ plan: true });
    expect((await requireComputerStart(planned.deps, "user-1", "bot-1")).id).toBe("bot-1");
    planned.at(END);
    expect(await reasonFor(requireComputerStart(planned.deps, "user-1", "bot-1"))).toBe("expired");
  });
});

describe("followBotEvents", () => {
  it("replays from the cursor, tails live events, and heartbeats on silence", async () => {
    const { deps } = await setup();
    await sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "a", clientNonce: "n1" });
    const controller = new AbortController();
    const received: string[] = [];
    const follow = (async () => {
      for await (const event of followBotEvents(deps.events, "bot-1", 0, controller.signal, 20)) {
        received.push(`${event.type}:${event.seq}`);
        if (received.length >= 3) controller.abort();
      }
    })();
    // One live event plus silence long enough for a heartbeat.
    await new Promise((resolve) => setTimeout(resolve, 40));
    await deps.events.append("bot-1", (seq) => ({ type: "run.started", seq, runId: "r1" }));
    await follow;
    expect(received[0]).toBe("message.created:1");
    expect(received).toContain("heartbeat:0");
    expect(received).toContain("run.started:2");
  });
});
