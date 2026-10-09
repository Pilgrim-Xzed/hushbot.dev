import type { AddressInfo, Socket } from "node:net";
import { connect, createServer, isIP, isIPv4 } from "node:net";
import type { SecureContext } from "node:tls";
import { TLSSocket } from "node:tls";
import { createLinkLoginCheck, createLoginCheck, LINK_LOGIN_PREFIX } from "./auth.js";
import type { Limits } from "./limits.js";
import {
  createPendingLimiter,
  createResolutionLimiter,
  createTunnelLimiter,
  DEFAULT_LIMITS,
} from "./limits.js";
import type { DestinationPolicy } from "./policy.js";
import { createRelay, seenAddress } from "./relay.js";
import type { Lookup } from "./resolve.js";
import { createLookup } from "./resolve.js";
import type { Destination, Reader } from "./socks.js";
import {
  createReader,
  encodeAddress,
  LOGIN_FAILED,
  LOGIN_OK,
  METHOD_LOGIN,
  NO_ACCEPTABLE_METHODS,
  REPLY,
  readGreeting,
  readLogin,
  readRequest,
  reply,
  replyForError,
} from "./socks.js";
import { ALPN, RELAY_ALPN } from "./tls.js";

export interface EgressServerOptions {
  secret: string;
  secureContext: SecureContext;
  /**
   * Where tunnels may go. A constructor option so a test can reach a loopback
   * site; production always passes createDestinationPolicy, and no setting
   * turns it off.
   */
  policy: DestinationPolicy;
  lookup?: Lookup;
  limits?: Limits;
  /** A monotonic clock in milliseconds, for the rate limits and links' liveness. */
  now?: () => number;
  /** Wall-clock milliseconds since the epoch, for when desktop credentials expire. */
  clock?: () => number;
}

export interface EgressServer {
  listen(port: number, host: string): Promise<AddressInfo>;
  /** Stops accepting, sends every link GOAWAY and destroys every other connection. */
  close(): void;
}

const KEEPALIVE_DELAY_MS = 60_000;
/** How long a refused peer has to close its side after the final reply. */
const LINGER_MS = 2_000;

/** Sends a last message and half-closes; a peer that never closes is cut after the linger. */
function finish(socket: Socket, bytes: Buffer): void {
  socket.resume();
  socket.end(bytes);
  setTimeout(() => socket.destroy(), LINGER_MS).unref();
}

