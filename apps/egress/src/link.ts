import type { Duplex } from "node:stream";
import { ProtocolError, REPLY } from "./socks.js";

/**
 * The owner-link protocol (ALPN hush-relay/1): the owner's desktop dials out
 * to the relay over TLS, and every CONNECT a sandbox sends for that owner's
 * link becomes one stream on that one connection. A frame is
 * [type u8][stream u32 BE][len u16 BE][payload]; stream 0 is the link itself,
 * and only the relay opens streams. apps/desktop keeps its own copy of this
 * codec, pinned to this one by shared test vectors.
 */
export const FRAME = {
  HELLO: 1,
  WELCOME: 2,
  OPEN: 3,
  OPENED: 4,
  REFUSED: 5,
  DATA: 6,
  WINDOW: 7,
  CLOSE: 8,
  RESET: 9,
  GOAWAY: 10,
  PING: 11,
  PONG: 12,
  REAUTH: 13,
} as const;

/** Why the relay ends a link: GOAWAY's one payload byte. */
export const GOAWAY = {
  /** A newer connection proved the same link id; the desktop stops reconnecting. */
  REPLACED: 1,
  EXPIRED: 2,
  SHUTDOWN: 3,
} as const;

export const HEADER_BYTES = 7;
export const MAX_PAYLOAD = 16_384;
const MAX_STREAM_ID = 0xffff_ffff;
/** The most one write to the link socket carries; frames wait in the writer meanwhile. */
const WRITE_BATCH = 256 * 1024;
/** How long a peer has to close its side after GOAWAY. */
const LINGER_MS = 2_000;
const EMPTY = Buffer.alloc(0);

/** Frames that may still arrive for a stream this side already dropped. */
const STREAM_TYPES: ReadonlySet<number> = new Set([
  FRAME.OPENED,
  FRAME.REFUSED,
  FRAME.DATA,
  FRAME.WINDOW,
  FRAME.CLOSE,
  FRAME.RESET,
]);

export interface Frame {
  type: number;
  stream: number;
  payload: Buffer;
}

export function encodeFrame(type: number, stream: number, payload: Buffer = EMPTY): Buffer {
  if (payload.length > MAX_PAYLOAD) throw new RangeError("frame payload too large");
  const out = Buffer.allocUnsafe(HEADER_BYTES + payload.length);
  out[0] = type;
  out.writeUInt32BE(stream, 1);
  out.writeUInt16BE(payload.length, 5);
  payload.copy(out, HEADER_BYTES);
  return out;
}

export interface FrameReader {
  push(chunk: Buffer): void;
  /** The next whole frame, or null until more bytes arrive; throws on an oversized one. */
  next(): Frame | null;
}

/** Chunks are kept as they arrived and copied only when a frame spans them. */
export function createFrameReader(): FrameReader {
  const chunks: Buffer[] = [];
  let length = 0;
  const peek = (n: number): Buffer => {
    const first = chunks[0] ?? EMPTY;
    if (first.length >= n) return first.subarray(0, n);
    // Join what has arrived into one chunk, so later peeks read it directly instead of
    // walking every pending chunk again (quadratic when the wire arrives in tiny pieces).
    const joined = Buffer.concat(chunks);
    chunks.length = 0;
    chunks.push(joined);
    return joined.subarray(0, n);
  };
  const skip = (n: number): void => {
    length -= n;
    while (n > 0) {
      const first = chunks[0] ?? EMPTY;
      if (first.length <= n) {
        chunks.shift();
        n -= first.length;
      } else {
        chunks[0] = first.subarray(n);
        n = 0;
      }
    }
  };
  return {
    push(chunk) {
      if (chunk.length === 0) return;
      chunks.push(chunk);
      length += chunk.length;
    },
    next() {
      if (length < HEADER_BYTES) return null;
      const header = peek(HEADER_BYTES);
      const size = header.readUInt16BE(5);
      if (size > MAX_PAYLOAD) throw new ProtocolError("frame size");
      if (length < HEADER_BYTES + size) return null;
      const frame = peek(HEADER_BYTES + size);
      skip(HEADER_BYTES + size);
      return {
        type: header[0] ?? 0,
        stream: header.readUInt32BE(1),
        payload: frame.subarray(HEADER_BYTES),
      };
    },
  };
}

/** Bytes added in pieces and taken whole. */
interface Bytes {
  readonly length: number;
  push(chunk: Buffer): void;
  /** Everything added so far, after which it is empty. */
  take(): Buffer;
}

/**
 * Pieces are copied into one buffer that grows as it fills (doubling, then a
 * frame at a time), so a flood of tiny frames costs its bytes and at most a
 * frame's worth of slack, never an object per frame.
 */
