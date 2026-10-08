import type { BootProgress, BotEvent, Message } from "@hush/contracts";
import { expect, test } from "vitest";
import type { ChatState } from "./chat-store";
import {
  applyComputerStatus,
  hasConversation,
  initialChatState,
  isRunActive,
  reduceChatEvent,
} from "./chat-store";

const empty = (): ChatState => initialChatState({ messages: [], cursor: 0, run: null });

const reduceAll = (state: ChatState, events: readonly BotEvent[]): ChatState =>
  events.reduce(reduceChatEvent, state);

const botMessage = (overrides: Partial<Message> = {}): Message => ({
  id: "msg-1",
  seq: 9,
  role: "bot",
  blocks: [{ kind: "text", text: "Done." }],
  runId: "run-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

test("progress deltas accumulate for the live run only", () => {
  const state = reduceAll(empty(), [
    { type: "run.started", seq: 1, runId: "run-1" },
    { type: "progress", seq: 2, runId: "run-1", delta: "Hel" },
    { type: "progress", seq: 3, runId: "run-1", delta: "lo" },
  ]);
  expect(state.liveRunId).toBe("run-1");
  expect(state.liveText).toBe("Hello");
  expect(state.run?.status).toBe("running");
  expect(state.cursor).toBe(3);
  expect(isRunActive(state)).toBe(true);
  expect(hasConversation(state)).toBe(true);

  const next = reduceChatEvent(state, {
    type: "progress",
    seq: 4,
    runId: "run-2",
    delta: "New",
  });
  expect(next.liveRunId).toBe("run-2");
  expect(next.liveText).toBe("New");
});

test("the final bot message dedupes by id and clears the live state", () => {
  const streaming = reduceAll(empty(), [
    { type: "run.started", seq: 1, runId: "run-1" },
    { type: "progress", seq: 2, runId: "run-1", delta: "Working" },
  ]);
  const message = botMessage({ seq: 3 });
  const settled = reduceChatEvent(streaming, { type: "message.created", seq: 3, message });
  expect(settled.messages).toEqual([message]);
  expect(settled.liveText).toBe("");
  expect(settled.liveRunId).toBeNull();
  expect(settled.liveSteps).toEqual([]);

  const replayed = reduceChatEvent(
    { ...settled, cursor: 2 },
    { type: "message.created", seq: 3, message },
  );
  expect(replayed.messages).toEqual([message]);
});

test("stale events are ignored and heartbeats never move the cursor", () => {
  const state = reduceAll(empty(), [{ type: "run.started", seq: 5, runId: "run-1" }]);
  expect(state.cursor).toBe(5);

  const stale = reduceChatEvent(state, {
    type: "progress",
    seq: 5,
    runId: "run-1",
    delta: "old",
  });
  expect(stale).toBe(state);

  const beaten = reduceChatEvent(state, { type: "heartbeat", seq: 0 });
  expect(beaten).toBe(state);
  expect(beaten.cursor).toBe(5);
});

test("legacy tool events retain separate calls and match the first running name", () => {
  const state = reduceAll(empty(), [
    { type: "run.started", seq: 1, runId: "run-1" },
    { type: "tool.called", seq: 2, runId: "run-1", name: "shell" },
    { type: "tool.called", seq: 3, runId: "run-1", name: "shell" },
    { type: "tool.called", seq: 4, runId: "run-1", name: "read_file" },
    {
      type: "tool.completed",
      seq: 5,
      runId: "run-1",
      name: "read_file",
      outcome: "ok",
      durationMs: 10,
    },
    { type: "tool.called", seq: 6, runId: "run-1", name: "shell" },
  ]);
  expect(state.liveSteps).toEqual([
    { callId: "run-1:2", name: "shell", label: "Shell", count: 1, status: "running" },
    { callId: "run-1:3", name: "shell", label: "Shell", count: 1, status: "running" },
    {
      callId: "run-1:4",
      name: "read_file",
      label: "Read file",
      count: 1,
      status: "complete",
      durationMs: 10,
    },
    { callId: "run-1:6", name: "shell", label: "Shell", count: 1, status: "running" },
  ]);
  expect(state.cursor).toBe(6);
});

test("terminal run events keep the run record and clear the live stream", () => {
  const streaming = reduceAll(empty(), [
    { type: "run.started", seq: 1, runId: "run-1" },
    { type: "progress", seq: 2, runId: "run-1", delta: "Half" },
  ]);
  const failed = reduceChatEvent(streaming, {
    type: "run.failed",
    seq: 3,
    runId: "run-1",
    error: "Model unavailable.",
  });
  expect(failed.run?.status).toBe("failed");
  expect(failed.run?.error).toBe("Model unavailable.");
  expect(failed.liveText).toBe("");
  expect(failed.liveRunId).toBeNull();
  expect(isRunActive(failed)).toBe(false);
});

test("the computer stays unknown until an answer or an event reports it", () => {
  const state = empty();
  expect(state.computer).toBeNull();
  // An answer that carries only control keeps the computer unknown.
  const controlled = applyComputerStatus(state, undefined, { holder: "owner", request: null });
  expect(controlled.computer).toBeNull();
  expect(controlled.control.holder).toBe("owner");
  expect(applyComputerStatus(state, undefined)).toBe(state);
  expect(applyComputerStatus(state, { state: "unavailable" }).computer).toBe("unavailable");
  expect(
    reduceChatEvent(state, {
      type: "computer.status",
      surface: "own",
      seq: 1,
      status: { state: "off" },
    }).computer,
  ).toBe("off");
});

test("computer status flows from events and from the status call", () => {
  const state = reduceChatEvent(empty(), {
    type: "computer.status",
    seq: 1,
    surface: "own",
    status: { state: "starting" },
  });
  expect(state.computer).toBe("starting");
  expect(state.progress).toBeNull();
  expect(applyComputerStatus(state, { state: "running" }).computer).toBe("running");
  expect(applyComputerStatus(state, { state: "starting" })).toBe(state);
  expect(applyComputerStatus(state, undefined)).toBe(state);
});

test("the status call merges control only when it carries one", () => {
  const state = empty();
  expect(state.control).toEqual({ holder: "bot", request: null });
  const owned = applyComputerStatus(
    state,
    { state: "running" },
    { holder: "owner", request: null },
  );
  expect(owned.computer).toBe("running");
  expect(owned.control.holder).toBe("owner");
  expect(applyComputerStatus(owned, { state: "running" })).toBe(owned);
  expect(applyComputerStatus(owned, { state: "running" }, { holder: "owner", request: null })).toBe(
    owned,
  );
  const asked = applyComputerStatus(owned, undefined, {
    holder: "bot",
    request: { reason: "Sign in." },
  });
  expect(asked.computer).toBe("running");
  expect(asked.control).toEqual({ holder: "bot", request: { reason: "Sign in." } });
  expect(
    applyComputerStatus(asked, { state: "running" }, { holder: "bot", request: null }).control,
  ).toEqual({ holder: "bot", request: null });
});

const STEPS: BootProgress["steps"] = [
  { id: "reserve", weight: 2, expectedMs: 1_000 },
  { id: "boot", weight: 24, expectedMs: 18_000 },
  { id: "verify", weight: 4, expectedMs: 3_000 },
];

const progressAt = (active: number, stepStartedAt = "2026-01-01T00:00:05.000Z"): BootProgress => ({
  steps: STEPS,
  active,
  stepStartedAt,
  startedAt: "2026-01-01T00:00:00.000Z",
});

test("boot progress follows the starting computer and clears once it settles", () => {
  const announced = reduceChatEvent(empty(), {
    type: "computer.status",
    seq: 1,
    surface: "own",
    status: { state: "starting" },
  });
  const booting = reduceChatEvent(announced, {
    type: "computer.status",
    seq: 2,
    surface: "own",
    status: { state: "starting", progress: progressAt(1) },
  });
  expect(booting.progress).toEqual(progressAt(1));
  const verifying = reduceChatEvent(booting, {
    type: "computer.status",
    seq: 3,
    surface: "own",
    status: { state: "starting", progress: progressAt(2) },
  });
  expect(verifying.progress?.active).toBe(2);
  const running = reduceChatEvent(verifying, {
    type: "computer.status",
    seq: 4,
    surface: "own",
    status: { state: "running" },
  });
  expect(running.progress).toBeNull();
  // A failed boot keeps no steps either: the panel shows the failure line.
  expect(
    reduceChatEvent(verifying, {
      type: "computer.status",
      seq: 4,
      surface: "own",
      status: { state: "error", progress: progressAt(2) },
    }).progress,
  ).toBeNull();
  // A new boot's announcement starts without steps until the provider reports one.
  expect(
    reduceChatEvent(running, {
      type: "computer.status",
      surface: "own",
      seq: 5,
      status: { state: "starting" },
    }).progress,
  ).toBeNull();
  // A boot rejoined after a server restart announces "starting" again: the known steps stay.
  expect(
    reduceChatEvent(verifying, {
      type: "computer.status",
      surface: "own",
      seq: 4,
      status: { state: "starting" },
    }).progress,
  ).toEqual(progressAt(2));
});

test("the status call keeps known boot steps and skips answers that change nothing", () => {
  const booting = applyComputerStatus(empty(), { state: "starting", progress: progressAt(1) });
  expect(booting.computer).toBe("starting");
  expect(booting.progress).toEqual(progressAt(1));
  // An equal answer, even a fresh object, leaves the state untouched.
  expect(applyComputerStatus(booting, { state: "starting", progress: progressAt(1) })).toBe(
    booting,
  );
  // An answer without steps does not wipe the steps the stream already gave.
  expect(applyComputerStatus(booting, { state: "starting" })).toBe(booting);
  const next = applyComputerStatus(booting, { state: "starting", progress: progressAt(2) });
  expect(next.progress?.active).toBe(2);
  const later = applyComputerStatus(next, {
    state: "starting",
    progress: progressAt(2, "2026-01-01T00:00:20.000Z"),
  });
  expect(later.progress?.stepStartedAt).toBe("2026-01-01T00:00:20.000Z");
  expect(applyComputerStatus(later, { state: "running" }).progress).toBeNull();
  // Steps only describe a computer that is starting.
  expect(applyComputerStatus(empty(), { state: "off", progress: progressAt(1) }).progress).toBe(
    null,
  );
});

test("a starting answer at an earlier step than an event already gave is dropped", () => {
  // The poll left at step 1; an event moved the boot on to step 2 before it answered.
  const moved = reduceChatEvent(applyComputerStatus(empty(), { state: "starting" }), {
    type: "computer.status",
    seq: 1,
    surface: "own",
    status: { state: "starting", progress: progressAt(2, "2026-01-01T00:00:20.000Z") },
  });
  expect(applyComputerStatus(moved, { state: "starting", progress: progressAt(1) })).toBe(moved);
  // A different boot's answer (its own start time) is taken as it is.
  const other = { ...progressAt(1), startedAt: "2026-01-01T00:10:00.000Z" };
  expect(applyComputerStatus(moved, { state: "starting", progress: other }).progress).toEqual(
    other,
  );
});

test("control events replace the holder and the bot's actions move its cursor", () => {
  const asked = reduceChatEvent(empty(), {
    type: "computer.control",
    seq: 1,
    surface: "own",
    control: { holder: "bot", request: { reason: "Enter the code." } },
  });
  expect(asked.control.request?.reason).toBe("Enter the code.");
  const owned = reduceChatEvent(asked, {
    type: "computer.control",
    seq: 2,
    surface: "own",
    control: { holder: "owner", request: null },
  });
  expect(owned.control).toEqual({ holder: "owner", request: null });
  expect(owned.cursor).toBe(2);

  // Typing before any pointed action has nowhere to show.
  const blind = reduceChatEvent(owned, {
    type: "computer.action",
    seq: 3,
    surface: "own",
    runId: "run-1",
    kind: "type",
  });
  expect(blind.pointer).toBeNull();
  expect(blind.cursor).toBe(3);

  const moved = reduceChatEvent(blind, {
    type: "computer.action",
    seq: 4,
    surface: "own",
    runId: "run-1",
    kind: "move",
    x: 120,
    y: 80,
  });
  expect(moved.pointer).toEqual({ x: 120, y: 80, kind: "move", seq: 4 });
  const clicked = reduceChatEvent(moved, {
    type: "computer.action",
    seq: 5,
    surface: "own",
    runId: "run-1",
    kind: "click",
    x: 130,
    y: 90,
  });
  expect(clicked.pointer).toEqual({ x: 130, y: 90, kind: "click", seq: 5 });
  // Keys and typing stay where the cursor is; the new seq still marks the action.
  const typed = reduceChatEvent(clicked, {
    type: "computer.action",
    seq: 6,
    surface: "own",
    runId: "run-1",
    kind: "key",
  });
  expect(typed.pointer).toEqual({ x: 130, y: 90, kind: "key", seq: 6 });
  expect(
    reduceChatEvent(typed, { type: "run.completed", seq: 7, runId: "run-1" }).pointer,
  ).toBeNull();
  expect(
    reduceChatEvent(typed, { type: "run.failed", seq: 7, runId: "run-1", error: "Stopped." })
      .pointer,
  ).toBeNull();
  expect(
    reduceChatEvent(typed, { type: "run.cancelled", seq: 7, runId: "run-1" }).pointer,
  ).toBeNull();
});

test("a space change only moves the cursor: the chat itself is untouched", () => {
  const live = reduceAll(empty(), [
    { type: "run.started", seq: 1, runId: "run-1" },
    { type: "progress", seq: 2, runId: "run-1", delta: "Noting" },
  ]);
  const changed = reduceChatEvent(live, { type: "space.changed", seq: 3, spaceId: "space-1" });
  expect(changed).toEqual({ ...live, cursor: 3 });
  expect(changed.liveText).toBe("Noting");

  // A replay at or before the cursor changes nothing.
  expect(reduceChatEvent(changed, { type: "space.changed", seq: 3, spaceId: "space-1" })).toBe(
    changed,
  );
});

test("parallel tools with the same name finish against their own call IDs in recorded order", () => {
  const state = reduceAll(empty(), [
    { type: "tool.called", seq: 1, runId: "run-1", name: "shell", callId: "slow" },
    { type: "tool.called", seq: 2, runId: "run-1", name: "shell", callId: "fast" },
    {
      type: "tool.completed",
      seq: 3,
      runId: "run-1",
      name: "shell",
      callId: "fast",
      outcome: "error",
      durationMs: 5,
    },
  ]);
  expect(state.liveSteps.map((step) => [step.callId, step.status, step.durationMs])).toEqual([
    ["slow", "running", undefined],
    ["fast", "error", 5],
  ]);
  const done = reduceChatEvent(state, {
    type: "tool.completed",
    seq: 4,
    runId: "run-1",
    name: "shell",
    callId: "slow",
    outcome: "ok",
    durationMs: 40,
  });
  expect(done.liveSteps.map((step) => [step.callId, step.status])).toEqual([
    ["slow", "complete"],
    ["fast", "error"],
  ]);
});

test("an interrupted run stops pending tools without changing completed or failed activity", () => {
  const state = reduceAll(empty(), [
    { type: "tool.called", seq: 1, runId: "run-1", name: "shell", callId: "done" },
    {
      type: "tool.completed",
      seq: 2,
      runId: "run-1",
      name: "shell",
      callId: "done",
      outcome: "ok",
      durationMs: 20,
    },
    { type: "tool.called", seq: 3, runId: "run-1", name: "read_file", callId: "pending" },
    { type: "run.cancelled", seq: 4, runId: "run-1" },
  ]);
  expect(state.liveSteps.map((step) => step.status)).toEqual(["complete", "stopped"]);
  expect(isRunActive(state)).toBe(false);
});

test("a completion after reconnect records its real outcome even when the call preceded the snapshot", () => {
  const state = reduceChatEvent(empty(), {
    type: "tool.completed",
    seq: 4,
    runId: "run-1",
    name: "read_file",
    callId: "earlier",
    outcome: "error",
    durationMs: 12,
  });
  expect(state.liveSteps).toEqual([
    {
      callId: "earlier",
      name: "read_file",
      label: "Read file",
      count: 1,
      status: "error",
      durationMs: 12,
    },
  ]);
});
