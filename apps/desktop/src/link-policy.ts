import { lookup as systemLookup } from "node:dns/promises";
import type { Socket } from "node:net";
import { BlockList, connect, isIP, isIPv4, isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import type { Destination } from "./link-protocol.js";
import { REFUSE } from "./link-protocol.js";

/**
 * Where a bot's browser may go through the owner's Mac: ports 80 and 443 on
 * the public internet, never the Mac itself, its network or the relay. A name
 * is resolved here, with this Mac's resolver, and refused when any answer is
 * loopback, private, link-local, CGNAT, documentation, benchmark, multicast or
 * unspecified, inside a subnet of one of this Mac's interfaces (its own
 * addresses, and the hosts on its networks even where they are public), or an
 * address refused by name (the relay's); the socket then connects to the
 * checked address literal, never the name, and the address it reached is
 * checked again. Refusing a LAN address before connecting also keeps macOS's
 * Local Network prompt from ever appearing.
 *
 * Names only a local network knows (one label, `.local` and the like) are
 * never looked up, and a refused name gets the same reply as one that does not
 * exist, so a bot cannot use the replies to map the owner's network.
 *
 * The address rules are those of the egress proxy (apps/egress/src/policy.ts):
 * every address is canonicalised to bytes first, and IPv6 forms that embed an
 * IPv4 address (mapped, compatible, NAT64, 6to4) are checked both ways.
 */

export const ALLOWED_PORTS: ReadonlySet<number> = new Set([80, 443]);
/** Name resolution plus the TCP connect; the relay waits 12 s, the browser 20 s. */
export const DIAL_TIMEOUT_MS = 10_000;
/** Name resolution alone, waiting for a turn included, so the connect keeps the rest. */
export const LOOKUP_TIMEOUT_MS = 5_000;
/** Give the resolver's preferred family a head start, not the entire dial deadline. */
export const ADDRESS_FALLBACK_MS = 250;

const V4_REFUSED: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including cloud metadata servers
  ["172.16.0.0", 12], // RFC 1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // RFC 1918
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["199.36.153.4", 30], // restricted.googleapis.com
  ["199.36.153.8", 30], // private.googleapis.com
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 3], // multicast, reserved, broadcast (224/4 and 240/4)
];

const V6_REFUSED: readonly (readonly [string, number])[] = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard-only
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated, still routable on old gear)
  ["ff00::", 8], // multicast
];

const V4 = new BlockList();
for (const [net, prefix] of V4_REFUSED) V4.addSubnet(net, prefix, "ipv4");
const V6 = new BlockList();
for (const [net, prefix] of V6_REFUSED) V6.addSubnet(net, prefix, "ipv6");

/** The 16 bytes of an IPv6 address in any textual form, or null. */
function ipv6Bytes(ip: string): Buffer | null {
  const zone = ip.indexOf("%");
  const text = zone >= 0 ? ip.slice(0, zone) : ip;
  if (!isIPv6(text)) return null;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string): number[] =>
    part === ""
      ? []
      : part.split(":").flatMap((group) => {
          if (!group.includes(".")) return [Number.parseInt(group, 16)];
          const [a = 0, b = 0, c = 0, d = 0] = group.split(".").map(Number);
          return [(a << 8) | b, (c << 8) | d];
        });
  const head = groups(halves[0] ?? "");
  const tail = halves.length === 2 ? groups(halves[1] ?? "") : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const out = Buffer.alloc(16);
  [...head, ...new Array<number>(missing).fill(0), ...tail].forEach((group, i) => {
    out.writeUInt16BE(group, i * 2);
  });
  return out;
}

const isZero = (bytes: Buffer): boolean => bytes.every((byte) => byte === 0);

/** The IPv4 address embedded in a transition-form IPv6 address, or null. */
function embeddedIPv4(bytes: Buffer): Buffer | null {
  // ::ffff:a.b.c.d (IPv4-mapped) and ::a.b.c.d (IPv4-compatible, deprecated).
  if (
    isZero(bytes.subarray(0, 10)) &&
    ((bytes[10] === 0xff && bytes[11] === 0xff) || (bytes[10] === 0 && bytes[11] === 0))
  ) {
    return bytes.subarray(12, 16);
  }
  // 64:ff9b::a.b.c.d (NAT64 well-known prefix, RFC 6052).
  if (
    bytes[0] === 0 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    isZero(bytes.subarray(4, 12))
  ) {
    return bytes.subarray(12, 16);
  }
  // 2002:AABB:CCDD::/48 (6to4, RFC 3056).
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return bytes.subarray(2, 6);
  return null;
}

/** Dotted IPv4 for 4 bytes, or uncompressed IPv6 for 16. */
function addressText(bytes: Buffer): string {
  if (bytes.length === 4) return Array.from(bytes).join(".");
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i).toString(16));
  return groups.join(":");
}

