import type { BootProgress, BotEvent, ComputerState, ComputerStatus } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { BotComputer, Computer, EnsureRunningOptions } from "./computer.js";
import { isComputerGone } from "./computer.js";
import type { ComputerBootsOptions } from "./computer-boot.js";
import { createComputerBoots, IDLE_SWEEP_MS } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import { createBotEvents } from "./events.js";
import { createMemoryRepos } from "./memory.js";

const BOT = "bot-1";
/** Another of the owner's bots, on the same machine where a test says so. */
const OTHER = "bot-2";
const MACHINE = "machine-1";
const START = Date.parse("2026-01-02T03:04:05.000Z");

interface TestComputer extends Computer {
  state: ComputerState;
  calls: {
    status: number;
    ensureRunning: number;
    stop: number;
    restartDesktop: number;
    signOut: number;
    destroy: number;
  };
}

/** Only the lifecycle methods matter here; everything else is unused. */
function testComputer(
  overrides: {
    ensureRunning?: (options?: EnsureRunningOptions) => Promise<void>;
    stop?: () => Promise<void>;
    restartDesktop?: () => Promise<void>;
    destroy?: () => Promise<void>;
  } = {},
): TestComputer {
  const unused = async (): Promise<never> => {
    throw new Error("unused in these tests");
  };
  const computer: TestComputer = {
    state: "off",
    calls: { status: 0, ensureRunning: 0, stop: 0, restartDesktop: 0, signOut: 0, destroy: 0 },
    async status() {
      computer.calls.status += 1;
      return computer.state;
    },
    async ensureRunning(options) {
      computer.calls.ensureRunning += 1;
      await overrides.ensureRunning?.(options);
      computer.state = "running";
    },
    async stop() {
      computer.calls.stop += 1;
      await overrides.stop?.();
      computer.state = "off";
    },
    async restartDesktop() {
      computer.calls.restartDesktop += 1;
      await overrides.restartDesktop?.();
    },
    async signOut() {
      computer.calls.signOut += 1;
    },
    async destroy() {
      computer.calls.destroy += 1;
      await overrides.destroy?.();
      computer.state = "off";
    },
    exec: unused,
    observe: unused,
    stream: unused,
    act: unused,
    readFile: unused,
    writeFile: unused,
    listFiles: unused,
  };
  return computer;
}

/** A computer that cannot be restarted or reset, as the owner's own machine is. */
function withoutMaintenance(computer: TestComputer): Computer {
  const { restartDesktop: _restart, signOut: _signOut, destroy: _destroy, ...bare } = computer;
  return bare;
}

/** The computer as the boot registry sees it: a screen on the named machine. */
function target(computer: Computer, machineId = MACHINE): BotComputer {
  return { machineId, computer };
}

/**
 * Another bot's screen on the same machine: a handle of its own whose
 * lifecycle (state, boot, stop) is the machine's, as every provider's is.
 */
function screenOn(machine: TestComputer): Computer {
  return { ...machine };
}

function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

function setup(options: Partial<ComputerBootsOptions> = {}) {
  const repos = createMemoryRepos();
  const events = createBotEvents(repos.events);
  const control = createComputerControl({ events });
  const clock = { ms: START };
  let sweepEvery: { callback: () => void; ms: number } | undefined;
  const boots = createComputerBoots({
    events,
    control,
    now: () => new Date(clock.ms),
    setInterval: (callback, ms) => {
      sweepEvery = { callback, ms };
    },
    ...options,
  });
  const statuses = async (botId = BOT): Promise<ComputerStatus[]> =>
    (await repos.events.listSince(botId, 0))
      .filter(
        (event): event is Extract<BotEvent, { type: "computer.status" }> =>
          event.type === "computer.status",
      )
      .map((event) => event.status);
  return { boots, control, clock, statuses, sweepEvery: () => sweepEvery };
}

