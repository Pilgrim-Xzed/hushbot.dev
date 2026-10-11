import { app, dialog, net, powerMonitor } from "electron";
import electronUpdater from "electron-updater";
import { parseReleaseNotes } from "./release-notes.js";
import { configureAutoUpdater, seedUpdaterId } from "./updater-config.js";
import type { UpdaterBackend, UpdaterController } from "./updater-controller.js";
import { createUpdaterController, nextCheckDelay } from "./updater-controller.js";
import { APP_NAME } from "./window-options.js";

/**
 * electron-updater behind the controller. On because the build is packaged,
 * carries a feed (`hushUpdateUrl`, release builds only) and, on macOS, runs
 * from an Applications folder, where Squirrel.Mac can replace it; otherwise
 * the controller stays `disabled` and the library is never touched.
 *
 * `quitAndInstall` closes every window before `before-quit`, and the pet
 * vetoes `close` unless the app is quitting, so `onInstall` runs first. On
 * macOS the call returns at once while Squirrel fetches the zip from the
 * library's loopback proxy and keeps its `update-downloaded` listener armed
 * for as long as the app runs; the app quits when that fires. An `error`
 * event in the meantime is a failed install; silence past the stall timer is
 * not (a slow disk unpacking a universal zip), so the state only returns to
 * `ready` and whatever `onInstall` flagged must stay flagged, or the late
 * completion closes the main window, the pet vetoes its own close and the
 * app neither quits nor installs.
 */
export type DesktopUpdaterOptions = {
  url: string | undefined;
  /**
   * Before `quitAndInstall`: flag the quit and save what must survive it.
   * Never undone: the installer may still complete after a stall or an error.
   */
  onInstall: () => void;
};

/** How long an install may stay silent before the state returns to `ready`. */
export const INSTALL_STALL_MS = 30_000;

/** The backend of a disabled controller; it is never called. */
const NO_BACKEND: UpdaterBackend = {
  check: () => Promise.resolve(null),
  download: () => Promise.resolve(),
  install: () => {},
};

function installable(): boolean {
  return process.platform !== "darwin" || app.isInApplicationsFolder();
}

export function createDesktopUpdater(options: DesktopUpdaterOptions): UpdaterController {
  const version = app.getVersion();
  const url = options.url;
  if (url === undefined || !app.isPackaged || !installable()) {
    return createUpdaterController({
      enabled: false,
      currentVersion: version,
      backend: NO_BACKEND,
    });
  }
  const { autoUpdater } = electronUpdater;
  seedUpdaterId(app.getPath("userData"));
  configureAutoUpdater(autoUpdater, url);

  let stall: ReturnType<typeof setTimeout> | undefined;
  const settle = (outcome: "failed" | "stalled") => {
    clearTimeout(stall);
    stall = undefined;
    if (controller.state().status !== "installing") return;
    if (outcome === "failed") controller.installFailed();
    else controller.installStalled();
  };
  const controller = createUpdaterController({
    enabled: true,
    currentVersion: version,
    online: () => net.isOnline(),
    backend: {
      // Only the version and the notes, as plain lines, leave the library; never a URL or a message.
      async check() {
        const result = await autoUpdater.checkForUpdates();
        if (!result?.isUpdateAvailable) return null;
        const { version, releaseNotes } = result.updateInfo;
        return { version, notes: parseReleaseNotes(releaseNotes) };
      },
      async download() {
        await autoUpdater.downloadUpdate();
      },
      install() {
        options.onInstall();
        autoUpdater.quitAndInstall();
        stall = setTimeout(() => settle("stalled"), INSTALL_STALL_MS);
        stall.unref();
      },
    },
  });
  autoUpdater.on("download-progress", (progress) => controller.progress(progress.percent));
  autoUpdater.on("error", () => settle("failed"));
  return controller;
}

/**
 * Background checks: now, every six hours with jitter, and when the machine
 * wakes. The timer never keeps the process alive. Returns the stop function.
 */
export function startUpdateChecks(controller: UpdaterController): () => void {
  if (controller.state().status === "disabled") return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => void controller.check();
  const schedule = () => {
    timer = setTimeout(() => {
      check();
      schedule();
    }, nextCheckDelay());
    timer.unref();
  };
  check();
  schedule();
  powerMonitor.on("resume", check);
  return () => {
    clearTimeout(timer);
    powerMonitor.off("resume", check);
  };
}

/** The menu's "Check for Updates…": a check with the outcome in a native dialog. */
export async function checkFromMenu(controller: UpdaterController): Promise<void> {
  const state = await controller.check();
  if (state.status === "up-to-date") {
    await dialog.showMessageBox({ type: "info", message: `${APP_NAME} is up to date.` });
    return;
  }
  if (state.status === "error") {
    await dialog.showMessageBox({ type: "warning", message: "Couldn't check for updates." });
    return;
  }
  if (state.status !== "ready") return;
  const { response } = await dialog.showMessageBox({
    type: "info",
    message: `${APP_NAME} ${state.version} is ready.`,
    buttons: ["Restart", "Later"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) await controller.install();
}
