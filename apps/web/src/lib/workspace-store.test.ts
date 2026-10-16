import type { Bot, BotEvent, LiveEvent, Message, StreamFrame } from "@hush/contracts";
import { createEffect, createRoot } from "solid-js";
import { expect, test } from "vitest";
import { isRunActive } from "./chat-state";
import { createWorkspaceStore } from "./workspace-store";

const event = (botId: string, event: BotEvent): StreamFrame => ({ kind: "event", botId, event });
const live = (botId: string, event: LiveEvent): StreamFrame => ({ kind: "live", botId, event });

const message = (overrides: Partial<Message> = {}): Message => ({
  id: "msg-1",
  seq: 1,
  role: "user",
  blocks: [{ kind: "text", text: "Hi" }],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

/** The reply shell a run claims: the bot's message with no blocks yet. */
const shell = (id: string, seq: number, runId: string): Message =>
  message({ id, seq, role: "bot", blocks: [], runId });

const bot = (id: string, name = id): Bot => ({
  id,
  name,
  description: "",
  character: "hush",
  createdAt: "2026-01-01T00:00:00.000Z",
});

/** A reply under way: its run, its shell, and a text block the bot is still writing. */
const streamedReply = (botId: string, runId: string, messageId: string, seq: number) => [
  event(botId, { type: "run.started", seq, runId }),
  event(botId, {
    type: "message.created",
    seq: seq + 1,
    message: shell(messageId, seq + 1, runId),
  }),
  live(botId, {
    type: "block.updated",
    runId,
    messageId,
    block: { kind: "text", id: "t1", text: "", status: "streaming" },
  }),
];

test("durable events move the cursor and a replay at or below it is dropped", () => {
  const store = createWorkspaceStore();
  store.apply([
    event("bot-a", { type: "run.started", seq: 5, runId: "run-1" }),
    event("bot-a", { type: "message.created", seq: 6, message: message({ id: "u1", seq: 6 }) }),
  ]);
  const chat = store.state.chats["bot-a"];
  expect(chat?.cursor).toBe(6);
  expect(chat?.run?.status).toBe("running");
  expect(chat?.messages.map((entry) => entry.id)).toEqual(["u1"]);

  // Replays of the same events, and anything older, change nothing.
  store.apply([
    event("bot-a", { type: "message.created", seq: 6, message: message({ id: "u1", seq: 6 }) }),
    event("bot-a", { type: "run.failed", seq: 4, runId: "run-1", error: "Old." }),
  ]);
  expect(store.state.chats["bot-a"]?.cursor).toBe(6);
  expect(store.state.chats["bot-a"]?.run?.status).toBe("running");
  expect(store.state.chats["bot-a"]?.messages).toHaveLength(1);
});

test("a reply's open block stays empty until it closes, then settles into the durable message", () => {
  const store = createWorkspaceStore();
  store.apply(streamedReply("bot-a", "run-1", "m1", 1));
  const chat = () => store.state.chats["bot-a"];
  expect(chat()?.live?.runId).toBe("run-1");
  expect(chat()?.live?.message.blocks).toEqual([
    { kind: "text", id: "t1", text: "", status: "streaming" },
  ]);
  // The durable shell stays empty: live frames only ever touch the live copy.
  expect(chat()?.messages[0]?.blocks).toEqual([]);

  store.apply([
    live("bot-a", {
      type: "block.delta",
      runId: "run-1",
      messageId: "m1",
      blockId: "t1",
      delta: "Hel",
    }),
    live("bot-a", {
      type: "block.delta",
      runId: "run-1",
      messageId: "m1",
      blockId: "t1",
      delta: "lo",
    }),
  ]);
  // Text as it was written (an older server's deltas) never shows: the words arrive whole.
  const liveBlocks = chat()?.live?.message.blocks;
  expect(liveBlocks?.[0]).toMatchObject({ text: "", status: "streaming" });

  // Closing the block brings its words; a tool block appends after it.
  store.apply([
    live("bot-a", {
      type: "block.updated",
      runId: "run-1",
      messageId: "m1",
      block: { kind: "text", id: "t1", text: "Hello!", status: "done" },
    }),
    live("bot-a", {
      type: "block.updated",
      runId: "run-1",
      messageId: "m1",
      block: { kind: "tool", id: "k1", name: "shell", callId: "c1", status: "running" },
    }),
  ]);
  expect(chat()?.live?.message.blocks).toEqual([
    { kind: "text", id: "t1", text: "Hello!", status: "done" },
    { kind: "tool", id: "k1", name: "shell", callId: "c1", status: "running" },
  ]);
  // A late delta for a finished block is ignored rather than duplicated.
  store.apply([
    live("bot-a", {
      type: "block.delta",
      runId: "run-1",
      messageId: "m1",
      blockId: "t1",
      delta: "!",
    }),
  ]);
  expect(chat()?.live?.message.blocks[0]).toMatchObject({ text: "Hello!" });

  const settled = message({
    id: "m1",
    seq: 2,
    role: "bot",
    runId: "run-1",
    blocks: [
      { kind: "text", id: "t1", text: "Hello!" },
      { kind: "tool", id: "k1", name: "shell", callId: "c1", status: "complete", durationMs: 4 },
    ],
  });
  store.apply([
    event("bot-a", { type: "message.updated", seq: 3, message: settled }),
    event("bot-a", { type: "run.completed", seq: 4, runId: "run-1" }),
  ]);
  expect(chat()?.live).toBeNull();
  expect(chat()?.retry).toBeNull();
  expect(chat()?.run).toMatchObject({ id: "run-1", status: "done" });
  expect(chat()?.messages).toHaveLength(1);
  expect(chat()?.messages[0]).toEqual(settled);
  expect(chat()?.cursor).toBe(4);
});

test("a terminal event's metering lands on the chat's run", () => {
  const store = createWorkspaceStore();
  store.apply(streamedReply("bot-a", "run-1", "m1", 1));
  store.apply([
    event("bot-a", {
      type: "run.completed",
      seq: 4,
      runId: "run-1",
      steps: 3,
      tokens: 12400,
      outcome: "achieved",
      reason: "reply",
    }),
  ]);
  expect(store.state.chats["bot-a"]?.run).toMatchObject({
    id: "run-1",
    status: "done",
    steps: 3,
    tokens: 12400,
    outcome: "achieved",
    reason: "reply",
  });
});

test("terminal events carry the run's outcome into chat.run and the snapshot keeps it", () => {
  const store = createWorkspaceStore();
  const run = () => store.state.chats["bot-a"]?.run;
  store.apply(streamedReply("bot-a", "run-1", "m1", 1));
  store.apply([
    event("bot-a", {
      type: "run.completed",
      seq: 4,
      runId: "run-1",
      steps: 2,
      outcome: "incomplete",
      reason: "empty_answer",
    }),
  ]);
  expect(run()).toMatchObject({
    id: "run-1",
    status: "done",
    steps: 2,
    outcome: "incomplete",
    reason: "empty_answer",
  });

  store.apply([
    event("bot-a", { type: "run.started", seq: 5, runId: "run-2" }),
    event("bot-a", {
      type: "run.failed",
      seq: 6,
      runId: "run-2",
      error: "Sample",
      outcome: "failed",
      reason: "provider",
    }),
  ]);
  expect(run()).toMatchObject({
    id: "run-2",
    status: "failed",
    outcome: "failed",
    reason: "provider",
  });

  // An older server's terminal event says nothing: the outcome is unknown, never
  // the previous run's.
  store.apply([
    event("bot-a", { type: "run.started", seq: 7, runId: "run-3" }),
    event("bot-a", { type: "run.completed", seq: 8, runId: "run-3" }),
  ]);
  expect(run()).toMatchObject({ id: "run-3", status: "done" });
  expect(run()?.outcome).toBeUndefined();
  expect(run()?.reason).toBeUndefined();
  expect(run()?.steps).toBeUndefined();

  // A snapshot keeps the outcome its run recorded.
  store.loadChat("bot-a", {
    messages: [],
    cursor: 9,
    run: {
      id: "run-4",
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    live: null,
  });
  expect(run()).toMatchObject({
    id: "run-4",
    status: "cancelled",
    outcome: "stopped",
    reason: "owner_stop",
  });
});

test("run.stopping marks the active run and is ignored for a settled or another run", () => {
  const store = createWorkspaceStore();
  const run = () => store.state.chats["bot-a"]?.run;
  store.apply(streamedReply("bot-a", "run-1", "m1", 1));
  expect(run()?.stopRequestedAt).toBeUndefined();

  // Another run's mark never lands on this one.
  store.apply([event("bot-a", { type: "run.stopping", seq: 3, runId: "run-other" })]);
  expect(run()?.stopRequestedAt).toBeUndefined();

  store.apply([event("bot-a", { type: "run.stopping", seq: 4, runId: "run-1" })]);
  expect(run()).toMatchObject({ id: "run-1", status: "running" });
  expect(typeof run()?.stopRequestedAt).toBe("string");
  expect(isRunActive(store.state.chats["bot-a"]!)).toBe(true);

  // The run settles: the mark stays on it, with the outcome beside it.
  store.apply([
    event("bot-a", {
      type: "run.cancelled",
      seq: 5,
      runId: "run-1",
      outcome: "stopped",
      reason: "owner_stop",
    }),
  ]);
  expect(run()).toMatchObject({ id: "run-1", status: "cancelled", outcome: "stopped" });
  expect(typeof run()?.stopRequestedAt).toBe("string");

  // A mark for a run the store knows has settled changes nothing.
  store.apply([
    event("bot-b", { type: "run.started", seq: 1, runId: "run-b" }),
    event("bot-b", { type: "run.completed", seq: 2, runId: "run-b", outcome: "achieved" }),
    event("bot-b", { type: "run.stopping", seq: 3, runId: "run-b" }),
  ]);
  expect(store.state.chats["bot-b"]?.run).toMatchObject({ id: "run-b", status: "done" });
  expect(store.state.chats["bot-b"]?.run?.stopRequestedAt).toBeUndefined();
  // A chat that never heard its run start (under way before this window loaded) takes it as
  // running and marked: the server marks only a running driver.
  store.apply([event("bot-c", { type: "run.stopping", seq: 1, runId: "run-c" })]);
  expect(store.state.chats["bot-c"]?.run).toMatchObject({ id: "run-c", status: "running" });
  expect(typeof store.state.chats["bot-c"]?.run?.stopRequestedAt).toBe("string");
  expect(isRunActive(store.state.chats["bot-c"]!)).toBe(true);

  // A snapshot keeps the mark the server recorded.
  store.loadChat("bot-a", {
    messages: [],
    cursor: 9,
    run: {
      id: "run-2",
      status: "running",
      stopRequestedAt: "2026-01-01T00:00:05.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    live: null,
  });
  expect(run()).toMatchObject({
    id: "run-2",
    status: "running",
    stopRequestedAt: "2026-01-01T00:00:05.000Z",
  });
});

test("deltas for two bots and two messages change nothing, whatever their order", () => {
  const store = createWorkspaceStore();
  store.apply([
    ...streamedReply("bot-a", "run-a", "ma", 1),
    ...streamedReply("bot-b", "run-b", "mb", 1),
  ]);
  store.apply([
    live("bot-a", {
      type: "block.delta",
      runId: "run-a",
      messageId: "ma",
      blockId: "t1",
      delta: "A1",
    }),
    live("bot-b", {
      type: "block.delta",
      runId: "run-b",
      messageId: "mb",
      blockId: "t1",
      delta: "B1",
    }),
    live("bot-a", {
      type: "block.delta",
      runId: "run-a",
      messageId: "ma",
      blockId: "t1",
      delta: "A2",
    }),
    // The same bot, but a message that is not its live one: dropped, never appended.
    live("bot-a", {
      type: "block.delta",
      runId: "run-a",
      messageId: "mb",
      blockId: "t1",
      delta: "X",
    }),
    live("bot-b", {
      type: "block.delta",
      runId: "run-b",
      messageId: "mb",
      blockId: "t1",
      delta: "B2",
    }),
  ]);
  expect(store.state.chats["bot-a"]?.live?.message.blocks[0]).toMatchObject({ text: "" });
  expect(store.state.chats["bot-b"]?.live?.message.blocks[0]).toMatchObject({ text: "" });
});

/** The settled reply the server writes before `run.completed`. */
const settledReply = (messageId: string, seq: number, runId: string): Message =>
  message({
    id: messageId,
    seq,
    role: "bot",
    runId,
    blocks: [{ kind: "text", id: "t1", text: "Hello!" }],
  });

test("a space change only moves the cursor: the chat itself is untouched", () => {
  const store = createWorkspaceStore();
  store.apply([
    ...streamedReply("bot-a", "run-1", "m1", 1),
    live("bot-a", {
      type: "block.updated",
      runId: "run-1",
      messageId: "m1",
      block: { kind: "text", id: "t1", text: "Noting", status: "done" },
    }),
  ]);
  const chat = store.state.chats["bot-a"];
  const before = { live: chat?.live, messages: chat?.messages, run: chat?.run };
  store.apply([event("bot-a", { type: "space.changed", seq: 3, spaceId: "space-1" })]);
  expect(chat?.cursor).toBe(3);
  expect(chat?.live).toBe(before.live);
  expect(chat?.messages).toBe(before.messages);
  expect(chat?.run).toBe(before.run);
  expect(chat?.live?.message.blocks[0]).toMatchObject({ text: "Noting" });

  // A replay at or before the cursor changes nothing.
  store.apply([event("bot-a", { type: "space.changed", seq: 3, spaceId: "space-1" })]);
  expect(chat?.cursor).toBe(3);
  expect(chat?.live).toBe(before.live);
});

test("live frames for a run the store knows has settled are stale and dropped", () => {
  // A client connecting while a run finalizes replays `message.updated` and
  // `run.completed` first, then receives the queued live frames of that run.
  const store = createWorkspaceStore();
  store.apply([
    event("bot-a", { type: "run.started", seq: 1, runId: "run-1" }),
    event("bot-a", { type: "message.created", seq: 2, message: shell("m1", 2, "run-1") }),
    event("bot-a", { type: "message.updated", seq: 3, message: settledReply("m1", 2, "run-1") }),
    event("bot-a", { type: "run.completed", seq: 4, runId: "run-1" }),
  ]);
  const chat = store.state.chats["bot-a"];
  expect(chat?.run?.status).toBe("done");
  store.apply([
    live("bot-a", {
      type: "block.updated",
      runId: "run-1",
      messageId: "m1",
      block: { kind: "text", id: "t1", text: "Hello!", status: "done" },
    }),
    live("bot-a", {
      type: "block.delta",
      runId: "run-1",
      messageId: "m1",
      blockId: "t1",
      delta: "!",
    }),
    live("bot-a", {
      type: "run.retry",
      runId: "run-1",
      attempt: 1,
      nextAt: "2026-01-01T00:00:01.000Z",
    }),
  ]);
  expect(chat?.live).toBeNull();
  expect(chat?.retry).toBeNull();
  expect(chat && isRunActive(chat)).toBe(false);

  // The `run.live` snapshot read before the server forgot the run is stale too.
  store.apply([
    live("bot-a", { type: "run.live", runId: "run-1", message: settledReply("m1", 2, "run-1") }),
  ]);
  expect(chat?.live).toBeNull();
  expect(chat?.messages[0]).toEqual(settledReply("m1", 2, "run-1"));
});

test("live frames for a run older than the latest known one are dropped", () => {
  const store = createWorkspaceStore();
  store.apply([
    ...streamedReply("bot-a", "run-1", "m1", 1),
    event("bot-a", { type: "run.failed", seq: 3, runId: "run-1", error: "Lost." }),
    ...streamedReply("bot-a", "run-2", "m2", 4),
  ]);
  const chat = store.state.chats["bot-a"];
  store.apply([
    live("bot-a", {
      type: "block.updated",
      runId: "run-1",
      messageId: "m1",
      block: { kind: "text", id: "t1", text: "Late", status: "done" },
    }),
    live("bot-a", { type: "run.live", runId: "run-1", message: shell("m1", 2, "run-1") }),
    live("bot-a", {
      type: "run.retry",
      runId: "run-1",
      attempt: 2,
      nextAt: "2026-01-01T00:00:01.000Z",
    }),
  ]);
  expect(chat?.live).toMatchObject({ runId: "run-2" });
  expect(chat?.live?.message.blocks).toEqual([
    { kind: "text", id: "t1", text: "", status: "streaming" },
  ]);
  expect(chat?.retry).toBeNull();
});

test("run.started for a new run clears a live copy and retry left by an older one", () => {
  const store = createWorkspaceStore();
  store.apply([
    live("bot-a", { type: "run.live", runId: "run-1", message: shell("m1", 1, "run-1") }),
    live("bot-a", {
      type: "run.retry",
      runId: "run-1",
      attempt: 1,
      nextAt: "2026-01-01T00:00:01.000Z",
    }),
  ]);
  const chat = store.state.chats["bot-a"];
  expect(chat?.live?.runId).toBe("run-1");
  store.apply([event("bot-a", { type: "run.started", seq: 5, runId: "run-2" })]);
  expect(chat?.live).toBeNull();
  expect(chat?.retry).toBeNull();
  expect(chat?.run).toMatchObject({ id: "run-2", status: "running" });
});

test("a delta without a streaming block, and a block for an unknown message, are orphans", () => {
  const store = createWorkspaceStore();
  store.apply([
    live("bot-a", {
      type: "block.delta",
      runId: "run-1",
      messageId: "m1",
      blockId: "t1",
      delta: "lost",
    }),
  ]);
  // The bot is known from its first frame, but nothing was built from the orphan.
  expect(store.state.chats["bot-a"]?.live).toBeNull();
  store.apply([
    live("bot-a", {
      type: "block.updated",
      runId: "run-1",
      messageId: "m1",
      block: { kind: "text", id: "t1", text: "", status: "streaming" },
    }),
  ]);
  expect(store.state.chats["bot-a"]?.live).toBeNull();
  // A delta for a block the live reply does not have is dropped too.
  store.apply(streamedReply("bot-a", "run-1", "m1", 1));
  store.apply([
    live("bot-a", {
      type: "block.delta",
      runId: "run-1",
      messageId: "m1",
      blockId: "t9",
      delta: "?",
    }),
  ]);
  expect(store.state.chats["bot-a"]?.live?.message.blocks).toEqual([
    { kind: "text", id: "t1", text: "", status: "streaming" },
  ]);
});

test("run.live replaces the live reply even when its message is unknown", () => {
  const store = createWorkspaceStore();
  const snapshot = message({
    id: "m7",
    seq: 7,
    role: "bot",
    runId: "run-7",
    blocks: [{ kind: "text", id: "t1", text: "So far", status: "streaming" }],
  });
  store.apply([live("bot-a", { type: "run.live", runId: "run-7", message: snapshot })]);
  const chat = store.state.chats["bot-a"];
  expect(chat?.messages).toEqual([]);
  expect(chat?.live?.message.id).toBe("m7");
  // Blocks continue from the snapshot; a later snapshot for a newer run replaces it whole.
  store.apply([
    live("bot-a", {
      type: "block.updated",
      runId: "run-7",
      messageId: "m7",
      block: { kind: "text", id: "t1", text: "So far.", status: "done" },
    }),
  ]);
  expect(chat?.live?.message.blocks[0]).toMatchObject({ text: "So far." });
  store.apply([
    live("bot-a", {
      type: "run.live",
      runId: "run-8",
      message: message({ id: "m8", seq: 8, role: "bot", runId: "run-8", blocks: [] }),
    }),
  ]);
  expect(chat?.live).toEqual({
    runId: "run-8",
    message: message({ id: "m8", seq: 8, role: "bot", runId: "run-8", blocks: [] }),
  });
});

test("messages upsert by id in seq order and untouched entries keep their identity", () => {
  const store = createWorkspaceStore();
  store.apply([
    event("bot-a", { type: "message.created", seq: 1, message: message({ id: "u1", seq: 1 }) }),
    event("bot-a", { type: "message.created", seq: 2, message: shell("b1", 2, "run-1") }),
  ]);
  const chat = store.state.chats["bot-a"];
  const first = chat?.messages[0];
  const reply = chat?.messages[1];
  expect(first?.id).toBe("u1");

  // The settled reply reconciles in place: same object, new blocks.
  store.apply([
    event("bot-a", {
      type: "message.updated",
      seq: 3,
      message: { ...shell("b1", 2, "run-1"), blocks: [{ kind: "text", id: "t1", text: "Done." }] },
    }),
  ]);
  expect(chat?.messages[0]).toBe(first);
  expect(chat?.messages[1]).toBe(reply);
  expect(chat?.messages[1]?.blocks).toEqual([{ kind: "text", id: "t1", text: "Done." }]);

  // A lower seq arriving late (a replayed older message) sorts into place.
  store.apply([
    event("bot-a", { type: "message.created", seq: 4, message: message({ id: "u0", seq: 0 }) }),
  ]);
  expect(chat?.messages.map((entry) => entry.id)).toEqual(["u0", "u1", "b1"]);
  expect(chat?.messages[1]).toBe(first);
  expect(chat?.messages[2]).toBe(reply);
});

test("a stored legacy reply with id-less blocks reconciles without complaint", () => {
  const store = createWorkspaceStore();
  const legacy = message({
    id: "old",
    seq: 1,
    role: "bot",
    blocks: [
      { kind: "steps", steps: [{ label: "Shell", count: 2 }] },
      { kind: "text", text: "Done." },
    ],
  });
  store.apply([event("bot-a", { type: "message.created", seq: 1, message: legacy })]);
  store.apply([
    event("bot-a", {
      type: "message.updated",
      seq: 2,
      message: { ...legacy, blocks: [{ kind: "text", text: "Done, twice." }] },
    }),
  ]);
  expect(store.state.chats["bot-a"]?.messages[0]?.blocks).toEqual([
    { kind: "text", text: "Done, twice." },
  ]);
});

test("a failed run keeps its error, drops the live copy, the retry and the pointer", () => {
  const store = createWorkspaceStore();
  store.apply([
    ...streamedReply("bot-a", "run-1", "m1", 1),
    live("bot-a", {
      type: "run.retry",
      runId: "run-1",
      attempt: 1,
      nextAt: "2026-01-01T00:00:01.000Z",
    }),
    event("bot-a", {
      type: "computer.action",
      seq: 3,
      surface: "own",
      runId: "run-1",
      kind: "click",
      x: 1,
      y: 2,
    }),
  ]);
  const chat = store.state.chats["bot-a"];
  expect(chat?.retry).toEqual({ attempt: 1, nextAt: "2026-01-01T00:00:01.000Z" });
  expect(chat?.pointer).toEqual({ x: 1, y: 2, kind: "click", seq: 3 });
  store.apply([
    event("bot-a", { type: "run.failed", seq: 4, runId: "run-1", error: "Model unavailable." }),
  ]);
  expect(chat?.run).toMatchObject({ id: "run-1", status: "failed", error: "Model unavailable." });
  expect(chat?.live).toBeNull();
  expect(chat?.retry).toBeNull();
  expect(chat?.pointer).toBeNull();
  // The next run clears the error from the same record.
  store.apply([event("bot-a", { type: "run.started", seq: 5, runId: "run-1" })]);
  expect(chat?.run?.error).toBeUndefined();
  expect(chat?.run?.status).toBe("running");
});

test("computer events and status answers write only the fields they change", () => {
  const store = createWorkspaceStore();
  const seen: string[] = [];
  createRoot(() => {
    createEffect(() => {
      seen.push(`computer:${store.state.chats["bot-a"]?.computer}`);
    });
    createEffect(() => {
      seen.push(`holder:${store.state.chats["bot-a"]?.control.holder}`);
    });
  });
  store.apply([
    event("bot-a", {
      type: "computer.status",
      seq: 1,
      surface: "own",
      status: { state: "starting" },
    }),
  ]);
  store.applyComputerStatus("bot-a", { state: "starting" });
  store.applyComputerStatus("bot-a", { state: "running" }, { holder: "owner", request: null });
  store.applyLocalComputer("bot-a", {
    status: { state: "running" },
    grant: { connected: true, since: null },
  });
  const chat = store.state.chats["bot-a"];
  expect(chat?.computer).toBe("running");
  expect(chat?.control.holder).toBe("owner");
  expect(chat?.local).toEqual({
    computer: "running",
    control: { holder: "owner", request: null },
    pointer: null,
    grant: { connected: true, since: null },
  });
  expect(seen).toEqual([
    "computer:undefined",
    "holder:undefined",
    "computer:starting",
    "holder:bot",
    "computer:running",
    "holder:owner",
  ]);
});

test("routing through the owner's Mac is written once per change and kept by other writes", () => {
  const store = createWorkspaceStore();
  const seen: string[] = [];
  createRoot(() => {
    createEffect(() => {
      const egress = store.state.chats["bot-a"]?.egress;
      seen.push(`egress:${egress === undefined ? "none" : egress === null ? "null" : egress.on}`);
    });
  });
  const since = "2026-10-09T00:00:00.000Z";
  store.applyEgress("bot-a", { on: true, since });
  const written = store.state.chats["bot-a"]?.egress;
  expect(written).toEqual({ on: true, since });
  // The same state as a fresh object writes nothing.
  store.applyEgress("bot-a", { on: true, since });
  expect(store.state.chats["bot-a"]?.egress).toBe(written);
  // Other computer writes carry the field through untouched.
  store.applyComputerStatus("bot-a", { state: "running" }, { holder: "owner", request: null });
  store.applyLocalComputer("bot-a", { grant: { connected: true, since: null } });
  store.apply([
    event("bot-a", { type: "computer.status", seq: 1, surface: "own", status: { state: "off" } }),
  ]);
  expect(store.state.chats["bot-a"]?.egress).toBe(written);
  store.apply([
    event("bot-a", { type: "computer.egress", seq: 2, egress: { on: false, since: null } }),
    // A replay at or below the cursor is dropped.
    event("bot-a", { type: "computer.egress", seq: 2, egress: { on: true, since } }),
  ]);
  expect(store.state.chats["bot-a"]?.egress).toEqual({ on: false, since: null });
  expect(seen).toEqual(["egress:none", "egress:null", "egress:true", "egress:false"]);
});

test("loadChat keeps what the stream added past the snapshot and the longer live text", () => {
  const store = createWorkspaceStore();
  // The stream ran ahead of the fetch: a newer user message and a longer live reply.
  store.apply([
    ...streamedReply("bot-a", "run-2", "b2", 11),
    live("bot-a", {
      type: "block.updated",
      runId: "run-2",
      messageId: "b2",
      block: { kind: "text", id: "t1", text: "Longer", status: "done" },
    }),
  ]);
  const chat = store.state.chats["bot-a"];
  const streamedReplyShell = chat?.messages[0];
  store.loadChat("bot-a", {
    messages: [
      message({ id: "u1", seq: 9 }),
      message({ id: "b1", seq: 10, role: "bot", runId: "run-1" }),
    ],
    cursor: 10,
    run: { id: "run-1", status: "done", createdAt: "2026-01-01T00:00:00.000Z" },
    live: {
      runId: "run-2",
      message: {
        ...shell("b2", 12, "run-2"),
        blocks: [{ kind: "text", id: "t1", text: "Lon", status: "streaming" }],
      },
    },
  });
  expect(chat?.loaded).toBe(true);
  expect(chat?.cursor).toBe(12);
  expect(chat?.messages.map((entry) => entry.id)).toEqual(["u1", "b1", "b2"]);
  expect(chat?.messages[2]).toBe(streamedReplyShell);
  // The stream's run is newer than the fetched one.
  expect(chat?.run).toMatchObject({ id: "run-2", status: "running" });
  expect(chat?.live?.message.blocks[0]).toMatchObject({ text: "Longer" });
});

test("loadChat takes a newer snapshot over stale stream state and clears a settled live", () => {
  const store = createWorkspaceStore();
  store.apply([
    ...streamedReply("bot-a", "run-1", "b1", 1),
    live("bot-a", {
      type: "block.delta",
      runId: "run-1",
      messageId: "b1",
      blockId: "t1",
      delta: "Hi",
    }),
    // An older message the snapshot does not return (seq below its last) is gone.
    event("bot-a", { type: "message.created", seq: 3, message: message({ id: "gone", seq: 1 }) }),
  ]);
  const chat = store.state.chats["bot-a"];
  const settled = message({
    id: "b1",
    seq: 2,
    role: "bot",
    runId: "run-1",
    blocks: [{ kind: "text", id: "t1", text: "Hi there." }],
  });
  // The snapshot was taken after the run finished: the stream's live copy is history.
  store.loadChat("bot-a", {
    messages: [settled],
    cursor: 5,
    run: { id: "run-1", status: "done", createdAt: "2026-01-01T00:00:00.000Z" },
    live: null,
  });
  expect(chat?.cursor).toBe(5);
  expect(chat?.live).toBeNull();
  expect(chat?.run?.status).toBe("done");
  expect(chat?.messages).toEqual([settled]);

  // A fetched live for a run the stream already settled is stale too.
  store.loadChat("bot-a", {
    messages: [settled],
    cursor: 4,
    run: { id: "run-1", status: "running", createdAt: "2026-01-01T00:00:00.000Z" },
    live: { runId: "run-1", message: settled },
  });
  expect(chat?.live).toBeNull();
  expect(chat?.run?.status).toBe("done");
  expect(chat?.cursor).toBe(5);
});

test("loadChat never undoes an answer the stream recorded after the snapshot was taken", () => {
  const store = createWorkspaceStore();
  const question = (answer?: { selected: number[] }) => ({
    kind: "question" as const,
    id: "q1",
    question: "Where should we start?",
    options: [{ label: "Quick summary" }, { label: "Deep dive" }],
    ...(answer ? { answer } : {}),
  });
  // Fresh copies each time: the store owns what it is given.
  const asking = (answer?: { selected: number[] }) =>
    message({ id: "b1", seq: 2, role: "bot", runId: "run-1", blocks: [question(answer)] });
  const reply = () => message({ id: "u2", seq: 3, runId: "run-2" });
  const settled = { run: { id: "run-1", status: "done" as const, createdAt: "2026-01-01" } };
  store.loadChat("bot-a", { messages: [message(), asking()], cursor: 4, ...settled, live: null });
  // The owner answers: the question is marked, then their message arrives.
  store.apply([
    event("bot-a", { type: "message.updated", seq: 5, message: asking({ selected: [1] }) }),
    event("bot-a", { type: "message.created", seq: 6, message: reply() }),
  ]);
  // A fetch begun before the answer lands only now, still holding the open question.
  store.loadChat("bot-a", { messages: [message(), asking()], cursor: 4, ...settled, live: null });
  const chat = store.state.chats["bot-a"];
  expect(chat?.messages.map((entry) => entry.id)).toEqual(["msg-1", "b1", "u2"]);
  expect(chat?.messages[1]?.blocks[0]).toMatchObject({ answer: { selected: [1] } });

  // A snapshot taken after the answer is as new as the stream: it applies.
  store.loadChat("bot-a", {
    messages: [message(), asking({ selected: [0] }), reply()],
    cursor: 6,
    ...settled,
    live: null,
  });
  expect(chat?.messages[1]?.blocks[0]).toMatchObject({ answer: { selected: [0] } });
});

test("loadChat drops a fetched live for a run the snapshot itself settled", () => {
  // `chat.get` read the cursor after `run.completed` but the live reply before
  // the executor forgot it: the snapshot says done and still carries `live`.
  const store = createWorkspaceStore();
  store.apply([
    ...streamedReply("bot-a", "run-1", "m1", 1),
    live("bot-a", {
      type: "block.delta",
      runId: "run-1",
      messageId: "m1",
      blockId: "t1",
      delta: "Hello, world",
    }),
  ]);
  const chat = store.state.chats["bot-a"];
  const settled = settledReply("m1", 2, "run-1");
  store.loadChat("bot-a", {
    messages: [settled],
    cursor: 4,
    run: { id: "run-1", status: "done", createdAt: "2026-01-01T00:00:00.000Z" },
    live: {
      runId: "run-1",
      message: {
        ...shell("m1", 2, "run-1"),
        blocks: [{ kind: "text", id: "t1", text: "Hello", status: "streaming" }],
      },
    },
  });
  expect(chat?.live).toBeNull();
  expect(chat?.run?.status).toBe("done");
  expect(chat?.cursor).toBe(4);
  expect(chat && isRunActive(chat)).toBe(false);

  // The stream's own terminal event is now a replay and changes nothing.
  store.apply([
    event("bot-a", { type: "message.updated", seq: 3, message: settled }),
    event("bot-a", { type: "run.completed", seq: 4, runId: "run-1" }),
  ]);
  expect(chat?.live).toBeNull();
  expect(chat?.messages).toEqual([settled]);
});

test("loadChat keeps the streamed live when the fetched one belongs to an older run", () => {
  const store = createWorkspaceStore();
  store.apply([
    event("bot-a", { type: "run.started", seq: 1, runId: "run-1" }),
    event("bot-a", { type: "message.created", seq: 2, message: shell("m1", 2, "run-1") }),
    event("bot-a", { type: "message.updated", seq: 3, message: settledReply("m1", 2, "run-1") }),
    event("bot-a", { type: "run.completed", seq: 4, runId: "run-1" }),
    ...streamedReply("bot-a", "run-2", "m2", 5),
  ]);
  const chat = store.state.chats["bot-a"];
  const streamed = chat?.live;
  store.loadChat("bot-a", {
    messages: [settledReply("m1", 2, "run-1")],
    cursor: 2,
    run: { id: "run-1", status: "running", createdAt: "2026-01-01T00:00:00.000Z" },
    live: { runId: "run-1", message: shell("m1", 2, "run-1") },
  });
  expect(chat?.live).toBe(streamed);
  expect(chat?.run).toMatchObject({ id: "run-2", status: "running" });
  expect(chat?.cursor).toBe(6);
});

test("loadChat with a fetched live for the same run keeps the longer copy", () => {
  const store = createWorkspaceStore();
  store.apply([
    ...streamedReply("bot-a", "run-1", "b1", 1),
    live("bot-a", {
      type: "block.updated",
      runId: "run-1",
      messageId: "b1",
      block: { kind: "text", id: "t1", text: "Hi", status: "done" },
    }),
  ]);
  const chat = store.state.chats["bot-a"];
  const fetched = {
    runId: "run-1",
    message: {
      ...shell("b1", 2, "run-1"),
      blocks: [{ kind: "text" as const, id: "t1", text: "Hi there", status: "done" as const }],
    },
  };
  store.loadChat("bot-a", {
    messages: [shell("b1", 2, "run-1")],
    cursor: 2,
    run: null,
    live: fetched,
  });
  expect(chat?.live?.message.blocks[0]).toMatchObject({ text: "Hi there" });
  // Later blocks keep landing on the fetched copy.
  store.apply([
    live("bot-a", {
      type: "block.updated",
      runId: "run-1",
      messageId: "b1",
      block: { kind: "tool", id: "k1", name: "shell", callId: "c1", status: "running" },
    }),
  ]);
  expect(chat?.live?.message.blocks[1]).toMatchObject({ kind: "tool", id: "k1" });
});

test("evict forgets the chat and the next event starts it afresh", () => {
  const store = createWorkspaceStore();
  store.apply([event("bot-a", { type: "run.started", seq: 9, runId: "run-1" })]);
  store.evict("bot-a");
  expect(store.state.chats["bot-a"]).toBeUndefined();
  store.apply([event("bot-a", { type: "run.started", seq: 1, runId: "run-2" })]);
  expect(store.state.chats["bot-a"]).toMatchObject({ cursor: 1, loaded: false });
  expect(store.state.chats["bot-a"]?.run?.id).toBe("run-2");
});

test("bots reconcile by id from setBots and upsert from bot frames", () => {
  const store = createWorkspaceStore();
  store.setBots([bot("bot-a", "Ada"), bot("bot-b", "Bo")]);
  const ada = store.state.bots["bot-a"];
  store.setBots([bot("bot-a", "Ada"), bot("bot-c", "Cy")]);
  expect(store.state.bots["bot-a"]).toBe(ada);
  expect(Object.keys(store.state.bots)).toEqual(["bot-a", "bot-c"]);
  store.apply([
    { kind: "bot", bot: bot("bot-a", "Ada Lovelace") },
    { kind: "bot", bot: bot("bot-d") },
  ]);
  expect(store.state.bots["bot-a"]).toBe(ada);
  expect(store.state.bots["bot-a"]?.name).toBe("Ada Lovelace");
  expect(store.state.bots["bot-d"]?.id).toBe("bot-d");
  // Bot frames never open a chat; heartbeats carry nothing.
  store.apply([{ kind: "heartbeat" }]);
  expect(Object.keys(store.state.chats)).toEqual([]);
});

test("a bot frame without archivedAt clears a stored one", () => {
  const store = createWorkspaceStore();
  const task: Bot = { ...bot("task-a", "Ada"), parentBotId: "bot-a" };
  store.setBots([{ ...task, archivedAt: "2026-01-02T00:00:00.000Z" }]);
  const stored = store.state.bots["task-a"];
  expect(stored?.archivedAt).toBe("2026-01-02T00:00:00.000Z");
  // Restored elsewhere: the frame simply has no archivedAt, and the record follows it.
  store.apply([{ kind: "bot", bot: { ...task } }]);
  expect(store.state.bots["task-a"]).toBe(stored);
  expect(store.state.bots["task-a"]?.archivedAt).toBeUndefined();
  expect("archivedAt" in (store.state.bots["task-a"] ?? {})).toBe(false);
  expect(store.state.bots["task-a"]?.parentBotId).toBe("bot-a");
});

test("connected follows the stream", () => {
  const store = createWorkspaceStore();
  expect(store.state.connected).toBe(false);
  store.apply([{ kind: "connected" }]);
  expect(store.state.connected).toBe(true);
  store.setConnected(false);
  expect(store.state.connected).toBe(false);
});
