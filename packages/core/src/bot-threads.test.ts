import type { MessageBlock } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { AgentRunRequest, AgentRuntime } from "./agent.js";
import { threadContext } from "./bot-threads.js";
import { BotNotFoundError, getChat, sendMessage, wireBot } from "./chat.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import type { Bot } from "./domain.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor } from "./executor.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createBot, createBotSession } from "./services.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-01-02T00:00:00.000Z");

async function setup() {
  const repos = createMemoryRepos();
  const deps = { repos, now, locks: createBotLocks() };
  await seedEntitlement(repos, "owner", { planId: "classified" });
  const parent = await createBot(deps, { userId: "owner", name: "Helper", character: "scout" });
  const append = (
    bot: Bot,
    id: string,
    role: "user" | "bot",
    text: string,
    extra: { runId?: string; blocks?: MessageBlock[] } = {},
  ) =>
    repos.messages.append(bot.id, (seq) => ({
      id,
      botId: bot.id,
      seq,
      role,
      blocks: [{ kind: "text", text }],
      createdAt: now(),
      ...extra,
    }));
  await append(parent, "prompt", "user", "Draft a fictional launch plan.");
  await append(parent, "reply", "bot", "Start with a small preview.");
  const input = { userId: "owner", botId: parent.id, sourceMessageId: "reply" };
  return { deps, repos, parent, append, input };
}

