import type {
  AppAnswer,
  BotEvent,
  MarketingAnswer,
  MarketingBlock,
  MessageBlock,
  QuestionBlock,
  WorkflowBlock,
} from "@hush/contracts";
import {
  cmoSetupInstruction,
  INTRO_QUESTION_BLOCK_ID,
  introductionBlocks,
  MessageSchema,
  questionText,
  BotSchema as WireBotSchema,
  RunSchema as WireRunSchema,
} from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { StrandedCause } from "./chat.js";
import {
  AppAnswerError,
  BotArchivedError,
  BotNotFoundError,
  CmoSetupError,
  closeStrandedRun,
  enqueueUserMessage,
  getChat,
  historyText,
  introduceBot,
  listChatPreviews,
  MarketingAnswerError,
  messageText,
  modelHistoryText,
  RunActiveError,
  reconcileStaleRuns,
  requireComputerStart,
  SendMismatchError,
  SITE_BLOCK_ID,
  SiteUrlError,
  sendMessage,
  wireBot,
  wireMessage,
  wireRun,
} from "./chat.js";
import type { Bot, Run } from "./domain.js";
import { SubscriptionRequiredError } from "./entitlements.js";
import { createBotEvents } from "./events.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import type { Repos } from "./repos.js";
import { productResearchPrompt } from "./research.js";
import { seedEntitlement } from "./test-support.js";
import { ensureWorkspaceAssistant } from "./workspace-assistant.js";

const now = () => new Date("2026-01-02T03:04:05.000Z");

