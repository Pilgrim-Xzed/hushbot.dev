import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { TokenBucket } from "./link-limits.js";

/**
 * The link between this Mac and the hush relay ("Through your Mac"): raw TLS
 * 1.3 under ALPN `hush-relay/1`, always dialed by the Mac. The relay runs the
 * other end in apps/egress; the shell cannot load that code at runtime, so
 * this is a deliberate copy, kept equal by the shared vectors in
 * link-protocol.test.ts.
 *
 * Frame: [type u8][stream u32 BE][len u16 BE][payload], at most 16384 payload
 * bytes. Stream 0 is the link itself; only the relay opens streams, numbered
 * from 1 on each connection. Each direction of a stream starts with a window
 * of credit that the receiver enforces and gives back with WINDOW frames.
 */

export const RELAY_ALPN = "hush-relay/1";
export const PROTOCOL_VERSION = 1;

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

/** Why the relay ends a link (GOAWAY). */
export const GOAWAY_REASON = { REPLACED: 1, EXPIRED: 2, SHUTDOWN: 3 } as const;

/** REFUSED codes: SOCKS5 replies (RFC 1928 section 6), passed on to the browser as they are. */
export const REFUSE = {
  GENERAL: 0x01,
  RULESET: 0x02,
  NETWORK: 0x03,
  HOST: 0x04,
  REFUSED: 0x05,
  TTL: 0x06,
} as const;

export const HEADER_BYTES = 7;
export const MAX_PAYLOAD = 16_384;
/** Each direction of each stream starts with this much credit. */
export const WINDOW_BYTES = 65_536;
/** Consumed bytes are given back once this many have piled up, or when the socket drains. */
const ACK_BYTES = WINDOW_BYTES / 4;
/** The writer stops while the link socket holds this much. */
export const WRITE_HIGH_WATER = 256 * 1024;
/** A site socket stops being read while this much of it waits to go out. */
const READ_HIGH_WATER = WINDOW_BYTES;
/** Control frames that could not be written yet; more means the relay stopped reading. */
const MAX_CONTROL_FRAMES = 4096;
/** A stream with no traffic either way for this long is reset, as the relay cuts idle tunnels. */
const IDLE_MS = 5 * 60_000;

const EMPTY = Buffer.alloc(0);

export function encodeFrame(type: number, stream: number, payload: Uint8Array = EMPTY): Buffer {
  if (payload.length > MAX_PAYLOAD) throw new RangeError("frame payload too large");
  const out = Buffer.allocUnsafe(HEADER_BYTES + payload.length);
  out.writeUInt8(type, 0);
  out.writeUInt32BE(stream, 1);
  out.writeUInt16BE(payload.length, 5);
  out.set(payload, HEADER_BYTES);
  return out;
}

/** What proves a link: issued by the API for this install, held in memory only. */
export type LinkCredentials = { link: string; exp: number; password: string };

export function encodeHello(credentials: LinkCredentials): Buffer {
  const { link, exp, password } = credentials;
  const hello = { v: PROTOCOL_VERSION, link, exp, password };
  return encodeFrame(FRAME.HELLO, 0, Buffer.from(JSON.stringify(hello)));
}

/** Fresh credentials for a live link: its deadline moves without dropping a stream. */
export function encodeReauth(credentials: Omit<LinkCredentials, "link">): Buffer {
  const { exp, password } = credentials;
  return encodeFrame(FRAME.REAUTH, 0, Buffer.from(JSON.stringify({ exp, password })));
}

export function encodeWindow(stream: number, credit: number): Buffer {
  const payload = Buffer.allocUnsafe(4);
  payload.writeUInt32BE(credit, 0);
  return encodeFrame(FRAME.WINDOW, stream, payload);
}

export function encodeRefused(stream: number, code: number): Buffer {
  return encodeFrame(FRAME.REFUSED, stream, Buffer.from([code]));
}

export type Frame = { type: number; stream: number; payload: Buffer };

/**
 * Splits the link's byte stream into frames. Returns null, and keeps
 * returning it, once a header claims more than MAX_PAYLOAD.
 */
export function createFrameReader(): (chunk: Buffer) => Frame[] | null {
  let pending: Buffer = EMPTY;
  let broken = false;
  return (chunk) => {
    if (broken) return null;
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    const frames: Frame[] = [];
    let offset = 0;
    while (pending.length - offset >= HEADER_BYTES) {
      const length = pending.readUInt16BE(offset + 5);
      if (length > MAX_PAYLOAD) {
        broken = true;
        pending = EMPTY;
        return null;
      }
      const end = offset + HEADER_BYTES + length;
      if (pending.length < end) break;
      frames.push({
        type: pending.readUInt8(offset),
        stream: pending.readUInt32BE(offset + 1),
        payload: pending.subarray(offset + HEADER_BYTES, end),
      });
      offset = end;
    }
    pending = offset === pending.length ? EMPTY : pending.subarray(offset);
    return frames;
  };
}

