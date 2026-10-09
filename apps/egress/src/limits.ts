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