describe("model conversation history", () => {
  it("keeps the visible answer and recorded call statuses without replaying process narration", () => {
    const observation: MessageBlock = {
      kind: "tool",
      id: "observation-block",
      callId: "observation-call",
      name: "computer_observe",
      status: "complete",
      durationMs: 17,
    };
    const blocks: MessageBlock[] = [
      { kind: "text", text: "Let me check the screen." },
      observation,
      { kind: "text", text: "Now I will try the button." },
      { ...observation, id: "second-observation", callId: "second-call" },
      { ...observation, name: "computer_act", status: "error" },
      { kind: "text", text: "The button did not work." },
    ];
    const original = structuredClone(blocks);
    const history = modelHistoryText({ role: "bot", blocks });
    expect(history).toContain("The button did not work.");
    expect(history).not.toContain("Let me check");
    expect(history).not.toContain("Now I will try");
    expect(history).toContain('{"name":"computer_observe","status":"complete","count":2}');
    expect(history).toContain('{"name":"computer_act","status":"error","count":1}');
    expect(history).toContain("not that an external outcome was verified");
    expect(history).toContain("inputs, results and screenshots are not retained");
    expect(history).toContain("absence does not show that past work was invented");
    // The record is the model's, never words to repeat to the owner.
    expect(history).toContain("This record was never shown to the owner");
    expect(history).toContain("check again instead of mentioning that it is missing");
    expect(history).not.toContain("observation-block");
    expect(history).not.toContain("observation-call");
    expect(history).not.toContain("durationMs");
    expect(blocks).toEqual(original);
    // Display consumers never inherit the model-only activity record.
    expect(historyText({ blocks })).not.toContain("Recorded tool activity");
  });

  it.each(["ask", "present_marketing", "request_app", "present_seo", "present_coding"])(
    "preserves the final lead-in before %s and structured question context",
    (name) => {
      const question: QuestionBlock = {
        kind: "question",
        id: "choice",
        question: "Which version?",
        options: [{ label: "Short" }, { label: "Detailed" }],
      };
      const history = modelHistoryText({
        role: "bot",
        blocks: [
          { kind: "text", text: "Reading the draft." },
          { kind: "tool", id: "read", callId: "read-call", name: "read_file", status: "complete" },
          { kind: "text", text: "The draft has two versions." },
          { kind: "tool", id: "review", callId: "review-call", name, status: "complete" },
          question,
        ],
      });
      expect(history).not.toContain("Reading the draft");
      expect(history).toContain(`The draft has two versions.\n\n${questionText(question)}`);
      expect(history).toContain(`"name":"${name}"`);
    },
  );

  it.each(["error", "stopped", "running"] as const)(
    "retains %s without inventing an answer when work had no final prose",
    (status) => {
      const history = modelHistoryText({
        role: "bot",
        blocks: [
          { kind: "text", text: "I will check." },
          { kind: "tool", id: "read", callId: "read-call", name: "read_file", status },
        ],
      });
      expect(history).toMatch(/^Recorded tool activity:/);
      expect(history).toContain(`"status":"${status}"`);
      expect(history).not.toContain("I will check");
      expect(history).not.toContain('"status":"complete"');
    },
  );

  it("leaves user content and replies without exact tool records unchanged", () => {
    const blocks: MessageBlock[] = [
      { kind: "text", text: "Please explain the options." },
      { kind: "tool", id: "read", callId: "read-call", name: "read_file", status: "complete" },
      { kind: "text", text: "Keep both examples." },
    ];
    expect(modelHistoryText({ role: "user", blocks })).toBe(historyText({ blocks }));
    const legacy: MessageBlock[] = [
      { kind: "text", text: "Here are the options." },
      { kind: "steps", steps: [{ label: "Read files", count: 3 }] },
    ];
    expect(modelHistoryText({ role: "bot", blocks: legacy })).toBe("Here are the options.");
  });
});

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
    createdAt: now(),
  });
  return {
    repos,
    deps: {
      repos,
      events: createBotEvents(repos.events, repos.bots),
      now,
      locks: createBotLocks(),
      liveRuns: createLiveRuns(),
    },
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
    expect(second).toEqual({ runId: first.runId, messageId: first.messageId, replayed: true });
    const stored = await repos.messages.listByBot("bot-1");
    expect(stored).toHaveLength(1);
    // The id names the stored user message, the same on the replay.
    expect(stored[0]).toMatchObject({ id: first.messageId, role: "user", clientNonce: "n1" });
  });

  it("refuses a nonce replay whose words differ, writes nothing, and never repeats either text", async () => {
    const { deps, repos } = await setup();
    const first = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Original words",
      clientNonce: "n1",
    });
    const before = await repos.events.listSince("bot-1", 0);
    const refused = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Changed words",
      clientNonce: "n1",
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SendMismatchError);
    const said = JSON.stringify({
      message: (refused as Error).message,
      name: (refused as Error).name,
    });
    expect(said).not.toContain("Original words");
    expect(said).not.toContain("Changed words");
    const stored = await repos.messages.listByBot("bot-1");
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: first.messageId,
      blocks: [{ kind: "text", text: "Original words" }],
    });
    expect(await repos.events.listSince("bot-1", 0)).toEqual(before);
    expect((await repos.runs.findById(first.runId))?.status).toBe("queued");
    expect(await repos.runs.findLatestByBot("bot-1")).toMatchObject({ id: first.runId });
  });

  it("takes the same words under a fresh nonce as a new assignment once the bot is free", async () => {
    const { deps, repos } = await setup();
    const first = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "hello",
      clientNonce: "n1",
    });
    const run = await repos.runs.findById(first.runId);
    if (!run) throw new Error("expected the first run");
    await repos.runs.update({ ...run, status: "done" });
    // A deliberate repeat: only the nonce says a send is a retry, never its words.
    const second = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "hello",
      clientNonce: "n2",
    });
    expect(second.replayed).toBe(false);
    expect(second.runId).not.toBe(first.runId);
    expect(second.messageId).not.toBe(first.messageId);
    expect((await repos.runs.findById(second.runId))?.status).toBe("queued");
    const users = (await repos.messages.listByBot("bot-1")).filter(
      (message) => message.role === "user",
    );
    expect(users).toEqual([
      expect.objectContaining({ id: first.messageId, runId: first.runId, clientNonce: "n1" }),
      expect.objectContaining({ id: second.messageId, runId: second.runId, clientNonce: "n2" }),
    ]);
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
    expect(healed).toEqual({ runId: "ghost-run", messageId: "m1", replayed: false });
    expect((await ghost.deps.repos.runs.findById("ghost-run"))?.status).toBe("queued");
  });

  it("refuses to heal a nonce replay beside another active run", async () => {
    const { repos, deps } = await setup();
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
    const busy = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "later",
      clientNonce: "n2",
    });
    // The ghost's retry must not queue a second run behind the live one.
    await expect(
      sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "hello", clientNonce: "n1" }),
    ).rejects.toBeInstanceOf(RunActiveError);
    expect(await repos.runs.findById("ghost-run")).toBeNull();
    const run = (await repos.runs.findById(busy.runId))!;
    run.status = "done";
    await repos.runs.update(run);
    await expect(
      sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "hello", clientNonce: "n1" }),
    ).resolves.toEqual({ runId: "ghost-run", messageId: "m1", replayed: false });
  });

  it("reconcileStaleRuns cancels stranded runs, settling the reply they left", async () => {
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
    // What a crashed executor leaves behind: a reply at its last boundary and a cursor ghost.
    const reply = await repos.messages.append("bot-1", (seq) => ({
      id: "reply-1",
      botId: "bot-1",
      seq,
      role: "bot",
      blocks: [
        { kind: "text", id: "t1", text: "On it.", status: "done" },
        { kind: "tool", id: "x1", name: "shell", callId: "c1", status: "running" },
      ],
      runId,
      createdAt: now(),
    }));
    await deps.events.append("bot-1", (seq) => ({
      type: "computer.action",
      seq,
      runId,
      surface: "own",
      kind: "move",
      x: 1,
      y: 2,
    }));

    await reconcileStaleRuns(deps);

    // A restart cut it short; nobody stopped it.
    expect(await repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "incomplete",
      reason: "process_restart",
    });
    const events = await repos.events.listSince("bot-1", 0);
    expect(events.some((event) => event.type === "computer.action")).toBe(false);
    expect(events.slice(-2)).toMatchObject([
      {
        type: "message.updated",
        message: {
          id: reply.id,
          blocks: [
            { kind: "text", text: "On it." },
            { kind: "tool", callId: "c1", status: "stopped" },
          ],
        },
      },
      { type: "run.cancelled", runId, outcome: "incomplete", reason: "process_restart" },
    ]);
    expect((await getChat(deps, { userId: "user-1", botId: "bot-1" })).run).toMatchObject({
      id: runId,
      status: "cancelled",
      outcome: "incomplete",
      reason: "process_restart",
    });
    expect((await repos.messages.listByBot("bot-1")).at(-1)?.blocks[1]).toMatchObject({
      status: "stopped",
    });
    // Fresh sends work again.
    await expect(
      sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "again", clientNonce: "n2" }),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("closeStrandedRun marks what a driverless run left running and ends it with one terminal event", async () => {
    const cases: Array<{
      cause: StrandedCause;
      outcome: "stopped" | "incomplete";
      marked: boolean;
    }> = [
      { cause: "owner_stop", outcome: "stopped", marked: true },
      { cause: "parent_stop", outcome: "stopped", marked: false },
      { cause: "paused", outcome: "stopped", marked: false },
      { cause: "process_restart", outcome: "incomplete", marked: true },
    ];
    const markedAt = new Date("2026-01-02T03:04:00.000Z");
    for (const { cause, outcome, marked } of cases) {
      const { deps, repos } = await setup();
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId: "bot-1",
        text: "go",
        clientNonce: "n1",
      });
      const run = (await repos.runs.findById(runId))!;
      run.status = "running";
      if (marked) run.stopRequestedAt = markedAt;
      await repos.runs.update(run);
      await repos.messages.append("bot-1", (seq) => ({
        id: "reply-1",
        botId: "bot-1",
        seq,
        role: "bot",
        blocks: [
          { kind: "text", id: "t1", text: "On it.", status: "done" },
          { kind: "tool", id: "x0", name: "shell", callId: "c0", status: "complete" },
          { kind: "tool", id: "x1", name: "shell", callId: "c1", status: "running" },
        ],
        runId,
        createdAt: now(),
      }));
      await deps.events.append("bot-1", (seq) => ({
        type: "computer.action",
        seq,
        runId,
        surface: "own",
        kind: "move",
        x: 1,
        y: 2,
      }));

      const stranded = (await repos.runs.findById(runId))!;
      await deps.locks.withLock("bot-1", () => closeStrandedRun(deps, stranded, cause));

      const settled = await repos.runs.findById(runId);
      expect(settled).toMatchObject({ status: "cancelled", outcome, reason: cause });
      expect(settled?.finishedAt).toEqual(now());
      // The mark is the stop's to write: closing out neither adds nor clears it.
      if (marked) expect(settled?.stopRequestedAt).toEqual(markedAt);
      else expect(settled).not.toHaveProperty("stopRequestedAt");
      const events = await repos.events.listSince("bot-1", 0);
      expect(events.some((event) => event.type === "computer.action")).toBe(false);
      expect(events.filter((event) => event.type === "run.cancelled")).toEqual([
        { type: "run.cancelled", seq: expect.any(Number), runId, outcome, reason: cause },
      ]);
      expect(events.slice(-2).map((event) => event.type)).toEqual([
        "message.updated",
        "run.cancelled",
      ]);
      // A call that never reported may or may not have finished: interrupted, never complete.
      expect((await repos.messages.listByBot("bot-1")).at(-1)?.blocks).toMatchObject([
        { kind: "text", text: "On it." },
        { kind: "tool", callId: "c0", status: "complete" },
        { kind: "tool", callId: "c1", status: "stopped" },
      ]);
    }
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

