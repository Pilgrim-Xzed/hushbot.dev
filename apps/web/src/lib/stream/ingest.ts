import type { MessageBlock, StreamFrame } from "@hush/contracts";

/**
 * Frames arrive faster than the DOM can usefully show them. The ingest queue
 * folds adjacent frames that describe the same block and hands the store one
 * batch per animation frame, never reordering: a delta for one bot's reply is
 * never merged across another bot's frame in between.
 */

type LiveFrame = Extract<StreamFrame, { kind: "live" }>;

/** Legacy `steps` blocks carry no id and are never addressed live. */
function blockId(block: MessageBlock): string | undefined {
  return block.kind === "steps" ? undefined : block.id;
}

/** Two live frames fold into one only when they address the same block of the same reply. */
function foldsInto(last: LiveFrame, frame: LiveFrame): boolean {
  if (last.botId !== frame.botId) return false;
  const a = last.event;
  const b = frame.event;
  if (a.type !== b.type || a.runId !== b.runId) return false;
  switch (b.type) {
    case "block.delta":
      return a.type === "block.delta" && a.messageId === b.messageId && a.blockId === b.blockId;
    case "block.updated":
      return (
        a.type === "block.updated" &&
        a.messageId === b.messageId &&
        blockId(b.block) !== undefined &&
        blockId(a.block) === blockId(b.block)
      );
    case "run.live":
      return true;
    default:
      return false;
  }
}

/**
 * Append a frame to the queue, folding it into the last one when adjacent and
 * about the same block: deltas concatenate, a newer block or live snapshot
 * replaces the older. Everything else, heartbeats included, appends as it is.
 */
export function coalesce(queue: StreamFrame[], frame: StreamFrame): void {
  const last = queue[queue.length - 1];
  if (frame.kind === "live" && last?.kind === "live" && foldsInto(last, frame)) {
    const event = frame.event;
    queue[queue.length - 1] =
      event.type === "block.delta" && last.event.type === "block.delta"
        ? { ...frame, event: { ...event, delta: last.event.delta + event.delta } }
        : frame;
    return;
  }
  queue.push(frame);
}

export type Ingest = {
  push(frame: StreamFrame): void;
  /** Apply whatever is queued now, cancelling the pending flush. */
  flush(): void;
  /** Drop what is queued and schedule nothing more; later pushes are ignored. */
  dispose(): void;
};

export type IngestOptions = {
  /** Least time between two flushes; 16 ms is one frame at 60 Hz. */
  flushMs?: number;
  /** How a due flush is scheduled; an animation frame (with a timer fallback) when the page has them. */
  schedule?: (fn: () => void) => void;
};

const FLUSH_FRAME_MS = 16;

/**
 * The next animation frame, or two frames' worth of timer, whichever comes
 * first: a hidden or minimized window pauses rAF, and the queue must keep
 * draining (and the cursors moving) while nothing is painted.
 */
function nextFrame(fn: () => void): void {
  if (typeof requestAnimationFrame !== "function") {
    setTimeout(fn, 0);
    return;
  }
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    cancelAnimationFrame(handle);
    fn();
  };
  const handle = requestAnimationFrame(once);
  const timer = setTimeout(once, 2 * FLUSH_FRAME_MS);
}

/**
 * A double-buffered queue: frames land in one array while the other is being
 * applied, and a flush is scheduled at most every `flushMs` since the last.
 */
export function createIngest(
  apply: (frames: StreamFrame[]) => void,
  options: IngestOptions = {},
): Ingest {
  const flushMs = options.flushMs ?? FLUSH_FRAME_MS;
  const schedule = options.schedule ?? nextFrame;
  let queue: StreamFrame[] = [];
  let buffer: StreamFrame[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Each scheduled flush carries a ticket; a flush or dispose in between voids it.
  let ticket = 0;
  let armed = false;
  let last = 0;
  let disposed = false;

  const disarm = () => {
    ticket += 1;
    armed = false;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const flush = () => {
    disarm();
    if (queue.length === 0) return;
    const frames = queue;
    queue = buffer;
    buffer = frames;
    queue.length = 0;
    last = Date.now();
    apply(frames);
    buffer.length = 0;
  };

  return {
    push(frame) {
      if (disposed) return;
      coalesce(queue, frame);
      if (armed) return;
      armed = true;
      const id = ticket;
      const run = () => {
        if (id === ticket) flush();
      };
      const wait = Math.max(0, flushMs - (Date.now() - last));
      if (wait === 0) {
        schedule(run);
        return;
      }
      timer = setTimeout(() => {
        timer = undefined;
        schedule(run);
      }, wait);
    },
    flush,
    dispose() {
      disposed = true;
      disarm();
      queue.length = 0;
      buffer.length = 0;
    },
  };
}