function progressAt(active: number, stepStartedAt = "2026-01-02T03:04:06.000Z"): BootProgress {
  return {
    steps: [
      { id: "reserve", weight: 10, expectedMs: 1_000 },
      { id: "boot", weight: 60, expectedMs: 20_000 },
      { id: "verify", weight: 30, expectedMs: 3_000 },
    ],
    active,
    stepStartedAt,
    startedAt: "2026-01-02T03:04:05.000Z",
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("computer boots", () => {
  it("boots once for every concurrent caller and announces each transition once", async () => {
    const { boots, statuses } = setup();
    const held = gate();
    const computer = testComputer({ ensureRunning: () => held.opened });

    const first = boots.start(BOT, target(computer));
    const second = boots.start(BOT, target(testComputer()));
    await sleep(1);
    expect(boots.inFlight(BOT, MACHINE)).toEqual({});
    held.open();
    await Promise.all([first, second]);

    expect(computer.calls.ensureRunning).toBe(1);
    expect(await statuses()).toEqual([{ state: "starting" }, { state: "running" }]);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();
  });

  it("announces nothing for a computer already running", async () => {
    const { boots, statuses } = setup();
    const computer = testComputer();
    computer.state = "running";

    await boots.start(BOT, target(computer));

    expect(computer.calls.ensureRunning).toBe(0);
    expect(await statuses()).toEqual([]);
  });

  it("tells whoever saw the boot in flight when it turned out unneeded", async () => {
    const { boots, statuses } = setup();
    const computer = testComputer();
    computer.state = "running";

    const boot = boots.start(BOT, target(computer));
    // A status reader reports "starting" before the boot knows better.
    expect(boots.inFlight(BOT, MACHINE)).toEqual({});
    await boot;

    expect(computer.calls.ensureRunning).toBe(0);
    expect(await statuses()).toEqual([{ state: "running" }]);
  });

  it("fails every caller of a failed boot once and lets the next start retry", async () => {
    const { boots, statuses } = setup();
    let fail = true;
    const computer = testComputer({
      async ensureRunning() {
        if (fail) throw new Error("No capacity.");
      },
    });

    const results = await Promise.allSettled([
      boots.start(BOT, target(computer)),
      boots.start(BOT, target(computer)),
    ]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(computer.calls.ensureRunning).toBe(1);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();

    fail = false;
    await boots.start(BOT, target(computer));
    expect(await statuses()).toEqual([
      { state: "starting" },
      { state: "error" },
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("announces progress only when the active step changes, before the outcome", async () => {
    const { boots, statuses } = setup();
    const held = gate();
    let report: ((progress: BootProgress) => void) | undefined;
    const computer = testComputer({
      async ensureRunning(options) {
        report = options?.onProgress;
        await held.opened;
      },
    });

    const boot = boots.start(BOT, target(computer));
    while (!report) await sleep(1);
    report(progressAt(0));
    // Poll ticks that land on the same step announce nothing new.
    report(progressAt(0));
    report(progressAt(0));
    report(progressAt(1, "2026-01-02T03:04:07.000Z"));
    report(progressAt(1, "2026-01-02T03:04:07.000Z"));
    expect(boots.inFlight(BOT, MACHINE)).toEqual({
      progress: progressAt(1, "2026-01-02T03:04:07.000Z"),
    });
    report(progressAt(2, "2026-01-02T03:04:30.000Z"));
    held.open();
    await boot;
    // Late reports after the boot settled are ignored.
    report(progressAt(1));

    expect(await statuses()).toEqual([
      { state: "starting" },
      { state: "starting", progress: progressAt(0) },
      { state: "starting", progress: progressAt(1, "2026-01-02T03:04:07.000Z") },
      { state: "starting", progress: progressAt(2, "2026-01-02T03:04:30.000Z") },
      { state: "running" },
    ]);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();
  });
});

describe("computer idle stop", () => {
  const IDLE_MS = 30 * 60_000;

  it("stops a running computer once nobody has used it for the window", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    const computer = testComputer();
    await boots.start(BOT, target(computer));

    clock.ms += IDLE_MS - 1;
    await boots.sweep();
    expect(computer.calls.stop).toBe(0);

    // Use postpones the stop by a whole window.
    boots.touch(BOT, target(computer));
    clock.ms += IDLE_MS - 1;
    await boots.sweep();
    expect(computer.calls.stop).toBe(0);

    clock.ms += 1;
    await boots.sweep();
    expect(computer.calls.stop).toBe(1);
    expect(computer.state).toBe("off");
    expect((await statuses()).at(-1)).toEqual({ state: "off" });

    // Stopped once: later sweeps leave it alone.
    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(computer.calls.stop).toBe(1);
  });

  it("never stops a computer held by its runs or by its owner", async () => {
    const { boots, control, clock } = setup({ idleMs: IDLE_MS });
    const computer = testComputer();
    await boots.start(BOT, target(computer));

    const releaseRun = boots.hold(BOT, target(computer));
    const releaseStream = boots.hold(BOT, target(computer));
    clock.ms += IDLE_MS * 2;
    await boots.sweep();
    releaseRun();
    releaseRun();
    await boots.sweep();
    expect(computer.calls.stop).toBe(0);

    // The last release counts as use: the window starts over.
    releaseStream();
    clock.ms += IDLE_MS - 1;
    await boots.sweep();
    expect(computer.calls.stop).toBe(0);

    await control.takeOver(BOT);
    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(computer.calls.stop).toBe(0);

    await control.returnControl(BOT);
    await boots.sweep();
    expect(computer.calls.stop).toBe(1);
  });

  it("never stops mid-boot or a computer it has not seen running", async () => {
    const { boots, clock } = setup({ idleMs: IDLE_MS });
    const held = gate();
    const booting = testComputer({ ensureRunning: () => held.opened });
    const boot = boots.start(BOT, target(booting));

    // Held by a run that never booted the computer: nothing known to run.
    const idle = testComputer();
    boots.hold("bot-2", target(idle, "machine-2"))();

    clock.ms += IDLE_MS * 2;
    await boots.sweep();
    expect(booting.calls.stop).toBe(0);
    expect(idle.calls.stop).toBe(0);

    held.open();
    await boot;
    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(booting.calls.stop).toBe(1);
    expect(idle.calls.stop).toBe(0);
  });

  it("retries a failed stop on the next sweep without throwing or announcing", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    let refuse = true;
    const computer = testComputer({
      async stop() {
        if (refuse) throw new Error("The provider refused.");
      },
    });
    await boots.start(BOT, target(computer));

    clock.ms += IDLE_MS;
    await expect(boots.sweep()).resolves.toBeUndefined();
    // Still running as far as anyone knows.
    expect((await statuses()).at(-1)).toEqual({ state: "running" });

    refuse = false;
    clock.ms += IDLE_SWEEP_MS;
    await boots.sweep();
    expect(computer.calls.stop).toBe(2);
    expect((await statuses()).at(-1)).toEqual({ state: "off" });
  });

  it("ignores a look that lands while the computer is being stopped", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    const stopping = gate();
    const computer = testComputer({ stop: () => stopping.opened });
    await boots.start(BOT, target(computer));

    clock.ms += IDLE_MS;
    const sweep = boots.sweep();
    // A status read that began before the stop reports running afterwards.
    boots.touch(BOT, target(computer));
    stopping.open();
    await sweep;

    clock.ms += IDLE_MS * 2;
    await boots.sweep();
    expect(computer.calls.stop).toBe(1);
    expect(await statuses()).toEqual([
      { state: "starting" },
      { state: "running" },
      { state: "off" },
    ]);
  });

  it("idle-stops what a failed boot may have left running", async () => {
    const { boots, clock } = setup({ idleMs: IDLE_MS });
    const computer = testComputer({
      async ensureRunning() {
        throw new Error("The control server never became healthy.");
      },
    });
    await expect(boots.start(BOT, target(computer))).rejects.toThrow();

    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(computer.calls.stop).toBe(1);
  });

  it("checks authorization after a slow status probe, without booting or announcing a denied start", async () => {
    const probe = gate();
    const computer = testComputer();
    const originalStatus = computer.status;
    computer.status = async () => {
      await probe.opened;
      return originalStatus();
    };
    let allowed = true;
    const requested: string[] = [];
    const { boots, statuses } = setup({
      authorizeStart: async (botId) => {
        requested.push(botId);
        if (!allowed) throw new Error("Subscription required");
      },
    });
    const starting = boots.start(BOT, target(computer));
    allowed = false;
    probe.open();
    await expect(starting).rejects.toThrow("Subscription required");
    expect(requested).toEqual([BOT]);
    expect(computer.calls.ensureRunning).toBe(0);
    expect(await statuses()).toEqual([]);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();
  });

  it("tracks and stops an already-running machine even when new starts are forbidden", async () => {
    let authorizations = 0;
    const { boots, clock } = setup({
      idleMs: IDLE_MS,
      authorizeStart: async () => {
        authorizations += 1;
        throw new Error("Subscription required");
      },
    });
    const computer = testComputer();
    computer.state = "running";
    await boots.adopt(BOT, target(computer));
    expect(authorizations).toBe(0);
    expect(computer.calls.ensureRunning).toBe(0);
    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(computer.calls.stop).toBe(1);
  });

  it("adopts a computer another process left running or booting", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    const running = testComputer();
    running.state = "running";
    await boots.adopt(BOT, target(running));
    // Nothing to announce: the computer was already up.
    expect(await statuses()).toEqual([]);

    const booting = testComputer();
    booting.state = "starting";
    await boots.adopt("bot-2", target(booting, "machine-2"));
    expect(booting.calls.ensureRunning).toBe(1);

    const off = testComputer();
    await boots.adopt("bot-3", target(off, "machine-3"));
    expect(off.calls.ensureRunning).toBe(0);

    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(running.calls.stop).toBe(1);
    expect(booting.calls.stop).toBe(1);
    expect(off.calls.stop).toBe(0);
  });

  it("boots a computer started during its idle stop once the stop finishes", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    const stopping = gate();
    const computer = testComputer({ stop: () => stopping.opened });
    await boots.start(BOT, target(computer));

    clock.ms += IDLE_MS;
    const sweep = boots.sweep();
    const restart = boots.start(BOT, target(computer));
    await sleep(1);
    expect(computer.calls.ensureRunning).toBe(1);
    stopping.open();
    await Promise.all([sweep, restart]);

    expect(computer.calls.ensureRunning).toBe(2);
    expect(computer.state).toBe("running");
    expect(await statuses()).toEqual([
      { state: "starting" },
      { state: "running" },
      { state: "off" },
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("sweeps every minute only when enabled", async () => {
    const disabled = setup({ idleMs: 0 });
    expect(disabled.sweepEvery()).toBeUndefined();
    const computer = testComputer();
    await disabled.boots.start(BOT, target(computer));
    disabled.clock.ms += 365 * 24 * 60 * 60_000;
    await disabled.boots.sweep();
    expect(computer.calls.stop).toBe(0);

    const enabled = setup({ idleMs: IDLE_MS });
    const scheduled = enabled.sweepEvery();
    expect(scheduled?.ms).toBe(IDLE_SWEEP_MS);
    const other = testComputer();
    await enabled.boots.start(BOT, target(other));
    enabled.clock.ms += IDLE_MS;
    scheduled?.callback();
    while (other.state !== "off") await sleep(1);
    expect(other.calls.stop).toBe(1);
  });
});

describe("shared machines", () => {
  const IDLE_MS = 30 * 60_000;

  it("boots a machine once for all its bots and tells each of them every step", async () => {
    const { boots, statuses } = setup();
    const held = gate();
    let report: ((progress: BootProgress) => void) | undefined;
    const machine = testComputer({
      async ensureRunning(options) {
        report = options?.onProgress;
        await held.opened;
      },
    });

    const first = boots.start(BOT, target(machine));
    // The second bot's own screen on the same machine joins the boot in flight.
    const second = boots.start(OTHER, target(screenOn(machine)));
    while (!report) await sleep(1);
    report(progressAt(0));
    expect(boots.inFlight(OTHER, MACHINE)).toEqual({ progress: progressAt(0) });
    held.open();
    await Promise.all([first, second]);

    expect(machine.calls.ensureRunning).toBe(1);
    const heard = [
      { state: "starting" },
      { state: "starting", progress: progressAt(0) },
      { state: "running" },
    ];
    expect(await statuses(BOT)).toEqual(heard);
    expect(await statuses(OTHER)).toEqual(heard);
    expect(boots.inFlight(OTHER, MACHINE)).toBeUndefined();
  });

  it("fails every bot on a machine whose boot failed, telling each of them", async () => {
    const { boots, statuses } = setup();
    const machine = testComputer({
      async ensureRunning() {
        throw new Error("No capacity.");
      },
    });

    const results = await Promise.allSettled([
      boots.start(BOT, target(machine)),
      boots.start(OTHER, target(screenOn(machine))),
    ]);

    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(machine.calls.ensureRunning).toBe(1);
    expect(await statuses(BOT)).toEqual([{ state: "starting" }, { state: "error" }]);
    expect(await statuses(OTHER)).toEqual([{ state: "starting" }, { state: "error" }]);
  });

  it("tells a bot that joins later what happens to the machine from then on", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    const held = gate();
    let report: ((progress: BootProgress) => void) | undefined;
    const machine = testComputer({
      async ensureRunning(options) {
        report = options?.onProgress;
        await held.opened;
      },
    });

    const boot = boots.start(BOT, target(machine));
    while (!report) await sleep(1);
    // A newly made bot reads its status mid-boot: it reports "starting" itself.
    expect(boots.inFlight(OTHER, MACHINE)).toEqual({});
    report(progressAt(1));
    held.open();
    await boot;
    // A third bot first uses the machine once it runs.
    boots.touch("bot-3", target(screenOn(machine)));

    clock.ms += IDLE_MS;
    await boots.sweep();

    expect(machine.calls.stop).toBe(1);
    expect(await statuses(BOT)).toEqual([
      { state: "starting" },
      { state: "starting", progress: progressAt(1) },
      { state: "running" },
      { state: "off" },
    ]);
    expect(await statuses(OTHER)).toEqual([
      { state: "starting", progress: progressAt(1) },
      { state: "running" },
      { state: "off" },
    ]);
    expect(await statuses("bot-3")).toEqual([{ state: "off" }]);
  });

  it("boots nothing for a bot joining a machine that already runs", async () => {
    const { boots, statuses } = setup();
    const machine = testComputer();
    await boots.start(BOT, target(machine));

    await boots.start(OTHER, target(screenOn(machine)));

    expect(machine.calls.ensureRunning).toBe(1);
    expect(await statuses(OTHER)).toEqual([]);
  });

  it("keeps a machine up while any bot on it holds it", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    const machine = testComputer();
    await boots.start(BOT, target(machine));

    const releaseFirst = boots.hold(BOT, target(machine));
    const releaseSecond = boots.hold(OTHER, target(screenOn(machine)));
    clock.ms += IDLE_MS * 2;
    await boots.sweep();
    releaseFirst();
    await boots.sweep();
    expect(machine.calls.stop).toBe(0);

    // The last bot's release counts as use: the window starts over.
    releaseSecond();
    clock.ms += IDLE_MS - 1;
    await boots.sweep();
    expect(machine.calls.stop).toBe(0);

    clock.ms += 1;
    await boots.sweep();
    expect(machine.calls.stop).toBe(1);
    expect((await statuses(BOT)).at(-1)).toEqual({ state: "off" });
    expect((await statuses(OTHER)).at(-1)).toEqual({ state: "off" });
  });

  it("stops a machine only once none of its bots has used it for the window", async () => {
    const { boots, clock } = setup({ idleMs: IDLE_MS });
    const machine = testComputer();
    await boots.start(BOT, target(machine));

    clock.ms += IDLE_MS - 1;
    boots.touch(OTHER, target(screenOn(machine)));
    clock.ms += 1;
    // Idle for the window since the first bot's boot, but the second used it since.
    await boots.sweep();
    expect(machine.calls.stop).toBe(0);

    // The window counts from the second bot's use.
    clock.ms += IDLE_MS - 2;
    await boots.sweep();
    expect(machine.calls.stop).toBe(0);
    clock.ms += 1;
    await boots.sweep();
    expect(machine.calls.stop).toBe(1);
  });

  it("never stops a machine while its owner holds any of its bots' screens", async () => {
    const { boots, control, clock } = setup({ idleMs: IDLE_MS });
    const machine = testComputer();
    await boots.start(BOT, target(machine));
    boots.touch(OTHER, target(screenOn(machine)));

    // Holding a bot's screen on another machine keeps this one up no longer.
    await control.takeOver("bot-elsewhere");
    await control.takeOver(OTHER);
    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(machine.calls.stop).toBe(0);

    await control.returnControl(OTHER);
    await boots.sweep();
    expect(machine.calls.stop).toBe(1);
  });

  it("adopts a machine once for every bot on it", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    const running = testComputer();
    running.state = "running";
    await Promise.all([
      boots.adopt(BOT, target(running)),
      boots.adopt(OTHER, target(screenOn(running))),
    ]);
    const booting = testComputer();
    booting.state = "starting";
    await Promise.all([
      boots.adopt("bot-3", target(booting, "machine-2")),
      boots.adopt("bot-4", target(screenOn(booting), "machine-2")),
    ]);
    expect(booting.calls.ensureRunning).toBe(1);
    expect(await statuses("bot-4")).toEqual([{ state: "starting" }, { state: "running" }]);

    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(running.calls.stop).toBe(1);
    expect(booting.calls.stop).toBe(1);
    expect(await statuses(BOT)).toEqual([{ state: "off" }]);
    expect(await statuses(OTHER)).toEqual([{ state: "off" }]);
  });

  it("keeps separate machines independent", async () => {
    const { boots, control, clock, statuses } = setup({ idleMs: IDLE_MS });
    const first = testComputer();
    const second = testComputer({
      async ensureRunning() {
        throw new Error("No capacity.");
      },
    });

    await boots.start(BOT, target(first));
    await expect(boots.start(OTHER, target(second, "machine-2"))).rejects.toThrow();
    expect(first.calls.ensureRunning).toBe(1);
    expect(second.calls.ensureRunning).toBe(1);
    expect(await statuses(BOT)).toEqual([{ state: "starting" }, { state: "running" }]);
    expect(await statuses(OTHER)).toEqual([{ state: "starting" }, { state: "error" }]);

    // Neither a run on nor the owner's hold of one machine keeps the other up.
    const release = boots.hold(BOT, target(first));
    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(first.calls.stop).toBe(0);
    expect(second.calls.stop).toBe(1);
    expect((await statuses(OTHER)).at(-1)).toEqual({ state: "off" });
    expect((await statuses(BOT)).at(-1)).toEqual({ state: "running" });

    release();
    await control.takeOver(OTHER);
    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(first.calls.stop).toBe(1);
  });
  it("boots for every bot even when one bot's event stream fails", async () => {
    const repos = createMemoryRepos();
    const events = createBotEvents(repos.events);
    const boots = createComputerBoots({
      events: {
        ...events,
        append: (botId, build) =>
          botId === BOT ? Promise.reject(new Error("write failed")) : events.append(botId, build),
      },
    });
    const machine = testComputer();
    boots.touch(BOT, target(screenOn(machine)));

    await boots.start(OTHER, target(machine));
    expect(machine.calls.ensureRunning).toBe(1);
    const statuses = (await repos.events.listSince(OTHER, 0)).flatMap((event) =>
      event.type === "computer.status" ? [event.status.state] : [],
    );
    expect(statuses).toEqual(["starting", "running"]);
  });
});

describe("computer maintenance", () => {
  const IDLE_MS = 30 * 60_000;
  const STARTING = { state: "starting" } as const;
  const RUNNING = { state: "running" } as const;
  const OFF = { state: "off" } as const;

  it("restarts a running machine in place, announcing starting then running to every bot named", async () => {
    const { boots, statuses } = setup();
    const machine = testComputer();
    await boots.start(BOT, target(machine));

    await boots.restart([BOT, OTHER], target(machine));

    expect(machine.calls.restartDesktop).toBe(1);
    expect(machine.calls.ensureRunning).toBe(1);
    expect(machine.calls.stop).toBe(0);
    expect(await statuses(BOT)).toEqual([STARTING, RUNNING, STARTING, RUNNING]);
    // The second bot was never started here; it hears the restart all the same.
    expect(await statuses(OTHER)).toEqual([STARTING, RUNNING]);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();
  });

  it("announces error and rethrows when the desktop restart fails", async () => {
    const { boots, statuses } = setup();
    let fail = true;
    const machine = testComputer({
      async restartDesktop() {
        if (fail) throw new Error("The desktop never came back.");
      },
    });
    await boots.start(BOT, target(machine));

    await expect(boots.restart([BOT], target(machine))).rejects.toThrow(
      "The desktop never came back.",
    );
    expect(await statuses()).toEqual([STARTING, RUNNING, STARTING, { state: "error" }]);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();

    fail = false;
    await boots.restart([BOT], target(machine));
    expect(machine.calls.restartDesktop).toBe(2);
    expect((await statuses()).at(-1)).toEqual(RUNNING);
  });

  it("destroys a machine, announces off, and boots it fresh, once per bot", async () => {
    const { boots, statuses } = setup();
    const held = gate();
    const machine = testComputer({
      async ensureRunning() {
        // Only the fresh boot is held; the first goes straight through.
        if (machine.calls.ensureRunning === 2) await held.opened;
      },
    });
    await boots.start(BOT, target(machine));

    await boots.destroy([BOT, OTHER], target(machine));
    expect(machine.calls.destroy).toBe(1);
    expect(machine.state).toBe("off");
    // The fresh boot is in flight: a bot reading its status sees "starting".
    expect(boots.inFlight(OTHER, MACHINE)).toEqual({});
    await vi.waitFor(() => expect(machine.calls.ensureRunning).toBe(2));
    expect(await statuses(OTHER)).toEqual([OFF, STARTING]);

    // A later start joins that boot and boots nothing of its own.
    const joined = boots.start(OTHER, target(screenOn(machine)));
    held.open();
    await joined;
    expect(machine.calls.ensureRunning).toBe(2);
    expect(machine.state).toBe("running");
    expect(await statuses(BOT)).toEqual([STARTING, RUNNING, OFF, STARTING, RUNNING]);
    expect(await statuses(OTHER)).toEqual([OFF, STARTING, RUNNING]);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();
  });

  it("a start that arrives during a destroy or restart joins it and boots nothing of its own", async () => {
    const { boots, statuses } = setup();
    const restarting = gate();
    const destroying = gate();
    const machine = testComputer({
      restartDesktop: () => restarting.opened,
      destroy: () => destroying.opened,
    });
    await boots.start(BOT, target(machine));

    const restart = boots.restart([BOT], target(machine));
    const duringRestart = boots.start(OTHER, target(screenOn(machine)));
    restarting.open();
    await Promise.all([restart, duringRestart]);
    expect(machine.calls.ensureRunning).toBe(1);
    expect(machine.calls.restartDesktop).toBe(1);
    // A start of its own would have asked the provider whether the machine runs.
    expect(machine.calls.status).toBe(1);
    expect(await statuses(OTHER)).toEqual([STARTING, RUNNING]);

    const destroy = boots.destroy([BOT], target(machine));
    const duringDestroy = boots.start(OTHER, target(screenOn(machine)));
    destroying.open();
    await Promise.all([destroy, duringDestroy]);
    expect(machine.calls.destroy).toBe(1);
    expect(machine.calls.ensureRunning).toBe(2);
    // Only the fresh boot looked; the joined start did not.
    expect(machine.calls.status).toBe(2);
    expect(machine.state).toBe("running");
    expect(await statuses(OTHER)).toEqual([STARTING, RUNNING, OFF, STARTING, RUNNING]);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();
  });

  it("never idle-stops a machine while it is restarting or being destroyed", async () => {
    const { boots, clock } = setup({ idleMs: IDLE_MS });
    const restarting = gate();
    const destroying = gate();
    const booting = gate();
    const machine = testComputer({
      restartDesktop: () => restarting.opened,
      destroy: () => destroying.opened,
      async ensureRunning() {
        if (machine.calls.ensureRunning === 2) await booting.opened;
      },
    });
    await boots.start(BOT, target(machine));

    clock.ms += IDLE_MS * 2;
    const restart = boots.restart([BOT], target(machine));
    await boots.sweep();
    expect(machine.calls.stop).toBe(0);
    restarting.open();
    await restart;

    const destroy = boots.destroy([BOT], target(machine));
    await boots.sweep();
    expect(machine.calls.stop).toBe(0);
    destroying.open();
    await destroy;
    // The fresh boot is still in flight: nothing to stop yet either.
    await vi.waitFor(() => expect(machine.calls.ensureRunning).toBe(2));
    await boots.sweep();
    expect(machine.calls.stop).toBe(0);
    booting.open();
    await boots.start(BOT, target(machine));

    // The fresh machine is tracked: idle for the window, it is stopped.
    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(machine.calls.stop).toBe(1);
  });

  it("waits out an idle stop in flight before destroying, and tracks the fresh machine", async () => {
    const { boots, clock, statuses } = setup({ idleMs: IDLE_MS });
    const stopping = gate();
    const order: string[] = [];
    const machine = testComputer({
      async stop() {
        await stopping.opened;
        order.push("stopped");
      },
      async destroy() {
        order.push("destroyed");
      },
    });
    await boots.start(BOT, target(machine));

    clock.ms += IDLE_MS;
    const sweep = boots.sweep();
    const destroy = boots.destroy([BOT], target(machine));
    stopping.open();
    await Promise.all([sweep, destroy]);
    expect(order).toEqual(["stopped", "destroyed"]);
    expect(machine.calls.destroy).toBe(1);

    await boots.start(BOT, target(machine));
    expect(machine.calls.ensureRunning).toBe(2);
    // Exactly one "off": the stop's; the destroy of a machine already off adds none.
    expect(await statuses()).toEqual([STARTING, RUNNING, OFF, STARTING, RUNNING]);

    clock.ms += IDLE_MS;
    await boots.sweep();
    expect(machine.calls.stop).toBe(2);
    expect((await statuses()).at(-1)).toEqual(OFF);
  });

  it("refuses restart and destroy on a computer without them", async () => {
    const { boots, statuses } = setup();
    const machine = testComputer();
    const bare = withoutMaintenance(machine);
    await boots.start(BOT, target(bare));

    await expect(boots.restart([BOT], target(bare))).rejects.toThrow(
      "This computer cannot restart its desktop.",
    );
    await expect(boots.destroy([BOT], target(bare))).rejects.toThrow(
      "This computer cannot be reset.",
    );
    await expect(boots.destroy([], target(machine))).rejects.toThrow("No bot named");

    expect(machine.calls.restartDesktop).toBe(0);
    expect(machine.calls.destroy).toBe(0);
    expect(await statuses()).toEqual([STARTING, RUNNING]);
    expect(boots.inFlight(BOT, MACHINE)).toBeUndefined();
    // The machine is still tracked and usable: a start finds it running.
    await boots.start(BOT, target(bare));
    expect(machine.calls.ensureRunning).toBe(1);
  });
});

describe("isComputerGone", () => {
  it("tells a computer that went away from a command that failed", () => {
    for (const message of [
      "The computer is off. Boot it before sending commands.",
      "Computer control /v1/shell is unreachable. Is the computer running?",
      "The computer's control endpoint is not available yet.",
      "Daytona exec failed: the sandbox was deleted.",
    ]) {
      expect(isComputerGone(new Error(message))).toBe(true);
    }
    for (const message of [
      "No such file: notes.txt",
      "Computer control /v1/shell timed out.",
      "Computer control /v1/act failed (400): bad action",
    ]) {
      expect(isComputerGone(new Error(message))).toBe(false);
    }
    expect(isComputerGone("unreachable")).toBe(false);
  });
});
