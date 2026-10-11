import { createRoot } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { EgressLinkState, HushDesktop, UpdateState } from "./desktop";
import {
  canSetAutoUpdate,
  canSetMascot,
  canSetTextSize,
  createEgressLink,
  createUpdater,
  desktopBridge,
  egressBotLink,
  isDesktop,
  parseEgressLinkState,
  parseUpdateState,
  parseWhatsNew,
  reportTheme,
  setDesktopAutoUpdate,
  setDesktopMascot,
  setDesktopTextSize,
  whatsNew,
} from "./desktop";

type Fake = HushDesktop & {
  calls: string[];
  listeners: Set<(state: UpdateState) => void>;
  emit: (state: UpdateState) => void;
};

function install(overrides: Partial<HushDesktop> = {}): Fake {
  const calls: string[] = [];
  const listeners = new Set<(state: UpdateState) => void>();
  const fake: Fake = {
    calls,
    listeners,
    emit: (state) => {
      for (const listener of listeners) listener(state);
    },
    version: "0.1.0",
    platform: "darwin",
    updater: {
      subscribe: (callback) => {
        calls.push("subscribe");
        listeners.add(callback);
        callback({ status: "idle" });
        return () => {
          calls.push("unsubscribe");
          listeners.delete(callback);
        };
      },
      check: async () => {
        calls.push("check");
      },
      install: async () => {
        calls.push("install");
      },
    },
    whatsNew: async () => ({ version: "0.1.0", items: ["One", "Two"] }),
    reportTheme: (theme) => {
      calls.push(`theme:${theme}`);
    },
    ...overrides,
  };
  (window as { hushDesktop?: unknown }).hushDesktop = fake;
  return fake;
}

afterEach(() => {
  delete (window as { hushDesktop?: unknown }).hushDesktop;
});

describe("text size", () => {
  it("is the browser's own zoom outside the desktop and in shells older than the setting", () => {
    expect(canSetTextSize()).toBe(false);
    expect(() => setDesktopTextSize(1.25)).not.toThrow();
    install();
    expect(canSetTextSize()).toBe(false);
    expect(() => setDesktopTextSize(1.25)).not.toThrow();
  });

  it("asks a shell that can to zoom its windows", () => {
    const sizes: number[] = [];
    install({ setTextSize: (size) => sizes.push(size) });
    expect(canSetTextSize()).toBe(true);
    setDesktopTextSize(1.1);
    expect(sizes).toEqual([1.1]);
  });
});

describe("mascot", () => {
  it("is nothing to switch outside the desktop and in shells older than the setting", () => {
    expect(canSetMascot()).toBe(false);
    expect(() => setDesktopMascot(false)).not.toThrow();
    install();
    expect(canSetMascot()).toBe(false);
    expect(() => setDesktopMascot(false)).not.toThrow();
  });

  it("asks a shell that can to show or hide its mascot", () => {
    const switches: boolean[] = [];
    install({ setMascot: (enabled) => switches.push(enabled) });
    expect(canSetMascot()).toBe(true);
    setDesktopMascot(false);
    setDesktopMascot(true);
    expect(switches).toEqual([false, true]);
  });
});

describe("auto update", () => {
  it("is nothing to switch outside the desktop and in shells older than the setting", () => {
    expect(canSetAutoUpdate()).toBe(false);
    expect(() => setDesktopAutoUpdate(false)).not.toThrow();
    install();
    expect(canSetAutoUpdate()).toBe(false);
    expect(() => setDesktopAutoUpdate(false)).not.toThrow();
  });

  it("asks a shell that can to start or stop its own checks", () => {
    const switches: boolean[] = [];
    install({ setAutoUpdate: (enabled) => switches.push(enabled) });
    expect(canSetAutoUpdate()).toBe(true);
    setDesktopAutoUpdate(false);
    setDesktopAutoUpdate(true);
    expect(switches).toEqual([false, true]);
  });
});

describe("desktopBridge", () => {
  it("is null in a browser and for anything that is not the bridge", () => {
    expect(desktopBridge()).toBeNull();
    expect(isDesktop()).toBe(false);
    for (const value of [true, {}, { version: "1" }, { version: "1", platform: "darwin" }]) {
      (window as { hushDesktop?: unknown }).hushDesktop = value;
      expect(desktopBridge()).toBeNull();
    }
    install({ platform: "beos" as never });
    expect(desktopBridge()).toBeNull();
  });

  it("returns the shell's bridge when its shape is right", () => {
    const fake = install();
    expect(desktopBridge()).toBe(fake);
    expect(isDesktop()).toBe(true);
    expect(desktopBridge()?.version).toBe("0.1.0");
  });
});