/** Every canonical form an address goes by: itself, and the IPv4 address it embeds. Empty when unparseable. */
function forms(ip: string): string[] {
  if (isIPv4(ip)) return [ip];
  const bytes = ipv6Bytes(ip);
  if (!bytes) return [];
  const inner = embeddedIPv4(bytes);
  return inner ? [addressText(bytes), addressText(inner)] : [addressText(bytes)];
}

/** Whether `ip` is outside the public internet. Unparseable input counts as private. */
export function isPrivateAddress(ip: string): boolean {
  if (isIPv4(ip)) return V4.check(ip, "ipv4");
  const bytes = ipv6Bytes(ip);
  if (!bytes) return true;
  const inner = embeddedIPv4(bytes);
  if (inner && V4.check(addressText(inner), "ipv4")) return true;
  return V6.check(addressText(bytes), "ipv6");
}

export interface DestinationPolicy {
  allowsPort(port: number): boolean;
  /** An address literal; anything unparseable is refused. */
  allowsAddress(ip: string): boolean;
}

export type Interfaces = () => ReturnType<typeof networkInterfaces>;

/** The subnets of this Mac's interfaces as they are now; null when they cannot be read. */
function interfaceSubnets(interfaces: Interfaces): BlockList | null {
  const subnets = new BlockList();
  try {
    for (const entries of Object.values(interfaces())) {
      for (const { address, cidr, family } of entries ?? []) {
        const type = family === "IPv4" ? "ipv4" : "ipv6";
        const prefix = Number(cidr?.slice(cidr.lastIndexOf("/") + 1));
        if (cidr && Number.isInteger(prefix)) subnets.addSubnet(address, prefix, type);
        else subnets.addAddress(address, type);
      }
    }
  } catch {
    return null;
  }
  return subnets;
}

/**
 * The policy. `refused` names addresses refused besides the fixed classes (the
 * relay's, and this Mac's public address as the relay saw it); it and this
 * Mac's interfaces are read on every check, as both change with the network.
 */
export function createDestinationPolicy(
  refused: () => Iterable<string>,
  interfaces: Interfaces = networkInterfaces,
): DestinationPolicy {
  return {
    allowsPort: (port) => ALLOWED_PORTS.has(port),
    allowsAddress(ip) {
      if (isPrivateAddress(ip)) return false;
      const own = new Set([...refused()].flatMap(forms));
      const local = interfaceSubnets(interfaces);
      if (!local) return false;
      return !forms(ip).some(
        (form) => own.has(form) || local.check(form, isIPv4(form) ? "ipv4" : "ipv6"),
      );
    },
  };
}

/** Suffixes of names that only a local network answers for. */
const LOCAL_SUFFIXES = [".local", ".home.arpa", ".lan", ".internal", ".localhost"];

/** A name only this Mac's network could know: one label, or a local-only suffix. Never looked up. */
export function isLocalName(host: string): boolean {
  const name = `.${host.toLowerCase().replace(/\.$/, "")}`;
  return name.lastIndexOf(".") === 0 || LOCAL_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/**
 * Every address a name resolves to, in the resolver's order. The signal says
 * the caller stopped waiting; a lookup that cannot be cancelled may ignore it.
 */
export type Lookup = (hostname: string, signal: AbortSignal) => Promise<readonly string[]>;

/** The system resolver, as the owner's own browser would use it. */
export const lookupAll: Lookup = async (hostname) =>
  (await systemLookup(hostname, { all: true })).map((answer) => answer.address);

/**
 * At most `max` lookups running at once; the rest wait their turn, in order,
 * until their signal aborts. A slot is freed only when its lookup returns,
 * not when its caller gives up: getaddrinfo cannot be cancelled and holds a
 * thread of the process's small pool until it answers, so lookups left behind
 * by timeouts can never pile up past `max`.
 */
export function limitLookups(lookup: Lookup, max: number): Lookup {
  let running = 0;
  const waiting = new Set<() => void>();
  const release = (): void => {
    const [next] = waiting;
    if (next) next();
    else running -= 1;
  };
  const turn = (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (running < max) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const start = (): void => {
        waiting.delete(start);
        signal.removeEventListener("abort", leave);
        resolve();
      };
      const leave = (): void => {
        waiting.delete(start);
        reject(signal.reason);
      };
      waiting.add(start);
      signal.addEventListener("abort", leave, { once: true });
    });
  };
  return async (hostname, signal) => {
    await turn(signal);
    let answers: Promise<readonly string[]>;
    try {
      answers = lookup(hostname, signal);
    } catch (error) {
      release();
      throw error;
    }
    answers.then(release, release);
    return answers;
  };
}

export interface DialOptions {
  policy: DestinationPolicy;
  /** Aborted when the relay resets the stream or the link goes. */
  signal: AbortSignal;
  lookup?: Lookup;
  timeoutMs?: number;
  lookupTimeoutMs?: number;
  /** Test seam for an unreachable address family; production connects with node:net. */
  connect?: (host: string, port: number, signal: AbortSignal) => Promise<Socket>;
}

