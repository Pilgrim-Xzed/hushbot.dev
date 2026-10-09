import type { StreamCursors, StreamFrame } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { afterEach, expect, test, vi } from "vitest";
import { armSignedOut, disarmSignedOut, onSignedOut } from "../auth-events";
import { connectAccountStream, IDLE_TIMEOUT_MS } from "./connection";

/** A stream that delivers `frames`, then hangs, ends, or fails as `then` says. */
const stream = (
  frames: StreamFrame[],
  then: "hang" | "end" | Error = "hang",
  returned?: () => void,
): AsyncIterable<StreamFrame> => {
  const pending = [...frames];
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const frame = pending.shift();
        if (frame) return Promise.resolve({ done: false as const, value: frame });
        if (then === "hang") return new Promise<IteratorResult<StreamFrame>>(() => {});
        if (then === "end") return Promise.resolve({ done: true as const, value: undefined });
        return Promise.reject(then);
      },
      return: () => {
        returned?.();
        return Promise.resolve({ done: true as const, value: undefined });
      },
    }),
  };
};

const connected: StreamFrame = { kind: "connected" };
const started = (botId: string, seq: number): StreamFrame => ({
  kind: "event",
  botId,
  event: { type: "run.started", seq, runId: "run-1" },
});

afterEach(() => {
  vi.useRealTimers();
  disarmSignedOut();
});

test("resubscribes after a stream failure, reading the cursors fresh each time", async () => {
  const seen: StreamFrame[] = [];
  const asked: StreamCursors[] = [];
  const controller = new AbortController();
  // The store's cursors move as frames apply; the loop must not cache them.
  let cursors: StreamCursors = { "bot-a": 2 };
  const subscribe = vi.fn(async (input: { cursors: StreamCursors }) => {
    asked.push(input.cursors);
    if (asked.length > 1) return stream([connected]);
    return stream(
      [connected, { kind: "heartbeat" }, started("bot-a", 5)],
      new Error("stream lost"),
    );
  });
  const onConnected = vi.fn();
  const onDisconnected = vi.fn();

  const done = connectAccountStream({
    cursors: () => cursors,
    onFrame: (frame) => {
      seen.push(frame);
      if (frame.kind === "event") cursors = { "bot-a": frame.event.seq };
    },
    onConnected,
    onDisconnected,
    subscribe,
    signal: controller.signal,
  });

  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
  expect(asked).toEqual([{ "bot-a": 2 }, { "bot-a": 5 }]);
  expect(seen.map((frame) => frame.kind)).toEqual(["connected", "heartbeat", "event", "connected"]);
  expect(onConnected).toHaveBeenCalledTimes(2);
  expect(onDisconnected).toHaveBeenCalledOnce();

  controller.abort();
  await done;
  expect(subscribe).toHaveBeenCalledTimes(2);
});