describe("createUpdater", () => {
  it("stays null outside the desktop and the actions resolve", async () => {
    await createRoot(async (dispose) => {
      const updater = createUpdater();
      expect(updater.state()).toBeNull();
      await expect(updater.check()).resolves.toBeUndefined();
      await expect(updater.install()).resolves.toBeUndefined();
      dispose();
    });
  });

  it("subscribes once, replays the current state, follows changes and unsubscribes on dispose", () => {
    const fake = install();
    createRoot((dispose) => {
      const updater = createUpdater();
      expect(fake.calls).toEqual(["subscribe"]);
      expect(updater.state()).toEqual({ status: "idle" });
      fake.emit({ status: "downloading", percent: 40 });
      expect(updater.state()).toEqual({ status: "downloading", percent: 40 });
      fake.emit({ status: "ready", version: "0.2.0" });
      expect(updater.state()).toEqual({ status: "ready", version: "0.2.0" });
      fake.emit({ status: "nonsense" } as never);
      expect(updater.state()).toEqual({ status: "ready", version: "0.2.0" });
      dispose();
    });
    expect(fake.calls).toEqual(["subscribe", "unsubscribe"]);
    expect(fake.listeners.size).toBe(0);
  });

  it("forwards check and install and swallows a rejected call", async () => {
    const fake = install({
      updater: {
        subscribe: () => () => {},
        check: async () => {
          throw new Error("ipc gone");
        },
        install: async () => {
          fake.calls.push("install");
        },
      },
    });
    await createRoot(async (dispose) => {
      const updater = createUpdater();
      await expect(updater.check()).resolves.toBeUndefined();
      await updater.install();
      expect(fake.calls).toEqual(["install"]);
      dispose();
    });
  });
});

describe("parseUpdateState", () => {
  it("accepts every state the shell sends and nothing else", () => {
    for (const status of ["disabled", "idle", "checking", "up-to-date", "installing"]) {
      expect(parseUpdateState({ status })).toEqual({ status });
    }
    expect(parseUpdateState({ status: "downloading", percent: 12.5 })).toEqual({
      status: "downloading",
      percent: 12.5,
    });
    expect(parseUpdateState({ status: "ready", version: "0.2.0" })).toEqual({
      status: "ready",
      version: "0.2.0",
    });
    expect(parseUpdateState({ status: "error", code: "offline" })).toEqual({
      status: "error",
      code: "offline",
    });
    for (const raw of [
      null,
      "idle",
      {},
      { status: "paused" },
      { status: "downloading" },
      { status: "downloading", percent: Number.NaN },
      { status: "ready" },
      { status: "error", code: "boom" },
      { status: "error", message: "raw text" },
    ]) {
      expect(parseUpdateState(raw)).toBeNull();
    }
  });

  it("keeps a ready update's notes as plain, trimmed lines, capped, and leaves them out otherwise", () => {
    expect(
      parseUpdateState({
        status: "ready",
        version: "0.2.0",
        notes: ["  Faster bots ", "", "   ", 3, null, `${"x".repeat(250)}  `, "a", "b", "c", "d"],
      }),
    ).toEqual({
      status: "ready",
      version: "0.2.0",
      notes: ["Faster bots", "x".repeat(200), "a", "b", "c"],
    });
    for (const notes of [undefined, [], ["", "  "], [1, {}], "one line", { 0: "x" }]) {
      const state = parseUpdateState({ status: "ready", version: "0.2.0", notes });
      expect(state).toEqual({ status: "ready", version: "0.2.0" });
      expect(state).not.toHaveProperty("notes");
    }
  });
});

describe("whatsNew", () => {
  it("is null outside the desktop, parses and caps the shell's answer, and never throws", async () => {
    expect(await whatsNew()).toBeNull();
    install();
    expect(await whatsNew()).toEqual({ version: "0.1.0", items: ["One", "Two"] });
    install({ whatsNew: async () => null });
    expect(await whatsNew()).toBeNull();
    install({
      whatsNew: async () =>
        ({ version: "0.3.0", items: ["a", "b", "c", "d", "e", "f", 7] }) as never,
    });
    expect(await whatsNew()).toEqual({ version: "0.3.0", items: ["a", "b", "c", "d", "e"] });
    install({
      whatsNew: async () => {
        throw new Error("ipc gone");
      },
    });
    expect(await whatsNew()).toBeNull();
    expect(parseWhatsNew({ version: "0.3.0", items: [] })).toBeNull();
    expect(parseWhatsNew({ items: ["x"] })).toBeNull();
  });
});