describe("bot reply threads", () => {
  it("names a thread after the visible answer, excluding internal tool narration", async () => {
    const { deps, repos, parent, input } = await setup();
    const source = (await repos.messages.listByBot(parent.id))[1]!;
    await repos.messages.update({
      ...source,
      blocks: [
        { kind: "text", text: "I will inspect some files." },
        { kind: "tool", id: "tool", callId: "test-call", name: "shell", status: "complete" },
        { kind: "text", text: "The launch plan is ready.\n\nStart with a small preview." },
      ],
    });
    const thread = await createBotSession(deps, input);
    expect(thread.name).toBe("The launch plan is ready.");
    const history = (await threadContext(deps, thread)).history;
    expect(history.at(-1)?.text).toContain("The launch plan is ready.");
    expect(history.at(-1)?.text).not.toContain("I will inspect some files.");
    expect(history.at(-1)?.text).toContain('{"name":"shell","status":"complete","count":1}');
  });
  it("opens one durable thread per reply across retries without copying source messages", async () => {
    const { deps, repos, parent, input } = await setup();
    const [first, second] = await Promise.all([
      createBotSession(deps, input),
      createBotSession({ ...deps, locks: createBotLocks() }, input),
    ]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      parentBotId: parent.id,
      threadSourceBotId: parent.id,
      threadSourceMessageId: "reply",
      name: "Start with a small preview.",
      character: "scout",
    });
    expect(first.task).toBeUndefined();
    expect(await repos.messages.listByBot(first.id)).toEqual([]);
    await repos.bots.rename(first.id, "Preview planning");
    expect(await createBotSession(deps, input)).toMatchObject({
      id: first.id,
      name: "Preview planning",
    });
    expect(await repos.bots.listAll()).toHaveLength(2);
    expect(wireBot(first)).not.toHaveProperty("userId");
    expect(wireBot(first)).toHaveProperty("threadSourceMessageId", "reply");
  });

  it("rejects foreign, missing, user, silent and unfinished sources before creating anything", async () => {
    const { deps, repos, parent, append, input } = await setup();
    await repos.runs.create({
      id: "active",
      botId: parent.id,
      status: "running",
      createdAt: now(),
    });
    await append(parent, "streaming", "bot", "Incomplete", { runId: "active" });
    const silent = await append(parent, "silent", "bot", "Not spoken");
    await repos.messages.update({ ...silent, outcome: "nothing_due" });
    for (const invalid of [
      { ...input, userId: "other" },
      { ...input, botId: "missing" },
      { ...input, sourceMessageId: "missing" },
      { ...input, sourceMessageId: "prompt" },
      { ...input, sourceMessageId: "streaming" },
      { ...input, sourceMessageId: "silent" },
    ])
      await expect(createBotSession(deps, invalid)).rejects.toBeInstanceOf(BotNotFoundError);
    expect(await repos.bots.listAll()).toHaveLength(1);
  });

  it("resolves task and thread sources to the same owned root, with bounded ancestry", async () => {
    const { deps, parent, append, input } = await setup();
    const first = await createBotSession(deps, input);
    await append(first, "follow-up", "user", "What should the preview contain?");
    await append(first, "follow-up-reply", "bot", "Three examples.");
    const second = await createBotSession(deps, {
      ...input,
      botId: first.id,
      sourceMessageId: "follow-up-reply",
    });
    expect(second.parentBotId).toBe(parent.id);
    expect((await threadContext(deps, second)).history.map((message) => message.text)).toEqual([
      "Draft a fictional launch plan.",
      "Start with a small preview.",
      "What should the preview contain?",
      "Three examples.",
    ]);
    const task = await createBotSession(deps, { userId: "owner", botId: parent.id, name: "Task" });
    for (let index = 0; index < 24; index += 1)
      await append(task, `large-${index}`, index % 2 === 0 ? "user" : "bot", "x".repeat(2000));
    const bounded = await createBotSession(deps, {
      ...input,
      botId: task.id,
      sourceMessageId: "large-23",
    });
    const context = await threadContext(deps, bounded);
    expect(context.history.length).toBeLessThanOrEqual(20);
    expect(
      context.history.reduce((sum, message) => sum + message.text.length, 0),
    ).toBeLessThanOrEqual(32_000);
  });

  it("rechecks source ownership at execution and never reads foreign history", async () => {
    const { deps, repos, parent, input } = await setup();
    const thread = await createBotSession(deps, input);
    await repos.bots.create({ ...parent, userId: "other" });
    await expect(threadContext(deps, thread)).rejects.toBeInstanceOf(BotNotFoundError);
  });

  it("runs follow-ups with source context only through the selected reply and keeps cards out of chat", async () => {
    const { deps, repos, parent, append, input } = await setup();
    const source = (await repos.messages.listByBot(parent.id))[1]!;
    await repos.messages.update({
      ...source,
      blocks: [
        ...source.blocks,
        {
          kind: "question",
          id: "question",
          question: "Which examples?",
          options: [{ label: "First" }, { label: "Second" }],
        },
      ],
    });
    const thread = await createBotSession(deps, input);
    await append(parent, "later", "user", "Unrelated later conversation.");
    const events = createBotEvents(repos.events);
    const control = createComputerControl({ events });
    const liveRuns = createLiveRuns();
    const requests: AgentRunRequest[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        yield { type: "done", text: "A concise follow-up." };
      },
    };
    const executor = createRunExecutor({
      ...deps,
      events,
      control,
      liveRuns,
      boots: createComputerBoots({ events, control }),
      runtime,
      computers: null,
      localComputers: null,
    });
    for (const [clientNonce, text] of [
      ["first", "Expand on that."],
      ["second", "Make it shorter."],
    ] as const) {
      const sent = await sendMessage(
        { ...deps, events },
        { userId: "owner", botId: thread.id, clientNonce, text },
      );
      executor.start(sent.runId);
      await executor.wait(sent.runId);
    }
    expect(requests).toHaveLength(2);
    expect(requests[0]!.history.map((message) => message.text)).toEqual([
      "Draft a fictional launch plan.",
      expect.stringContaining("Start with a small preview."),
    ]);
    expect(requests[0]!.history[1]!.text).toContain("Which examples?");
    expect(requests[0]!.system).toContain("You are Helper,");
    expect(requests[0]!.system).toContain("Prior conversation is context");
    expect(JSON.stringify(requests.map((request) => request.history))).not.toContain(
      "Unrelated later",
    );
    expect(requests[1]!.history).toHaveLength(4);
    const chat = await getChat(
      { ...deps, events, liveRuns },
      { userId: "owner", botId: thread.id },
    );
    expect(chat.messages).toHaveLength(4);
    expect(
      chat.messages.flatMap((message) => message.blocks).every((block) => block.kind === "text"),
    ).toBe(true);
  });
});
