import type { StreamCursors, StreamFrame } from "@hush/contracts";
import { STREAM_CURSORS_MAX } from "@hush/contracts";
import { createRoot } from "solid-js";
import { expect, test, vi } from "vitest";
import { createWorkspaceStore } from "../workspace-store";
import { createAccountStream, cursorsOf } from "./account-stream";

const started = (botId: string, seq: number): StreamFrame => ({
  kind: "event",
  botId,
  event: { type: "run.started", seq, runId: `run-${botId}` },
});

/** A stream that delivers `frames`, then hangs until aborted. */
const stream = (frames: StreamFrame[]): AsyncIterable<StreamFrame> => {
  const pending = [...frames];
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const frame = pending.shift();
        if (frame) return Promise.resolve({ done: false as const, value: frame });
        return new Promise<IteratorResult<StreamFrame>>(() => {});
      },
    }),
  };
};

test("cursors name every known chat at its applied seq", () => {
  expect(cursorsOf({})).toEqual({});
  expect(cursorsOf({ a: { cursor: 4 }, b: { cursor: 0 } })).toEqual({ a: 4 });
  // Past the server's cap, the most recently active chats keep their replay.
  const many = Object.fromEntries(
    Array.from({ length: STREAM_CURSORS_MAX + 2 }, (_, i) => [`bot-${i}`, { cursor: i + 1 }]),
  );
  const capped = cursorsOf(many);
  expect(Object.keys(capped)).toHaveLength(STREAM_CURSORS_MAX);
  expect(capped["bot-0"]).toBeUndefined();
  expect(capped["bot-1"]).toBeUndefined();
  expect(capped[`bot-${STREAM_CURSORS_MAX + 1}`]).toBe(STREAM_CURSORS_MAX + 2);
});

test("the stream starts after the first frame, resumes from the store's cursors and feeds it", async () => {
  vi.useFakeTimers();
  try {
    const store = createWorkspaceStore();
    store.apply([started("a", 7)]);
    const subscribe = vi.fn(async (_input: { cursors: StreamCursors }) =>
      stream([{ kind: "connected" }, started("a", 8)]),
    );
    const noted: StreamFrame["kind"][] = [];
    const dispose = createRoot((dispose) => {
      const account = createAccountStream({
        store,
        subscribe,
        onFrame: (frame) => noted.push(frame.kind),
      });
      account.start();
      account.start();
      return dispose;
    });
    expect(subscribe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(subscribe).toHaveBeenCalledOnce();
    expect(subscribe.mock.calls[0]?.[0]).toEqual({ cursors: { a: 7 } });
    await vi.advanceTimersByTimeAsync(50);
    expect(noted).toEqual(["connected", "event"]);
    expect(store.state.connected).toBe(true);
    expect(store.state.chats.a?.cursor).toBe(8);
    dispose();
  } finally {
    vi.useRealTimers();
  }
});