/** A shell's egress member that records its calls and reports what it is given. */
function egressBridge() {
  const calls: string[] = [];
  const listeners = new Set<(state: unknown) => void>();
  return {
    calls,
    listeners,
    emit: (state: unknown) => {
      for (const listener of listeners) listener(state);
    },
    bridge: {
      deviceId: "test-device",
      subscribe: (callback: (state: unknown) => void) => {
        calls.push("subscribe");
        listeners.add(callback);
        callback({ status: "off" });
        return () => {
          calls.push("unsubscribe");
          listeners.delete(callback);
        };
      },
      sync: async () => {
        calls.push("sync");
      },
    },
  };
}

describe("createEgressLink", () => {
  it("is offered only by a macOS shell that has it, which still counts as the desktop without it", () => {
    createRoot((dispose) => {
      expect(createEgressLink()).toBeNull();
      install();
      expect(isDesktop()).toBe(true);
      expect(createEgressLink()).toBeNull();
      const egress = egressBridge();
      install({ platform: "win32", egress: egress.bridge });
      expect(isDesktop()).toBe(true);
      expect(createEgressLink()).toBeNull();
      for (const junk of [
        { ...egress.bridge, deviceId: "" },
        { ...egress.bridge, deviceId: "x".repeat(129) },
        { ...egress.bridge, sync: undefined },
        { ...egress.bridge, subscribe: "nope" },
      ]) {
        install({ egress: junk as never });
        expect(isDesktop()).toBe(true);
        expect(createEgressLink()).toBeNull();
      }
      expect(egress.calls).toEqual([]);
      dispose();
    });
  });

  it("follows the link's status, ignores junk, and unsubscribes on dispose", () => {
    const egress = egressBridge();
    install({ egress: egress.bridge });
    createRoot((dispose) => {
      const link = createEgressLink();
      expect(link?.deviceId).toBe("test-device");
      expect(egress.calls).toEqual(["subscribe"]);
      expect(link?.state()).toEqual({ status: "off", bots: null });
      egress.emit({ status: "connecting" });
      expect(link?.state()).toEqual({ status: "connecting", bots: null });
      egress.emit({ status: "connected", code: 1 });
      expect(link?.state()).toEqual({ status: "connected", bots: null });
      egress.emit({ status: "paused" });
      egress.emit(null);
      expect(link?.state()).toEqual({ status: "connected", bots: null });
      egress.emit({ status: "connected", bots: { "bot-a": "connected" } });
      expect(link?.state()).toEqual({
        status: "connected",
        bots: new Map([["bot-a", "connected"]]),
      });
      dispose();
    });
    expect(egress.calls).toEqual(["subscribe", "unsubscribe"]);
    expect(egress.listeners.size).toBe(0);
  });

  it("says a bot this Mac does not carry is elsewhere, once a re-read from here has finished", async () => {
    const egress = egressBridge();
    const reads: (() => void)[] = [];
    install({
      egress: {
        ...egress.bridge,
        sync: () =>
          new Promise<void>((resolve) => {
            egress.calls.push("sync");
            reads.push(resolve);
          }),
      },
    });
    await createRoot(async (dispose) => {
      const link = createEgressLink();
      if (!link) throw new Error("No egress link");
      // Before the first re-read, nothing is known about which bots this Mac carries.
      egress.emit({ status: "connected", bots: { "bot-a": "connected" } });
      expect(link.linkOf("bot-a")).toBe("connected");
      expect(link.linkOf("bot-b")).toBeNull();
      const first = link.sync();
      reads.shift()?.();
      await first;
      expect(link.linkOf("bot-b")).toBe("elsewhere");
      // One shared workspace link also covers bots unnamed by older shells.
      expect(link.linkOf("bot-b", true)).toBe("connected");
      // A re-read for another bot leaves this one's line alone...
      const other = link.sync("bot-c");
      expect(link.linkOf("bot-b")).toBe("elsewhere");
      reads.shift()?.();
      await other;
      // ...while one for this bot (just switched on here) reads as not known yet...
      const second = link.sync("bot-b");
      expect(link.linkOf("bot-b")).toBeNull();
      egress.emit({
        status: "connecting",
        bots: { "bot-a": "connected", "bot-b": "connecting" },
      });
      reads.shift()?.();
      await second;
      expect(link.linkOf("bot-b")).toBe("connecting");
      dispose();
    });
  });

  it("says this Mac is offline, not elsewhere, while it cannot read its links", async () => {
    const egress = egressBridge();
    install({ egress: egress.bridge });
    await createRoot(async (dispose) => {
      const link = createEgressLink();
      if (!link) throw new Error("No egress link");
      await link.sync();
      egress.emit({ status: "offline", bots: {} });
      expect(link.linkOf("bot-a")).toBe("offline");
      // Once it carries some bot, the others are on another Mac.
      egress.emit({ status: "offline", bots: { "bot-b": "offline" } });
      expect(link.linkOf("bot-a")).toBe("elsewhere");
      dispose();
    });
  });

  it("settles which bots it carries even when the re-read fails", async () => {
    const egress = egressBridge();
    install({
      egress: {
        ...egress.bridge,
        sync: async () => {
          throw new Error("ipc gone");
        },
      },
    });
    await createRoot(async (dispose) => {
      const link = createEgressLink();
      expect(link?.linkOf("bot-a")).toBeNull();
      await link?.sync();
      expect(link?.linkOf("bot-a")).toBe("elsewhere");
      dispose();
    });
  });

  it("forwards sync and swallows a rejected call", async () => {
    const egress = egressBridge();
    install({
      egress: {
        ...egress.bridge,
        sync: async () => {
          egress.calls.push("sync");
          throw new Error("ipc gone");
        },
      },
    });
    await createRoot(async (dispose) => {
      const link = createEgressLink();
      await expect(link?.sync()).resolves.toBeUndefined();
      expect(egress.calls).toEqual(["subscribe", "sync"]);
      dispose();
    });
  });
});

