import type { StreamCursors, StreamFrame } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { reportUnauthorized } from "../auth-events";

/** No frame at all for this long means the stream is half-open; the server beats far faster. */
export const IDLE_TIMEOUT_MS = 45_000;
const RETRY_MIN_MS = 250;
const RETRY_MAX_MS = 5_000;
/** A burst of frames yields to the event loop this often so input stays responsive. */
const STREAM_YIELD_MS = 8;

/** RPC errors that no amount of resubscribing can fix for this session. */
const TERMINAL_CODES: ReadonlySet<string> = new Set(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"]);

function isTerminalError(error: unknown): boolean {
  return error instanceof ORPCError && TERMINAL_CODES.has(error.code);
}

export type SubscribeStream = (
  input: { cursors: StreamCursors },
  options: { signal: AbortSignal },
) => Promise<AsyncIterable<StreamFrame>>;

export type AccountStreamOptions = {
  /**
   * Read fresh on every (re)subscribe, so a replay starts after what was
   * applied. Frames an ingest still holds are not applied yet: flush it in
   * `onDisconnected`, which the loop calls before reading this.
   */
  cursors: () => StreamCursors;
  onFrame: (frame: StreamFrame) => void;
  /**
   * The server's `connected` frame arrived on a (re)subscribe. Mark the store
   * connected here, not from the frame: the frame applies only when its batch
   * flushes, which may be after `onDisconnected` already ran.
   */
  onConnected?: () => void;
  /**
   * A connected stream ended or failed; a resubscribe follows unless fatal.
   * Called before `cursors()` and before any backoff: flush the ingest here so
   * the store is current before the loop decides where to resume.
   */
  onDisconnected?: () => void;
  /** UNAUTHORIZED, FORBIDDEN or NOT_FOUND ended the loop (after `reportUnauthorized`). */
  onFatal?: () => void;
  subscribe: SubscribeStream;
  signal: AbortSignal;
};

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

/** Between half and the full step, so reconnecting clients spread out. */
function jittered(ms: number): number {
  return Math.round(ms / 2 + (Math.random() * ms) / 2);
}

/**
 * The page lifecycle gate: a hidden page (`pagehide`) drops its stream, and
 * the loop waits here until `pageshow` brings it back. Tests and workers have
 * no window and never pause.
 */
function createPageGate(signal: AbortSignal) {
  let paused = false;
  let attempt: AbortController | null = null;
  let resume: (() => void) | null = null;
  const onHide = () => {
    paused = true;
    attempt?.abort();
  };
  const onShow = () => {
    if (!paused) return;
    paused = false;
    resume?.();
    resume = null;
  };
  const target = typeof window === "undefined" ? null : window;
  target?.addEventListener("pagehide", onHide);
  target?.addEventListener("pageshow", onShow);
  signal.addEventListener("abort", () => attempt?.abort(), { once: true });
  return {
    get paused() {
      return paused;
    },
    /** One subscribe attempt's controller, aborted by the caller's signal or a pagehide. */
    begin(): AbortController {
      attempt = new AbortController();
      if (signal.aborted) attempt.abort();
      return attempt;
    },
    /** Resolves true once the page is shown, false when the caller's signal aborts first. */
    wait(): Promise<boolean> {
      if (!paused) return Promise.resolve(true);
      return new Promise((resolve) => {
        const onAbort = () => {
          resume = null;
          resolve(false);
        };
        resume = () => {
          signal.removeEventListener("abort", onAbort);
          resolve(true);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },
    dispose() {
      target?.removeEventListener("pagehide", onHide);
      target?.removeEventListener("pageshow", onShow);
    },
  };
}

function whenAborted(signal: AbortSignal): Promise<"aborted"> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve("aborted");
    else signal.addEventListener("abort", () => resolve("aborted"), { once: true });
  });
}

/**
 * Keep the account's event stream alive until `signal` aborts: resubscribe
 * from fresh cursors with jittered exponential backoff after a failure or
 * 45 s of silence, pause while the page is hidden, and stop on a terminal RPC
 * error, which invokes `onFatal` once.
 */
export async function connectAccountStream(options: AccountStreamOptions): Promise<void> {
  const { signal, subscribe } = options;
  const gate = createPageGate(signal);
  let retryMs = RETRY_MIN_MS;
  try {
    while (!signal.aborted) {
      if (!(await gate.wait())) return;
      const attempt = gate.begin();
      const aborted = whenAborted(attempt.signal);
      let connected = false;
      try {
        const frames = await Promise.race([
          subscribe({ cursors: options.cursors() }, { signal: attempt.signal }),
          aborted,
        ]);
        if (frames === "aborted") continue;
        const iterator = frames[Symbol.asyncIterator]();
        try {
          let pending: Promise<IteratorResult<StreamFrame>> | undefined;
          let yielded = Date.now();
          while (!attempt.signal.aborted) {
            pending ??= iterator.next();
            let timer: ReturnType<typeof setTimeout> | undefined;
            const next = await Promise.race([
              pending,
              aborted,
              new Promise<"idle">((resolve) => {
                timer = setTimeout(() => resolve("idle"), IDLE_TIMEOUT_MS);
              }),
            ]).finally(() => clearTimeout(timer));
            // Abandon the iterator, not the loop: the outer loop resubscribes or stops.
            if (next === "aborted" || next === "idle" || next.done) break;
            pending = undefined;
            retryMs = RETRY_MIN_MS;
            const frame = next.value;
            if (frame.kind === "connected") {
              connected = true;
              options.onConnected?.();
            }
            options.onFrame(frame);
            if (Date.now() - yielded >= STREAM_YIELD_MS) {
              yielded = Date.now();
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
            }
          }
        } finally {
          // Not awaited: a half-open iterator can take as long to close as it took to go quiet.
          void iterator.return?.(undefined)?.catch(() => {});
        }
      } catch (error) {
        if (!attempt.signal.aborted && isTerminalError(error)) {
          // A session that ends mid-stream never passes the RPC interceptor.
          if (error instanceof ORPCError && error.code === "UNAUTHORIZED") {
            reportUnauthorized(["events", "subscribe"]);
          }
          if (connected) options.onDisconnected?.();
          options.onFatal?.();
          return;
        }
        // Transient transport failure, or our own abort; the loop below decides.
      } finally {
        attempt.abort();
      }
      if (connected) options.onDisconnected?.();
      if (signal.aborted) return;
      // A hidden page waits at the gate instead of backing off.
      if (gate.paused) continue;
      if (!(await delay(jittered(retryMs), signal))) return;
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    }
  } finally {
    gate.dispose();
  }
}
