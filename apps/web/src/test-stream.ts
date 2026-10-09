import type { StreamFrame } from "@hush/contracts";
import { vi } from "vitest";
import { flush } from "./test-solid";

/**
 * A push-based async iterable for tests of the account stream. `push` queues
 * a frame, delivered as soon as the consumer asks for one; `end` finishes the
 * stream; `fail` rejects the pending (or next) read. Each resolves once the
 * consumer took that result, so a test can wait for the frame to have left
 * the queue before waiting for the store to apply it.
 */
export type TestStream<T = StreamFrame> = AsyncIterable<T> & {
  push(value: T): Promise<void>;
  end(): Promise<void>;
  fail(error: unknown): Promise<void>;
  /** How many times the consumer asked for the next value. */
  readonly reads: number;
  /** The consumer let go of the iterator. */
  readonly returned: boolean;
};

type Outcome<T> = { result: IteratorResult<T> } | { error: unknown };

export function createTestStream<T = StreamFrame>(): TestStream<T> {
  const queue: Array<{ outcome: Outcome<T>; taken: () => void }> = [];
  let waiting: ((outcome: Outcome<T>) => void) | null = null;
  let reads = 0;
  let returned = false;
  const offer = (outcome: Outcome<T>) =>
    new Promise<void>((taken) => {
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve(outcome);
        taken();
        return;
      }
      queue.push({ outcome, taken });
    });
  return {
    get reads() {
      return reads;
    },
    get returned() {
      return returned;
    },
    push: (value) => offer({ result: { done: false, value } }),
    end: () => offer({ result: { done: true, value: undefined } }),
    fail: (error) => offer({ error }),
    [Symbol.asyncIterator]: () => ({
      next: () => {
        reads += 1;
        return new Promise<IteratorResult<T>>((resolve, reject) => {
          const settle = (outcome: Outcome<T>) =>
            "error" in outcome ? reject(outcome.error) : resolve(outcome.result);
          const queued = queue.shift();
          if (queued) {
            settle(queued.outcome);
            queued.taken();
            return;
          }
          waiting = settle;
        });
      },
      return: () => {
        returned = true;
        return Promise.resolve({ done: true as const, value: undefined });
      },
    }),
  };
}

/** Comfortably more than one animation frame, which is what the ingest waits for. */
const FRAME_SETTLE_MS = 60;

/**
 * Waits until a frame handed to the stream has reached the store. The stream
 * starts after an animation frame and a timer, and the ingest applies frames
 * on the next animation frame: under fake timers both are driven by advancing
 * the clock, under real timers the frame is simply waited out.
 */
export async function delivered(taken: Promise<void>): Promise<void> {
  if (vi.isFakeTimers()) {
    await vi.advanceTimersByTimeAsync(FRAME_SETTLE_MS);
    await taken;
    await vi.advanceTimersByTimeAsync(FRAME_SETTLE_MS);
  } else {
    await taken;
    await new Promise((resolve) => setTimeout(resolve, FRAME_SETTLE_MS));
  }
  await flush(4);
}