/** The reply for a failed connect; a failed lookup is always REFUSE.HOST. */
function replyForError(error: unknown): number {
  switch ((error as { code?: unknown } | null)?.code) {
    case "ECONNREFUSED":
      return REFUSE.REFUSED;
    case "EHOSTUNREACH":
      return REFUSE.HOST;
    case "ENETUNREACH":
      return REFUSE.NETWORK;
    case "ETIMEDOUT":
      return REFUSE.TTL;
    default:
      return REFUSE.GENERAL;
  }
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

/** TCP to a checked address literal; the signal bounds the connect only. */
function connectTo(host: string, port: number, signal: AbortSignal): Promise<Socket> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    let connected = false;
    const socket = connect({ host, port, allowHalfOpen: true, noDelay: true });
    const onAbort = (): void => {
      socket.destroy(signal.reason as Error);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // Stays attached for the socket's life: an unhandled error would end the process.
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
 * At most one checked address from each family. A stalled preferred family
 * must not keep the other waiting until the shared deadline has expired.
 * Losing attempts are cancelled; a late success is closed, never leaked.
 */
function connectCandidates(
  addresses: readonly string[],
  port: number,
  signal: AbortSignal,
  dial: NonNullable<DialOptions["connect"]>,
): Promise<Socket> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const attempts = addresses.map(() => new AbortController());
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = 0;
    let failed = 0;
    let settled = false;
    const clean = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clean();
      for (const attempt of attempts) attempt.abort(signal.reason);
      reject(signal.reason);
    };
    const start = (index: number) => {
      const address = addresses[index];
      const attempt = attempts[index];
      if (settled || address === undefined || !attempt) return;
      started += 1;
      dial(address, port, AbortSignal.any([signal, attempt.signal])).then(
        (socket) => {
          if (settled) {
            socket.destroy();
            return;
          }
          settled = true;
          clean();
          for (const other of attempts) if (other !== attempt) other.abort();
          resolve(socket);
        },
        (error: unknown) => {
          if (settled) return;
          failed += 1;
          // An immediate refusal needs no head start: try the other family now.
          if (started < addresses.length) {
            clearTimeout(timer);
            start(started);
          } else if (failed === addresses.length) {
            settled = true;
            clean();
            reject(error);
          }
        },
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    start(0);
    if (addresses.length > 1) timer = setTimeout(() => start(1), ADDRESS_FALLBACK_MS);
  });
}

/** Whether the destination is a name this Mac resolves, rather than an address literal. */
const isName = (destination: Destination): boolean =>
  destination.atyp === 3 && isIP(destination.host) === 0;

/** The address literals to try, in order, or the reply refusing the destination. */
async function candidates(
  destination: Destination,
  policy: DestinationPolicy,
  lookup: Lookup,
  signal: AbortSignal,
  lookupTimeoutMs: number,
): Promise<string[] | number> {
  // A literal sent as a name is that address, never a query.
  if (!isName(destination)) {
    return policy.allowsAddress(destination.host) ? [destination.host] : REFUSE.RULESET;
  }
  // A refused name and a missing one get the same reply: no existence signal.
  if (isLocalName(destination.host)) return REFUSE.HOST;
  const timeout = AbortSignal.timeout(lookupTimeoutMs);
  const resolving = AbortSignal.any([signal, timeout]);
  let answers: readonly string[];
  try {
    answers = await abortable(lookup(destination.host, resolving), resolving);
  } catch (error) {
    if (signal.aborted) throw error;
    return timeout.aborted ? REFUSE.TTL : REFUSE.HOST;
  }
  // One refused answer refuses the name, so a resolver cannot slip one in.
  if (answers.length === 0 || answers.some((address) => !policy.allowsAddress(address))) {
    return REFUSE.HOST;
  }
  // The resolver's first choice, then its first of the other family.
  const [first = ""] = answers;
  const other = answers.find((address) => isIPv4(address) !== isIPv4(first));
  return other ? [first, other] : [first];
}

/**
 * Resolves, checks and connects under one deadline: the open socket, or the
 * SOCKS reply code refusing the stream. Never throws.
 */
export async function dialDestination(
  destination: Destination,
  options: DialOptions,
): Promise<Socket | number> {
  const { policy } = options;
  if (!policy.allowsPort(destination.port)) return REFUSE.RULESET;
  const deadline = AbortSignal.timeout(options.timeoutMs ?? DIAL_TIMEOUT_MS);
  const signal = AbortSignal.any([options.signal, deadline]);
  try {
    const addresses = await candidates(
      destination,
      policy,
      options.lookup ?? lookupAll,
      signal,
      options.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS,
    );
    if (typeof addresses === "number") return addresses;
    const socket = await connectCandidates(
      addresses,
      destination.port,
      signal,
      options.connect ?? connectTo,
    );
    // Second gate: the peer actually reached must pass too.
    if (!policy.allowsAddress(socket.remoteAddress ?? "")) {
      socket.destroy();
      return isName(destination) ? REFUSE.HOST : REFUSE.RULESET;
    }
    return socket;
  } catch (error) {
    return deadline.aborted && !options.signal.aborted ? REFUSE.TTL : replyForError(error);
  }
}
