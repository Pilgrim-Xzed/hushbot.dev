import type { BotEvent } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { expect, test, vi } from "vitest";
import { armSignedOut, disarmSignedOut, onSignedOut } from "./auth-events";
import { subscribeToBot } from "./chat-subscription";

const hangingStream = (): AsyncIterable<BotEvent> => ({
  [Symbol.asyncIterator]: () => ({
    next: () => new Promise<IteratorResult<BotEvent>>(() => {}),
  }),
});

test("resubscribes from the latest cursor after a stream failure", async () => {
  const seen: BotEvent[] = [];
  const cursors: number[] = [];
  const controller = new AbortController();
  const subscribe = vi.fn(async (input: { botId: string; cursor: number }) => {
    cursors.push(input.cursor);
    if (cursors.length > 1) return hangingStream();
    // First stream: a heartbeat (no cursor), one durable event, then a failure.
    const frames: BotEvent[] = [
      { type: "heartbeat", seq: 0 },
      { type: "run.started", seq: 5, runId: "run-1" },
    ];
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const frame = frames.shift();
          if (frame) return Promise.resolve({ done: false as const, value: frame });
          return Promise.reject(new Error("stream lost"));
        },
      }),
    };
  });

  const done = subscribeToBot(
    "bot-1",
    2,
    (event) => seen.push(event),
    controller.signal,
    subscribe,
  );

  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
  expect(cursors).toEqual([2, 5]);
  expect(seen.map((event) => event.type)).toEqual(["heartbeat", "run.started"]);

  controller.abort();
  await done;
  expect(subscribe).toHaveBeenCalledTimes(2);
});

test("returns promptly when the signal aborts while waiting on a silent stream", async () => {
  const controller = new AbortController();
  const subscribe = vi.fn(async () => hangingStream());
  const done = subscribeToBot("bot-1", 0, () => {}, controller.signal, subscribe);
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
  controller.abort();
  await done;
});

test.each(["UNAUTHORIZED", "NOT_FOUND"] as const)(
  "a terminal %s error stops the resubscribe loop and reports fatal once",
  async (code) => {
    const controller = new AbortController();
    const onFatal = vi.fn();
    const subscribe = vi.fn(async (): Promise<AsyncIterable<BotEvent>> => {
      throw new ORPCError(code);
    });

    await subscribeToBot("bot-1", 0, () => {}, controller.signal, subscribe, onFatal);

    expect(subscribe).toHaveBeenCalledOnce();
    expect(onFatal).toHaveBeenCalledOnce();
  },
);

test("a session ending mid-stream signs the app out", async () => {
  const controller = new AbortController();
  const signedOut = vi.fn();
  const stop = onSignedOut(signedOut);
  armSignedOut();
  const frames: BotEvent[] = [{ type: "heartbeat", seq: 0 }];
  const subscribe = vi.fn(
    async (): Promise<AsyncIterable<BotEvent>> => ({
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const frame = frames.shift();
          if (frame) return Promise.resolve({ done: false as const, value: frame });
          return Promise.reject(new ORPCError("UNAUTHORIZED"));
        },
      }),
    }),
  );

  await subscribeToBot("bot-1", 0, () => {}, controller.signal, subscribe);

  expect(subscribe).toHaveBeenCalledOnce();
  expect(signedOut).toHaveBeenCalledOnce();
  stop();
  disarmSignedOut();
});

test("a retryable RPC error resubscribes and never reports fatal", async () => {
  const controller = new AbortController();
  const onFatal = vi.fn();
  let calls = 0;
  const subscribe = vi.fn(async (): Promise<AsyncIterable<BotEvent>> => {
    calls += 1;
    if (calls === 1) throw new ORPCError("INTERNAL_SERVER_ERROR");
    return hangingStream();
  });

  const done = subscribeToBot("bot-1", 0, () => {}, controller.signal, subscribe, onFatal);
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
  controller.abort();
  await done;

  expect(onFatal).not.toHaveBeenCalled();
});
