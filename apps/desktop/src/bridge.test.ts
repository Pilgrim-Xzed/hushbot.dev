import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BRIDGE_CHANNELS,
  DEVICE_ARGUMENT,
  deviceArgument,
  VERSION_ARGUMENT,
  versionArgument,
} from "./bridge.js";

describe("process arguments", () => {
  it("prefixes the version with the literal the preload looks for", () => {
    expect(versionArgument("0.1.0")).toBe("--hush-version=0.1.0");
    expect(versionArgument("0.1.0").startsWith(VERSION_ARGUMENT)).toBe(true);
  });

  it("prefixes the device id the same way", () => {
    const id = "3f2b8c1e-9a4d-4e7b-8c2f-1d5e6a7b8c9d";
    expect(deviceArgument(id)).toBe(`--hush-device=${id}`);
    expect(deviceArgument(id).startsWith(DEVICE_ARGUMENT)).toBe(true);
  });
});

describe("main preload", () => {
  const code = readFileSync(new URL("./main-preload.cts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  it("defines the bridge channels", () => {
    expect(BRIDGE_CHANNELS).toEqual({
      updaterSubscribe: "desktop:updater-subscribe",
      updaterUnsubscribe: "desktop:updater-unsubscribe",
      updaterState: "desktop:updater-state",
      updaterCheck: "desktop:updater-check",
      updaterInstall: "desktop:updater-install",
      whatsNew: "desktop:whats-new",
      loadClaudeFonts: "desktop:load-claude-fonts",
      reportTheme: "desktop:report-theme",
      egressSubscribe: "desktop:egress-subscribe",
      egressUnsubscribe: "desktop:egress-unsubscribe",
      egressState: "desktop:egress-state",
      egressSync: "desktop:egress-sync",
      setTextSize: "desktop:set-text-size",
      setMascot: "desktop:set-mascot",
      setAutoUpdate: "desktop:set-auto-update",
    });
    const literals = [...code.matchAll(/["'`](desktop:[^"'`]*)["'`]/g)].map((match) => match[1]);
    expect(literals.sort()).toEqual(Object.values(BRIDGE_CHANNELS).sort());
    for (const [key, value] of Object.entries(BRIDGE_CHANNELS)) {
      expect(code).toContain(`${key}: "${value}"`);
    }
  });

  it("reads the version and the device id from the same arguments main appends", () => {
    expect(code).toContain(`"${VERSION_ARGUMENT}"`);
    expect(code).toContain(`"${DEVICE_ARGUMENT}"`);
    expect(code).toMatch(/process\.argv\.find\(/);
  });

  it("exposes only hushDesktop and never ipcRenderer itself", () => {
    expect(code.match(/exposeInMainWorld\(/g)).toHaveLength(1);
    expect(code).toMatch(/exposeInMainWorld\("hushDesktop",/);
    for (const use of code.match(/ipcRenderer\.\w+\(/g) ?? []) {
      expect(["invoke", "send", "on", "removeListener"]).toContain(use.slice(12, -1));
    }
    const calls = code.match(/ipcRenderer\.(?:invoke|send|on|removeListener)\([^\n]*/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toMatch(/\(CHANNELS\.\w+/);
  });

  it("exposes exactly the calls apps/web/src/lib/desktop.ts expects", () => {
    const exposed = code.slice(code.indexOf('exposeInMainWorld("hushDesktop"'));
    const keys = [...exposed.matchAll(/^ {2}(\w+)[:,]/gm)].map((match) => match[1]);
    expect(keys).toEqual([
      "version",
      "platform",
      "updater",
      "egress",
      "whatsNew",
      "loadClaudeFonts",
      "reportTheme",
      "setTextSize",
      "setMascot",
      "setAutoUpdate",
    ]);
    const members = (name: string) => {
      const start = exposed.indexOf(`\n  ${name}: {`);
      expect(start).toBeGreaterThan(-1);
      const block = exposed.slice(start, exposed.indexOf("\n  },", start));
      return [...block.matchAll(/^ {4}(\w+)[:,]/gm)].map((match) => match[1]);
    };
    expect(members("updater")).toEqual(["subscribe", "check", "install"]);
    expect(members("egress")).toEqual(["deviceId", "subscribe", "sync"]);
  });

  it("never carries a link credential or the relay's address", () => {
    for (const word of ["password", "fingerprint", "relay", "exp"]) {
      expect(code).not.toMatch(new RegExp(`\\b${word}\\b`));
    }
  });

  it("requests only the fixed font set without accepting renderer paths or arguments", () => {
    expect(code).toContain("loadClaudeFonts: (): Promise<ClaudeFont[]>");
    expect(code).toContain("ipcRenderer.invoke(CHANNELS.loadClaudeFonts).catch(() => [])");
    const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
    const start = main.indexOf("async function onLoadClaudeFonts(");
    const handler = main.slice(start, main.indexOf("\n}", start));
    expect(handler).toContain("if (!isMainSender(event) || args.length !== 0) return [];");
    expect(handler).toContain("return loadClaudeFonts();");
    expect(main).toContain("const loadClaudeFonts = createClaudeFontReader();");
    expect(main).toContain("ipcMain.handle(BRIDGE_CHANNELS.loadClaudeFonts, onLoadClaudeFonts)");
  });

  it("attaches each state listener before asking main to subscribe", () => {
    for (const [state, subscribe] of [
      ["updaterState", "updaterSubscribe"],
      ["egressState", "egressSubscribe"],
    ]) {
      const on = code.indexOf(`ipcRenderer.on(CHANNELS.${state}`);
      const invoke = code.indexOf(`ipcRenderer.invoke(CHANNELS.${subscribe}`);
      expect(on).toBeGreaterThan(-1);
      expect(on).toBeLessThan(invoke);
    }
  });
});
