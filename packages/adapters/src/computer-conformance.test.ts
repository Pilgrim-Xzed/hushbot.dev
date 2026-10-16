import type { Computer, ComputerAction, ComputerProvider } from "@hush/core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createFakeComputerProvider } from "./fake-computer.js";
import { createFakeHostComputerProvider } from "./fake-host-computer.js";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const STREAM_BOUNDARY = "--hushframe";

/** Reads a live stream until `needle` has gone by (or it ends), then lets go of it. */
async function readStreamUntil(computer: Computer, needle: string): Promise<string> {
  const controller = new AbortController();
  const { contentType, body } = await computer.stream(controller.signal);
  expect(contentType).toContain("multipart/x-mixed-replace");
  const reader = body.getReader();
  let seen = "";
  try {
    while (!seen.includes(needle)) {
      const { done, value } = await reader.read();
      if (done) break;
      seen += Buffer.from(value).toString("latin1");
    }
  } finally {
    controller.abort();
    await reader.cancel().catch(() => {});
  }
  return seen;
}

function expectPng(base64: string): void {
  expect([...Buffer.from(base64, "base64").subarray(0, 8)]).toEqual(PNG_SIGNATURE);
}

/** What reached one screen of a machine, as a target that can tell reports it. */
// biome-ignore lint/suspicious/noExportsInTest: the conformance suite is reusable by other provider test files
export interface ConformanceScreenLog {
  execs: readonly string[];
  actions: readonly (readonly ComputerAction[])[];
  /** Live views opened so far. */
  streams: number;
}

// biome-ignore lint/suspicious/noExportsInTest: the conformance suite is reusable by other provider test files
export interface ComputerConformanceTarget {
  provider: ComputerProvider;
  /** The machine the suite drives. */
  machineId: string;
  /** The screen the suite drives on it; null is the machine's default screen. */
  screenId: string | null;
  /** A second screen on the same machine; every shared-machine target names one. */
  otherScreenId?: string;
  /**
   * A second machine, which the suite boots and stops beside the first; every
   * managed target names one, and its cleanup removes it too.
   */
  otherMachineId?: string;
  /**
   * What reached each screen of a machine (null: its default screen), for a
   * target that can tell; the suite then checks input and live views stayed
   * on their own screen.
   */
  screens?(machineId: string): ReadonlyMap<string | null, ConformanceScreenLog>;
  cleanup?: () => Promise<void>;
}

/**
 * Shared Computer semantics every provider must satisfy. Tests run in file
 * order against one computer: the lifecycle test boots it, the rest assume it
 * is running. Every computer is reached through computer({ machineId,
 * screenId }), the way the core addresses a bot's screen.
 */
