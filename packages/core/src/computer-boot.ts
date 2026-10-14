import type { BootProgress, ComputerState, ComputerStatus } from "@hush/contracts";
import type { BotComputer, Computer } from "./computer.js";
import type { ComputerControl } from "./computer-control.js";
import type { BotEvents } from "./events.js";

/** A machine nobody has used for this long is stopped to save cost. */
export const COMPUTER_IDLE_MS = 30 * 60_000;
/** How often idle machines are looked for. */
export const IDLE_SWEEP_MS = 60_000;

export interface ComputerBootsOptions {
  events: BotEvents;
  now?: () => Date;
  /** Revalidates access immediately before starting or resuming a provider machine. */
  authorizeStart?: (botId: string) => Promise<void>;
  /** An owner holding any bot's screen is using the machine, so it is never stopped meanwhile. */
  control?: Pick<ComputerControl, "snapshot">;
  /** Stops a machine known to run once unused this long; 0 or absent never does. */
  idleMs?: number;
  /** Timer seam for tests; defaults to an unref'd interval. */
  setInterval?: (sweep: () => void, ms: number) => void;
}

/**
 * The one place this process boots, tracks and idles machines. Several bots
 * can share one machine (each on its own screen), so boots, use and idle
 * stops are per machine, while every transition is announced on the event
 * stream of each bot known to be on it — the UI follows along whether a bot,
 * its owner or bot creation asked for the boot. Every call names the bot
 * asking, which makes it known on that machine.
 */
export interface ComputerBoots {
  /**
   * Boots the machine unless it already runs. A second caller, for any bot on
   * it, joins the boot in flight; "starting", step changes and then "running"
   * or "error" are each announced once. A machine already running announces
   * nothing.
   */
  start(botId: string, target: BotComputer): Promise<void>;
  /**
   * The machine's boot in flight, with its latest progress. Whoever reads it
   * may report "starting", so a boot that turns out unneeded then announces
   * "running".
   */
  inFlight(botId: string, machineId: string): { progress?: BootProgress } | undefined;
  /**
   * A machine this process has not booted or used, e.g. one left running by
   * an earlier process: tracked for idle stop when it runs, its boot carried
   * on when it is still starting. Never throws.
   */
  adopt(botId: string, target: BotComputer): Promise<void>;
  /** The running machine was used just now (a tool call, owner input, a look). */
  touch(botId: string, target: BotComputer): void;
  /** A run uses the machine until the returned release is called. */
  hold(botId: string, target: BotComputer): () => void;
  /**
   * Restarts the desktop of a running machine in place, after any boot or
   * stop in flight: "starting" then "running" or "error" are announced to
   * every bot named, and a start that arrives meanwhile joins it. Rejects
   * on a computer that cannot restart its desktop.
   */
  restart(botIds: readonly string[], target: BotComputer): Promise<void>;
  /**
   * Destroys the machine, after any boot or stop in flight, and boots a
   * fresh one: "off" is announced to every bot named, then the boot's
   * transitions. Resolves once the machine is gone, with the fresh boot
   * still in flight for `start` to join; its failure surfaces there.
   */
  destroy(botIds: readonly string[], target: BotComputer): Promise<void>;
  /** Stops each known-running machine idle for the window; never throws. */
  sweep(): Promise<void>;
}

interface Boot {
  promise: Promise<void>;
  progress: BootProgress | undefined;
  /** Someone was told "starting" before the boot knew it was needed. */
  observed: boolean;
}

interface Use {
  computer: Computer;
  /** Known to run in this process: booted, used, or seen running. */
  running: boolean;
  /** Active runs, across every bot on the machine. */
  holds: number;
  lastUsedMs: number;
}

/** Progress worth announcing again: a new deployment or a new active step. */
function stepKey(progress: BootProgress): string {
  return `${progress.startedAt}|${progress.active}|${progress.steps[progress.active]?.id}`;
}

