import { createRoot } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { HushDesktop, UpdateState } from "./desktop";
import {
  createUpdater,
  desktopBridge,
  isDesktop,
  parseUpdateState,
  parseWhatsNew,
  reportTheme,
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
      moveToApplications: async () => {
        calls.push("move");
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
      await expect(updater.moveToApplications()).resolves.toBeUndefined();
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

  it("forwards the move to Applications, and is a quiet no-op for a shell without it", async () => {
    const fake = install();
    await createRoot(async (dispose) => {
      await createUpdater().moveToApplications();
      expect(fake.calls).toEqual(["subscribe", "move"]);
      dispose();
    });
    // An older shell's updater has no move; the bridge is still the bridge.
    const older = install({
      updater: { subscribe: () => () => {}, check: async () => {}, install: async () => {} },
    });
    expect(desktopBridge()).toBe(older);
    await createRoot(async (dispose) => {
      await expect(createUpdater().moveToApplications()).resolves.toBeUndefined();
      dispose();
    });
    install({
      updater: {
        subscribe: () => () => {},
        check: async () => {},
        install: async () => {},
        moveToApplications: async () => {
          throw new Error("ipc gone");
        },
      },
    });
    await createRoot(async (dispose) => {
      await expect(createUpdater().moveToApplications()).resolves.toBeUndefined();
      dispose();
    });
  });
});

describe("parseUpdateState", () => {
  it("accepts every state the shell sends and nothing else", () => {
    for (const status of ["idle", "checking", "up-to-date", "installing"]) {
      expect(parseUpdateState({ status })).toEqual({ status });
    }
    for (const reason of ["development", "location"]) {
      expect(parseUpdateState({ status: "disabled", reason })).toEqual({
        status: "disabled",
        reason,
      });
    }
    // An older shell's disabled state has no reason: a build that never updates.
    expect(parseUpdateState({ status: "disabled" })).toEqual({
      status: "disabled",
      reason: "development",
    });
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
      { status: "disabled", reason: "elsewhere" },
      { status: "disabled", reason: 1 },
    ]) {
      expect(parseUpdateState(raw)).toBeNull();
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

describe("reportTheme", () => {
  it("reaches the shell and is a no-op in a browser", () => {
    expect(() => reportTheme("dark")).not.toThrow();
    const fake = install();
    reportTheme("dark");
    reportTheme("light");
    expect(fake.calls).toEqual(["theme:dark", "theme:light"]);
  });
});