// biome-ignore lint/suspicious/noExportsInTest: the conformance suite is reusable by other provider test files
export function describeComputerConformance(
  name: string,
  factory: () => Promise<ComputerConformanceTarget>,
  options: {
    timeoutMs?: number;
    // "managed" is a sandbox (boots off→running, stop→off, shell + files).
    // "host" is the owner's own machine: always reachable, never powered off,
    // GUI-only, one machine and one screen — so the lifecycle, shell, file and
    // machine tests do not apply to it.
    lifecycle?: "managed" | "host";
    // How a managed provider's machines serve bots. "shared" (the default):
    // one machine for several bots, a screen each — the cloud and container
    // types. "own": a machine serving a single bot on its default screen — a
    // Confidential bot's own cloud machine.
    machines?: "shared" | "own";
  } = {},
): void {
  const timeout = options.timeoutMs ?? 10_000;
  const managed = (options.lifecycle ?? "managed") === "managed";
  const shared = managed && (options.machines ?? "shared") === "shared";
  describe(name, () => {
    let target: ComputerConformanceTarget;
    let computer: Computer;

    beforeAll(async () => {
      target = await factory();
      if (managed && target.otherMachineId === undefined) {
        throw new Error(`${name}: a managed target names otherMachineId`);
      }
      if (shared && target.otherScreenId === undefined) {
        throw new Error(`${name}: a shared-machine target names otherScreenId`);
      }
      computer = target.provider.computer({
        machineId: target.machineId,
        screenId: target.screenId,
      });
    }, timeout);

    afterAll(async () => {
      await target?.cleanup?.();
    }, timeout);

    /** The second screen on the machine under test. */
    function otherScreen(): Computer {
      return target.provider.computer({
        machineId: target.machineId,
        screenId: target.otherScreenId ?? null,
      });
    }

    /** One screen's log so far; empty until something reached it. */
    function screenLog(screenId: string | null): ConformanceScreenLog {
      return (
        target.screens?.(target.machineId).get(screenId) ?? { execs: [], actions: [], streams: 0 }
      );
    }

    if (managed) {
      it("boots from off to running", { timeout }, async () => {
        expect(await computer.status()).toBe("off");
        await computer.ensureRunning();
        expect(await computer.status()).toBe("running");
      });

      it("execs a command and returns exit code with output", { timeout }, async () => {
        const result = await computer.exec("echo conformance");
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("conformance");
        expect(typeof result.stderr).toBe("string");
      });
    } else {
      it("is reachable and stays running; ensureRunning is a health probe", {
        timeout,
      }, async () => {
        expect(await computer.status()).toBe("running");
        await computer.ensureRunning();
        expect(await computer.status()).toBe("running");
      });

      it("refuses shell and file access to the owner's machine", { timeout }, async () => {
        await expect(computer.exec("echo nope")).rejects.toThrow();
        await expect(computer.readFile("x")).rejects.toThrow();
        await expect(computer.writeFile("x", "y")).rejects.toThrow();
        await expect(computer.listFiles(".")).rejects.toThrow();
      });

      it("can never be restarted, signed out or reset", () => {
        expect(computer.restartDesktop).toBeUndefined();
        expect(computer.signOut).toBeUndefined();
        expect(computer.destroy).toBeUndefined();
      });
    }

    it("observes the desktop as a base64 PNG with its geometry", { timeout }, async () => {
      const shot = await computer.observe();
      expect(shot.mediaType).toBe("image/png");
      expectPng(shot.base64);
      expect(shot.width).toBe(shot.screen.width);
      expect(shot.height).toBe(shot.screen.height);
      expect(shot.screen.width).toBeGreaterThan(400);
    });

    it("scales a screenshot down to maxWidth, keeping the aspect ratio", { timeout }, async () => {
      const shot = await computer.observe({ maxWidth: 400 });
      expect(shot.width).toBe(400);
      expect(shot.height).toBe(Math.round((400 * shot.screen.height) / shot.screen.width));
      expect(shot.screen.width).toBeGreaterThan(400);
      expect(shot.mediaType).toBe("image/png");
      expectPng(shot.base64);
    });

    it("streams the desktop as multipart image frames", { timeout }, async () => {
      const seen = await readStreamUntil(computer, "Content-Type: image/");
      expect(seen).toContain(STREAM_BOUNDARY);
      expect(seen).toMatch(/Content-Type: image\/(jpeg|png)/);
    });

    it("accepts desktop actions", { timeout }, async () => {
      await expect(
        computer.act([
          { type: "move", x: 10, y: 20 },
          { type: "wait", ms: 10 },
        ]),
      ).resolves.toBeUndefined();
    });

    if (managed) {
      it("round-trips files through write, read and list", { timeout }, async () => {
        await computer.writeFile("conformance/hello.txt", "hello from conformance");
        expect(await computer.readFile("conformance/hello.txt")).toBe("hello from conformance");
        const entries = await computer.listFiles("conformance");
        const file = entries.find((entry) => entry.name === "hello.txt");
        expect(file?.kind).toBe("file");
        expect(file?.size).toBeGreaterThan(0);
      });

      it("reads a file whose JSON envelope exceeds 1 MiB", { timeout }, async () => {
        // 1,000,000 bytes with a newline every 10th byte: within the control
        // server's 1 MiB content cap, yet its ASCII-escaped JSON reply tops
        // 1.1 MiB, so the read path must accept more than the content cap.
        const content = `${"a".repeat(9)}\n`.repeat(100_000);
        await computer.writeFile("conformance/large.txt", content);
        expect(await computer.readFile("conformance/large.txt")).toBe(content);
      });

      it("jails file paths to the home directory", { timeout }, async () => {
        await expect(computer.readFile("../outside")).rejects.toThrow();
        await expect(computer.readFile("/etc/passwd")).rejects.toThrow();
        await expect(computer.writeFile("../outside", "x")).rejects.toThrow();
        await expect(computer.writeFile("/etc/passwd", "x")).rejects.toThrow();
        await expect(computer.listFiles("a/../../b")).rejects.toThrow();
      });
    }

    if (shared) {
      it("shares the running machine and its home with another screen", { timeout }, async () => {
        const other = otherScreen();
        expect(await other.status()).toBe("running");
        // Joins the machine that is already up.
        await other.ensureRunning();
        expect(await computer.status()).toBe("running");

        await computer.writeFile("conformance/shared.txt", "from one screen");
        expect(await other.readFile("conformance/shared.txt")).toBe("from one screen");
        await other.writeFile("conformance/reply.txt", "from the other");
        expect(await computer.readFile("conformance/reply.txt")).toBe("from the other");
        const names = (await other.listFiles("conformance")).map((entry) => entry.name);
        expect(names).toEqual(expect.arrayContaining(["hello.txt", "shared.txt", "reply.txt"]));
      });

      it("drives two screens of the machine in parallel", { timeout }, async () => {
        const other = otherScreen();
        const shots = await Promise.all([
          computer.observe({ maxWidth: 400 }),
          other.observe({ maxWidth: 400 }),
        ]);
        for (const shot of shots) {
          expect(shot.mediaType).toBe("image/png");
          expectPng(shot.base64);
          expect(shot.width).toBe(400);
        }
        await Promise.all([
          computer.act([{ type: "move", x: 30, y: 40 }]),
          other.act([{ type: "move", x: 50, y: 60 }]),
        ]);
        const [mine, theirs] = await Promise.all([
          computer.exec("echo first screen"),
          other.exec("echo second screen"),
        ]);
        expect(mine.exitCode).toBe(0);
        expect(mine.stdout).toContain("first screen");
        expect(theirs.exitCode).toBe(0);
        expect(theirs.stdout).toContain("second screen");
        const views = await Promise.all([
          readStreamUntil(computer, "Content-Type: image/"),
          readStreamUntil(other, "Content-Type: image/"),
        ]);
        for (const seen of views) expect(seen).toMatch(/Content-Type: image\/(jpeg|png)/);
      });

      it("keeps input and live views on their own screen", { timeout }, async (context) => {
        context.skip(!target.screens, "this target cannot tell its screens apart");
        const mineId = target.screenId;
        const theirsId = target.otherScreenId ?? null;
        const other = otherScreen();
        const mineStreams = screenLog(mineId).streams;
        const theirsStreams = screenLog(theirsId).streams;

        const mineMove: ComputerAction[] = [{ type: "move", x: 71, y: 72 }];
        const theirsMove: ComputerAction[] = [{ type: "move", x: 81, y: 82 }];
        await Promise.all([computer.act(mineMove), other.act(theirsMove)]);
        await Promise.all([computer.exec("echo only mine"), other.exec("echo only theirs")]);
        await readStreamUntil(other, "Content-Type: image/");

        const mine = screenLog(mineId);
        const theirs = screenLog(theirsId);
        expect(mine.actions).toContainEqual(mineMove);
        expect(mine.actions).not.toContainEqual(theirsMove);
        expect(theirs.actions).toContainEqual(theirsMove);
        expect(theirs.actions).not.toContainEqual(mineMove);
        expect(mine.execs).toContain("echo only mine");
        expect(mine.execs).not.toContain("echo only theirs");
        expect(theirs.execs).toContain("echo only theirs");
        expect(theirs.execs).not.toContain("echo only mine");
        expect(mine.streams).toBe(mineStreams);
        expect(theirs.streams).toBe(theirsStreams + 1);
      });

      it("stops and boots the machine for every screen at once", { timeout }, async () => {
        const other = otherScreen();
        await other.stop();
        expect(await computer.status()).toBe("off");
        expect(await other.status()).toBe("off");
        await expect(computer.exec("echo off")).rejects.toThrow();

        // Both screens ask at once: one machine comes up for the two of them.
        await Promise.all([computer.ensureRunning(), other.ensureRunning()]);
        expect(await computer.status()).toBe("running");
        expect(await other.status()).toBe("running");
        expect((await other.exec("echo back")).stdout).toContain("back");
      });
    }

    if (managed) {
      it("keeps distinct machines independent", { timeout }, async () => {
        // The same screen id on another machine names another computer.
        const elsewhere = target.provider.computer({
          machineId: target.otherMachineId ?? "",
          screenId: target.screenId,
        });
        expect(await elsewhere.status()).toBe("off");
        expect(await computer.status()).toBe("running");

        await elsewhere.ensureRunning();
        expect(await elsewhere.status()).toBe("running");
        await expect(elsewhere.readFile("conformance/hello.txt")).rejects.toThrow();
        await elsewhere.writeFile("conformance/elsewhere.txt", "another home");
        expect(await elsewhere.readFile("conformance/elsewhere.txt")).toBe("another home");
        await expect(computer.readFile("conformance/elsewhere.txt")).rejects.toThrow();

        await elsewhere.stop();
        expect(await elsewhere.status()).toBe("off");
        expect(await computer.status()).toBe("running");
        expect(await computer.readFile("conformance/hello.txt")).toBe("hello from conformance");
      });

      it("refreshes its egress without ever booting a machine", { timeout }, async () => {
        const elsewhere = target.provider.computer({
          machineId: target.otherMachineId ?? "",
          screenId: target.screenId,
        });
        await elsewhere.refreshEgress?.();
        expect(await elsewhere.status()).toBe("off");
        await computer.refreshEgress?.();
        expect(await computer.status()).toBe("running");
        expect((await computer.exec("echo refreshed")).stdout).toContain("refreshed");
      });

      it("restarts in place, signs out, and comes back fresh after destroy", {
        timeout,
      }, async (context) => {
        context.skip(
          !computer.restartDesktop || !computer.signOut || !computer.destroy,
          "this provider cannot restart, sign out or reset its machines",
        );
        await computer.writeFile("conformance/kept.txt", "through a restart and a sign-out");
        await computer.restartDesktop?.();
        expect(await computer.status()).toBe("running");
        expect(await computer.readFile("conformance/kept.txt")).toBe(
          "through a restart and a sign-out",
        );

        await computer.signOut?.();
        expect(await computer.status()).toBe("running");
        expect(await computer.readFile("conformance/kept.txt")).toBe(
          "through a restart and a sign-out",
        );
        expect((await computer.exec("echo signed out")).stdout).toContain("signed out");

        await computer.destroy?.();
        expect(await computer.status()).toBe("off");
        await expect(computer.exec("echo gone")).rejects.toThrow();

        // The next boot is a fresh machine: an empty home, not the old one resumed.
        await computer.ensureRunning();
        expect(await computer.status()).toBe("running");
        await expect(computer.readFile("conformance/kept.txt")).rejects.toThrow();
        await expect(computer.readFile("conformance/hello.txt")).rejects.toThrow();
        expect((await computer.exec("echo fresh")).stdout).toContain("fresh");
      });
    }
  });
}

