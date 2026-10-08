import type { BotEvent } from "@hush/contracts";
import type { EventRepo } from "./repos.js";

export type BotEventListener = (event: BotEvent) => void;

/**
 * One source of truth for the per-bot event stream: durable append through
 * the repo plus an in-process fanout that wakes live subscribers. Runs
 * execute inside the API process, so an in-process fanout is sufficient for
 * both repo modes.
 */
export interface BotEvents {
  append(botId: string, build: (seq: number) => BotEvent): Promise<BotEvent>;
  listSince(botId: string, afterSeq: number): Promise<BotEvent[]>;
  latestSeq(botId: string): Promise<number>;
  pruneTransient(botId: string, runId: string): Promise<void>;
  subscribe(botId: string, listener: BotEventListener): () => void;
}

export function createBotEvents(repo: EventRepo): BotEvents {
  const listeners = new Map<string, Set<BotEventListener>>();
  return {
    async append(botId, build) {
      const event = await repo.append(botId, build);
      for (const listener of listeners.get(botId) ?? []) {
        listener(event);
      }
      return event;
    },
    listSince: (botId, afterSeq) => repo.listSince(botId, afterSeq),
    latestSeq: (botId) => repo.latestSeq(botId),
    pruneTransient: (botId, runId) => repo.pruneTransient(botId, runId),
    subscribe(botId, listener) {
      const set = listeners.get(botId) ?? new Set();
      set.add(listener);
      listeners.set(botId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(botId);
      };
    },
  };
}

export const HEARTBEAT_MS = 15_000;

/**
 * Replays events after `cursor`, then tails live ones, yielding a heartbeat
 * after silence so clients can detect half-open streams. Ends when the signal
 * aborts. Live events are buffered from before the replay so nothing falls in
 * the gap; duplicates are dropped by seq.
 */
export async function* followBotEvents(
  events: BotEvents,
  botId: string,
  cursor: number,
  signal: AbortSignal,
  heartbeatMs: number = HEARTBEAT_MS,
): AsyncGenerator<BotEvent> {
  let seen = cursor;
  const queue: BotEvent[] = [];
  let wake: (() => void) | null = null;
  const unsubscribe = events.subscribe(botId, (event) => {
    queue.push(event);
    wake?.();
  });
  const onAbort = () => wake?.();
  signal.addEventListener("abort", onAbort);
  try {
    for (const event of await events.listSince(botId, cursor)) {
      if (event.seq > seen) {
        seen = event.seq;
        yield event;
      }
    }
    while (!signal.aborted) {
      const event = queue.shift();
      if (event) {
        if (event.seq > seen) {
          seen = event.seq;
          yield event;
        }
        continue;
      }
      const waited = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          wake = null;
          resolve(false);
        }, heartbeatMs);
        wake = () => {
          clearTimeout(timer);
          wake = null;
          resolve(true);
        };
      });
      if (signal.aborted) break;
      if (!waited) yield { type: "heartbeat", seq: 0 };
    }
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", onAbort);
  }
}
