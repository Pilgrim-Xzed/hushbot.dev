import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BRIDGE_CHANNELS, VERSION_ARGUMENT, versionArgument } from "./bridge.js";

describe("versionArgument", () => {
  it("prefixes the version with the literal the preload looks for", () => {
    expect(versionArgument("0.1.0")).toBe("--hush-version=0.1.0");
    expect(versionArgument("0.1.0").startsWith(VERSION_ARGUMENT)).toBe(true);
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
      updaterMoveToApplications: "desktop:updater-move-to-applications",
      whatsNew: "desktop:whats-new",
      reportTheme: "desktop:report-theme",
    });
    const literals = [...code.matchAll(/["'`](desktop:[^"'`]*)["'`]/g)].map((match) => match[1]);
    expect(literals.sort()).toEqual(Object.values(BRIDGE_CHANNELS).sort());
    for (const [key, value] of Object.entries(BRIDGE_CHANNELS)) {
      expect(code).toContain(`${key}: "${value}"`);
    }
  });

  it("reads the version from the same argument main appends", () => {
    expect(code).toContain(`"${VERSION_ARGUMENT}"`);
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
    expect(keys).toEqual(["version", "platform", "updater", "whatsNew", "reportTheme"]);
    const updater = [...exposed.matchAll(/^ {4}(\w+)[:,]/gm)].map((match) => match[1]);
    expect(updater).toEqual(["subscribe", "check", "install", "moveToApplications"]);
  });

  it("attaches the state listener before asking main to subscribe", () => {
    const on = code.indexOf("ipcRenderer.on(CHANNELS.updaterState");
    const invoke = code.indexOf("ipcRenderer.invoke(CHANNELS.updaterSubscribe");
    expect(on).toBeGreaterThan(-1);
    expect(on).toBeLessThan(invoke);
  });
});
