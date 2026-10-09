import type { BotEvent, LiveEvent, StreamCursors, StreamFrame } from "@hush/contracts";
import { BotEventSchema } from "@hush/contracts";
import { wireBot } from "./chat.js";
import type { Bot } from "./domain.js";
import type { LiveRuns } from "./live-runs.js";
import type { BotRepo, EventRepo, Repos } from "./repos.js";

export type BotEventListener = (event: BotEvent) => void;
export type StreamFrameListener = (frame: StreamFrame) => void;

/**
 * One source of truth for what a bot announces: durable events are persisted
 * through the repo then fanned out, live events and bot changes are fanned
 * out only. Fan-out reaches per-bot listeners and the owner's account stream;
 * the owner of a bot is resolved once and cached. Runs execute inside the API
 * process, so an in-process fanout is sufficient for both repo modes.
 */
export interface BotEvents {
  append(botId: string, build: (seq: number) => BotEvent): Promise<BotEvent>;
  listSince(botId: string, afterSeq: number): Promise<BotEvent[]>;
  latestSeq(botId: string): Promise<number>;
  pruneTransient(botId: string, runId: string): Promise<void>;
  /** Synchronous fan-out of a never-stored event; nothing is written. */
  publishLive(botId: string, event: LiveEvent): void;
  /** Announces a bot created or changed to its owner's stream. */
  publishBot(bot: Bot): void;
  /** The bot's owner, read once and remembered; null for an unknown bot. */
  ownerOf(botId: string): Promise<string | null>;
  subscribe(botId: string, listener: BotEventListener): () => void;
  subscribeAccount(userId: string, listener: StreamFrameListener): () => void;
}

/**
 * `bots` resolves each bot's owner for the account stream; without it only
 * per-bot subscriptions and `publishBot` frames reach anyone.
 */
export function createBotEvents(repo: EventRepo, bots?: Pick<BotRepo, "findById">): BotEvents {
  const listeners = new Map<string, Set<BotEventListener>>();
  const accounts = new Map<string, Set<StreamFrameListener>>();
  const owners = new Map<string, string>();

  const ownerOf = async (botId: string): Promise<string | null> => {
    const cached = owners.get(botId);
    if (cached) return cached;
    const bot = await bots?.findById(botId);
    if (!bot) return null;
    owners.set(botId, bot.userId);
    return bot.userId;
  };
  const toAccount = (userId: string, frame: StreamFrame): void => {
    for (const listener of accounts.get(userId) ?? []) listener(frame);
  };

  return {
    async append(botId, build) {
      // The owner is known before the write, so the fan-out right after it
      // keeps the bot's seq order on the account stream.
      const owner = await ownerOf(botId);
      const event = await repo.append(botId, build);
      for (const listener of listeners.get(botId) ?? []) listener(event);
      if (owner) toAccount(owner, { kind: "event", botId, event });
      return event;
    },
    listSince: (botId, afterSeq) => repo.listSince(botId, afterSeq),
    latestSeq: (botId) => repo.latestSeq(botId),
    pruneTransient: (botId, runId) => repo.pruneTransient(botId, runId),
    publishLive(botId, event) {
      const owner = owners.get(botId);
      if (!owner) {
        // A bot nobody announced yet: warm the cache; this event is healed by
        // the next block boundary or `run.live`.
        void ownerOf(botId).catch(() => {});
        return;
      }
      toAccount(owner, { kind: "live", botId, event });
    },
    publishBot(bot) {
      owners.set(bot.id, bot.userId);
      toAccount(bot.userId, { kind: "bot", bot: wireBot(bot) });
    },
    ownerOf,
    subscribe(botId, listener) {
      const set = listeners.get(botId) ?? new Set();
      set.add(listener);
      listeners.set(botId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(botId);
      };
    },
    subscribeAccount(userId, listener) {
      const set = accounts.get(userId) ?? new Set();
      set.add(listener);
      accounts.set(userId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) accounts.delete(userId);
      };
    },
  };
}

export const HEARTBEAT_MS = 15_000;
/** Frames a slow subscriber may fall behind by before its stream is ended. */
export const STREAM_QUEUE_CAPACITY = 1024;

/**
 * The account's one stream: `connected`, then each owned bot's durable events
 * after its cursor, then the reply of every run in flight, then everything
 * live, with a heartbeat after silence. Subscribed before the replay so
 * nothing falls in the gap; duplicates drop by seq. Stored rows of event types
 * this version no longer knows are dropped. The tail queue is bounded: a
 * subscriber that falls too far behind has its stream ended and resubscribes
 * with its cursors, which replay plus `run.live` make whole. Ends when the
 * signal aborts.
 */
export async function* followAccountEvents(
  events: BotEvents,
  liveRuns: LiveRuns,
  repos: Pick<Repos, "bots">,
  userId: string,
  cursors: StreamCursors,
  signal: AbortSignal,
  heartbeatMs: number = HEARTBEAT_MS,
): AsyncGenerator<StreamFrame> {
  const queue: StreamFrame[] = [];
  let overflowed = false;
  let wake: (() => void) | null = null;
  const unsubscribe = events.subscribeAccount(userId, (frame) => {
    if (queue.length >= STREAM_QUEUE_CAPACITY) overflowed = true;
    else queue.push(frame);
    wake?.();
  });
  const onAbort = () => wake?.();
  signal.addEventListener("abort", onAbort);
  // Highest seq yielded per bot; bots without a cursor start wherever the tail does.
  const seen = new Map<string, number>();
  try {
    yield { kind: "connected" };
    for (const [botId, cursor] of Object.entries(cursors)) {
      // Another account's bot is silently absent, like a missing one.
      if ((await events.ownerOf(botId)) !== userId) continue;
      let high = cursor;
      for (const stored of await events.listSince(botId, cursor)) {
        const parsed = BotEventSchema.safeParse(stored);
        if (!parsed.success || parsed.data.seq <= high) continue;
        high = parsed.data.seq;
        yield { kind: "event", botId, event: parsed.data };
      }
      seen.set(botId, high);
    }
    const owned = (await repos.bots.listByUserId(userId)).map((bot) => bot.id);
    // Known to the fan-out from here on, so their live events reach this stream.
    await Promise.all(owned.map((botId) => events.ownerOf(botId)));
    const snapshots = liveRuns.listFor(owned);
    // Block frames queued during the replay are already inside these
    // snapshots; yielding them after `run.live` would append each delta twice.
    // Dropped in the same tick as the snapshot, so nothing published after it
    // is touched. `run.retry` stays: the snapshot carries no retry state.
    const snapshotted = new Set(snapshots.map(({ botId }) => botId));
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const frame = queue[i];
      if (
        frame?.kind === "live" &&
        snapshotted.has(frame.botId) &&
        (frame.event.type === "block.delta" || frame.event.type === "block.updated")
      ) {
        queue.splice(i, 1);
      }
    }
    for (const { botId, live } of snapshots) {
      yield { kind: "live", botId, event: { type: "run.live", ...live } };
    }
    while (!signal.aborted && !overflowed) {
      const frame = queue.shift();
      if (frame) {
        if (frame.kind === "event") {
          if (frame.event.seq <= (seen.get(frame.botId) ?? 0)) continue;
          seen.set(frame.botId, frame.event.seq);
        }
        yield frame;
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
      if (!waited) yield { kind: "heartbeat" };
    }
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", onAbort);
  }
}