describeComputerConformance("fake computer (shared machine)", async () => {
  const provider = createFakeComputerProvider();
  return {
    provider,
    machineId: "machine-conformance",
    screenId: "screen-one",
    otherScreenId: "screen-two",
    otherMachineId: "machine-elsewhere",
    screens: (machineId) => provider.inspect(machineId).screens,
  };
});

describeComputerConformance(
  "fake computer (own machine)",
  async () => ({
    provider: createFakeComputerProvider(),
    machineId: "bot-conformance",
    screenId: null,
    otherMachineId: "bot-elsewhere",
  }),
  { machines: "own" },
);

describeComputerConformance(
  "fake host computer",
  async () => ({
    provider: createFakeHostComputerProvider(),
    machineId: "host",
    screenId: null,
  }),
  { lifecycle: "host" },
);

describe("fake host computer bookkeeping", () => {
  it("stays running, never powers off, and is one machine whichever screen asks", async () => {
    const provider = createFakeHostComputerProvider();
    const computer = provider.computer({ machineId: "host", screenId: null });
    // The ref is ignored: the owner's Mac has one screen.
    const sameMachine = provider.computer({ machineId: "elsewhere", screenId: "s2" });
    expect(await computer.status()).toBe("running");
    await computer.act([{ type: "move", x: 3, y: 4 }]);
    await sameMachine.act([{ type: "move", x: 5, y: 6 }]);
    await readStreamUntil(sameMachine, STREAM_BOUNDARY);
    await computer.stop(); // a no-op: hush never powers off the owner's machine
    expect(await computer.status()).toBe("running");
    expect(await sameMachine.status()).toBe("running");
    const inspected = provider.inspect();
    expect(inspected.actions).toEqual([
      [{ type: "move", x: 3, y: 4 }],
      [{ type: "move", x: 5, y: 6 }],
    ]);
    expect(inspected.streams).toBe(1);
  });

  it("reports error and refuses work when the daemon is unreachable", async () => {
    const provider = createFakeHostComputerProvider();
    const computer = provider.computer({ machineId: "host", screenId: null });
    provider.setReachable(false);
    expect(await computer.status()).toBe("error");
    await expect(computer.ensureRunning()).rejects.toThrow(/unreachable/);
    await expect(computer.observe()).rejects.toThrow(/unreachable/);
    provider.setReachable(true);
    await expect(computer.ensureRunning()).resolves.toBeUndefined();
    expect(provider.inspect().ensureCalls).toBe(2);
  });
});