export type Destination = {
  /** 1 IPv4, 3 a name this Mac resolves, 4 IPv6. */
  atyp: 1 | 3 | 4;
  /** A dotted IPv4, an uncompressed IPv6, or a hostname. */
  host: string;
  port: number;
};

const HOSTNAME =
  /^[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9_])?(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9_])?)*\.?$/;

/** An OPEN payload: the SOCKS5 address exactly as the browser sent it, or null. */
export function decodeDestination(payload: Buffer): Destination | null {
  const atyp = payload[0];
  if (atyp === 1 && payload.length === 7) {
    const host = Array.from(payload.subarray(1, 5)).join(".");
    return { atyp, host, port: payload.readUInt16BE(5) };
  }
  if (atyp === 4 && payload.length === 19) {
    const groups: string[] = [];
    for (let i = 1; i < 17; i += 2) groups.push(payload.readUInt16BE(i).toString(16));
    return { atyp, host: groups.join(":"), port: payload.readUInt16BE(17) };
  }
  if (atyp === 3 && payload.length >= 2) {
    const length = payload[1] ?? 0;
    if (length === 0 || payload.length !== 4 + length) return null;
    const host = payload.subarray(2, 2 + length).toString("latin1");
    if (!HOSTNAME.test(host)) return null;
    return { atyp, host, port: payload.readUInt16BE(2 + length) };
  }
  return null;
}

/** A name as a SOCKS5 address ([3][len][name][port]); what the relay forwards in OPEN. */
export function encodeNameDestination(host: string, port: number): Buffer {
  const name = Buffer.from(host, "latin1");
  const out = Buffer.allocUnsafe(4 + name.length);
  out.writeUInt8(3, 0);
  out.writeUInt8(name.length, 1);
  name.copy(out, 2);
  out.writeUInt16BE(port, 2 + name.length);
  return out;
}

export interface MuxOptions {
  /** The link's TLS socket. */
  socket: Duplex;
  /** Paces this side's DATA bytes: what the bot downloads, sent up to the relay. */
  toRelay: TokenBucket;
  /** Paces the relay's bytes written to sites: what the bot uploads. */
  toSite: TokenBucket;
  /** The peer broke flow control twice, or stopped reading: drop the link. */
  onViolation(): void;
}

export interface Mux {
  /** Streams held: dialing, open or closing. */
  readonly size: number;
  has(id: number): boolean;
  /** A stream the relay opened that is still dialing; `abort` runs if it is reset first. */
  open(id: number, abort: () => void): void;
  /** The dial succeeded: OPENED, then bytes flow. False when the stream is already gone. */
  attach(id: number, socket: Socket): boolean;
  /** The dial failed: REFUSED with the SOCKS reply code. */
  refuse(id: number, code: number): void;
  /** A DATA, WINDOW, CLOSE or RESET frame from the relay. */
  receive(frame: Frame): void;
  /** Queues a frame ahead of every DATA frame. */
  control(frame: Buffer): void;
  /** The link is gone, and every stream with it. */
  destroy(): void;
}

type Stream = {
  id: number;
  socket: Socket | null;
  abort: (() => void) | null;
  /** Bytes this side may still send. */
  credit: number;
  /** Bytes read from the socket, waiting for credit or for the writer. */
  queue: Buffer[];
  queued: number;
  /** Bytes from the relay waiting for the toSite bucket, oldest first. */
  outbound: Buffer[];
  /** Bytes received and not yet given back... */
  received: number;
  /** ...of which the socket has taken this many. */
  consumed: number;
  /** Written while the socket was full; consumed on its drain. */
  held: number;
  /** The socket ended cleanly: CLOSE follows the last queued byte. */
  ended: boolean;
  closeSent: boolean;
  peerClosed: boolean;
  failed: boolean;
};

/**
 * Streams over one link. The writer sends control frames first, then DATA
 * round-robin across streams with credit, and writes only while the socket
 * holds less than WRITE_HIGH_WATER, so one busy stream never starves the
 * others and the link's memory stays bounded. Inbound credit is enforced:
 * more than a window plus one frame unacknowledged resets the stream, twice
 * drops the link. Both directions leave through the owner's uplink, so both
 * are paced: DATA to the relay by `toRelay`, and the relay's bytes to sites
 * by `toSite`, which holds them (and so their WINDOW credit) until it allows.
 */