export function createComputerBoots(options: ComputerBootsOptions): ComputerBoots {
  const { events } = options;
  const now = options.now ?? (() => new Date());
  const idleMs = options.idleMs ?? 0;
  const boots = new Map<string, Boot>();
  const uses = new Map<string, Use>();
  const stopping = new Map<string, Promise<void>>();
  /** The bots known to be on each machine, in the order they became known. */
  const members = new Map<string, Set<string>>();

  const join = (botId: string, machineId: string): void => {
    let bots = members.get(machineId);
    if (!bots) {
      bots = new Set();
      members.set(machineId, bots);
    }
    bots.add(botId);
  };

  const announce = async (machineId: string, status: ComputerStatus): Promise<void> => {
    // The boot registry only ever runs bots' own (sandbox) machines; the
    // host (local) computer is never booted or idle-swept. One bot's stream
    // failing never fails the machine for the others: a missed status is
    // caught up on that bot's next status read.
    const bots = [...(members.get(machineId) ?? [])];
    await Promise.all(
      bots.map((botId) =>
        events
          .append(botId, (seq) => ({ type: "computer.status", seq, surface: "own", status }))
          .catch(() => {}),
      ),
    );
  };

  const useFor = (machineId: string, computer: Computer): Use => {
    let use = uses.get(machineId);
    if (!use) {
      use = { computer, running: false, holds: 0, lastUsedMs: now().getTime() };
      uses.set(machineId, use);
    }
    return use;
  };

  const markUsed = (machineId: string, computer: Computer): void => {
    // A look that began before an idle stop must not mark the stopped machine running.
    if (stopping.has(machineId)) return;
    const use = useFor(machineId, computer);
    use.computer = computer;
    use.running = true;
    use.lastUsedMs = now().getTime();
  };

  const boot = async (
    botId: string,
    machineId: string,
    computer: Computer,
    record: Boot,
  ): Promise<void> => {
    // An idle stop in flight finishes first, so this boot sees the machine off.
    await stopping.get(machineId);
    let state: ComputerState;
    try {
      state = await computer.status();
    } catch {
      state = "error";
    }
    if (state === "running") {
      markUsed(machineId, computer);
      // Whoever was told "starting" meanwhile learns it was already up.
      if (record.observed) await announce(machineId, { state: "running" });
      return;
    }
    await options.authorizeStart?.(botId);
    await announce(machineId, { state: "starting" });
    // Progress arrives synchronously; its announcements queue in order and
    // all land before the boot's outcome.
    let appends = Promise.resolve();
    let lastKey: string | undefined;
    let settled = false;
    const onProgress = (progress: BootProgress): void => {
      if (settled) return;
      record.progress = progress;
      const key = stepKey(progress);
      if (key === lastKey) return;
      lastKey = key;
      appends = appends.then(() => announce(machineId, { state: "starting", progress }));
    };
    try {
      await computer.ensureRunning({ onProgress });
    } catch (error) {
      settled = true;
      await appends;
      // A failed boot can leave a provider instance up and billed: the idle
      // stop still covers it, and stopping one that is off is a no-op.
      markUsed(machineId, computer);
      await announce(machineId, { state: "error" });
      throw error;
    }
    settled = true;
    await appends;
    markUsed(machineId, computer);
    await announce(machineId, { state: "running" });
  };

  const stopIdle = (machineId: string, use: Use): Promise<void> => {
    uses.delete(machineId);
    const done = (async () => {
      try {
        await use.computer.stop();
      } catch {
        // Still running as far as anyone knows: the next sweep tries again.
        if (!uses.has(machineId)) uses.set(machineId, use);
        return;
      }
      await announce(machineId, { state: "off" });
    })().finally(() => stopping.delete(machineId));
    stopping.set(machineId, done);
    return done;
  };

  /** An owner holding any bot's screen on the machine is using it. */
  const ownerHolds = (machineId: string): boolean =>
    [...(members.get(machineId) ?? [])].some(
      (botId) => options.control?.snapshot(botId).holder === "owner",
    );

  const sweep = async (): Promise<void> => {
    if (idleMs <= 0) return;
    const nowMs = now().getTime();
    const idle = [...uses].filter(
      ([machineId, use]) =>
        use.running &&
        use.holds === 0 &&
        nowMs - use.lastUsedMs >= idleMs &&
        !boots.has(machineId) &&
        !stopping.has(machineId) &&
        !ownerHolds(machineId),
    );
    await Promise.all(idle.map(([machineId, use]) => stopIdle(machineId, use)));
  };

  if (idleMs > 0) {
    const schedule =
      options.setInterval ??
      ((callback: () => void, ms: number) => {
        setInterval(callback, ms).unref();
      });
    schedule(() => {
      void sweep().catch(() => {});
    }, IDLE_SWEEP_MS);
  }

  /**
   * Installs the record `start` joins and `sweep` steps around, taking over
   * from any boot in flight (whose own cleanup then leaves this one alone).
   */
  const claim = (machineId: string): { current: Boot | undefined; record: Boot } => {
    const current = boots.get(machineId);
    const record: Boot = { promise: Promise.resolve(), progress: undefined, observed: false };
    boots.set(machineId, record);
    return { current, record };
  };

  const cleared = (machineId: string, record: Boot) => (): void => {
    if (boots.get(machineId) === record) boots.delete(machineId);
  };

  const start = (botId: string, { machineId, computer }: BotComputer): Promise<void> => {
    join(botId, machineId);
    const current = boots.get(machineId);
    if (current) return current.promise;
    const { record } = claim(machineId);
    record.promise = boot(botId, machineId, computer, record).finally(cleared(machineId, record));
    return record.promise;
  };

  const restart = (botIds: readonly string[], { machineId, computer }: BotComputer) => {
    for (const botId of botIds) join(botId, machineId);
    const { current, record } = claim(machineId);
    record.promise = (async () => {
      await current?.promise.catch(() => {});
      await stopping.get(machineId);
      if (!computer.restartDesktop) throw new Error("This computer cannot restart its desktop.");
      await announce(machineId, { state: "starting" });
      try {
        await computer.restartDesktop();
      } catch (error) {
        await announce(machineId, { state: "error" });
        throw error;
      }
      markUsed(machineId, computer);
      await announce(machineId, { state: "running" });
    })().finally(cleared(machineId, record));
    return record.promise;
  };

  const destroy = (botIds: readonly string[], { machineId, computer }: BotComputer) => {
    const leader = botIds[0];
    if (leader === undefined) return Promise.reject(new Error("No bot named for the reset."));
    for (const botId of botIds) join(botId, machineId);
    const { current, record } = claim(machineId);
    const destroyed = (async () => {
      await current?.promise.catch(() => {});
      await stopping.get(machineId);
      if (!computer.destroy) throw new Error("This computer cannot be reset.");
      await computer.destroy();
      const use = uses.get(machineId);
      uses.delete(machineId);
      // An idle stop just waited out has told everyone already.
      if (use?.running) await announce(machineId, { state: "off" });
    })();
    // The fresh boot's failure is for whoever starts the machine next.
    record.promise = destroyed
      .then(() => boot(leader, machineId, computer, record))
      .finally(cleared(machineId, record));
    record.promise.catch(() => {});
    return destroyed;
  };

  return {
    start,
    restart,
    destroy,

    inFlight(botId, machineId) {
      join(botId, machineId);
      const record = boots.get(machineId);
      if (!record) return undefined;
      record.observed = true;
      return record.progress ? { progress: record.progress } : {};
    },

    async adopt(botId, target) {
      const { machineId, computer } = target;
      join(botId, machineId);
      if (uses.has(machineId) || boots.has(machineId) || stopping.has(machineId)) return;
      let state: ComputerState;
      try {
        state = await computer.status();
      } catch {
        return;
      }
      if (state === "running") markUsed(machineId, computer);
      else if (state === "starting") await start(botId, target).catch(() => {});
    },

    touch(botId, { machineId, computer }) {
      join(botId, machineId);
      markUsed(machineId, computer);
    },

    hold(botId, { machineId, computer }) {
      join(botId, machineId);
      const use = useFor(machineId, computer);
      use.holds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        use.holds -= 1;
        use.lastUsedMs = now().getTime();
        if (!use.running && use.holds === 0 && uses.get(machineId) === use) {
          uses.delete(machineId);
        }
      };
    },

    sweep,
  };
}