describe("fake computer bookkeeping", () => {
  it("records execs, actions and views per machine and per screen", async () => {
    const provider = createFakeComputerProvider();
    const first = provider.computer({ machineId: "m1", screenId: "s1" });
    const second = provider.computer({ machineId: "m1", screenId: "s2" });
    const byDefault = provider.computer({ machineId: "m1", screenId: null });
    await first.ensureRunning();
    await first.exec("echo hi");
    await second.act([{ type: "move", x: 1, y: 2 }]);
    await byDefault.exec("echo default");
    await readStreamUntil(second, STREAM_BOUNDARY);

    const inspected = provider.inspect("m1");
    expect(inspected.state).toBe("running");
    // Machine-wide totals, then each screen's share.
    expect(inspected.execs).toEqual(["echo hi", "echo default"]);
    expect(inspected.actions).toEqual([[{ type: "move", x: 1, y: 2 }]]);
    expect(inspected.streams).toBe(1);
    expect(inspected.screens.get("s1")).toEqual({
      execs: ["echo hi"],
      actions: [],
      streams: 0,
      opens: [],
      currentUrl: null,
    });
    expect(inspected.screens.get("s2")).toEqual({
      execs: [],
      actions: [[{ type: "move", x: 1, y: 2 }]],
      streams: 1,
      opens: [],
      currentUrl: null,
    });
    expect(inspected.screens.get(null)).toEqual({
      execs: ["echo default"],
      actions: [],
      streams: 0,
      opens: [],
      currentUrl: null,
    });
    expect(provider.inspect("other").execs).toEqual([]);
  });

  it("shares state, boots and the home across a machine's screens", async () => {
    const provider = createFakeComputerProvider();
    const first = provider.computer({ machineId: "m1", screenId: "s1" });
    const second = provider.computer({ machineId: "m1", screenId: "s2" });
    expect(await second.status()).toBe("off");
    await first.ensureRunning({ onProgress: () => {} });
    expect(await second.status()).toBe("running");
    await second.ensureRunning();
    expect(provider.inspect("m1").boots).toEqual([{ onProgress: true }, { onProgress: false }]);

    await first.writeFile("notes/today.txt", "shared");
    expect(await second.readFile("notes/today.txt")).toBe("shared");
    expect(await second.listFiles("notes")).toEqual([{ name: "today.txt", kind: "file", size: 6 }]);
    expect(provider.inspect("m1").files.get("notes/today.txt")).toBe("shared");

    await second.stop();
    expect(await first.status()).toBe("off");
    await expect(first.exec("ls")).rejects.toThrow(/off/);
  });

  it("keeps machines apart", async () => {
    const provider = createFakeComputerProvider();
    const mine = provider.computer({ machineId: "m1", screenId: "s1" });
    // Same screen id, another machine.
    const theirs = provider.computer({ machineId: "m2", screenId: "s1" });
    await mine.ensureRunning();
    expect(await theirs.status()).toBe("off");
    await mine.writeFile("notes.txt", "mine");
    await theirs.ensureRunning();
    await expect(theirs.readFile("notes.txt")).rejects.toThrow(/No such file/);
    await theirs.stop();
    expect(await mine.status()).toBe("running");
    expect(provider.inspect("m2").files.size).toBe(0);
  });

  it("reports its fixed screen and clamps maxWidth to it", async () => {
    const provider = createFakeComputerProvider();
    const computer = provider.computer({ machineId: "m1", screenId: "s1" });
    await computer.ensureRunning();
    expect(await computer.observe({ maxWidth: 4000 })).toMatchObject({
      width: 1600,
      height: 1000,
      screen: { width: 1600, height: 1000 },
    });
    expect(await computer.observe({ maxWidth: 1280 })).toMatchObject({ width: 1280, height: 800 });
  });

  it("counts restarts and sign-outs, and destroy is a new machine with an empty home", async () => {
    const provider = createFakeComputerProvider();
    const computer = provider.computer({ machineId: "m1", screenId: "s1" });
    const record = provider.inspect("m1");
    await expect(computer.restartDesktop?.()).rejects.toThrow("The computer is off.");
    await expect(computer.signOut?.()).rejects.toThrow("The computer is off.");
    expect(record).toMatchObject({ restarts: 0, signOuts: 0, generation: 1 });

    await computer.ensureRunning();
    await computer.writeFile("notes.txt", "kept");
    await computer.restartDesktop?.();
    await computer.signOut?.();
    expect(record).toMatchObject({ restarts: 1, signOuts: 1, generation: 1, state: "running" });
    expect(await computer.readFile("notes.txt")).toBe("kept");

    // Destroy works on a machine that is off too, and forgets its boots.
    await computer.stop();
    await computer.destroy?.();
    expect(record).toMatchObject({ generation: 2, state: "off" });
    expect(record.files.size).toBe(0);
    expect(record.boots).toEqual([]);
    await computer.ensureRunning();
    expect(record.boots).toHaveLength(1);
    await expect(computer.readFile("notes.txt")).rejects.toThrow("No such file");
  });

  it("rejects commands while off and stops back to off", async () => {
    const provider = createFakeComputerProvider();
    const computer = provider.computer({ machineId: "m1", screenId: null });
    await expect(computer.exec("ls")).rejects.toThrow(/off/);
    await computer.ensureRunning();
    await computer.stop();
    expect(await computer.status()).toBe("off");
  });
});