describe("parseEgressLinkState", () => {
  it("keeps the statuses and bot ids alone and rejects anything else", () => {
    for (const status of ["off", "connecting", "connected", "offline", "replaced"]) {
      // An older shell reports one status for every bot it carries.
      expect(parseEgressLinkState({ status })).toEqual({ status, bots: null });
    }
    expect(parseEgressLinkState({ status: "connected", host: "relay" })).toEqual({
      status: "connected",
      bots: null,
    });
    expect(
      parseEgressLinkState({
        status: "offline",
        bots: { "bot-a": "connected", "bot-b": "offline", "bot-c": "off", "bot-d": 1 },
      }),
    ).toEqual({
      status: "offline",
      bots: new Map([
        ["bot-a", "connected"],
        ["bot-b", "offline"],
      ]),
    });
    expect(parseEgressLinkState({ status: "off", bots: {} })).toEqual({
      status: "off",
      bots: new Map(),
    });
    for (const raw of [
      null,
      "connected",
      {},
      { status: 1 },
      { status: "error" },
      { status: "connected", bots: null },
      { status: "connected", bots: ["connected"] },
      { status: "connected", bots: "bot-a" },
    ]) {
      expect(parseEgressLinkState(raw)).toBeNull();
    }
  });
});

describe("egressBotLink", () => {
  const carried: EgressLinkState = {
    status: "offline",
    bots: new Map([["bot-a", "connected"]]),
  };

  it("reads a bot's own link, not this Mac's other links", () => {
    expect(egressBotLink(carried, "bot-a", false)).toBe("connected");
    // Another bot's link here being down says nothing about a bot this Mac does not carry.
    expect(egressBotLink(carried, "bot-b", false)).toBe("elsewhere");
    expect(egressBotLink({ status: "off", bots: new Map() }, "bot-a", false)).toBe("elsewhere");
  });

  it("is not known before the shell reports or while it re-reads its links", () => {
    expect(egressBotLink(null, "bot-a", false)).toBeNull();
    expect(egressBotLink(carried, "bot-b", true)).toBeNull();
    expect(egressBotLink(carried, "bot-a", true)).toBe("connected");
  });

  it("gives an older shell's one status to every bot, and none when it carries none", () => {
    expect(egressBotLink({ status: "connected", bots: null }, "bot-a", false)).toBe("connected");
    expect(egressBotLink({ status: "replaced", bots: null }, "bot-b", false)).toBe("replaced");
    expect(egressBotLink({ status: "off", bots: null }, "bot-a", false)).toBe("elsewhere");
    expect(egressBotLink({ status: "off", bots: null }, "bot-a", true)).toBeNull();
  });
});

describe("reportTheme", () => {
  it("reaches the shell and is a no-op in a browser", () => {
    expect(() => reportTheme("dark")).not.toThrow();
    const fake = install();
    reportTheme("dark");
    reportTheme("light");
    expect(fake.calls).toEqual(["theme:dark", "theme:light"]);
  });
});
