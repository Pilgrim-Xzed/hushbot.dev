/**
 * The main window's preload: `window.hushDesktop`. Sandboxed, so it is
 * CommonJS and cannot require local files: the channel literals, the version
 * argument and the state shapes mirror bridge.ts (bridge.test.ts keeps them
 * equal). It never exposes ipcRenderer itself; main validates the sender of
 * every call. No message text crosses this bridge: updater states, a theme
 * name, and the release notes come through, nothing else.
 */

import type { UpdateState, WhatsNew } from "./bridge.js";

import electron = require("electron");

const CHANNELS = {
  updaterSubscribe: "desktop:updater-subscribe",
  updaterUnsubscribe: "desktop:updater-unsubscribe",
  updaterState: "desktop:updater-state",
  updaterCheck: "desktop:updater-check",
  updaterInstall: "desktop:updater-install",
  updaterMoveToApplications: "desktop:updater-move-to-applications",
  whatsNew: "desktop:whats-new",
  reportTheme: "desktop:report-theme",
} as const;

const VERSION_ARGUMENT = "--hush-version=";

type Platform = "darwin" | "win32" | "linux";

function appVersion(): string {
  const argument = process.argv.find((value) => value.startsWith(VERSION_ARGUMENT));
  return argument ? argument.slice(VERSION_ARGUMENT.length) : "0.0.0";
}

function platform(): Platform {
  return process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux";
}

/**
 * One IPC subscription shared by every renderer subscriber: the listener is
 * attached before main is asked to subscribe, so the first state is never
 * missed, and late subscribers get the last state at once.
 */
const callbacks = new Set<(state: UpdateState) => void>();
let last: UpdateState | undefined;
let subscribed = false;
const onState = (_event: unknown, state: UpdateState) => {
  last = state;
  for (const callback of callbacks) callback(state);
};

function subscribe(callback: (state: UpdateState) => void): () => void {
  callbacks.add(callback);
  if (last) callback(last);
  if (!subscribed) {
    subscribed = true;
    electron.ipcRenderer.on(CHANNELS.updaterState, onState);
    void electron.ipcRenderer.invoke(CHANNELS.updaterSubscribe).catch(() => undefined);
  }
  return () => {
    callbacks.delete(callback);
    if (callbacks.size > 0 || !subscribed) return;
    subscribed = false;
    electron.ipcRenderer.removeListener(CHANNELS.updaterState, onState);
    void electron.ipcRenderer.invoke(CHANNELS.updaterUnsubscribe).catch(() => undefined);
  };
}

electron.contextBridge.exposeInMainWorld("hushDesktop", {
  version: appVersion(),
  platform: platform(),
  updater: {
    subscribe,
    check: (): Promise<void> =>
      electron.ipcRenderer.invoke(CHANNELS.updaterCheck).then(() => undefined),
    install: (): Promise<void> =>
      electron.ipcRenderer.invoke(CHANNELS.updaterInstall).then(() => undefined),
    moveToApplications: (): Promise<void> =>
      electron.ipcRenderer.invoke(CHANNELS.updaterMoveToApplications).then(() => undefined),
  },
  whatsNew: (): Promise<WhatsNew | null> =>
    electron.ipcRenderer.invoke(CHANNELS.whatsNew).then((value) => value ?? null),
  reportTheme: (theme: "light" | "dark"): void =>
    electron.ipcRenderer.send(CHANNELS.reportTheme, theme),
});