describe("answering a question", () => {
  const question: QuestionBlock = {
    kind: "question",
    id: "q-1",
    question: "Where should we start?",
    options: [{ label: "Quick summary" }, { label: "Deep dive" }, { label: "Just the steps" }],
    recommended: 0,
  };

  /** Ends the bot's chat on a reply that asks `block`. */
  async function ask(repos: Repos, block: QuestionBlock = question): Promise<void> {
    await repos.messages.append("bot-1", (seq) => ({
      id: `reply-${seq}`,
      botId: "bot-1",
      seq,
      role: "bot",
      blocks: [{ kind: "text", id: "t1", text: "Checked.", status: "done" }, block],
      runId: `run-${seq}`,
      createdAt: now(),
    }));
  }

  async function questionIn(repos: Repos, messageId: string): Promise<QuestionBlock | undefined> {
    const message = (await repos.messages.listByBot("bot-1")).find((m) => m.id === messageId);
    return message?.blocks.find((block): block is QuestionBlock => block.kind === "question");
  }

  const types = async (repos: Repos): Promise<BotEvent["type"][]> =>
    (await repos.events.listSince("bot-1", 0)).map((event) => event.type);

  /** A scheduled occurrence after the question that had nothing to say: its instruction and its reply. */
  async function silence(repos: Repos): Promise<void> {
    for (const role of ["user", "bot"] as const) {
      await repos.messages.append("bot-1", (seq) => ({
        id: `quiet-${seq}`,
        botId: "bot-1",
        seq,
        role,
        blocks: [],
        runId: "run-quiet",
        ...(role === "user" ? { scheduleId: "daily" } : {}),
        outcome: "nothing_due",
        createdAt: now(),
      }));
    }
  }

  it("stays open across a silent scheduled occurrence, which says nothing", async () => {
    const { repos, deps } = await setup();
    await ask(repos);
    await silence(repos);
    await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Deep dive",
      clientNonce: "n1",
      answering: { blockId: "q-1", selected: [1] },
    });
    expect(await questionIn(repos, "reply-1")).toEqual({ ...question, answer: { selected: [1] } });
  });

  it("records the options picked on the open question, announced before the answer", async () => {
    const { repos, deps } = await setup();
    await ask(repos);
    await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Deep dive",
      clientNonce: "n1",
      answering: { blockId: "q-1", selected: [1] },
    });
    expect(await questionIn(repos, "reply-1")).toEqual({ ...question, answer: { selected: [1] } });
    const [updated, created] = await repos.events.listSince("bot-1", 0);
    expect(updated).toMatchObject({
      type: "message.updated",
      message: {
        id: "reply-1",
        blocks: [{ kind: "text" }, { id: "q-1", answer: { selected: [1] } }],
      },
    });
    expect(created).toMatchObject({
      type: "message.created",
      message: { role: "user", blocks: [{ kind: "text", text: "Deep dive" }] },
    });
  });

  it("records an answer in the owner's own words as no pick, and several picks where allowed", async () => {
    const own = await setup();
    await ask(own.repos);
    await sendMessage(own.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Something else entirely",
      clientNonce: "n1",
      answering: { blockId: "q-1", selected: [] },
    });
    expect((await questionIn(own.repos, "reply-1"))?.answer).toEqual({ selected: [] });

    const several = await setup();
    await ask(several.repos, { ...question, multiple: true });
    await sendMessage(several.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Just the steps, Quick summary",
      clientNonce: "n1",
      answering: { blockId: "q-1", selected: [2, 0] },
    });
    expect((await questionIn(several.repos, "reply-1"))?.answer).toEqual({ selected: [2, 0] });
  });

  it("ignores an answer that doesn't fit the open question, and sends anyway", async () => {
    const cases: {
      block?: QuestionBlock;
      after?: "user" | "bot";
      answering: { blockId: string; selected: number[] };
    }[] = [
      { answering: { blockId: "q-2", selected: [0] } },
      { answering: { blockId: "q-1", selected: [3] } },
      { answering: { blockId: "q-1", selected: [0, 1] } },
      { answering: { blockId: "q-1", selected: [-1] } },
      { answering: { blockId: "q-1", selected: [0.5] } },
      { block: { ...question, multiple: true }, answering: { blockId: "q-1", selected: [1, 1] } },
      {
        block: { ...question, answer: { selected: [0] } },
        answering: { blockId: "q-1", selected: [1] },
      },
      // No longer the bot's latest message: the conversation moved on.
      { after: "bot", answering: { blockId: "q-1", selected: [0] } },
      { after: "user", answering: { blockId: "q-1", selected: [0] } },
    ];
    for (const { block, after, answering } of cases) {
      const { repos, deps } = await setup();
      await ask(repos, block);
      if (after) {
        await repos.messages.append("bot-1", (seq) => ({
          id: `later-${seq}`,
          botId: "bot-1",
          seq,
          role: after,
          blocks: [{ kind: "text", text: "Later." }],
          createdAt: now(),
        }));
      }
      const before = await questionIn(repos, "reply-1");
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId: "bot-1",
        text: "Deep dive",
        clientNonce: "n1",
        answering,
      });
      expect((await repos.runs.findById(runId))?.status).toBe("queued");
      expect(await questionIn(repos, "reply-1")).toEqual(before);
      expect(await types(repos)).toEqual(["message.created"]);
    }
  });

  it("records no pick when the send fails, so the card never shows one no message made", async () => {
    for (const failing of ["append", "run"] as const) {
      const { repos, deps } = await setup();
      await ask(repos);
      const fail = async () => {
        throw new Error("Sample storage failure");
      };
      if (failing === "append") repos.messages.append = fail;
      else repos.runs.create = fail;
      await expect(
        sendMessage(deps, {
          userId: "user-1",
          botId: "bot-1",
          text: "Quick summary",
          clientNonce: "n1",
          answering: { blockId: "q-1", selected: [0] },
        }),
      ).rejects.toThrow("Sample storage failure");
      expect((await questionIn(repos, "reply-1"))?.answer).toBeUndefined();
      expect(await types(repos)).toEqual([]);
    }
  });

  it("never applies an answer from a replayed send", async () => {
    const { repos, deps } = await setup();
    await ask(repos);
    const send = { userId: "user-1", botId: "bot-1", text: "Deep dive", clientNonce: "n1" };
    const first = await sendMessage(deps, send);
    const replay = await sendMessage(deps, {
      ...send,
      answering: { blockId: "q-1", selected: [1] },
    });
    expect(replay).toMatchObject({ runId: first.runId, replayed: true });
    expect((await questionIn(repos, "reply-1"))?.answer).toBeUndefined();
    expect(await types(repos)).toEqual(["message.created"]);
  });
});