function createBytes(): Bytes {
  let buffer = EMPTY;
  let length = 0;
  return {
    get length() {
      return length;
    },
    push(chunk) {
      const needed = length + chunk.length;
      if (needed > buffer.length) {
        const grown = Buffer.allocUnsafe(
          Math.max(needed, 256, Math.min(buffer.length * 2, needed + MAX_PAYLOAD)),
        );
        buffer.copy(grown, 0, 0, length);
        buffer = grown;
      }
      chunk.copy(buffer, length);
      length += chunk.length;
    },
    take() {
      const out = buffer.subarray(0, length);
      buffer = EMPTY;
      length = 0;
      return out;
    },
  };
}

/** A stream the desktop OPENED, waiting for the client it belongs to. */
export interface LinkStream {
  /** Binds the client once it has its reply; `early` is what it sent behind its request. */
  attach(socket: Duplex, early: Buffer): void;
  /** Gives the stream up: the client left before it could attach. */
  reset(): void;
}

export interface MuxOptions {
  /** Each direction's starting credit per stream. */
  window: number;
  maxStreams: number;
  /** Control frames the link may queue behind a peer that is not reading. */
  queueBytes: number;
  openTimeoutMs: number;
  /** A stream-0 frame the mux does not answer itself; false is a protocol error. */
  onLinkFrame(frame: Frame): boolean;
  /** The link's socket closed, however it ended. */
  onClose(): void;
}

export interface Mux {
  /** A stream to a SOCKS address once the desktop OPENED it, or the SOCKS reply refusing it. */
  open(address: Buffer, signal: AbortSignal): Promise<LinkStream | number>;
  /** A frame on stream 0, ahead of any DATA. */
  send(type: number, payload?: Buffer): void;
  /** Says why, then ends the link; every stream goes with it. */
  goaway(reason: number): void;
  destroy(): void;
}

interface Stream {
  id: number;
  /** Set while OPEN waits for its answer. */
  settle: ((outcome: LinkStream | number) => void) | null;
  /** The client, once attached. */
  socket: Duplex | null;
  // Client to desktop.
  credit: number;
  pending: Buffer[];
  pendingBytes: number;
  /** The client ended: CLOSE follows its last DATA. */
  ended: boolean;
  sentClose: boolean;
  // Desktop to client.
  /** Received and not yet acknowledged. */
  unacked: number;
  /** Delivered and gone from the client's buffer, to acknowledge. */
  consumed: number;
  /** Received and not yet handed to the client: before it attached, or while a write is out. */
  waiting: Bytes;
  /** A write to the client has not completed. */
  writing: boolean;
  gotClose: boolean;
}

/**
 * Streams over one authenticated link socket. Credit is per stream and
 * direction: this side sends DATA only while it has credit, and a peer that
 * sends more than a window and a frame beyond what was acknowledged loses the
 * stream (a second time, the link). The writer puts control frames first,
 * then DATA round-robin across streams, in one write of at most WRITE_BATCH
 * bytes at a time; each client is paused while its stream has bytes waiting,
 * so a link buffers at most one read per stream. Each client likewise gets
 * one write at a time, so however small the peer makes its frames, what a
 * link holds is its bytes, not a write or an object per frame.
 */