/** Waits for the TLS handshake: the ALPN protocol it settled on, or null. */
function handshake(client: TLSSocket): Promise<string | null> {
  return new Promise((resolve) => {
    client.once("secure", () =>
      resolve(typeof client.alpnProtocol === "string" ? client.alpnProtocol : null),
    );
    // The socket is half-open capable, so a peer that sends FIN before its
    // handshake would otherwise hold its place until the deadline.
    client.once("end", () => resolve(null));
    client.once("close", () => resolve(null));
  });
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * TCP to an already-checked address literal; never a name, so nothing
 * re-resolves. The signal bounds the connect only (net's own `signal` option
 * would stay bound and cut the tunnel later).
 */
function connectTo(host: string, port: number, signal: AbortSignal): Promise<Socket> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    let connected = false;
    const socket = connect({
      host,
      port,
      allowHalfOpen: true,
      noDelay: true,
      keepAlive: true,
      keepAliveInitialDelay: KEEPALIVE_DELAY_MS,
    });
    const onAbort = (): void => {
      socket.destroy(signal.reason as Error);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // Stays attached for the socket's life: an unhandled socket error would
    // crash the process and print the destination.
    socket.on("error", (error) => {
      if (connected) return;
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    socket.once("connect", () => {
      connected = true;
      signal.removeEventListener("abort", onAbort);
      resolve(socket);
    });
  });
}

/**
 * The egress proxy: SOCKS5 with a per-machine login (RFC 1928/1929) inside
 * TLS 1.3. It is also the relay for owners' links (relay.ts): a sandbox that
 * logs in as `link:<linkId>` has its CONNECTs carried to that owner's
 * desktop, which dials the site. Nothing is logged per connection: no
 * destinations, machines, links, errors or counts.
 */
export function createEgressServer(options: EgressServerOptions): EgressServer {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const now = options.now ?? (() => performance.now());
  const lookup = options.lookup ?? createLookup();
  const { policy, secureContext } = options;
  const checkLogin = createLoginCheck(options.secret);
  const checkLinkLogin = createLinkLoginCheck(options.secret);
  const relay = createRelay({
    secret: options.secret,
    limits,
    now,
    clock: options.clock ?? (() => Date.now()),
  });
  const tunnels = createTunnelLimiter(limits, now);
  const pending = createPendingLimiter(limits);
  const resolutions = createResolutionLimiter(limits);
  const open = new Set<Socket>();

  const track = (socket: Socket): void => {
    open.add(socket);
    socket.once("close", () => open.delete(socket));
  };

  /** An IPv4 address for a name, still to be checked, or the reply refusing it. */
  async function resolveName(
    machine: string,
    name: string,
    signal: AbortSignal,
  ): Promise<string | number> {
    // A literal sent as a name is that address, never a query.
    if (isIP(name) !== 0) return name;
    const release = await resolutions.acquire(machine, signal);
    const query = lookup(name, signal);
    // The slot is the query's: it frees when the query ends, not when we stop waiting.
    query.then(release, release);
    let answers: readonly string[];
    try {
      answers = await abortable(query, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      return (error as { code?: unknown } | null)?.code === "ETIMEOUT" ? REPLY.TTL : REPLY.HOST;
    }
    // One private answer refuses the name, so a resolver cannot mix one in.
    if (answers.some((address) => !policy.allowsAddress(address))) return REPLY.RULESET;
    // IPv4 only: the proxy's VM has no IPv6 route.
    return answers.find((address) => isIPv4(address)) ?? REPLY.HOST;
  }

  /** Resolution and connect under one deadline: the open socket, or the reply refusing it. */
  async function dial(
    client: Socket,
    machine: string,
    destination: Destination,
  ): Promise<Socket | number> {
    const gone = new AbortController();
    const onGone = (): void => gone.abort();
    client.once("close", onGone);
    const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(limits.dialTimeoutMs)]);
    try {
      const address =
        destination.atyp === 3
          ? await resolveName(machine, destination.host, signal)
          : destination.host;
      if (typeof address === "number") return address;
      if (!policy.allowsAddress(address)) return REPLY.RULESET;
      const upstream = await connectTo(address, destination.port, signal);
      // Second gate: the peer actually reached must pass too.
      if (!policy.allowsAddress(upstream.remoteAddress ?? "")) {
        upstream.destroy();
        return REPLY.RULESET;
      }
      return upstream;
    } catch (error) {
      return signal.aborted && !gone.signal.aborted ? REPLY.TTL : replyForError(error);
    } finally {
      client.off("close", onGone);
    }
  }

  async function tunnel(
    client: TLSSocket,
    reader: Reader,
    machine: string,
    destination: Destination,
  ): Promise<void> {
    if (!policy.allowsPort(destination.port)) return finish(client, reply(REPLY.RULESET));
    const release = tunnels.open(machine);
    if (!release) return finish(client, reply(REPLY.GENERAL));
    client.once("close", release);
    // Anything sent early waits in the socket, not in memory, until the reply.
    client.pause();
    const outcome = await dial(client, machine, destination);
    if (typeof outcome === "number") {
      release();
      return finish(client, reply(outcome));
    }
    const upstream = outcome;
    if (client.destroyed) {
      upstream.destroy();
      return;
    }
    track(upstream);
    const early = reader.detach();
    client.write(reply(REPLY.OK));
    if (early.length > 0) upstream.write(early);
    const cut = (): void => {
      client.destroy();
      upstream.destroy();
    };
    client.setTimeout(limits.idleTimeoutMs, cut);
    upstream.setTimeout(limits.idleTimeoutMs, cut);
    // A clean close of one side leaves the other to finish its half; an error resets both.
    client.on("close", (hadError) => {
      if (hadError) upstream.destroy();
    });
    upstream.on("close", (hadError) => {
      if (hadError) client.destroy();
    });
    client.pipe(upstream);
    upstream.pipe(client);
  }

  /**
   * A CONNECT carried over the owner's link: the relay never resolves or
   * dials, and with no live link the answer is 0x03, never another way out.
   */
  async function linkTunnel(
    client: TLSSocket,
    reader: Reader,
    username: string,
    destination: Destination,
  ): Promise<void> {
    // Defence in depth: the owner's desktop refuses these too, after resolving,
    // and the owner's own public address with them (hairpin NAT reaches their router).
    const literal = isIP(destination.host) !== 0;
    const linkId = username.slice(LINK_LOGIN_PREFIX.length);
    if (
      !policy.allowsPort(destination.port) ||
      (literal && !policy.allowsAddress(destination.host)) ||
      (literal && seenAddress(destination.host) === relay.seenOf(linkId))
    ) {
      return finish(client, reply(REPLY.RULESET));
    }
    const release = tunnels.open(username);
    if (!release) return finish(client, reply(REPLY.GENERAL));
    client.once("close", release);
    client.pause();
    const gone = new AbortController();
    const onGone = (): void => gone.abort();
    client.once("close", onGone);
    const outcome = await relay.open(linkId, encodeAddress(destination), gone.signal);
    client.off("close", onGone);
    if (typeof outcome === "number") {
      release();
      return finish(client, reply(outcome));
    }
    if (client.destroyed) return outcome.reset();
    const early = reader.detach();
    client.write(reply(REPLY.OK));
    client.setTimeout(limits.idleTimeoutMs, () => client.destroy());
    outcome.attach(client, early);
  }

  /** `source` is the peer's address, which only the relay's per-source link cap reads. */
  async function serve(client: TLSSocket, loggedIn: () => void, source: string): Promise<void> {
    const deadline = setTimeout(() => client.destroy(), limits.negotiationTimeoutMs);
    client.once("close", () => clearTimeout(deadline));
    const reader = createReader(client);
    try {
      const protocol = await handshake(client);
      if (protocol === RELAY_ALPN) {
        // An owner's desktop: under the same cap and deadline until its HELLO proves it.
        return relay.accept(
          client,
          reader.detach(),
          () => {
            clearTimeout(deadline);
            loggedIn();
            // From here the relay ends it, with a GOAWAY on close().
            open.delete(client);
          },
          source,
        );
      }
      if (protocol !== ALPN) {
        client.destroy();
        return;
      }
      if (!(await readGreeting(reader))) return finish(client, NO_ACCEPTABLE_METHODS);
      client.write(METHOD_LOGIN);
      const login = await readLogin(reader);
      const linked = login.username.startsWith(LINK_LOGIN_PREFIX);
      // A failed login shuts out nobody: passwords are 256-bit HMACs, so guessing
      // online is futile, while a ban keyed on the source address would let one
      // co-tenant behind a provider's shared NAT cut off every machine behind it.
      const check = linked ? checkLinkLogin : checkLogin;
      if (!check(login.username, login.password)) return finish(client, LOGIN_FAILED);
      loggedIn();
      client.write(LOGIN_OK);
      const request = await readRequest(reader);
      clearTimeout(deadline);
      if ("refuse" in request) return finish(client, reply(request.refuse));
      if (linked) await linkTunnel(client, reader, login.username, request.destination);
      else await tunnel(client, reader, login.username, request.destination);
    } catch {
      client.destroy();
    }
  }

  const server = createServer(
    {
      allowHalfOpen: true,
      noDelay: true,
      keepAlive: true,
      keepAliveInitialDelay: KEEPALIVE_DELAY_MS,
    },
    (raw) => {
      raw.on("error", () => {});
      // Capped before any TLS work: a flood of idle connections is cut, not held.
      const settle = pending.admit();
      if (!settle) {
        raw.destroy();
        return;
      }
      const client = new TLSSocket(raw, {
        isServer: true,
        secureContext,
        ALPNProtocols: [ALPN, RELAY_ALPN],
      });
      track(client);
      client.once("close", settle);
      client.on("error", () => client.destroy());
      void serve(client, settle, raw.remoteAddress ?? "");
    },
  );

  return {
    listen(port, host) {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          // Accept errors (a full file table) are transient; the server keeps going.
          server.on("error", () => {});
          resolve(server.address() as AddressInfo);
        });
      });
    },
    close() {
      server.close();
      relay.close();
      for (const socket of open) socket.destroy();
    },
  };
}
