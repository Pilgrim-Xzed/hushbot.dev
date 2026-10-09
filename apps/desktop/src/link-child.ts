import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type { TLSSocket } from "node:tls";
import { connect } from "node:tls";
import type { ParentPort } from "electron";
import type { ChildMessage, ChildState, ChildStatus } from "./link-controller.js";
import type { TokenBucket } from "./link-limits.js";
import {
  createTokenBucket,
  MAX_LOOKUPS_PER_LINK,
  MAX_STREAMS_PER_LINK,
  NEW_STREAM_BURST,
  NEW_STREAMS_PER_SECOND,
  UPLOAD_BURST_BYTES,
  UPLOAD_BYTES_PER_SECOND,
} from "./link-limits.js";
import type { DestinationPolicy, Lookup } from "./link-policy.js";
import {
  createDestinationPolicy,
  dialDestination,
  limitLookups,
  lookupAll,
} from "./link-policy.js";
import type { Frame, Mux } from "./link-protocol.js";
import {
  createFrameReader,
  createMux,
  decodeDestination,
  encodeFrame,
  encodeHello,
  encodeReauth,
  encodeRefused,
  FRAME,
  GOAWAY_REASON,
  PROTOCOL_VERSION,
  REFUSE,
  RELAY_ALPN,
} from "./link-protocol.js";
import type { LinkCredential, RelayAddress } from "./link-rpc.js";
import { parseLinks, parseRelay } from "./link-rpc.js";

/**
 * The link child: an Electron utilityProcess that owns every socket of "Through
 * your Mac", so a busy or broken link never touches the window. Main forks it
 * with stdio ignored and hands it credentials over the parent port only; it
 * answers with a status and nothing else. It never logs and never listens.
 *
 * One outbound TLS 1.3 connection per granted bot, to the relay main named.
 * The relay's certificate is pinned (SHA-256 of its DER) and the ALPN checked
 * before HELLO is written, so the credentials only ever reach that relay. The
 * relay opens streams; each is resolved and dialed from this Mac under the
 * destination policy and the limits, then pumped through the mux. A dropped
 * link reconnects after 0.5 s, doubling to 5 s; a link the relay replaced
 * with a newer one (another Mac holding the same link) stays down. Main hears
 * each link's status by link id.
 */

export interface LinkTiming {
  /** TCP connect plus the TLS handshake. */
  connectMs: number;
  /** HELLO to WELCOME. */
  welcomeMs: number;
  pingMs: number;
  /** A link silent this long is dropped. */
  silenceMs: number;
  retryMinMs: number;
  retryMaxMs: number;
}

export const LINK_TIMING: LinkTiming = {
  connectMs: 10_000,
  welcomeMs: 10_000,
  pingMs: 10_000,
  silenceMs: 25_000,
  retryMinMs: 500,
  retryMaxMs: 5_000,
};

export interface LinkChildOptions {
  post(message: ChildState): void;
  /** Ends the process once "stop" has closed every link. */
  exit(): void;
  /**
   * Where streams may go. An option so a test can reach a loopback site;
   * the entry point below never passes one.
   */
  policy?: DestinationPolicy;
  lookup?: Lookup;
  timing?: Partial<LinkTiming>;
}

type Link = {
  id: string;
  credentials: { exp: number; password: string };
  status: ChildStatus;
  socket: TLSSocket | null;
  mux: Mux | null;
  welcomed: boolean;
  backoff: number;
  retry: ReturnType<typeof setTimeout> | undefined;
  /** The connect or WELCOME deadline, then the ping interval and the silence timer. */
  timers: ReturnType<typeof setTimeout>[];
  /** Restarted by every frame from the relay. */
  silence: ReturnType<typeof setTimeout> | undefined;
  /** New streams this link may open. */
  opens: TokenBucket;
  /** Bytes up the owner's uplink: to the relay, and to sites. */
  toRelay: TokenBucket;
  toSite: TokenBucket;
  /** This link's name lookups, a few at a time. */
  lookup: Lookup;
  /** Replaced or removed: never reconnects. */
  done: boolean;
};

/** Frames for a stream the relay opened. */
const STREAM_FRAMES: ReadonlySet<number> = new Set([
  FRAME.DATA,
  FRAME.WINDOW,
  FRAME.CLOSE,
  FRAME.RESET,
]);

function parseMessage(raw: unknown): ChildMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const message = raw as Record<string, unknown>;
  if (message.type === "stop") return { type: "stop" };
  const links = parseLinks(message.links);
  if (!links) return null;
  if (message.type === "reauth") return { type: "reauth", links };
  const relay = parseRelay(message.relay);
  if (message.type === "links" && relay && links.length > 0) return { type: "links", relay, links };
  return null;
}

function sameRelay(a: RelayAddress, b: RelayAddress): boolean {
  return a.host === b.host && a.port === b.port && a.fingerprint === b.fingerprint;
}

