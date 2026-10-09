import type { StreamFrame } from "@hush/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { coalesce, createIngest } from "./ingest";

const delta = (botId: string, messageId: string, blockId: string, text: string): StreamFrame => ({
  kind: "live",
  botId,
  event: { type: "block.delta", runId: `run-${botId}`, messageId, blockId, delta: text },
});

const updated = (botId: string, messageId: string, blockId: string, text: string): StreamFrame => ({
  kind: "live",
  botId,
  event: {
    type: "block.updated",
    runId: `run-${botId}`,
    messageId,
    block: { kind: "text", id: blockId, text, status: "done" },
  },
});

const snapshot = (botId: string, runId: string, seq: number): StreamFrame => ({
  kind: "live",
  botId,
  event: {
    type: "run.live",
    runId,
    message: {
      id: `m-${runId}`,
      seq,
      role: "bot",
      blocks: [],
      runId,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  },
});

const durable = (botId: string, seq: number): StreamFrame => ({
  kind: "event",
  botId,
  event: { type: "run.started", seq, runId: `run-${botId}` },
});

const deltaText = (frame: StreamFrame | undefined) =>
  frame?.kind === "live" && frame.event.type === "block.delta" ? frame.event.delta : undefined;

const enqueue = (frames: StreamFrame[]) => {
  const queue: StreamFrame[] = [];
  for (const frame of frames) coalesce(queue, frame);
  return queue;
};

afterEach(() => {
  vi.useRealTimers();
});

test("adjacent deltas for one block concatenate in order", () => {
  const queue = enqueue([
    delta("a", "m", "t", "hel"),
    delta("a", "m", "t", "lo "),
    delta("a", "m", "t", "world"),
  ]);
  expect(queue).toHaveLength(1);
  expect(deltaText(queue[0])).toBe("hello world");
});

test("interleaved deltas of two bots never merge and keep their order", () => {
  const queue = enqueue([
    delta("a", "ma", "t", "A1"),
    delta("b", "mb", "t", "B1"),
    delta("a", "ma", "t", "A2"),
    delta("a", "ma", "t", "A3"),
    delta("b", "mb", "t", "B2"),
  ]);
  expect(
    queue.map((frame) => [frame.kind === "live" ? frame.botId : "", deltaText(frame)]),
  ).toEqual([
    ["a", "A1"],
    ["b", "B1"],
    ["a", "A2A3"],
    ["b", "B2"],
  ]);
});

test("a different block, message or run of the same bot is a barrier", () => {
  const queue = enqueue([
    delta("a", "m", "t1", "x"),
    delta("a", "m", "t2", "y"),
    delta("a", "m", "t1", "z"),
    delta("a", "other", "t1", "w"),
    {
      kind: "live",
      botId: "a",
      event: { type: "block.delta", runId: "run-old", messageId: "m", blockId: "t1", delta: "v" },
    },
  ]);
  expect(queue.map(deltaText)).toEqual(["x", "y", "z", "w", "v"]);
});

test("every other frame between two deltas keeps them apart", () => {
  for (const barrier of [
    { kind: "heartbeat" } as StreamFrame,
    { kind: "connected" } as StreamFrame,
    durable("a", 1),
    updated("a", "m", "t", "text"),
    snapshot("a", "run-a", 1),
  ]) {
    const queue = enqueue([delta("a", "m", "t", "1"), barrier, delta("a", "m", "t", "2")]);
    expect(queue).toHaveLength(3);
    expect(queue[1]).toBe(barrier);
    expect(queue.map(deltaText)).toEqual(["1", undefined, "2"]);
  }
});

test("a newer block or live snapshot replaces the adjacent older one for the same key", () => {
  const blocks = enqueue([
    updated("a", "m", "t", "one"),
    updated("a", "m", "t", "two"),
    updated("a", "m", "u", "three"),
  ]);
  expect(blocks).toHaveLength(2);
  expect(blocks[0]).toEqual(updated("a", "m", "t", "two"));
  const snapshots = enqueue([
    snapshot("a", "run-1", 1),
    snapshot("a", "run-1", 2),
    snapshot("b", "run-1", 3),
  ]);
  expect(snapshots).toHaveLength(2);
  expect(snapshots[0]).toEqual(snapshot("a", "run-1", 2));
  // Different runs of the same bot, and blocks without ids, are never folded.
  expect(enqueue([snapshot("a", "run-1", 1), snapshot("a", "run-2", 2)])).toHaveLength(2);
  const anonymous: StreamFrame = {
    kind: "live",
    botId: "a",
    event: {
      type: "block.updated",
      runId: "run-a",
      messageId: "m",
      block: { kind: "text", text: "" },
    },
  };
  expect(enqueue([anonymous, anonymous])).toHaveLength(2);
});

test("coalescing never mutates the frames it was given", () => {
  const first = delta("a", "m", "t", "hel");
  const second = delta("a", "m", "t", "lo");
  const queue = enqueue([first, second]);
  expect(deltaText(first)).toBe("hel");
  expect(deltaText(second)).toBe("lo");
  expect(queue[0]).not.toBe(second);
});

test("pushes within one frame flush together, paced at least 16 ms apart", () => {
  vi.useFakeTimers();
  const scheduled: (() => void)[] = [];
  const batches: StreamFrame[][] = [];
  const ingest = createIngest((frames) => batches.push([...frames]), {
    schedule: (fn) => scheduled.push(fn),
  });
  ingest.push(delta("a", "m", "t", "hel"));
  ingest.push(delta("a", "m", "t", "lo"));
  ingest.push(durable("a", 1));
  // Nothing is applied until the scheduler runs the flush.
  expect(batches).toEqual([]);
  expect(scheduled).toHaveLength(1);
  scheduled.shift()?.();
  expect(batches).toHaveLength(1);
  expect(batches[0]?.map((frame) => frame.kind)).toEqual(["live", "event"]);
  expect(deltaText(batches[0]?.[0])).toBe("hello");

  // Right after a flush the next one waits for the rest of the frame.
  ingest.push(delta("a", "m", "t", "!"));
  expect(scheduled).toHaveLength(0);
  vi.advanceTimersByTime(15);
  expect(scheduled).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(scheduled).toHaveLength(1);
  ingest.push(delta("a", "m", "t", "?"));
  expect(scheduled).toHaveLength(1);
  scheduled.shift()?.();
  expect(batches).toHaveLength(2);
  expect(deltaText(batches[1]?.[0])).toBe("!?");
  ingest.dispose();
});

test("flush applies at once and voids the pending schedule; dispose drops the queue", () => {
  vi.useFakeTimers();
  const scheduled: (() => void)[] = [];
  const batches: StreamFrame[][] = [];
  const ingest = createIngest((frames) => batches.push([...frames]), {
    schedule: (fn) => scheduled.push(fn),
  });
  ingest.push(durable("a", 1));
  ingest.flush();
  expect(batches).toHaveLength(1);
  // The flush that was scheduled before finds nothing to do and does not re-apply.
  scheduled.shift()?.();
  expect(batches).toHaveLength(1);
  ingest.flush();
  expect(batches).toHaveLength(1);

  ingest.push(durable("a", 2));
  ingest.dispose();
  vi.advanceTimersByTime(100);
  for (const fn of scheduled.splice(0)) fn();
  ingest.push(durable("a", 3));
  ingest.flush();
  expect(batches).toHaveLength(1);
});

test("the default scheduler uses animation frames, and timers without them", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "requestAnimationFrame"] });
  const batches: StreamFrame[][] = [];
  const ingest = createIngest((frames) => batches.push([...frames]));
  ingest.push(durable("a", 1));
  expect(batches).toHaveLength(0);
  vi.advanceTimersByTime(16);
  expect(batches).toHaveLength(1);
  ingest.dispose();

  const raf = globalThis.requestAnimationFrame;
  // @ts-expect-error a worker or a test without a visual loop has no animation frames
  globalThis.requestAnimationFrame = undefined;
  try {
    const fallback = createIngest((frames) => batches.push([...frames]));
    fallback.push(durable("b", 1));
    vi.advanceTimersByTime(0);
    expect(batches).toHaveLength(2);
    fallback.dispose();
  } finally {
    globalThis.requestAnimationFrame = raf;
  }
});

test("a flush still lands within two frames when animation frames never fire", () => {
  // A hidden or minimized window pauses rAF; the queue must not grow until it is shown.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const raf = globalThis.requestAnimationFrame;
  const cancel = globalThis.cancelAnimationFrame;
  const parked: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = (fn) => parked.push(fn);
  globalThis.cancelAnimationFrame = () => {};
  try {
    const batches: StreamFrame[][] = [];
    const ingest = createIngest((frames) => batches.push([...frames]));
    ingest.push(durable("a", 1));
    vi.advanceTimersByTime(31);
    expect(batches).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(batches).toHaveLength(1);
    // The parked animation frame, firing later, finds nothing left to apply.
    for (const fn of parked.splice(0)) fn(0);
    expect(batches).toHaveLength(1);
    ingest.dispose();
  } finally {
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancel;
  }
});
