import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * updater.ts and main.ts import Electron, so their wiring is checked at the
 * source level, as bridge.test.ts does for the preload. Each assertion pins a
 * hang or a leak that only shows in a packaged app.
 */
function source(name: string): string {
  return readFileSync(new URL(name, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

function body(code: string, signature: string): string {
  const start = code.indexOf(signature);
  expect(start).toBeGreaterThan(-1);
  const end = code.indexOf("\n}", start);
  return code.slice(start, end);
}

describe("updater wiring", () => {
  const updater = source("./updater.ts");
  const main = source("./main.ts");

  it("takes a stalled install back to ready and keeps error/install for the error event", () => {
    const install = body(updater, "install() {");
    expect(install).toMatch(/setTimeout\(\(\) => settle\("stalled"\)/);
    expect(updater).toMatch(/autoUpdater\.on\("error", \(\) => settle\("failed"\)\)/);
    const settle = body(updater, "const settle = ");
    expect(settle).toContain('if (outcome === "failed") controller.installFailed()');
    expect(settle).toContain("else controller.installStalled()");
  });

  it("never un-flags the quit once quitAndInstall has been invoked", () => {
    expect(updater).not.toContain("onInstallFailed");
    expect(main).not.toContain("onInstallFailed");
    expect(main).not.toMatch(/(?<!let )quitting = false/);
    expect(main.match(/quitting = true/g)).toHaveLength(2);
    const install = body(updater, "install() {");
    expect(install.indexOf("options.onInstall()")).toBeLessThan(
      install.indexOf("autoUpdater.quitAndInstall()"),
    );
  });

  it("hooks the renderer's destroyed event once per window, not once per subscribe", () => {
    expect(main.match(/once\("destroyed"/g)).toHaveLength(1);
    expect(body(main, "function createMainWindow(")).toContain(
      'window.webContents.once("destroyed", () => subscriptions.delete(contentsId))',
    );
    expect(body(main, "function onUpdaterSubscribe(")).not.toContain('destroyed"');
  });
});