describe("listChatPreviews", () => {
  it("shows the latest message that spoke and tells the chat's latest seq", async () => {
    const { repos, deps } = await setup();
    expect(await listChatPreviews(deps, "user-1")).toEqual([
      { botId: "bot-1", message: null, run: null },
    ]);
    const append = (id: string, role: "user" | "bot", outcome?: "nothing_due") =>
      repos.messages.append("bot-1", (seq) => ({
        id,
        botId: "bot-1",
        seq,
        role,
        blocks: outcome ? [] : [{ kind: "text", text: id }],
        runId: `run-${id}`,
        ...(outcome ? { outcome } : {}),
        createdAt: now(),
      }));
    await append("spoke", "bot");
    let [preview] = await listChatPreviews(deps, "user-1");
    expect(preview).toMatchObject({ message: { id: "spoke" }, seq: 1 });
    await append("quiet-instruction", "user", "nothing_due");
    await append("quiet-reply", "bot", "nothing_due");
    [preview] = await listChatPreviews(deps, "user-1");
    expect(preview).toMatchObject({ message: { id: "spoke" }, seq: 3 });
    await append("again", "bot");
    [preview] = await listChatPreviews(deps, "user-1");
    expect(preview).toMatchObject({ message: { id: "again" }, seq: 4 });
  });
});