describe("fake computer pages", () => {
  it("reads the page its screen shows, after an open action or a read with a url, per screen", async () => {
    const provider = createFakeComputerProvider();
    const first = provider.computer({ machineId: "m1", screenId: "s1" });
    const second = provider.computer({ machineId: "m1", screenId: "s2" });
    await first.ensureRunning();
    expect(await first.readPage?.({})).toBeNull();
    provider.inspect("m1").pages.set("https://x.com/i/status/1", {
      url: "https://x.com/i/status/1",
      title: "A thread",
      total: 0,
      text: "First post. Second post. Third post.",
      links: [{ text: "reply", href: "https://x.com/i/status/2" }],
    });
    await first.act([{ type: "open", url: "https://x.com/i/status/1", newTab: false }]);
    const page = await first.readPage?.({ offset: 12, limit: 12, links: true });
    expect(page).toEqual({
      url: "https://x.com/i/status/1",
      title: "A thread",
      total: 36,
      text: "Second post.",
      links: [{ text: "reply", href: "https://x.com/i/status/2" }],
      challenge: null,
    });
    // A read with a url opens it; an unknown address gets a plain page naming its host.
    const other = await second.readPage?.({ url: "https://www.threads.com/search?q=hush" });
    expect(other).toMatchObject({
      url: "https://www.threads.com/search?q=hush",
      title: "www.threads.com",
    });
    expect(other?.links).toBeUndefined();
    const inspected = provider.inspect("m1");
    expect(inspected.screens.get("s1")?.opens).toEqual(["https://x.com/i/status/1"]);
    expect(inspected.screens.get("s2")?.currentUrl).toBe("https://www.threads.com/search?q=hush");
    expect(inspected.screens.get("s1")?.currentUrl).toBe("https://x.com/i/status/1");
  });
});

