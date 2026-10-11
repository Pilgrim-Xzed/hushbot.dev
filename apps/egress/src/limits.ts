import { addressText, ipv6Bytes } from "./policy.js";

export interface Limits {
  /** Tunnels one machine may hold, dialing or open. */
  tunnelsPerMachine: number;
  /** Tunnels everyone together may hold. */
  tunnels: number;
  /** New CONNECTs per second one machine may sustain... */
  connectsPerSecond: number;
  /** ...and may burst to: a runaway page must not look like a scanner from our address. */
  connectBurst: number;
  /**
   * Connections not logged in yet, everyone together. It bounds memory, not
   * who may connect: no cap is keyed on the source address, because machines
   * reach the proxy through providers' shared NAT addresses, where one
   * co-tenant could otherwise fill a cap that every machine behind it needs.
   */
  pendingLogins: number;
  /** Names one machine may have resolving at once; more wait their turn. */
  resolutionsPerMachine: number;
  /** TLS handshake plus SOCKS negotiation, from the first byte to the request. */
  negotiationTimeoutMs: number;
  /** Name resolution plus the TCP connect to the destination (reply 0x06 after). */
  dialTimeoutMs: number;
  /** An established tunnel with no traffic either way is closed. */
  idleTimeoutMs: number;
  /**
   * Owners' desktop links everyone together may hold, sized to the container's
   * 1536 MiB (--memory 1536m). A link's own buffers stay under ~0.6 MiB: one
   * write of at most 256 KiB and a frame out at a time, control frames cut
   * past linkQueueBytes, part of one frame being read, and tens of KiB of TLS
   * state. However small the peer makes its frames, they cost their bytes,
   * not a write or an object each (link.ts). Each stream adds ~0.1 MiB at
   * most (a window and a frame from the desktop, one read from the client),
   * less than a direct tunnel's pipes hold, and every stream is a tunnel, so
   * `tunnels` bounds them for all links together. 256 links add at most
   * ~154 MiB beyond that, a tenth of the container.
   */
  links: number;
  /**
   * Links one source may hold, from its HELLO until its socket closes (a
   * replaced link's linger included), so one account cannot take every place.
   * A source is an IPv4 address or an IPv6 /64, the block one home or host
   * gets. Desktops dial from owners' own connections: 64 is one owner's links
   * (a root bot each, 21 at most) twice over while they reconnect, with room
   * for a second owner behind the same address. One source then holds at
   * most ~40 MiB of link buffers, its streams aside.
   */
  linksPerSource: number;
  /** Streams one link may carry at once, opening or open. */
  streamsPerLink: number;
  /** Each direction's credit per stream: what the receiver may have to hold. */
  streamWindowBytes: number;
  /** Control frames queued behind a link that stopped reading; past this it is dropped. */
  linkQueueBytes: number;
  /** OPEN to OPENED or REFUSED (reply 0x06 after); below egress.py's 20 s reply timeout. */
  openTimeoutMs: number;
  /** How often the relay pings a link... */
  linkPingMs: number;
  /** ...and how long a link may stay silent before it is dropped. */
  linkSilenceMs: number;
}

export const DEFAULT_LIMITS: Limits = {
  tunnelsPerMachine: 512,
  tunnels: 4096,
  connectsPerSecond: 30,
  connectBurst: 120,
  pendingLogins: 8192,
  resolutionsPerMachine: 8,
  negotiationTimeoutMs: 5_000,
  dialTimeoutMs: 10_000,
  idleTimeoutMs: 5 * 60_000,
  links: 256,
  linksPerSource: 64,
  streamsPerLink: 64,
  streamWindowBytes: 65_536,
  linkQueueBytes: 256 * 1024,
  openTimeoutMs: 12_000,
  linkPingMs: 10_000,
  linkSilenceMs: 25_000,
};

/** Forgotten state is swept at most this often, so idle entries never pile up. */
const SWEEP_MS = 60_000;

/** Gives a claim back once, however often it is called. */
function once(release: () => void): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    release();
  };
}

export interface TunnelLimiter {
  /** Claims a tunnel for a machine: a release function, or null when over a cap. */
  open(machine: string): (() => void) | null;
}

interface MachineState {
  open: number;
  tokens: number;
  at: number;
}