describe("introduceBot", () => {
  it("stores the introduction once, as the bot's first message, and announces it", async () => {
    const { repos, deps } = await setup();
    const bot = (await repos.bots.findById("bot-1"))!;
    const intro = await introduceBot(deps, bot);
    expect(intro).toMatchObject({ seq: 1, role: "bot", blocks: introductionBlocks(bot) });
    expect(intro).not.toHaveProperty("runId");
    expect(intro).not.toHaveProperty("inference");
    expect(await repos.messages.listByBot("bot-1")).toEqual([intro]);
    const [event] = await repos.events.listSince("bot-1", 0);
    expect(event).toMatchObject({
      type: "message.created",
      message: { id: intro?.id, seq: 1, role: "bot", blocks: introductionBlocks(bot) },
    });

    // A retry stores nothing more.
    expect(await introduceBot(deps, bot)).toBeNull();
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
    expect(await repos.events.listSince("bot-1", 0)).toHaveLength(1);
  });

  it("lets the first message answer the introduction's question", async () => {
    const { repos, deps } = await setup();
    const intro = await introduceBot(deps, (await repos.bots.findById("bot-1"))!);
    await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Documents and notes",
      clientNonce: "n1",
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [2] },
    });
    const [stored, sent] = await repos.messages.listByBot("bot-1");
    expect(stored?.id).toBe(intro?.id);
    expect(stored?.blocks[1]).toMatchObject({
      id: INTRO_QUESTION_BLOCK_ID,
      answer: { selected: [2] },
    });
    expect(sent).toMatchObject({ seq: 2, role: "user" });
  });

  it("introduces only a root bot with an empty chat", async () => {
    const { repos, deps } = await setup();
    const bot = (await repos.bots.findById("bot-1"))!;
    const task = { ...bot, id: "bot-2", parentBotId: "bot-1", task: "Draft a plan." };
    await repos.bots.create(task);
    const assistant = await ensureWorkspaceAssistant(deps, "user-1");
    await sendMessage(deps, { userId: "user-1", botId: "bot-1", text: "hi", clientNonce: "n1" });

    for (const target of [task, assistant, bot]) {
      expect(await introduceBot(deps, target)).toBeNull();
    }
    expect(await repos.messages.listByBot("bot-2")).toEqual([]);
    expect(await repos.messages.listByBot(assistant.id)).toEqual([]);
    expect((await repos.messages.listByBot("bot-1")).map((message) => message.role)).toEqual([
      "user",
    ]);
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
      createdAt: now(),
    });
    if (options.plan) await seedEntitlement(repos, "user-1", { currentPeriodEnd: END });
    return {
      repos,
      deps: {
        repos,
        events: createBotEvents(repos.events, repos.bots),
        now: () => current,
        locks: createBotLocks(),
        liveRuns: createLiveRuns(),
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

describe("getChat", () => {
  it("reads the cursor as the latest seq, run or no run, and hands out the reply in flight", async () => {
    const { deps, repos } = await setup();
    expect(await getChat(deps, { userId: "user-1", botId: "bot-1" })).toEqual({
      messages: [],
      cursor: 0,
      run: null,
      live: null,
    });
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    const run = (await repos.runs.findById(runId))!;
    run.status = "running";
    await repos.runs.update(run);
    await deps.events.append("bot-1", (seq) => ({ type: "run.started", seq, runId }));
    const live = {
      runId,
      message: {
        id: "reply-1",
        seq: 2,
        role: "bot" as const,
        blocks: [{ kind: "text" as const, id: "t1", text: "So far", status: "streaming" as const }],
        runId,
        createdAt: now().toISOString(),
      },
    };
    deps.liveRuns.set("bot-1", live);

    const snapshot = await getChat(deps, { userId: "user-1", botId: "bot-1" });
    expect(snapshot.cursor).toBe(await deps.events.latestSeq("bot-1"));
    expect(snapshot.cursor).toBe(2);
    expect(snapshot.run).toMatchObject({ id: runId, status: "running" });
    expect(snapshot.live).toEqual(live);
    // A copy: the executor's own object keeps growing without reaching the caller.
    expect(snapshot.live).not.toBe(live);
    deps.liveRuns.delete("bot-1");
    expect((await getChat(deps, { userId: "user-1", botId: "bot-1" })).live).toBeNull();
  });
});

describe("wireMessage", () => {
  it("carries a reply's context tokens, zero included, and leaves them off when unknown", () => {
    const reply = {
      id: "00000000-0000-4000-8000-000000000001",
      botId: "bot-1",
      seq: 2,
      role: "bot" as const,
      blocks: [],
      runId: "00000000-0000-4000-8000-000000000002",
      inference: "standard" as const,
      createdAt: now(),
    };
    for (const contextTokens of [0, 1850]) {
      const wire = wireMessage({ ...reply, contextTokens });
      expect(wire.contextTokens).toBe(contextTokens);
      expect(MessageSchema.parse(wire)).toEqual(wire);
    }
    expect(wireMessage(reply)).not.toHaveProperty("contextTokens");
  });
});

describe("wireRun and wireBot", () => {
  it("wireRun and wireBot carry the Stage 1 fields only when set", () => {
    const run: Run = {
      id: "run-1",
      botId: "bot-1",
      status: "cancelled",
      createdAt: now(),
      finishedAt: now(),
    };
    const plainRun = wireRun(run);
    for (const key of ["outcome", "reason", "stopRequestedAt"]) {
      expect(plainRun).not.toHaveProperty(key);
    }
    const stoppedAt = new Date("2026-01-02T03:04:06.000Z");
    const concluded = wireRun({
      ...run,
      outcome: "stopped",
      reason: "owner_stop",
      stopRequestedAt: stoppedAt,
    });
    expect(concluded).toMatchObject({
      outcome: "stopped",
      reason: "owner_stop",
      stopRequestedAt: "2026-01-02T03:04:06.000Z",
    });
    expect(WireRunSchema.parse(concluded)).toEqual(concluded);

    const bot: Bot = {
      id: "task-1",
      userId: "user-1",
      name: "Task",
      description: "",
      character: "hush",
      parentBotId: "bot-1",
      createdAt: now(),
    };
    expect(wireBot(bot)).not.toHaveProperty("archivedAt");
    const archived = wireBot({ ...bot, archivedAt: stoppedAt });
    expect(archived.archivedAt).toBe("2026-01-02T03:04:06.000Z");
    expect(WireBotSchema.parse(archived)).toEqual(archived);
    expect(archived).not.toHaveProperty("userId");
  });
});

describe("site messages", () => {
  const SITE = "https://acme.example/";

  /** bot-1's owner also has a root CMO bot and one of its task sessions. */
  async function cmoSetup() {
    const fixture = await setup();
    const cmo: Bot = {
      id: "cmo-1",
      userId: "user-1",
      name: "CMO",
      description: "",
      character: "lens",
      templateId: "cmo",
      templateSpaceId: "space-1",
      templateSetup: "ready",
      createdAt: now(),
    };
    const task: Bot = { ...cmo, id: "cmo-task", parentBotId: cmo.id, task: "Draft a plan." };
    await fixture.repos.bots.create(cmo);
    await fixture.repos.bots.create(task);
    return { ...fixture, cmo, task };
  }

  const send = (botId: string, site: string, extra: Record<string, unknown> = {}) => ({
    userId: "user-1",
    botId,
    text: site,
    site,
    clientNonce: "cmo-site:intro-question",
    ...extra,
  });

  async function nothingStored(repos: Repos, botId: string): Promise<void> {
    expect(await repos.messages.listByBot(botId)).toEqual([]);
    expect(await repos.runs.findLatestByBot(botId)).toBeNull();
    expect(await repos.events.listSince(botId, 0)).toEqual([]);
  }

  it("stores the address alone as a site block, never the instruction or the tracking query", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    const { runId, replayed } = await sendMessage(
      deps,
      send(cmo.id, "https://acme.example/?utm_source=x", { text: SITE }),
    );
    expect(replayed).toBe(false);
    expect((await repos.runs.findById(runId))?.status).toBe("queued");
    const [message] = await repos.messages.listByBot(cmo.id);
    expect(message).toMatchObject({
      role: "user",
      runId,
      blocks: [{ kind: "site", id: SITE_BLOCK_ID, url: SITE }],
    });
    expect(message?.blocks).toHaveLength(1);
    const wire = wireMessage(message!);
    expect(MessageSchema.parse(wire)).toEqual(wire);
    const [event] = await repos.events.listSince(cmo.id, 0);
    expect(event).toMatchObject({
      type: "message.created",
      message: { blocks: [{ kind: "site", url: SITE }] },
    });
    const serialized = JSON.stringify([message, event]);
    expect(serialized).not.toContain("utm_source");
    expect(serialized).not.toContain("Research my product website");
    // A retry replays the same run.
    await expect(sendMessage(deps, send(cmo.id, SITE))).resolves.toEqual({
      runId,
      messageId: expect.any(String),
      replayed: true,
    });
    expect(await repos.messages.listByBot(cmo.id)).toHaveLength(1);
  });

  it("refuses a nonce replay that swaps a site for words or for another site", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    const first = await sendMessage(deps, send(cmo.id, SITE));
    const before = await repos.events.listSince(cmo.id, 0);
    const OTHER = "https://other.example/";
    for (const swapped of [
      // Words under the site's nonce.
      {
        userId: "user-1",
        botId: cmo.id,
        text: "Plan my launch.",
        clientNonce: send(cmo.id, SITE).clientNonce,
      },
      // Another site under it.
      send(cmo.id, OTHER),
    ]) {
      const refused = await sendMessage(deps, swapped).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(SendMismatchError);
      const said = (refused as Error).message;
      expect(said).not.toContain("acme.example");
      expect(said).not.toContain("other.example");
      expect(said).not.toContain("Plan my launch");
    }
    const stored = await repos.messages.listByBot(cmo.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: first.messageId,
      blocks: [{ kind: "site", id: SITE_BLOCK_ID, url: SITE }],
    });
    expect(await repos.events.listSince(cmo.id, 0)).toEqual(before);
    // The first send still replays as itself.
    await expect(sendMessage(deps, send(cmo.id, SITE))).resolves.toEqual({
      runId: first.runId,
      messageId: first.messageId,
      replayed: true,
    });
  });

  it("keeps setup intent beside its site durably and binds nonce retries to the exact choice", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    const request = { ...send(cmo.id, SITE), setupIntent: "autopilot" as const };
    const sent = await sendMessage(deps, request);
    const [message] = await repos.messages.listByBot(cmo.id);
    expect(message?.blocks).toEqual([
      { kind: "site", id: SITE_BLOCK_ID, url: SITE },
      { kind: "text", text: cmoSetupInstruction("autopilot"), cmoSetupIntent: "autopilot" },
    ]);
    expect(await sendMessage(deps, request)).toMatchObject({ runId: sent.runId, replayed: true });
    for (const changed of [
      { ...request, setupIntent: "review" as const },
      send(cmo.id, SITE),
      { ...request, site: "https://example.com/", text: "https://example.com/" },
    ])
      await expect(sendMessage(deps, changed)).rejects.toBeInstanceOf(CmoSetupError);
    expect(await repos.messages.listByBot(cmo.id)).toHaveLength(1);
    expect(await repos.schedules.listByBot(cmo.id)).toEqual([]);
    expect(await repos.standingGrants.listByBot(cmo.id)).toEqual([]);
  });

  it("replays an older canonical Autopilot setup instruction after an upgrade", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    const request = { ...send(cmo.id, SITE), setupIntent: "autopilot" as const };
    const sent = await sendMessage(deps, request);
    const message = (await repos.messages.listByBot(cmo.id))[0]!;
    const setup = message.blocks.find((block) => block.kind === "text" && block.cmoSetupIntent);
    if (setup?.kind !== "text") throw new Error("Missing setup marker");
    setup.text =
      "Prepare my product brief and an ongoing marketing plan for review. Help me set up autopilot for suitable channels. Before anything publishes, let me confirm the destination and publishing limits.";
    await repos.messages.update(message);
    expect(await sendMessage(deps, request)).toMatchObject({ runId: sent.runId, replayed: true });
    setup.text = "Different instructions";
    await repos.messages.update(message);
    await expect(sendMessage(deps, request)).rejects.toBeInstanceOf(CmoSetupError);
  });

  it("accepts a first description with setup intent but refuses other bots, answers, schedules and later setup", async () => {
    const { repos, deps, cmo, task } = await cmoSetup();
    const request = {
      userId: "user-1",
      botId: cmo.id,
      text: "A fictional team planner.",
      clientNonce: "setup",
      setupIntent: "review" as const,
    };
    for (const botId of ["bot-1", task.id]) {
      await expect(sendMessage(deps, { ...request, botId })).rejects.toBeInstanceOf(CmoSetupError);
    }
    await expect(
      enqueueUserMessage(deps, { ...request, bot: cmo, scheduleId: "s" }),
    ).rejects.toBeInstanceOf(CmoSetupError);
    await expect(
      sendMessage(deps, { ...request, answering: { blockId: "q", selected: [] } }),
    ).rejects.toBeInstanceOf(CmoSetupError);
    const sent = await sendMessage(deps, request);
    const run = (await repos.runs.findById(sent.runId))!;
    await repos.runs.update({ ...run, status: "done" });
    await expect(
      sendMessage(deps, { ...request, clientNonce: "new-setup" }),
    ).rejects.toBeInstanceOf(CmoSetupError);
    const [message] = await repos.messages.listByBot(cmo.id);
    expect(messageText(message!)).toBe(`${request.text}\n\n${cmoSetupInstruction("review")}`);
  });

  it("heals interrupted setup only while it is still the latest owner request", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    const request = { ...send(cmo.id, SITE), setupIntent: "review" as const };
    const create = repos.runs.create.bind(repos.runs);
    repos.runs.create = async () => {
      throw new Error("storage unavailable");
    };
    await expect(sendMessage(deps, request)).rejects.toThrow("storage unavailable");
    const stored = (await repos.messages.listByBot(cmo.id))[0]!;
    repos.runs.create = create;
    const newer = await sendMessage(deps, {
      userId: "user-1",
      botId: cmo.id,
      text: "Stop that setup; use my own facts later.",
      clientNonce: "newer",
    });
    const run = (await repos.runs.findById(newer.runId))!;
    await repos.runs.update({ ...run, status: "done" });
    await expect(sendMessage(deps, request)).rejects.toBeInstanceOf(CmoSetupError);
    expect(await repos.runs.findById(stored.runId!)).toBeNull();
    expect(await repos.messages.listByBot(cmo.id)).toHaveLength(2);
  });

  it("answers the introduction's question with the site, and stores a bare host canonically", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    const intro = await introduceBot(deps, cmo);
    await sendMessage(
      deps,
      send(cmo.id, "Acme.example", {
        text: "Acme.example",
        answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [] },
      }),
    );
    const [stored, sent] = await repos.messages.listByBot(cmo.id);
    expect(stored?.id).toBe(intro?.id);
    expect(stored?.blocks[1]).toMatchObject({
      id: INTRO_QUESTION_BLOCK_ID,
      answer: { selected: [] },
    });
    expect(sent?.blocks).toEqual([{ kind: "site", id: SITE_BLOCK_ID, url: SITE }]);
  });

  it("refuses an address it may not read, never naming it, and stores nothing", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    for (const site of [
      "not a website",
      "https://user:secret@acme.example/",
      "http://localhost/",
      "https://app.test/",
      "http://10.0.0.1/",
      "https://[::1]/",
      "https://example.onion/",
      "https://box.home.arpa/",
      "https://acme.example:8443/",
      "ftp://acme.example/",
      "",
    ]) {
      const error = await sendMessage(deps, send(cmo.id, site)).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(SiteUrlError);
      expect((error as Error).message).toBe("Use a public website address.");
      if (site.length > 3) expect(JSON.stringify(error)).not.toContain(site.slice(2));
      await nothingStored(repos, cmo.id);
    }
  });

  it("refuses a site on a blank bot, a task session, a schedule or beside a card answer", async () => {
    const { repos, deps, cmo, task } = await cmoSetup();
    await expect(sendMessage(deps, send("bot-1", SITE))).rejects.toBeInstanceOf(SiteUrlError);
    await nothingStored(repos, "bot-1");
    await expect(sendMessage(deps, send(task.id, SITE))).rejects.toBeInstanceOf(SiteUrlError);
    await nothingStored(repos, task.id);
    await expect(
      enqueueUserMessage(deps, {
        bot: cmo,
        text: SITE,
        site: SITE,
        clientNonce: "s",
        scheduleId: "s1",
      }),
    ).rejects.toBeInstanceOf(SiteUrlError);
    await expect(
      sendMessage(deps, send(cmo.id, SITE, { marketingAnswer: {} as MarketingAnswer })),
    ).rejects.toBeInstanceOf(MarketingAnswerError);
    await expect(
      sendMessage(deps, send(cmo.id, SITE, { appAnswer: {} as AppAnswer })),
    ).rejects.toBeInstanceOf(AppAnswerError);
    await nothingStored(repos, cmo.id);
    // The same bot still takes a plain message.
    await expect(
      sendMessage(deps, { userId: "user-1", botId: cmo.id, text: "hello", clientNonce: "n1" }),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("reads a site block to the model as the research instruction, a workflow block as nothing", () => {
    const site = { blocks: [{ kind: "site" as const, id: SITE_BLOCK_ID, url: SITE }] };
    expect(messageText(site)).toBe(productResearchPrompt(SITE));
    expect(historyText(site)).toBe(productResearchPrompt(SITE));
    const workflow: WorkflowBlock = {
      kind: "workflow",
      id: "w-1",
      title: "acme.example",
      status: "done",
      phases: [
        {
          id: "site",
          title: "Site",
          status: "done",
          steps: [{ id: "page-1", label: "/", detail: "Secret title", status: "done" }],
        },
      ],
    };
    const reply = {
      blocks: [
        workflow,
        { kind: "text" as const, id: "t1", text: "Read it.", status: "done" as const },
      ],
    };
    expect(messageText(reply)).toBe("Read it.");
    expect(historyText(reply)).toBe("Read it.");
    // The introduction's field reads as a line of the question.
    const [, question] = introductionBlocks({ name: "CMO", character: "lens", templateId: "cmo" });
    expect(historyText({ blocks: [question] })).toBe(questionText(question));
    expect(historyText({ blocks: [question] })).toContain("(a website address)");
  });

  it("reconcileStaleRuns settles a running workflow as stopped", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    const { runId } = await sendMessage(deps, send(cmo.id, SITE));
    const run = (await repos.runs.findById(runId))!;
    run.status = "running";
    await repos.runs.update(run);
    const reply = await repos.messages.append(cmo.id, (seq) => ({
      id: "reply-1",
      botId: cmo.id,
      seq,
      role: "bot",
      blocks: [
        {
          kind: "workflow",
          id: "w-1",
          title: "acme.example",
          status: "running",
          phases: [
            {
              id: "site",
              title: "Site",
              status: "done",
              durationMs: 400,
              steps: [
                { id: "page-1", label: "/", detail: "Home", status: "done", durationMs: 400 },
              ],
            },
            {
              id: "brief",
              title: "Brief",
              status: "running",
              steps: [{ id: "tool-1", label: "Writing the brief", status: "running" }],
            },
          ],
        },
        { kind: "tool", id: "x1", name: "page_write", callId: "c1", status: "running" },
      ],
      runId,
      createdAt: now(),
    }));

    await reconcileStaleRuns(deps);

    expect((await repos.runs.findById(runId))?.status).toBe("cancelled");
    const settled = (await repos.messages.listByBot(cmo.id)).at(-1)!;
    expect(settled.id).toBe(reply.id);
    expect(settled.blocks).toEqual([
      {
        kind: "workflow",
        id: "w-1",
        title: "acme.example",
        status: "stopped",
        phases: [
          {
            id: "site",
            title: "Site",
            status: "done",
            durationMs: 400,
            steps: [{ id: "page-1", label: "/", detail: "Home", status: "done", durationMs: 400 }],
          },
          {
            id: "brief",
            title: "Brief",
            status: "failed",
            steps: [{ id: "tool-1", label: "Writing the brief", status: "error" }],
          },
        ],
      },
      { kind: "tool", id: "x1", name: "page_write", callId: "c1", status: "stopped" },
    ]);
    const events = await repos.events.listSince(cmo.id, 0);
    expect(events.slice(-2)).toMatchObject([
      { type: "message.updated", message: { id: reply.id, blocks: settled.blocks } },
      { type: "run.cancelled", runId },
    ]);
    expect(MessageSchema.parse(wireMessage(settled))).toEqual(wireMessage(settled));
  });

  it("reconcileStaleRuns leaves a settled workflow alone", async () => {
    const { repos, deps, cmo } = await cmoSetup();
    const { runId } = await sendMessage(deps, send(cmo.id, SITE));
    const run = (await repos.runs.findById(runId))!;
    run.status = "running";
    await repos.runs.update(run);
    await repos.messages.append(cmo.id, (seq) => ({
      id: "reply-1",
      botId: cmo.id,
      seq,
      role: "bot",
      blocks: [
        { kind: "workflow", id: "w-1", title: "acme.example", status: "done", phases: [] },
        { kind: "text", id: "t1", text: "Done.", status: "done" },
      ],
      runId,
      createdAt: now(),
    }));
    await reconcileStaleRuns(deps);
    const types = (await repos.events.listSince(cmo.id, 0)).map((event) => event.type);
    expect(types).toEqual(["message.created", "run.cancelled"]);
  });
});