describe("fake computer live view", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A running fake computer's live view, read by the test. */
  async function openView() {
    vi.useFakeTimers();
    const provider = createFakeComputerProvider();
    const computer = provider.computer({ machineId: "m1", screenId: "s1" });
    await computer.ensureRunning();
    const controller = new AbortController();
    const reader = (await computer.stream(controller.signal)).body.getReader();
    return { provider, computer, controller, reader };
  }

  /** Whether `promise` has settled once pending timers and microtasks have run. */
  async function settled(promise: Promise<unknown>): Promise<boolean> {
    let done = false;
    void promise.then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    return done;
  }

  it("sends a frame at once, then one per keepalive until the viewer leaves", async () => {
    const { controller, reader } = await openView();
    const first = await reader.read();
    expect(Buffer.from(first.value ?? []).toString("latin1")).toMatch(
      /^--hushframe\r\nContent-Type: image\/png\r\nContent-Length: \d+\r\n\r\n/,
    );

    const next = reader.read();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(await settled(next)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await next).toEqual(first);

    controller.abort();
    expect((await reader.read()).done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds one frame for a slow reader instead of a backlog", async () => {
    const { reader } = await openView();
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await reader.read()).done).toBe(false);
    expect(await settled(reader.read())).toBe(false);

    await reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends when the computer stops", async () => {
    const { computer, reader } = await openView();
    await reader.read();
    await computer.stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await reader.read()).done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends when another screen stops the machine", async () => {
    const { provider, reader } = await openView();
    await reader.read();
    await provider.computer({ machineId: "m1", screenId: "s2" }).stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await reader.read()).done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
