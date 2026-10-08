import type { BotEvent } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { reportUnauthorized } from "./auth-events";

/** No frame at all for this long means the stream is half-open; the server beats far faster. */
export const IDLE_TIMEOUT_MS = 45_000;
const RETRY_MIN_MS = 250;
const RETRY_MAX_MS = 5_000;

/** RPC errors that no amount of resubscribing can fix for this session or bot. */
const TERMINAL_CODES: ReadonlySet<string> = new Set(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"]);

function isTerminalError(error: unknown): boolean {
  return error instanceof ORPCError && TERMINAL_CODES.has(error.code);
}

export type SubscribeFn = (
  input: { botId: string; cursor: number },
  options: { signal: AbortSignal },
) => Promise<AsyncIterable<BotEvent>>;

/**
 * Keep one bot's event stream alive until `signal` aborts, resubscribing from
 * the latest seen cursor with exponential backoff after failures or idleness.
 * A terminal RPC error ends the loop instead and invokes `onFatal` once.
 */
export async function subscribeToBot(
  botId: string,
  cursor: number,
  onEvent: (event: BotEvent) => void,
  signal: AbortSignal,
  subscribe: SubscribeFn,
  onFatal?: () => void,
): Promise<void> {
  let latest = cursor;
  let retryMs = RETRY_MIN_MS;
  const aborted = new Promise<"aborted">((resolve) => {
    signal.addEventListener("abort", () => resolve("aborted"), { once: true });
  });
  while (!signal.aborted) {
    try {
      const events = await subscribe({ botId, cursor: latest }, { signal });
      const iterator = events[Symbol.asyncIterator]();
      try {
        let pending: Promise<IteratorResult<BotEvent>> | undefined;
        while (!signal.aborted) {
          pending ??= iterator.next();
          let timer: ReturnType<typeof setTimeout> | undefined;
          const next = await Promise.race([
            pending,
            aborted,
            new Promise<"idle">((resolve) => {
              timer = setTimeout(() => resolve("idle"), IDLE_TIMEOUT_MS);
            }),
          ]).finally(() => clearTimeout(timer));
          if (next === "aborted") return;
          // Abandon the iterator, not the caller's signal, so the loop below resubscribes.
          if (next === "idle" || next.done) break;
          pending = undefined;
          retryMs = RETRY_MIN_MS;
          const event = next.value;
          if (event.type !== "heartbeat") latest = Math.max(latest, event.seq);
          onEvent(event);
        }
      } finally {
        // Not awaited: a half-open iterator can take as long to close as it took to go quiet.
        void iterator.return?.(undefined)?.catch(() => {});
      }
    } catch (error) {
      if (isTerminalError(error)) {
        // A session that ends mid-stream never passes the RPC interceptor.
        if (error instanceof ORPCError && error.code === "UNAUTHORIZED") {
          reportUnauthorized(["chat", "subscribe"]);
        }
        onFatal?.();
        return;
      }
      // Transient transport failure; resubscribe from the latest cursor below.
    }
    if (signal.aborted) return;
    if (!(await delay(retryMs, signal))) return;
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
  }
}

/** Resolves true after `ms`, or false as soon as `signal` aborts. */
export function delay(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