export function createMux(options: MuxOptions): Mux {
  const { socket: link, toRelay, toSite, onViolation } = options;
  const streams = new Map<number, Stream>();
  const control: Buffer[] = [];
  /** Streams with bytes and credit, in round-robin order. */
  const ready = new Set<Stream>();
  /** Streams with the relay's bytes waiting for their site, in round-robin order. */
  const sending = new Set<Stream>();
  let overruns = 0;
  let flushing = false;
  let waitingDrain = false;
  let pace: ReturnType<typeof setTimeout> | undefined;
  let sitePace: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  const enqueue = (frame: Buffer): void => {
    if (destroyed) return;
    control.push(frame);
    if (control.length > MAX_CONTROL_FRAMES) {
      onViolation();
      return;
    }
    flush();
  };

  /** The next `size` queued bytes of a stream as one buffer. */
  const take = (stream: Stream, size: number): Buffer => {
    const parts: Buffer[] = [];
    let left = size;
    while (left > 0) {
      const head = stream.queue[0];
      if (!head) break;
      if (head.length <= left) {
        parts.push(head);
        stream.queue.shift();
        left -= head.length;
      } else {
        parts.push(head.subarray(0, left));
        stream.queue[0] = head.subarray(left);
        left = 0;
      }
    }
    stream.queued -= size;
    return parts.length === 1 && parts[0] ? parts[0] : Buffer.concat(parts, size);
  };

  /** Both sides closed and every byte delivered: the stream is done. */
  const settle = (stream: Stream): void => {
    if (stream.closeSent && stream.peerClosed && stream.outbound.length === 0) forget(stream);
  };

  const sendClose = (stream: Stream): void => {
    stream.closeSent = true;
    control.push(encodeFrame(FRAME.CLOSE, stream.id));
    settle(stream);
  };

  function flush(): void {
    if (flushing || destroyed) return;
    flushing = true;
    try {
      while (!link.destroyed && link.writableLength < WRITE_HIGH_WATER) {
        const frame = control.shift();
        if (frame) {
          link.write(frame);
          continue;
        }
        const stream = ready.values().next().value;
        if (!stream) return;
        const size = Math.min(stream.queued, stream.credit, MAX_PAYLOAD);
        if (!toRelay.take(size)) {
          pace ??= setTimeout(
            () => {
              pace = undefined;
              flush();
            },
            Math.max(1, toRelay.waitMs(size)),
          );
          return;
        }
        link.write(encodeFrame(FRAME.DATA, stream.id, take(stream, size)));
        stream.credit -= size;
        ready.delete(stream);
        if (stream.queued > 0 && stream.credit > 0) ready.add(stream);
        if (stream.queued < READ_HIGH_WATER) stream.socket?.resume();
        if (stream.queued === 0 && stream.ended && !stream.closeSent) sendClose(stream);
      }
      if (!link.destroyed && !waitingDrain) {
        waitingDrain = true;
        link.once("drain", () => {
          waitingDrain = false;
          flush();
        });
      }
    } finally {
      flushing = false;
    }
  }

  function forget(stream: Stream): void {
    if (streams.get(stream.id) === stream) streams.delete(stream.id);
    ready.delete(stream);
    sending.delete(stream);
    stream.queue = [];
    stream.queued = 0;
    stream.outbound = [];
  }

  /** Ends a stream at once; `notify` tells the relay. */
  function drop(stream: Stream, notify: boolean): void {
    forget(stream);
    if (notify) enqueue(encodeFrame(FRAME.RESET, stream.id));
    stream.abort?.();
    stream.socket?.destroy();
  }

  const acknowledge = (stream: Stream): void => {
    if (stream.consumed === 0 || streams.get(stream.id) !== stream) return;
    const credit = stream.consumed;
    stream.received -= credit;
    stream.consumed = 0;
    enqueue(encodeWindow(stream.id, credit));
  };

  function onData(stream: Stream, payload: Buffer): void {
    const socket = stream.socket;
    // DATA before OPENED or after CLOSE breaks the protocol.
    if (!socket || stream.peerClosed) {
      drop(stream, true);
      return;
    }
    stream.received += payload.length;
    if (stream.received > WINDOW_BYTES + MAX_PAYLOAD) {
      drop(stream, true);
      overruns += 1;
      if (overruns > 1) onViolation();
      return;
    }
    if (payload.length === 0) return;
    stream.outbound.push(payload);
    sending.add(stream);
    send();
  }

  /**
   * Writes the relay's bytes to their sites, a frame at a time round-robin,
   * as fast as `toSite` allows. A byte is given back to the relay only once
   * written, so a held byte holds its credit and the relay's sending slows
   * to the bucket's rate, the first window included.
   */
  function send(): void {
    if (destroyed || sitePace) return;
    for (;;) {
      const stream: Stream | undefined = sending.values().next().value;
      if (!stream) return;
      const chunk = stream.outbound[0];
      const socket = stream.socket;
      if (!chunk || !socket) {
        sending.delete(stream);
        continue;
      }
      if (!toSite.take(chunk.length)) {
        sitePace = setTimeout(
          () => {
            sitePace = undefined;
            send();
          },
          Math.max(1, toSite.waitMs(chunk.length)),
        );
        return;
      }
      stream.outbound.shift();
      sending.delete(stream);
      if (stream.outbound.length > 0) sending.add(stream);
      const flowing = socket.write(chunk);
      if (flowing && stream.held === 0) {
        stream.consumed += chunk.length;
        if (stream.consumed >= ACK_BYTES) acknowledge(stream);
      } else {
        stream.held += chunk.length;
      }
      if (stream.outbound.length === 0 && stream.peerClosed) {
        socket.end();
        settle(stream);
      }
    }
  }

  function wire(stream: Stream, socket: Socket): void {
    const live = (): boolean => streams.get(stream.id) === stream;
    socket.on("data", (chunk: Buffer) => {
      if (!live()) return;
      stream.queue.push(chunk);
      stream.queued += chunk.length;
      if (stream.queued >= READ_HIGH_WATER) socket.pause();
      if (stream.credit > 0) ready.add(stream);
      flush();
    });
    socket.on("end", () => {
      if (!live()) return;
      stream.ended = true;
      if (stream.queued === 0 && !stream.closeSent) {
        sendClose(stream);
        flush();
      }
    });
    socket.on("drain", () => {
      if (!live() || stream.held === 0) return;
      stream.consumed += stream.held;
      stream.held = 0;
      acknowledge(stream);
    });
    socket.on("error", () => {
      stream.failed = true;
    });
    // A clean close may still owe the relay queued bytes and a CLOSE; anything else resets.
    socket.on("close", () => {
      if (live() && (stream.failed || !stream.ended)) drop(stream, true);
    });
    socket.setTimeout(IDLE_MS, () => socket.destroy());
  }

  return {
    get size() {
      return streams.size;
    },
    has: (id) => streams.has(id),
    open(id, abort) {
      if (destroyed || streams.has(id)) return;
      streams.set(id, {
        id,
        socket: null,
        abort,
        credit: WINDOW_BYTES,
        queue: [],
        queued: 0,
        outbound: [],
        received: 0,
        consumed: 0,
        held: 0,
        ended: false,
        closeSent: false,
        peerClosed: false,
        failed: false,
      });
    },
    attach(id, socket) {
      const stream = streams.get(id);
      if (destroyed || !stream || stream.socket) return false;
      stream.socket = socket;
      stream.abort = null;
      enqueue(encodeFrame(FRAME.OPENED, id));
      wire(stream, socket);
      return true;
    },
    refuse(id, code) {
      const stream = streams.get(id);
      if (!stream || stream.socket) return;
      forget(stream);
      enqueue(encodeRefused(id, code));
    },
    receive(frame) {
      const stream = streams.get(frame.stream);
      switch (frame.type) {
        case FRAME.DATA:
          if (stream) onData(stream, frame.payload);
          return;
        case FRAME.WINDOW: {
          if (frame.payload.length !== 4) {
            onViolation();
            return;
          }
          if (!stream) return;
          stream.credit = Math.min(stream.credit + frame.payload.readUInt32BE(0), WINDOW_BYTES);
          if (stream.queued > 0 && stream.credit > 0) {
            ready.add(stream);
            flush();
          }
          return;
        }
        case FRAME.CLOSE: {
          if (!stream || stream.peerClosed) return;
          if (!stream.socket) {
            drop(stream, true);
            return;
          }
          stream.peerClosed = true;
          // Bytes still waiting for the bucket go first; send() ends the socket after them.
          if (stream.outbound.length === 0) stream.socket.end();
          settle(stream);
          return;
        }
        case FRAME.RESET:
          if (stream) drop(stream, false);
          return;
      }
    },
    control: enqueue,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(pace);
      clearTimeout(sitePace);
      control.length = 0;
      for (const stream of [...streams.values()]) drop(stream, false);
    },
  };
}