export function createMux(socket: Duplex, reader: FrameReader, options: MuxOptions): Mux {
  const { window } = options;
  const streams = new Map<number, Stream>();
  /** Streams with a DATA or CLOSE frame to write, in turn order. */
  const ready = new Set<Stream>();
  const control = createBytes();
  /** A write to the link socket has not completed. */
  let writing = false;
  let nextId = 1;
  let overruns = 0;
  let closed = false;

  const live = (stream: Stream): boolean => streams.get(stream.id) === stream;

  const forget = (stream: Stream): void => {
    streams.delete(stream.id);
    ready.delete(stream);
  };

  const settle = (stream: Stream, outcome: LinkStream | number): void => {
    const done = stream.settle;
    stream.settle = null;
    done?.(outcome);
  };

  /** Ends every stream now: opening ones as 0x03, open ones by cutting their client. */
  const abandon = (): void => {
    closed = true;
    const gone = [...streams.values()];
    streams.clear();
    ready.clear();
    control.take();
    for (const stream of gone) {
      if (stream.settle) settle(stream, REPLY.NETWORK);
      else stream.socket?.destroy();
    }
  };

  const destroy = (): void => {
    abandon();
    socket.destroy();
  };

  const take = (stream: Stream, size: number): Buffer => {
    const parts: Buffer[] = [];
    let left = size;
    while (left > 0) {
      const first = stream.pending[0] ?? EMPTY;
      if (first.length <= left) {
        stream.pending.shift();
        parts.push(first);
        left -= first.length;
      } else {
        parts.push(first.subarray(0, left));
        stream.pending[0] = first.subarray(left);
        left = 0;
      }
    }
    stream.pendingBytes -= size;
    return parts.length === 1 ? (parts[0] ?? EMPTY) : Buffer.concat(parts, size);
  };

  const isReady = (stream: Stream): boolean =>
    stream.socket !== null &&
    (stream.pendingBytes > 0 ? stream.credit > 0 : stream.ended && !stream.sentClose);

  const schedule = (stream: Stream): void => {
    if (live(stream) && isReady(stream)) ready.add(stream);
    else ready.delete(stream);
  };

  /** One DATA frame, or the CLOSE behind the last one; the stream goes to the back of the turn. */
  const frameFrom = (stream: Stream): Buffer => {
    ready.delete(stream);
    let frame: Buffer;
    if (stream.pendingBytes > 0) {
      const size = Math.min(MAX_PAYLOAD, stream.credit, stream.pendingBytes);
      stream.credit -= size;
      frame = encodeFrame(FRAME.DATA, stream.id, take(stream, size));
      if (stream.pendingBytes === 0) stream.socket?.resume();
    } else {
      stream.sentClose = true;
      frame = encodeFrame(FRAME.CLOSE, stream.id);
      if (stream.gotClose) forget(stream);
    }
    schedule(stream);
    return frame;
  };

  /** Writes what is waiting, control frames first, once the last write has completed. */
  const flush = (): void => {
    if (closed || writing) return;
    const parts: Buffer[] = [];
    let size = control.length;
    if (size > 0) parts.push(control.take());
    while (size < WRITE_BATCH) {
      const stream = ready.values().next().value;
      if (!stream) break;
      const frame = frameFrom(stream);
      parts.push(frame);
      size += frame.length;
    }
    if (size === 0) return;
    writing = true;
    socket.write(parts.length === 1 ? (parts[0] ?? EMPTY) : Buffer.concat(parts, size), (error) => {
      writing = false;
      // A failed write ends the socket, and its close abandons the rest.
      if (!error) flush();
    });
  };

  const queue = (frame: Buffer): void => {
    if (closed) return;
    control.push(frame);
    flush();
    // A peer that makes this side answer but never reads is cut, not buffered for.
    if (control.length > options.queueBytes) destroy();
  };

  /** Drops a stream and cuts its client; the desktop hears RESET unless it sent one. */
  const reset = (stream: Stream, tell: boolean): void => {
    if (!live(stream)) return;
    forget(stream);
    stream.pending = [];
    stream.pendingBytes = 0;
    stream.waiting.take();
    if (tell) queue(encodeFrame(FRAME.RESET, stream.id));
    stream.socket?.destroy();
  };

  const overrun = (stream: Stream): void => {
    reset(stream, true);
    overruns += 1;
    if (overruns > 1) destroy();
  };

  const acknowledge = (stream: Stream): void => {
    if (stream.consumed === 0 || !live(stream)) return;
    const credit = Buffer.allocUnsafe(4);
    credit.writeUInt32BE(stream.consumed);
    stream.unacked -= stream.consumed;
    stream.consumed = 0;
    queue(encodeFrame(FRAME.WINDOW, stream.id, credit));
  };

  /**
   * Hands the client one write at a time; what arrives meanwhile waits, and
   * goes in the next. Credit goes back once a write completes, in batches: a
   * quarter window consumed, or at once for a client that had filled up. A
   * stream already forgotten after both CLOSEs still gets what waits, then
   * its end; a reset one has nothing left and a destroyed client.
   */
  const hand = (stream: Stream, client: Duplex, bytes: Buffer): void => {
    stream.writing = true;
    const room = client.write(bytes, (error) => {
      stream.writing = false;
      if (error) return;
      stream.consumed += bytes.length;
      if (!room || stream.consumed >= window / 4) acknowledge(stream);
      pump(stream);
    });
  };

  const pump = (stream: Stream): void => {
    const client = stream.socket;
    if (!client || stream.writing || client.destroyed) return;
    if (stream.waiting.length > 0) hand(stream, client, stream.waiting.take());
    else if (stream.gotClose) client.end();
  };

  const deliver = (stream: Stream, payload: Buffer): void => {
    const client = stream.socket;
    if (client && !stream.writing && stream.waiting.length === 0) hand(stream, client, payload);
    else stream.waiting.push(payload);
  };

  const attach = (stream: Stream, client: Duplex, early: Buffer): void => {
    if (closed || !live(stream)) {
      client.destroy();
      return;
    }
    stream.socket = client;
    client.on("error", () => client.destroy());
    pump(stream);
    const send = (chunk: Buffer): void => {
      if (!live(stream)) return;
      stream.pending.push(chunk);
      stream.pendingBytes += chunk.length;
      schedule(stream);
      flush();
      if (stream.pendingBytes > 0) client.pause();
    };
    client.on("data", send);
    client.on("end", () => {
      if (!live(stream)) return;
      stream.ended = true;
      schedule(stream);
      flush();
    });
    // Closing before both sides ended is an abort; after, the CLOSE still owed goes out.
    client.on("close", () => {
      if (!(stream.ended && stream.gotClose)) reset(stream, true);
    });
    if (early.length > 0) send(early);
    if (stream.pendingBytes === 0) client.resume();
  };

  const handle = (stream: Stream): LinkStream => ({
    attach: (client, early) => attach(stream, client, early),
    reset: () => reset(stream, true),
  });

  /** Applies one frame from the desktop; false is a protocol error, which drops the link. */
  const apply = (frame: Frame): boolean => {
    const { type, stream: id, payload } = frame;
    if (id === 0) {
      if (type === FRAME.PING) {
        if (payload.length !== 8) return false;
        queue(encodeFrame(FRAME.PONG, 0, payload));
        return true;
      }
      if (type === FRAME.PONG) return payload.length === 8;
      return options.onLinkFrame(frame);
    }
    // Only this side opens streams.
    if (id >= nextId) return false;
    const stream = streams.get(id);
    // Late frames for a stream already dropped; the desktop has its RESET.
    if (!stream) return STREAM_TYPES.has(type);
    switch (type) {
      case FRAME.OPENED:
        if (!stream.settle || payload.length !== 0) return false;
        settle(stream, handle(stream));
        return true;
      case FRAME.REFUSED: {
        if (!stream.settle || payload.length !== 1) return false;
        const code = payload[0] ?? 0;
        forget(stream);
        // Never 0x00: a refusal must not read as success.
        settle(stream, code >= 1 && code <= 8 ? code : REPLY.GENERAL);
        return true;
      }
      case FRAME.DATA:
        if (stream.settle || stream.gotClose) return false;
        stream.unacked += payload.length;
        if (stream.unacked > window + MAX_PAYLOAD) overrun(stream);
        else deliver(stream, payload);
        return true;
      case FRAME.WINDOW:
        if (stream.settle || payload.length !== 4) return false;
        stream.credit += payload.readUInt32BE(0);
        // Credit beyond the window acknowledges bytes never sent.
        if (stream.credit > window) overrun(stream);
        else {
          schedule(stream);
          flush();
        }
        return true;
      case FRAME.CLOSE:
        if (stream.settle || payload.length !== 0) return false;
        if (stream.gotClose) return true;
        stream.gotClose = true;
        // The client ends once what waits for it is written.
        pump(stream);
        if (stream.sentClose) forget(stream);
        return true;
      case FRAME.RESET:
        if (stream.settle) {
          forget(stream);
          settle(stream, REPLY.GENERAL);
        } else reset(stream, false);
        return true;
      default:
        return false;
    }
  };

  const read = (): void => {
    try {
      for (let frame = reader.next(); frame && !closed; frame = reader.next()) {
        if (!apply(frame)) {
          destroy();
          return;
        }
      }
    } catch {
      destroy();
    }
  };

  socket.on("data", (chunk: Buffer) => {
    // After GOAWAY the socket stays readable while it lingers; what its peer
    // sends then is dropped, never held.
    if (closed) return;
    reader.push(chunk);
    read();
  });
  socket.on("end", destroy);
  socket.on("error", destroy);
  socket.once("close", () => {
    abandon();
    options.onClose();
  });
  // Frames that came in right behind the HELLO.
  read();

  return {
    open(address, signal) {
      if (closed) return Promise.resolve(REPLY.NETWORK);
      if (signal.aborted || streams.size >= options.maxStreams || nextId > MAX_STREAM_ID) {
        return Promise.resolve(REPLY.GENERAL);
      }
      const stream: Stream = {
        id: nextId,
        settle: null,
        socket: null,
        credit: window,
        pending: [],
        pendingBytes: 0,
        ended: false,
        sentClose: false,
        unacked: 0,
        consumed: 0,
        waiting: createBytes(),
        writing: false,
        gotClose: false,
      };
      nextId += 1;
      streams.set(stream.id, stream);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          reset(stream, true);
          settle(stream, REPLY.TTL);
        }, options.openTimeoutMs);
        timer.unref();
        const onAbort = (): void => {
          reset(stream, true);
          settle(stream, REPLY.GENERAL);
        };
        stream.settle = (outcome) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          resolve(outcome);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        queue(encodeFrame(FRAME.OPEN, stream.id, address));
      });
    },
    send(type, payload) {
      queue(encodeFrame(type, 0, payload));
    },
    goaway(reason) {
      if (closed) return;
      abandon();
      socket.end(encodeFrame(FRAME.GOAWAY, 0, Buffer.from([reason])));
      setTimeout(() => socket.destroy(), LINGER_MS).unref();
    },
    destroy,
  };
}
