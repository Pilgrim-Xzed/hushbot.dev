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

  it("checks when the app gets focus, throttled, and stops listening with the rest", () => {
    const start = body(updater, "export function startUpdateChecks(");
    expect(start).toContain(
      "if (focusCheckDue(controller.lastCheckStarted(), Date.now())) check();",
    );
    expect(start).toContain('app.on("browser-window-focus", checkOnFocus)');
    expect(start).toContain('app.off("browser-window-focus", checkOnFocus)');
    expect(start).toContain('powerMonitor.on("resume", check)');
    expect(start).toContain('powerMonitor.off("resume", check)');
  });

  it("explains disabled updates from the menu instead of checking", () => {
    const menu = body(updater, "export async function checkFromMenu(");
    const disabled = menu.indexOf('if (current.status === "disabled")');
    expect(disabled).toBeGreaterThan(-1);
    expect(disabled).toBeLessThan(menu.indexOf("controller.check()"));
    const explain = body(updater, "async function explainDisabled(");
    expect(explain).toContain('"Updates are off in development builds."');
    expect(explain).toMatch(/`Move \$\{APP_NAME\} to Applications to get updates\.`/);
    expect(explain).toContain('buttons: ["Move to Applications", "Not now"]');
    expect(explain).toContain("if (response === 0) moveToApplications(controller)");
  });

  it("moves to Applications only for a release outside it, and swallows the throw", () => {
    const move = body(updater, "export function moveToApplications(");
    expect(move).toContain(
      'if (moved || state.status !== "disabled" || state.reason !== "location") return;',
    );
    // Once a move has copied the app it never runs again in this process.
    expect(move).toMatch(/try \{\s*moved = app\.moveToApplicationsFolder\(\);\s*\} catch \{/);
    expect(updater.match(/moveToApplicationsFolder\(/g)).toHaveLength(1);
    expect(main).not.toContain("moveToApplicationsFolder");
    expect(body(main, "function onUpdaterMoveToApplications(")).toContain(
      "if (isMainSender(event)) moveToApplications(updater);",
    );
    expect(main).toContain(
      "ipcMain.handle(BRIDGE_CHANNELS.updaterMoveToApplications, onUpdaterMoveToApplications)",
    );
  });

  it("gives unpackaged builds their own profile, set before the single-instance lock", () => {
    expect(main).toContain('const PROFILE_DIR = app.isPackaged ? "Hush" : "Hush Dev";');
    const setPath = main.indexOf(
      'app.setPath("userData", join(app.getPath("appData"), PROFILE_DIR))',
    );
    expect(setPath).toBeGreaterThan(-1);
    expect(setPath).toBeLessThan(main.indexOf("app.requestSingleInstanceLock()"));
  });
});
