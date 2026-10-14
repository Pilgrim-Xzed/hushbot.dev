/**
 * The main window's preload: `window.hushDesktop`. Sandboxed, so it is
 * CommonJS and cannot require local files: the channel literals, the process
 * arguments and the state shapes mirror bridge.ts (bridge.test.ts keeps them
 * equal). It never exposes ipcRenderer itself; main validates the sender of
 * every call. No message text crosses this bridge: updater states, a theme
 * name, a text size, a mascot switch, an auto-update switch, the release
 * notes, this install's opaque device id and the status of its links (by bot)
 * come through, along with optional font bytes from a fixed installed app;
 * never a link credential, a local path, or the relay.
 */

import type { ClaudeFont, EgressLinkState, UpdateState, WhatsNew } from "./bridge.js";

import electron = require("electron");

const CHANNELS = {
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
} as const;

const VERSION_ARGUMENT = "--hush-version=";
const DEVICE_ARGUMENT = "--hush-device=";

type Platform = "darwin" | "win32" | "linux";

function argument(prefix: string): string | undefined {
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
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

/** The link's status, shared the same way. */
const egressCallbacks = new Set<(state: EgressLinkState) => void>();
let lastEgress: EgressLinkState | undefined;
let egressSubscribed = false;
const onEgressState = (_event: unknown, state: EgressLinkState) => {
  lastEgress = state;
  for (const callback of egressCallbacks) callback(state);
};

function subscribeEgress(callback: (state: EgressLinkState) => void): () => void {
  egressCallbacks.add(callback);
  if (lastEgress) callback(lastEgress);
  if (!egressSubscribed) {
    egressSubscribed = true;
    electron.ipcRenderer.on(CHANNELS.egressState, onEgressState);
    void electron.ipcRenderer.invoke(CHANNELS.egressSubscribe).catch(() => undefined);
  }
  return () => {
    egressCallbacks.delete(callback);
    if (egressCallbacks.size > 0 || !egressSubscribed) return;
    egressSubscribed = false;
    electron.ipcRenderer.removeListener(CHANNELS.egressState, onEgressState);
    void electron.ipcRenderer.invoke(CHANNELS.egressUnsubscribe).catch(() => undefined);
  };
}

electron.contextBridge.exposeInMainWorld("hushDesktop", {
  version: argument(VERSION_ARGUMENT) ?? "0.0.0",
  platform: platform(),
  updater: {
    subscribe,
    check: (): Promise<void> =>
      electron.ipcRenderer.invoke(CHANNELS.updaterCheck).then(() => undefined),
    install: (): Promise<void> =>
      electron.ipcRenderer.invoke(CHANNELS.updaterInstall).then(() => undefined),
  },
  egress: {
    deviceId: argument(DEVICE_ARGUMENT) ?? "",
    subscribe: subscribeEgress,
    sync: (): Promise<void> =>
      electron.ipcRenderer.invoke(CHANNELS.egressSync).then(() => undefined),
  },
  whatsNew: (): Promise<WhatsNew | null> =>
    electron.ipcRenderer.invoke(CHANNELS.whatsNew).then((value) => value ?? null),
  loadClaudeFonts: (): Promise<ClaudeFont[]> =>
    electron.ipcRenderer.invoke(CHANNELS.loadClaudeFonts).catch(() => []),
  reportTheme: (theme: "light" | "dark"): void =>
    electron.ipcRenderer.send(CHANNELS.reportTheme, theme),
  setTextSize: (size: number): void => electron.ipcRenderer.send(CHANNELS.setTextSize, size),
  setMascot: (enabled: boolean): void => electron.ipcRenderer.send(CHANNELS.setMascot, enabled),
  setAutoUpdate: (enabled: boolean): void =>
    electron.ipcRenderer.send(CHANNELS.setAutoUpdate, enabled),
});