describe("archived task sessions", () => {
  async function withTask() {
    const fixture = await setup();
    const task: Bot = {
      id: "task-1",
      userId: "user-1",
      parentBotId: "bot-1",
      name: "Sample task",
      description: "",
      character: "hush",
      createdAt: now(),
    };
    await fixture.repos.bots.create(task);
    return { ...fixture, task };
  }

  it("refuses sends, replays and heals to an archived task and leaves previews without it", async () => {
    const { repos, deps, task } = await withTask();
    const sent = await sendMessage(deps, {
      userId: "user-1",
      botId: task.id,
      text: "Sample first request",
      clientNonce: "n1",
    });
    const run = (await repos.runs.findById(sent.runId))!;
    await repos.runs.update({ ...run, status: "done", finishedAt: now() });
    // A send that crashed between its message and its run: its retry would heal it.
    await repos.messages.append(task.id, (seq) => ({
      id: "ghost",
      botId: task.id,
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "Sample interrupted request" }],
      runId: "ghost-run",
      clientNonce: "n2",
      createdAt: now(),
    }));
    // The caller read the bot before the archive landed.
    const stale = (await repos.bots.findById(task.id))!;
    await repos.bots.archive(task.id, now());
    const messages = await repos.messages.listByBot(task.id);
    const events = await repos.events.listSince(task.id, 0);

    for (const [text, clientNonce] of [
      ["Sample first request", "n1"],
      ["Sample interrupted request", "n2"],
      ["Sample fresh request", "n3"],
    ] as const) {
      const error = await sendMessage(deps, {
        userId: "user-1",
        botId: task.id,
        text,
        clientNonce,
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BotArchivedError);
      expect((error as Error).message).toBe("This task is archived");
      expect((error as Error).message).not.toContain(text);
    }
    await expect(
      enqueueUserMessage(deps, { bot: stale, text: "Sample fresh request", clientNonce: "n4" }),
    ).rejects.toBeInstanceOf(BotArchivedError);
    // Nothing written: no healed run, no new message, no event.
    expect(await repos.runs.findById("ghost-run")).toBeNull();
    expect(await repos.runs.findLatestByBot(task.id)).toMatchObject({ id: sent.runId });
    expect(await repos.messages.listByBot(task.id)).toEqual(messages);
    expect(await repos.events.listSince(task.id, 0)).toEqual(events);
    // Its history still reads.
    expect((await getChat(deps, { userId: "user-1", botId: task.id })).messages).toEqual(messages);
    expect((await listChatPreviews(deps, "user-1")).map((preview) => preview.botId)).toEqual([
      "bot-1",
    ]);

    await repos.bots.restore(task.id);
    expect((await listChatPreviews(deps, "user-1")).map((preview) => preview.botId)).toEqual([
      "bot-1",
      task.id,
    ]);
    // Restored, the same retry heals as it always did.
    await expect(
      sendMessage(deps, {
        userId: "user-1",
        botId: task.id,
        text: "Sample interrupted request",
        clientNonce: "n2",
      }),
    ).resolves.toEqual({ runId: "ghost-run", messageId: "ghost", replayed: false, bot: task });
  });

  it("reads an archived task as archived before its plan, and writes nothing", async () => {
    const { repos, deps, task } = await withTask();
    const subscription = (await repos.subscriptions.findByTeamId("team-user-1"))!;
    await repos.subscriptions.save({ ...subscription, currentPeriodEnd: now() });
    const send = () =>
      sendMessage(deps, {
        userId: "user-1",
        botId: task.id,
        text: "Sample request",
        clientNonce: "lapsed",
      });
    // Open, the lapsed plan refuses it; shelved, the archive does, so Restore is the way back.
    await expect(send()).rejects.toBeInstanceOf(SubscriptionRequiredError);
    await repos.bots.archive(task.id, now());
    await expect(send()).rejects.toBeInstanceOf(BotArchivedError);
    expect(await repos.messages.listByBot(task.id)).toEqual([]);
    expect(await repos.runs.findLatestByBot(task.id)).toBeNull();
    expect(await repos.events.listSince(task.id, 0)).toEqual([]);
  });

  it("replays no owner decision into a new run while archived, and does once restored", async () => {
    const { repos, deps, task } = await withTask();
    const card: MarketingBlock = {
      kind: "marketing",
      id: "draft-card",
      version: 1,
      card: {
        type: "drafts",
        objective: "Explain a fictional launch",
        drafts: [
          { id: "sample", channel: "LinkedIn", title: "Launch note", body: "A fictional draft." },
        ],
      },
    };
    await repos.messages.append(task.id, (seq) => ({
      id: "proposal",
      botId: task.id,
      seq,
      role: "bot",
      blocks: [card],
      createdAt: now(),
    }));
    // The owner's decision is stored, but its record and its run never landed.
    vi.spyOn(repos.messages, "update").mockRejectedValueOnce(new Error("temporary failure"));
    await expect(
      sendMessage(deps, {
        userId: "user-1",
        botId: task.id,
        text: "Sample decision",
        clientNonce: "decision",
        marketingAnswer: {
          blockId: card.id,
          version: 1,
          action: "approve",
          selectedIds: ["sample"],
          edits: [{ id: "sample", body: "A fictional edited draft." }],
        },
      }),
    ).rejects.toThrow("temporary failure");
    await repos.bots.archive(task.id, now());

    const shelved = await getChat(deps, { userId: "user-1", botId: task.id });
    expect(shelved.recoveredRunId).toBeUndefined();
    expect(shelved.run).toBeNull();
    expect(await repos.runs.findLatestByBot(task.id)).toBeNull();
    // The decision is not recorded on the card either.
    const [stored] = await repos.messages.listByBot(task.id);
    expect(stored?.blocks[0]).toMatchObject({ kind: "marketing", id: card.id });
    expect(stored?.blocks[0]).not.toHaveProperty("response");

    await repos.bots.restore(task.id);
    const restored = await getChat(deps, { userId: "user-1", botId: task.id });
    expect(restored.run?.status).toBe("queued");
    expect(restored.recoveredRunId).toBe(restored.run?.id);
    expect((await repos.messages.listByBot(task.id))[0]?.blocks[0]).toHaveProperty("response");
  });
});