export function createTunnelLimiter(limits: Limits, now: () => number): TunnelLimiter {
  const machines = new Map<string, MachineState>();
  let total = 0;
  let swept = now();
  const refill = (state: MachineState, time: number): number =>
    Math.min(
      limits.connectBurst,
      state.tokens + ((time - state.at) / 1000) * limits.connectsPerSecond,
    );
  return {
    open(machine) {
      const time = now();
      if (time - swept >= SWEEP_MS) {
        swept = time;
        for (const [id, state] of machines) {
          if (state.open === 0 && refill(state, time) >= limits.connectBurst) machines.delete(id);
        }
      }
      let state = machines.get(machine);
      if (!state) {
        state = { open: 0, tokens: limits.connectBurst, at: time };
        machines.set(machine, state);
      }
      state.tokens = refill(state, time);
      state.at = time;
      if (total >= limits.tunnels || state.open >= limits.tunnelsPerMachine || state.tokens < 1) {
        return null;
      }
      const claimed = state;
      claimed.tokens -= 1;
      claimed.open += 1;
      total += 1;
      return once(() => {
        claimed.open -= 1;
        total -= 1;
      });
    },
  };
}

export interface PendingLimiter {
  /** Admits a connection that has not logged in: a release function, or null when over the cap. */
  admit(): (() => void) | null;
}

/** Concurrent connections before login, checked at accept so a refused one costs no TLS work. */
export function createPendingLimiter(limits: Limits): PendingLimiter {
  let total = 0;
  return {
    admit() {
      if (total >= limits.pendingLogins) return null;
      total += 1;
      return once(() => {
        total -= 1;
      });
    },
  };
}

/**
 * The source a link's peer counts as: an IPv4 address as itself, also when a
 * dual-stack socket reports it mapped into IPv6, and an IPv6 address by its
 * /64, so a host stepping through its own addresses is still one source.
 */
export function linkSource(address: string): string {
  const bytes = ipv6Bytes(address);
  if (!bytes) return address;
  const mapped =
    bytes.subarray(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  if (mapped) return addressText(bytes.subarray(12));
  return `${addressText(Buffer.concat([bytes.subarray(0, 8), Buffer.alloc(8)]))}/64`;
}

export interface LinkLimiter {
  /** Claims a place for a link from a peer address: a release function, or null when its source is full. */
  admit(address: string): (() => void) | null;
}

/**
 * Links per source. A source is kept only as a count while it has a link
 * open, and forgotten with its last one; nothing is logged.
 */
export function createLinkLimiter(limits: Limits): LinkLimiter {
  const sources = new Map<string, number>();
  return {
    admit(address) {
      const source = linkSource(address);
      const held = sources.get(source) ?? 0;
      if (held >= limits.linksPerSource) return null;
      sources.set(source, held + 1);
      return once(() => {
        const left = (sources.get(source) ?? 1) - 1;
        if (left === 0) sources.delete(source);
        else sources.set(source, left);
      });
    },
  };
}

export interface ResolutionLimiter {
  /**
   * Waits for one of a machine's resolution slots: its release function, or
   * a rejection with the signal's reason when the signal aborts first.
   */
  acquire(machine: string, signal: AbortSignal): Promise<() => void>;
}

interface ResolutionSlots {
  busy: number;
  /** First come, first served. */
  waiting: (() => void)[];
}

/** Per-machine slots for name resolution, so one machine's slow names never hold up another's. */
export function createResolutionLimiter(limits: Limits): ResolutionLimiter {
  const machines = new Map<string, ResolutionSlots>();
  return {
    acquire(machine, signal) {
      if (signal.aborted) return Promise.reject(signal.reason);
      let slots = machines.get(machine);
      if (!slots) {
        slots = { busy: 0, waiting: [] };
        machines.set(machine, slots);
      }
      const held = slots;
      const release = once(() => {
        // A waiter inherits the slot; the last one out forgets the machine.
        const next = held.waiting.shift();
        if (next) next();
        else if (--held.busy === 0) machines.delete(machine);
      });
      if (held.busy < limits.resolutionsPerMachine) {
        held.busy += 1;
        return Promise.resolve(release);
      }
      return new Promise((resolve, reject) => {
        const grant = (): void => {
          signal.removeEventListener("abort", onAbort);
          resolve(release);
        };
        const onAbort = (): void => {
          held.waiting.splice(held.waiting.indexOf(grant), 1);
          reject(signal.reason);
        };
        held.waiting.push(grant);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    },
  };
}
