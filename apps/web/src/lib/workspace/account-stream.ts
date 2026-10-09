import type { StreamCursors, StreamFrame } from "@hush/contracts";
import { STREAM_CURSORS_MAX } from "@hush/contracts";
import type { Accessor } from "solid-js";
import { createSignal, onCleanup } from "solid-js";
import { rpc } from "../rpc";
import type { SubscribeStream } from "../stream";
import { connectAccountStream, createIngest } from "../stream";
import type { WorkspaceStore } from "../workspace-store";

/**
 * Where each known chat resumes: its highest applied seq. A bot absent here
 * gets no replay; its history arrives with `chat.get` when it is opened. A
 * chat that has applied nothing durable yet has nothing to resume, and the
 * server takes at most STREAM_CURSORS_MAX bots: beyond that the most recently
 * active ones (the highest seqs) keep their replay.
 */
export function cursorsOf(chats: Readonly<Record<string, { cursor: number }>>): StreamCursors {
  const known = Object.entries(chats)
    .filter(([, chat]) => chat.cursor > 0)
    .sort(([, a], [, b]) => b.cursor - a.cursor)
    .slice(0, STREAM_CURSORS_MAX);
  const cursors: StreamCursors = {};
  for (const [botId, chat] of known) cursors[botId] = chat.cursor;
  return cursors;
}

export type AccountStreamOptions = {
  store: WorkspaceStore;
  /** Every frame as it arrives, before it is queued for the store. */
  onFrame?: (frame: StreamFrame) => void;
  /** The server's `connected` frame arrived again after a drop: a chance to heal. */
  onReconnected?: () => void;
  /** The stream ended for good (UNAUTHORIZED, FORBIDDEN, NOT_FOUND). */
  onFatal?: () => void;
  /** Injectable for tests; `rpc.events.subscribe` otherwise. */
  subscribe?: SubscribeStream;
};

export type AccountStream = {
  /** Connect after the first paint; later calls do nothing. */
  start(): void;
  /** Connect again after a fatal end; nothing happens while the stream is alive. */
  retry(): void;
  /** Apply what the ingest queue holds right now. */
  flush(): void;
  /** The stream ended with a terminal error and waits for `retry`. */
  failed: Accessor<boolean>;
};

function afterFirstFrame(fn: () => void): void {
  const frame =
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (callback: () => void) => setTimeout(callback, 0);
  frame(() => setTimeout(fn, 0));
}

/**
 * The one event stream of a signed-in workspace: every owned bot's durable
 * and live events, batched into the store once per animation frame. It is
 * owned by the Solid scope that creates it and aborts with it.
 */
export function createAccountStream(options: AccountStreamOptions): AccountStream {
  const subscribe: SubscribeStream =
    options.subscribe ?? ((input, settings) => rpc.events.subscribe(input, settings));
  const ingest = createIngest((frames) => options.store.apply(frames));
  const [failed, setFailed] = createSignal(false);
  let controller: AbortController | null = null;
  let disposed = false;
  let started = false;
  // The first-frame start has run; until then a retry has nothing to revive.
  let armed = false;
  let connections = 0;

  const connect = () => {
    if (disposed || controller) return;
    const attempt = new AbortController();
    controller = attempt;
    setFailed(false);
    void connectAccountStream({
      cursors: () => cursorsOf(options.store.state.chats),
      onFrame: (frame) => {
        options.onFrame?.(frame);
        ingest.push(frame);
      },
      onConnected: () => {
        connections += 1;
        options.store.setConnected(true);
        if (connections > 1) options.onReconnected?.();
      },
      onDisconnected: () => options.store.setConnected(false),
      onFatal: () => {
        if (controller === attempt) controller = null;
        setFailed(true);
        options.onFatal?.();
      },
      subscribe,
      signal: attempt.signal,
    });
  };

  onCleanup(() => {
    disposed = true;
    controller?.abort();
    controller = null;
    ingest.dispose();
  });

  return {
    start() {
      if (started) return;
      started = true;
      afterFirstFrame(() => {
        armed = true;
        connect();
      });
    },
    retry() {
      if (!armed || controller) return;
      connect();
    },
    flush: () => ingest.flush(),
    failed,
  };
}