/** Whether the peer's certificate is the one main named. */
function pinned(socket: TLSSocket, fingerprint: string): boolean {
  const certificate = socket.getPeerX509Certificate();
  return (
    certificate !== undefined &&
    createHash("sha256").update(certificate.raw).digest("hex") === fingerprint
  );
}

/**
 * A WELCOME for this version: with `seen`, the address the relay saw this
 * link come from (this Mac's public address, when a relay says it), or null.
 */
function parseWelcome(payload: Buffer): { seen: string | null } | null {
  try {
    const welcome: unknown = JSON.parse(payload.toString("utf8"));
    if (typeof welcome !== "object" || welcome === null) return null;
    const { v, seen } = welcome as Record<string, unknown>;
    if (v !== PROTOCOL_VERSION) return null;
    return { seen: typeof seen === "string" && isIP(seen) !== 0 ? seen : null };
  } catch {
    return null;
  }
}

export function createLinkChild(options: LinkChildOptions): { handle(raw: unknown): void } {
  const timing = { ...LINK_TIMING, ...options.timing };
  const now = (): number => performance.now();
  const links = new Map<string, Link>();
  /**
   * Never a destination: every address the relay was reached at, and this
   * Mac's public address as the relay saw it (its router's WAN address, which
   * would otherwise reach the router itself).
   */
  const refused = new Set<string>();
  const policy = options.policy ?? createDestinationPolicy(() => refused);
  let relay: RelayAddress | null = null;
  let reported = "";
  let stopping = false;

  const report = (): void => {
    if (stopping || links.size === 0) return;
    const statuses: Record<string, ChildStatus> = Object.fromEntries(
      [...links].map(([id, link]) => [id, link.status]),
    );
    const key = JSON.stringify(statuses);
    if (key === reported) return;
    reported = key;
    options.post({ type: "state", links: statuses });
  };

  const setStatus = (link: Link, status: ChildStatus): void => {
    link.status = status;
    report();
  };

  const clearTimers = (link: Link): void => {
    for (const timer of link.timers) clearTimeout(timer);
    link.timers = [];
    link.silence = undefined;
  };

  /** Ends the link's connection; the socket's close does the rest. */
  const close = (link: Link): void => {
    link.done = true;
    clearTimeout(link.retry);
    clearTimers(link);
    const socket = link.socket;
    link.mux?.destroy();
    link.mux = null;
    link.socket = null;
    socket?.destroy();
  };

  function onOpen(link: Link, mux: Mux, socket: TLSSocket, frame: Frame): void {
    const id = frame.stream;
    if (mux.has(id)) {
      socket.destroy();
      return;
    }
    const destination = decodeDestination(frame.payload);
    if (!destination || mux.size >= MAX_STREAMS_PER_LINK || !link.opens.take(1)) {
      mux.control(encodeRefused(id, REFUSE.GENERAL));
      return;
    }
    const abort = new AbortController();
    mux.open(id, () => abort.abort());
    dialDestination(destination, { policy, lookup: link.lookup, signal: abort.signal }).then(
      (outcome) => {
        if (typeof outcome === "number") mux.refuse(id, outcome);
        else if (!mux.attach(id, outcome)) outcome.destroy();
      },
      () => mux.refuse(id, REFUSE.GENERAL),
    );
  }

  /** Liveness from WELCOME on: a PING every so often, and silence drops the link. */
  function welcome(link: Link, mux: Mux, socket: TLSSocket): void {
    link.welcomed = true;
    link.backoff = timing.retryMinMs;
    clearTimers(link);
    link.silence = setTimeout(() => socket.destroy(), timing.silenceMs);
    link.timers.push(
      setInterval(() => mux.control(encodeFrame(FRAME.PING, 0, randomBytes(8))), timing.pingMs),
      link.silence,
    );
    setStatus(link, "connected");
  }

  /** Anything out of place drops the link, which then reconnects. */
  function onFrame(link: Link, mux: Mux, socket: TLSSocket, frame: Frame): void {
    if (frame.stream !== 0) {
      if (!link.welcomed) socket.destroy();
      else if (frame.type === FRAME.OPEN) onOpen(link, mux, socket, frame);
      else if (STREAM_FRAMES.has(frame.type)) mux.receive(frame);
      else socket.destroy();
      return;
    }
    const welcomed = frame.type === FRAME.WELCOME && !link.welcomed && parseWelcome(frame.payload);
    if (welcomed) {
      if (welcomed.seen) refused.add(welcomed.seen);
      welcome(link, mux, socket);
    } else if (frame.type === FRAME.GOAWAY) {
      // Replaced means another connection holds this link now; anything else is retried.
      if (frame.payload[0] === GOAWAY_REASON.REPLACED) {
        link.done = true;
        setStatus(link, "replaced");
      }
      socket.destroy();
    } else if (frame.type === FRAME.PING && link.welcomed && frame.payload.length === 8) {
      mux.control(encodeFrame(FRAME.PONG, 0, frame.payload));
    } else if (frame.type !== FRAME.PONG || !link.welcomed) {
      socket.destroy();
    }
  }

  function connectLink(link: Link): void {
    const target = relay;
    if (!target || link.done || stopping) return;
    const socket = connect({
      host: target.host,
      port: target.port,
      ALPNProtocols: [RELAY_ALPN],
      minVersion: "TLSv1.3",
      maxVersion: "TLSv1.3",
      // The relay's certificate is its own, not a CA's: pinned below, before a byte is sent.
      rejectUnauthorized: false,
    });
    link.socket = socket;
    link.welcomed = false;
    socket.setNoDelay(true);
    link.timers.push(setTimeout(() => socket.destroy(), timing.connectMs));
    socket.on("error", () => {});
    socket.once("secureConnect", () => {
      clearTimers(link);
      if (
        link.socket !== socket ||
        socket.alpnProtocol !== RELAY_ALPN ||
        !pinned(socket, target.fingerprint)
      ) {
        socket.destroy();
        return;
      }
      if (socket.remoteAddress) refused.add(socket.remoteAddress);
      const mux = createMux({
        socket,
        toRelay: link.toRelay,
        toSite: link.toSite,
        onViolation: () => socket.destroy(),
      });
      link.mux = mux;
      const read = createFrameReader();
      socket.on("data", (chunk: Buffer) => {
        const frames = read(chunk);
        if (frames === null) {
          socket.destroy();
          return;
        }
        for (const frame of frames) {
          if (link.socket !== socket) return;
          link.silence?.refresh();
          onFrame(link, mux, socket, frame);
        }
      });
      mux.control(encodeHello({ link: link.id, ...link.credentials }));
      link.timers.push(setTimeout(() => socket.destroy(), timing.welcomeMs));
    });
    socket.once("close", () => {
      if (link.socket !== socket) return;
      const wasConnected = link.welcomed;
      clearTimers(link);
      link.mux?.destroy();
      link.mux = null;
      link.socket = null;
      link.welcomed = false;
      if (link.done || stopping) {
        report();
        return;
      }
      setStatus(link, wasConnected ? "connecting" : "offline");
      link.retry = setTimeout(() => {
        link.retry = undefined;
        connectLink(link);
      }, link.backoff);
      link.backoff = Math.min(link.backoff * 2, timing.retryMaxMs);
    });
  }

  /** New credentials; a live link learns them at once. */
  const renew = (link: Link, credential: LinkCredential): void => {
    const { exp, password } = credential;
    const changed = exp !== link.credentials.exp || password !== link.credentials.password;
    link.credentials = { exp, password };
    if (changed && link.welcomed) link.mux?.control(encodeReauth(link.credentials));
  };

  function setLinks(next: RelayAddress, wanted: readonly LinkCredential[]): void {
    if (!relay || !sameRelay(relay, next)) {
      for (const link of links.values()) close(link);
      links.clear();
      refused.clear();
      relay = next;
      if (isIP(next.host) !== 0) refused.add(next.host);
    }
    const ids = new Set(wanted.map((credential) => credential.link));
    for (const [id, link] of links) {
      if (ids.has(id)) continue;
      close(link);
      links.delete(id);
    }
    for (const credential of wanted) {
      const existing = links.get(credential.link);
      if (existing) {
        renew(existing, credential);
        continue;
      }
      const link: Link = {
        id: credential.link,
        credentials: { exp: credential.exp, password: credential.password },
        status: "connecting",
        socket: null,
        mux: null,
        welcomed: false,
        backoff: timing.retryMinMs,
        retry: undefined,
        timers: [],
        silence: undefined,
        done: false,
        opens: createTokenBucket(NEW_STREAMS_PER_SECOND, NEW_STREAM_BURST, now),
        toRelay: createTokenBucket(UPLOAD_BYTES_PER_SECOND, UPLOAD_BURST_BYTES, now),
        toSite: createTokenBucket(UPLOAD_BYTES_PER_SECOND, UPLOAD_BURST_BYTES, now),
        lookup: limitLookups(options.lookup ?? lookupAll, MAX_LOOKUPS_PER_LINK),
      };
      links.set(link.id, link);
      connectLink(link);
    }
  }

  return {
    handle(raw) {
      const message = parseMessage(raw);
      if (!message || stopping) return;
      if (message.type === "stop") {
        stopping = true;
        for (const link of links.values()) close(link);
        links.clear();
        setImmediate(options.exit);
        return;
      }
      if (message.type === "links") setLinks(message.relay, message.links);
      else {
        for (const credential of message.links) {
          const link = links.get(credential.link);
          if (link) renew(link, credential);
        }
      }
      report();
    },
  };
}

/** Typed as always present; it is only set inside a utility process. */
const port: ParentPort | undefined = process.parentPort;
if (port) {
  const child = createLinkChild({
    post: (message) => port.postMessage(message),
    exit: () => process.exit(0),
  });
  port.on("message", (event) => child.handle(event.data));
}
