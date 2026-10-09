import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { createDesktopCheck } from "./auth.js";
import type { Limits } from "./limits.js";
import { createLinkLimiter } from "./limits.js";
import type { Frame, FrameReader, LinkStream, Mux } from "./link.js";
import { createFrameReader, createMux, encodeFrame, FRAME, GOAWAY } from "./link.js";
import { REPLY } from "./socks.js";

/** setTimeout's longest delay; a later deadline is checked again when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface RelayOptions {
  secret: string;
  limits: Limits;
  /** Monotonic milliseconds, for liveness. */
  now: () => number;
  /** Wall-clock milliseconds since the epoch, for when desktop credentials expire. */
  clock: () => number;
}

export interface Relay {
  /**
   * Takes a connection that negotiated RELAY_ALPN. `early` is what arrived
   * with the handshake; `proven` runs once its HELLO verifies, so the caller
   * can lift its pre-login cap and deadline. `source` is the peer's address,
   * for the per-source cap; connections that give none share one count.
   */
  accept(socket: Duplex, early: Buffer, proven: () => void, source?: string): void;
  /** A stream on the link's live connection, or the SOCKS reply refusing it (0x03: none). */
  open(linkId: string, address: Buffer, signal: AbortSignal): Promise<LinkStream | number>;
  /** The address the link's desktop connects from, as this relay sees it, or null. */
  seenOf(linkId: string): string | null;
  /** GOAWAY 3 to every link. */
  close(): void;
}

interface Link {
  id: string;
  mux: Mux;
  /** Where its desktop connects from: the owner's own public address (or their carrier's). */
  seen: string | null;
}

/** A peer address as an IP literal, IPv4-mapped forms unwrapped; null for anything else. */
export function seenAddress(source: string): string | null {
  const address =
    source.startsWith("::ffff:") && isIP(source.slice(7)) === 4 ? source.slice(7) : source;
  return isIP(address) !== 0 ? address : null;
}

function parseObject(payload: Buffer): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(payload.toString("utf8"));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The live owner links, one connection per link id. Holds no state but the
 * open connections: a desktop proves itself with an HMAC the API minted and
 * an expiry, so nothing is registered ahead and a restart forgets nothing.
 * Nothing is logged, and a source address is kept only as a count of its
 * open links (limits.ts).
 */
export function createRelay(options: RelayOptions): Relay {
  const { limits, now, clock } = options;
  const checkDesktop = createDesktopCheck(options.secret);
  const links = new Map<string, Link>();
  const sources = createLinkLimiter(limits);
  let closed = false;

  /** A credential's expiry in wall-clock milliseconds, or null unless it is genuine and current. */
  const verify = (linkId: string, exp: unknown, password: unknown): number | null => {
    if (typeof exp !== "number" || typeof password !== "string") return null;
    if (!checkDesktop(linkId, exp, password)) return null;
    return exp * 1000 > clock() ? exp * 1000 : null;
  };

  const retire = (link: Link, reason: number): void => {
    if (links.get(link.id) === link) links.delete(link.id);
    link.mux.goaway(reason);
  };

  const register = (
    socket: Duplex,
    reader: FrameReader,
    id: string,
    expiresAt: number,
    seen: string | null,
  ): void => {
    let deadline = expiresAt;
    let heard = now();
    let pings = 0;
    let expiry: NodeJS.Timeout | undefined;
    let ping: NodeJS.Timeout | undefined;
    socket.on("data", () => {
      heard = now();
    });
    socket.write(
      encodeFrame(
        FRAME.WELCOME,
        0,
        Buffer.from(
          JSON.stringify({
            v: 1,
            maxStreams: limits.streamsPerLink,
            window: limits.streamWindowBytes,
            // So the desktop can refuse its own public address: through hairpin NAT
            // it would reach the owner's router.
            ...(seen ? { seen } : {}),
          }),
        ),
      ),
    );
    // Declared ahead of the mux: a REAUTH right behind the HELLO is applied as it is built.
    const expire = (): void => {
      clearTimeout(expiry);
      expiry = setTimeout(
        () => (clock() >= deadline ? retire(link, GOAWAY.EXPIRED) : expire()),
        Math.min(Math.max(deadline - clock(), 0), MAX_TIMER_MS),
      );
      expiry.unref();
    };
    const link: Link = {
      id,
      seen,
      mux: createMux(socket, reader, {
        window: limits.streamWindowBytes,
        maxStreams: limits.streamsPerLink,
        queueBytes: limits.linkQueueBytes,
        openTimeoutMs: limits.openTimeoutMs,
        onLinkFrame(frame) {
          if (frame.type !== FRAME.REAUTH) return false;
          // One that does not verify changes nothing: the link still ends at its deadline.
          const body = parseObject(frame.payload);
          const extended = body && verify(id, body.exp, body.password);
          if (extended && extended > deadline) {
            deadline = extended;
            expire();
          }
          return true;
        },
        onClose() {
          clearInterval(ping);
          clearTimeout(expiry);
          if (links.get(id) === link) links.delete(id);
        },
      }),
    };
    expire();
    ping = setInterval(() => {
      if (now() - heard >= limits.linkSilenceMs) return link.mux.destroy();
      const payload = Buffer.alloc(8);
      pings += 1;
      payload.writeUInt32BE(pings >>> 0, 4);
      link.mux.send(FRAME.PING, payload);
    }, limits.linkPingMs);
    ping.unref();
    // The old connection is captured before the new one takes its place, and
    // its close then leaves the new one alone.
    const previous = links.get(id);
    links.set(id, link);
    if (previous) retire(previous, GOAWAY.REPLACED);
  };

  return {
    accept(socket, early, proven, source = "") {
      if (closed) {
        socket.destroy();
        return;
      }
      const reader = createFrameReader();
      const onData = (chunk: Buffer): void => {
        reader.push(chunk);
        let frame: Frame | null;
        try {
          frame = reader.next();
        } catch {
          socket.destroy();
          return;
        }
        if (!frame) return;
        socket.off("data", onData);
        const hello =
          frame.type === FRAME.HELLO && frame.stream === 0 ? parseObject(frame.payload) : null;
        const id = hello?.v === 1 && typeof hello.link === "string" ? hello.link : null;
        const expiresAt = hello && id !== null ? verify(id, hello.exp, hello.password) : null;
        if (id === null || expiresAt === null || closed || socket.destroyed) {
          socket.destroy();
          return;
        }
        // A replacement takes its predecessor's place; only a new id counts against the cap.
        if (!links.has(id) && links.size >= limits.links) {
          socket.destroy();
          return;
        }
        // One source holds its share at most, replacements and their linger included.
        const release = sources.admit(source);
        if (!release) {
          socket.destroy();
          return;
        }
        socket.once("close", release);
        proven();
        register(socket, reader, id, expiresAt, seenAddress(source));
      };
      socket.on("data", onData);
      if (early.length > 0) onData(early);
    },
    open(linkId, address, signal) {
      const link = links.get(linkId);
      // Fail closed: no desktop, no connection, and never another way out.
      return link ? link.mux.open(address, signal) : Promise.resolve(REPLY.NETWORK);
    },
    seenOf(linkId) {
      return links.get(linkId)?.seen ?? null;
    },
    close() {
      closed = true;
      for (const link of [...links.values()]) retire(link, GOAWAY.SHUTDOWN);
    },
  };
}