test("returns promptly when the signal aborts while waiting on a silent stream", async () => {
  const controller = new AbortController();
  const returned = vi.fn();
  const subscribe = vi.fn(async () => stream([], "hang", returned));
  const done = connectAccountStream({
    cursors: () => ({}),
    onFrame: () => {},
    subscribe,
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
  controller.abort();
  await done;
  expect(returned).toHaveBeenCalledOnce();
});

test.each(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"] as const)(
  "a terminal %s error stops the loop and reports fatal once",
  async (code) => {
    const controller = new AbortController();
    const onFatal = vi.fn();
    const subscribe = vi.fn(async (): Promise<AsyncIterable<StreamFrame>> => {
      throw new ORPCError(code);
    });

    await connectAccountStream({
      cursors: () => ({}),
      onFrame: () => {},
      onFatal,
      subscribe,
      signal: controller.signal,
    });

    expect(subscribe).toHaveBeenCalledOnce();
    expect(onFatal).toHaveBeenCalledOnce();
  },
);

test("a session ending mid-stream signs the app out", async () => {
  const controller = new AbortController();
  const signedOut = vi.fn();
  const stop = onSignedOut(signedOut);
  armSignedOut();
  const onFatal = vi.fn();
  const subscribe = vi.fn(async () => stream([connected], new ORPCError("UNAUTHORIZED")));

  await connectAccountStream({
    cursors: () => ({}),
    onFrame: () => {},
    onFatal,
    subscribe,
    signal: controller.signal,
  });

  expect(subscribe).toHaveBeenCalledOnce();
  expect(signedOut).toHaveBeenCalledOnce();
  expect(onFatal).toHaveBeenCalledOnce();
  stop();
});

test("a retryable RPC error resubscribes and never reports fatal", async () => {
  const controller = new AbortController();
  const onFatal = vi.fn();
  let calls = 0;
  const subscribe = vi.fn(async (): Promise<AsyncIterable<StreamFrame>> => {
    calls += 1;
    if (calls === 1) throw new ORPCError("INTERNAL_SERVER_ERROR");
    return stream([]);
  });

  const done = connectAccountStream({
    cursors: () => ({}),
    onFrame: () => {},
    onFatal,
    subscribe,
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
  controller.abort();
  await done;

  expect(onFatal).not.toHaveBeenCalled();
});

test("the idle watchdog resubscribes after 45 s of silence", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const returned = vi.fn();
  const cursors = vi.fn(() => ({ "bot-a": 1 }));
  const subscribe = vi.fn(async () => stream([connected], "hang", returned));
  const done = connectAccountStream({
    cursors,
    onFrame: () => {},
    subscribe,
    signal: controller.signal,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(subscribe).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS - 1);
  expect(subscribe).toHaveBeenCalledOnce();
  // Silence for the full timeout abandons the stream; the backoff is at most 250 ms.
  await vi.advanceTimersByTimeAsync(1 + 250);
  expect(returned).toHaveBeenCalledOnce();
  expect(subscribe).toHaveBeenCalledTimes(2);
  expect(cursors).toHaveBeenCalledTimes(2);

  controller.abort();
  await done;
});

test("a transport that keeps failing backs off with growing, capped, jittered delays", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  let lastAt = 0;
  const subscribe = vi.fn(async (): Promise<AsyncIterable<StreamFrame>> => {
    lastAt = Date.now();
    throw new Error("down");
  });
  const done = connectAccountStream({
    cursors: () => ({}),
    onFrame: () => {},
    subscribe,
    signal: controller.signal,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(subscribe).toHaveBeenCalledOnce();
  // Each delay lies between half and the full step, measured from the failed attempt.
  for (const step of [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000]) {
    const before = subscribe.mock.calls.length;
    await vi.advanceTimersByTimeAsync(step / 2 - 1 - (Date.now() - lastAt));
    expect(subscribe).toHaveBeenCalledTimes(before);
    await vi.advanceTimersByTimeAsync(step / 2 + 1);
    expect(subscribe).toHaveBeenCalledTimes(before + 1);
  }
  controller.abort();
  await done;
});

test("pagehide pauses the stream and pageshow resumes it with fresh cursors", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const returned = vi.fn();
  const onDisconnected = vi.fn();
  const cursors = vi.fn(() => ({}));
  const subscribe = vi.fn(async () => stream([connected], "hang", returned));
  const done = connectAccountStream({
    cursors,
    onFrame: () => {},
    onDisconnected,
    subscribe,
    signal: controller.signal,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(subscribe).toHaveBeenCalledOnce();

  window.dispatchEvent(new Event("pagehide"));
  await vi.advanceTimersByTimeAsync(0);
  expect(returned).toHaveBeenCalledOnce();
  expect(onDisconnected).toHaveBeenCalledOnce();
  // Hidden, the page neither backs off nor watches for idleness.
  await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS * 2);
  expect(subscribe).toHaveBeenCalledOnce();

  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(0);
  expect(subscribe).toHaveBeenCalledTimes(2);
  expect(cursors).toHaveBeenCalledTimes(2);

  // Aborting while hidden ends the loop and drops the page listeners.
  window.dispatchEvent(new Event("pagehide"));
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await done;
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(0);
  expect(subscribe).toHaveBeenCalledTimes(2);
});
