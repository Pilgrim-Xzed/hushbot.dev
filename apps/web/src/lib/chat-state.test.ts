import type { BootProgress, BotEvent, Message } from "@hush/contracts";
import { expect, test } from "vitest";
import type { ComputerSurfaces } from "./chat-state";
import {
  activeRunId,
  applyComputerStatus,
  applyEgress,
  applyLocalComputer,
  hasConversation,
  initialComputerSurfaces,
  isRunActive,
  reduceComputerEvent,
} from "./chat-state";

const empty = (): ComputerSurfaces => initialComputerSurfaces();

const reduceAll = (state: ComputerSurfaces, events: readonly BotEvent[]): ComputerSurfaces =>
  events.reduce(reduceComputerEvent, state);

const botMessage = (overrides: Partial<Message> = {}): Message => ({
  id: "msg-1",
  seq: 9,
  role: "bot",
  blocks: [{ kind: "text", text: "Done." }],
  runId: "run-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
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
    reduceComputerEvent(state, {
      type: "computer.status",
      surface: "own",
      seq: 1,
      status: { state: "off" },
    }).computer,
  ).toBe("off");
});

test("computer status flows from events and from the status call", () => {
  const state = reduceComputerEvent(empty(), {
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
  const announced = reduceComputerEvent(empty(), {
    type: "computer.status",
    seq: 1,
    surface: "own",
    status: { state: "starting" },
  });
  const booting = reduceComputerEvent(announced, {
    type: "computer.status",
    seq: 2,
    surface: "own",
    status: { state: "starting", progress: progressAt(1) },
  });
  expect(booting.progress).toEqual(progressAt(1));
  const verifying = reduceComputerEvent(booting, {
    type: "computer.status",
    seq: 3,
    surface: "own",
    status: { state: "starting", progress: progressAt(2) },
  });
  expect(verifying.progress?.active).toBe(2);
  const running = reduceComputerEvent(verifying, {
    type: "computer.status",
    seq: 4,
    surface: "own",
    status: { state: "running" },
  });
  expect(running.progress).toBeNull();
  // A failed boot keeps no steps either: the panel shows the failure line.
  expect(
    reduceComputerEvent(verifying, {
      type: "computer.status",
      seq: 4,
      surface: "own",
      status: { state: "error", progress: progressAt(2) },
    }).progress,
  ).toBeNull();
  // A new boot's announcement starts without steps until the provider reports one.
  expect(
    reduceComputerEvent(running, {
      type: "computer.status",
      surface: "own",
      seq: 5,
      status: { state: "starting" },
    }).progress,
  ).toBeNull();
  // A boot rejoined after a server restart announces "starting" again: the known steps stay.
  expect(
    reduceComputerEvent(verifying, {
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
  const moved = reduceComputerEvent(applyComputerStatus(empty(), { state: "starting" }), {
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
  const asked = reduceComputerEvent(empty(), {
    type: "computer.control",
    seq: 1,
    surface: "own",
    control: { holder: "bot", request: { reason: "Enter the code." } },
  });
  expect(asked.control.request?.reason).toBe("Enter the code.");
  const owned = reduceComputerEvent(asked, {
    type: "computer.control",
    seq: 2,
    surface: "own",
    control: { holder: "owner", request: null },
  });
  expect(owned.control).toEqual({ holder: "owner", request: null });

  // Typing before any pointed action has nowhere to show.
  const blind = reduceComputerEvent(owned, {
    type: "computer.action",
    seq: 3,
    surface: "own",
    runId: "run-1",
    kind: "type",
  });
  expect(blind).toBe(owned);
  expect(blind.pointer).toBeNull();

  const moved = reduceComputerEvent(blind, {
    type: "computer.action",
    seq: 4,
    surface: "own",
    runId: "run-1",
    kind: "move",
    x: 120,
    y: 80,
  });
  expect(moved.pointer).toEqual({ x: 120, y: 80, kind: "move", seq: 4 });
  const clicked = reduceComputerEvent(moved, {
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
  const typed = reduceComputerEvent(clicked, {
    type: "computer.action",
    seq: 6,
    surface: "own",
    runId: "run-1",
    kind: "key",
  });
  expect(typed.pointer).toEqual({ x: 130, y: 90, kind: "key", seq: 6 });
  expect(
    reduceComputerEvent(typed, { type: "run.completed", seq: 7, runId: "run-1" }).pointer,
  ).toBeNull();
  expect(
    reduceComputerEvent(typed, { type: "run.failed", seq: 7, runId: "run-1", error: "Stopped." })
      .pointer,
  ).toBeNull();
  expect(
    reduceComputerEvent(typed, { type: "run.cancelled", seq: 7, runId: "run-1" }).pointer,
  ).toBeNull();
  // Without a pointer on either desktop, the end of a run changes nothing.
  expect(reduceComputerEvent(owned, { type: "run.completed", seq: 7, runId: "run-1" })).toBe(owned);
});

test("the owner's own machine keeps its own state, control and pointer", () => {
  const state = reduceAll(empty(), [
    { type: "computer.status", seq: 1, surface: "local", status: { state: "running" } },
    {
      type: "computer.control",
      seq: 2,
      surface: "local",
      control: { holder: "bot", request: null },
    },
    {
      type: "computer.action",
      seq: 3,
      surface: "local",
      runId: "run-1",
      kind: "click",
      x: 10,
      y: 20,
    },
  ]);
  expect(state.computer).toBeNull();
  expect(state.pointer).toBeNull();
  expect(state.local.computer).toBe("running");
  expect(state.local.control.holder).toBe("bot");
  expect(state.local.pointer).toEqual({ x: 10, y: 20, kind: "click", seq: 3 });
  // A repeated status and a blind keystroke change nothing.
  expect(
    reduceComputerEvent(state, {
      type: "computer.status",
      seq: 4,
      surface: "local",
      status: { state: "running" },
    }),
  ).toBe(state);
  const keyed = reduceComputerEvent(state, {
    type: "computer.action",
    seq: 5,
    surface: "local",
    runId: "run-1",
    kind: "key",
  });
  expect(keyed.local.pointer).toEqual({ x: 10, y: 20, kind: "key", seq: 5 });
  const ended = reduceComputerEvent(keyed, { type: "run.cancelled", seq: 6, runId: "run-1" });
  expect(ended.local.pointer).toBeNull();
  expect(ended.local.computer).toBe("running");
});

test("a local status answer merges field by field and a null grant revokes", () => {
  const state = empty();
  expect(applyLocalComputer(state, {})).toBe(state);
  const granted = applyLocalComputer(state, {
    status: { state: "running" },
    grant: { connected: true, since: "2026-01-01T00:00:00.000Z" },
  });
  expect(granted.local.computer).toBe("running");
  expect(granted.local.grant?.connected).toBe(true);
  expect(granted.local.control).toEqual({ holder: "owner", request: null });
  // The same answer again is a no-op, even as a fresh object.
  expect(
    applyLocalComputer(granted, {
      status: { state: "running" },
      grant: { connected: true, since: "2026-01-01T00:00:00.000Z" },
    }),
  ).toBe(granted);
  const handed = applyLocalComputer(granted, { control: { holder: "bot", request: null } });
  expect(handed.local.control.holder).toBe("bot");
  expect(handed.local.computer).toBe("running");
  const revoked = applyLocalComputer(handed, { grant: null });
  expect(revoked.local.grant).toBeNull();
  expect(revoked.local.control.holder).toBe("bot");
});

test("routing through the owner's Mac follows answers and events and skips repeats", () => {
  const state = empty();
  expect(state.egress).toBeNull();
  const on = applyEgress(state, { on: true, since: "2026-10-09T00:00:00.000Z" });
  expect(on.egress).toEqual({ on: true, since: "2026-10-09T00:00:00.000Z" });
  // The same state again is a no-op, even as a fresh object.
  expect(applyEgress(on, { on: true, since: "2026-10-09T00:00:00.000Z" })).toBe(on);
  const off = reduceComputerEvent(on, {
    type: "computer.egress",
    seq: 4,
    egress: { on: false, since: null },
  });
  expect(off.egress).toEqual({ on: false, since: null });
  expect(off.computer).toBe(on.computer);
  expect(off.local).toBe(on.local);
  // A run ending leaves the routing alone.
  expect(reduceComputerEvent(off, { type: "run.completed", seq: 5, runId: "run-1" })).toBe(off);
});

test("a bot is busy while a reply streams or its run has not settled", () => {
  const run = { id: "run-1", status: "running" as const, createdAt: "2026-01-01T00:00:00.000Z" };
  expect(isRunActive({ run: null, live: null })).toBe(false);
  expect(isRunActive({ run, live: null })).toBe(true);
  expect(isRunActive({ run: { ...run, status: "queued" }, live: null })).toBe(true);
  expect(isRunActive({ run: { ...run, status: "done" }, live: null })).toBe(false);
  expect(
    isRunActive({
      run: { ...run, status: "done" },
      live: { runId: "run-2", message: botMessage({ id: "msg-2", runId: "run-2" }) },
    }),
  ).toBe(true);
  expect(hasConversation({ run: null, live: null, messages: [] })).toBe(false);
  expect(hasConversation({ run: null, live: null, messages: [botMessage()] })).toBe(true);
  expect(hasConversation({ run, live: null, messages: [] })).toBe(true);
});

test("a message waiting its turn keeps the bot busy, and is the reply next on screen", () => {
  const done = { id: "run-1", status: "done" as const, createdAt: "2026-01-01T00:00:00.000Z" };
  const waiting = { id: "run-2", status: "queued" as const, createdAt: "2026-01-01T00:00:01.000Z" };
  expect(isRunActive({ run: done, live: null, queued: [] })).toBe(false);
  expect(isRunActive({ run: done, live: null, queued: [waiting] })).toBe(true);
  expect(activeRunId({ run: done, live: null, queued: [waiting] })).toBe("run-2");
  expect(activeRunId({ run: done, live: null })).toBeUndefined();
  expect(activeRunId({ run: { ...done, status: "running" }, live: null, queued: [waiting] })).toBe(
    "run-1",
  );
  const live = { runId: "run-1", message: botMessage() };
  expect(activeRunId({ run: done, live, queued: [waiting] })).toBe("run-1");
});
