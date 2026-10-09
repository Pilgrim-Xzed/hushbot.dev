import { app, dialog, net, powerMonitor } from "electron";
import electronUpdater from "electron-updater";
import type { UpdateDisabledReason } from "./bridge.js";
import { configureAutoUpdater, seedUpdaterId } from "./updater-config.js";
import type { UpdaterBackend, UpdaterController } from "./updater-controller.js";
import {
  createUpdaterController,
  disabledReason,
  focusCheckDue,
  nextCheckDelay,
} from "./updater-controller.js";
import { APP_NAME } from "./window-options.js";

/**
 * electron-updater behind the controller. On because the build is packaged,
 * carries a feed (`hushUpdateUrl`, release builds only) and, on macOS, runs
 * from an Applications folder, where Squirrel.Mac can replace it; otherwise
 * the controller stays `disabled` with the reason ("development" or
 * "location") and the library is never touched.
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

export function createDesktopUpdater(options: DesktopUpdaterOptions): UpdaterController {
  const version = app.getVersion();
  const url = options.url;
  const disabled = disabledReason({
    feed: url !== undefined,
    packaged: app.isPackaged,
    platform: process.platform,
    inApplications: () => app.isInApplicationsFolder(),
  });
  if (url === undefined || disabled !== undefined) {
    return createUpdaterController({
      disabled: disabled ?? "development",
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
    currentVersion: version,
    online: () => net.isOnline(),
    backend: {
      async check() {
        const result = await autoUpdater.checkForUpdates();
        return result?.isUpdateAvailable ? { version: result.updateInfo.version } : null;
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
 * Background checks: now, every hour with jitter, when the machine wakes, and
 * when a window of the app gets focus unless a check started in the last
 * FOCUS_CHECK_GAP_MS. A check the controller ignores (one is running, or an
 * update is ready or installing) never resets that gap. The timer never keeps
 * the process alive. Returns the stop function.
 */
export function startUpdateChecks(controller: UpdaterController): () => void {
  if (controller.state().status === "disabled") return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => void controller.check();
  const checkOnFocus = () => {
    if (focusCheckDue(controller.lastCheckStarted(), Date.now())) check();
  };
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
  app.on("browser-window-focus", checkOnFocus);
  return () => {
    clearTimeout(timer);
    powerMonitor.off("resume", check);
    app.off("browser-window-focus", checkOnFocus);
  };
}

/**
 * Set once a move has copied the app: a second move before the quit lands
 * would find that fresh copy in Applications, trash it, and leave none.
 */
let moved = false;

/**
 * Moves a macOS release into Applications, where it can update; Electron
 * quits and relaunches it from there. Only while updates are off for that
 * reason (a development build would move Electron itself), and at most once
 * per run. It returns false when the owner declines and throws when the move
 * fails; either way the app stays where it is and may try again.
 */
export function moveToApplications(controller: UpdaterController): void {
  const state = controller.state();
  if (moved || state.status !== "disabled" || state.reason !== "location") return;
  try {
    moved = app.moveToApplicationsFolder();
  } catch {
    // The app stays where it is; the menu offers the move again.
  }
}

/** The menu's answer while updates are off: why, and for "location" the way out. */
async function explainDisabled(controller: UpdaterController, reason: UpdateDisabledReason) {
  if (reason === "development") {
    await dialog.showMessageBox({
      type: "info",
      message: "Updates are off in development builds.",
    });
    return;
  }
  const { response } = await dialog.showMessageBox({
    type: "info",
    message: `Move ${APP_NAME} to Applications to get updates.`,
    buttons: ["Move to Applications", "Not now"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) moveToApplications(controller);
}

/**
 * The menu's "Check for Updates…": a check with the outcome in a native
 * dialog, or, while updates are off, why they are.
 */
export async function checkFromMenu(controller: UpdaterController): Promise<void> {
  const current = controller.state();
  if (current.status === "disabled") {
    await explainDisabled(controller, current.reason);
    return;
  }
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
