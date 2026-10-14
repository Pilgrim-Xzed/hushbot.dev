import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { IpcMainEvent, Rectangle, UtilityProcess, WebContents, WebFrameMain } from "electron";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  powerMonitor,
  screen,
  session,
  shell,
  utilityProcess,
} from "electron";
import type { TextSize, Theme } from "./appearance.js";
import {
  formatStoredAppearance,
  MAX_APPEARANCE_BYTES,
  parseEnabled,
  parseStoredAppearance,
  parseTextSize,
  parseTheme,
} from "./appearance.js";
import type { ClaudeFont, WhatsNew } from "./bridge.js";
import { BRIDGE_CHANNELS } from "./bridge.js";
import { createClaudeFontReader } from "./claude-fonts.js";
import { parseWordPressHandoff, postWordPressHandoff } from "./deep-link.js";
import { loadDeviceId, MAX_DEVICE_BYTES } from "./device-id.js";
import type {
  ChildMessage,
  LinkChild,
  LinkChildEvents,
  LinkController,
} from "./link-controller.js";
import { createLinkController, parseChildState } from "./link-controller.js";
import type { EgressLinkResult, Fetch } from "./link-rpc.js";
import { fetchEgressLink, isSessionCookie, prepareEgress } from "./link-rpc.js";
import { menuTemplate } from "./menu.js";
import { permissionAllowed } from "./permissions.js";
import type { PetAnchor, PetIntent, PetSize } from "./pet.js";
import {
  clampAnchor,
  defaultPetAnchor,
  formatStoredAnchor,
  mainIntentUrl,
  moveAnchor,
  PET_CHANNELS,
  PET_INITIAL,
  parseDragDelta,
  parsePetIntent,
  parsePetSize,
  parseStoredAnchor,
  petBoundsAt,
  petSupported,
  petUrl,
  scalePetSize,
} from "./pet.js";
import { createRendererHandler } from "./renderer-bundle.js";
import { rendererBundled } from "./renderer-policy.js";
import { readSmallFile, writeSmallFile } from "./small-file.js";
import { createSubscriptions } from "./subscriptions.js";
import { checkFromMenu, createDesktopUpdater, startUpdateChecks } from "./updater.js";
import type { UpdaterController } from "./updater-controller.js";
import {
  deepLinkFromArgv,
  isAllowedUrl,
  isSameOrigin,
  packagedUpdateUrl,
  packagedWebUrl,
  protocolClientArgs,
  resolveWebUrl,
} from "./url-policy.js";
import type { Release } from "./whats-new.js";
import {
  formatSeenVersion,
  MAX_SEEN_BYTES,
  parseChangelogJson,
  parseSeenVersion,
  whatsNewBetween,
} from "./whats-new.js";
import { APP_NAME, appIconPath, browserWindowOptions, petWindowOptions } from "./window-options.js";
import { readWindowPaper } from "./window-theme.js";

/** Packaging writes the web app's address and the update feed into the app's package.json. */
function readManifest(): string {
  try {
    return readFileSync(join(app.getAppPath(), "package.json"), "utf8");
  } catch {
    return "";
  }
}

const manifest = readManifest();
const webUrl = resolveWebUrl(process.env.HUSH_WEB_URL, packagedWebUrl(manifest));
const updateUrl = packagedUpdateUrl(manifest);
const iconPath = appIconPath(process.platform, app.getAppPath());
/** macOS shows the icon in the Dock; elsewhere each window carries it. */
const windowIcon = process.platform === "darwin" ? undefined : iconPath;
const tokens = new URL("./tokens.css", import.meta.url);
/** The paper color per theme, read once; undefined leaves Electron's default. */
const paper = {
  light: readWindowPaper(tokens, false),
  dark: readWindowPaper(tokens, true),
};
/**
 * The profile folder is an identifier, not UI: it stays "Hush" so renaming the
 * product never strands cookies, storage, or the pet position.
 */
const PROFILE_DIR = "Hush";
const PET_RETRY_MS = 3000;
const PET_SAVE_DELAY_MS = 300;
const MAX_POSITION_BYTES = 256;
/** The window is shown on ready-to-show, or after this long if that never comes. */
const SHOW_FALLBACK_MS = 3000;
/** The bundled changelog is a few lines per release; anything larger is not ours. */
const MAX_CHANGELOG_BYTES = 64 * 1024;
/** net::ERR_ABORTED: a load superseded or blocked (e.g. by the origin lock), not a failure. */
const ERR_ABORTED = -3;
/** How long the link child gets to close its links after "stop" before it is killed. */
const LINK_STOP_MS = 1000;

let main: BrowserWindow | null = null;
/** The main window's last load failed; a wake or focus retries it. */
let mainFailed = false;
let checksStopped: (() => void) | undefined;
let pet: BrowserWindow | null = null;
let petSize: PetSize = { ...PET_INITIAL };
/** Where the pet is (clamped onto a display); resizing keeps it, dragging moves it. */
let petAnchor: PetAnchor | null = null;
/** During a drag, the unclamped anchor that follows the pointer, so it can cross displays. */
let dragAnchor: PetAnchor | null = null;
let petRetry: ReturnType<typeof setTimeout> | undefined;
let petSave: ReturnType<typeof setTimeout> | undefined;
let quitting = false;
let lastTheme: Theme | null = null;
/** The zoom every window shares: the owner's text size, read from the last session at startup. */
let textSize: TextSize = 1;
/** The owner's switches, read with the text size: the pet on the desktop, and checks on their own. */
let mascot = true;
let autoUpdate = true;
let changelog: Release[] | undefined;

const subscriptions = createSubscriptions();
const egressSubscriptions = createSubscriptions();
const loadClaudeFonts = createClaudeFontReader();
/** Created in start(), once the app is ready and userData is set; no handler runs before that. */
let updater!: UpdaterController;
/** This install's opaque id (device.json), read in start(). */
let deviceId = "";
/** "Through your Mac"; created in start(), but `before-quit` can come first. */
let egress: LinkController | undefined;
/** The running link child, for the quit backstop. */
let linkProcess: UtilityProcess | null = null;
/** A hush:// link that arrived before start() ran; macOS launches the app with one. */
let pendingLink: string | null = null;
/** start() has run: the session, its handlers and the device id exist, so a window or a POST can. */
let started = false;

/** Through the window session, so the API sees the app origin and its cookie as it does from the renderer. */
const sessionFetch: Fetch = (url, init) =>
  session.defaultSession.fetch(url, { ...init, bypassCustomProtocolHandlers: true });

function userFile(name: string): string {
  return join(app.getPath("userData"), name);
}

/**
 * Every window, the pet included, gets the same policy: new windows never open
 * in-app (URLs that pass the policy go to the OS browser), navigation stays on
 * the configured app origin, and <webview> is never attached.
 */
function lockToOrigin(contents: WebContents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  const preventNavigation = (event: Electron.Event, targetUrl: string) => {
    if (!isSameOrigin(targetUrl, webUrl)) event.preventDefault();
  };
  contents.on("will-navigate", preventNavigation);
  contents.on("will-redirect", preventNavigation);
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

/** The product name stays on the window; the page title never replaces it. */
function keepTitle(window: BrowserWindow) {
  window.on("page-title-updated", (event) => event.preventDefault());
}

function liveMain(): BrowserWindow | null {
  return main && !main.isDestroyed() ? main : null;
}

/**
 * The last session's appearance: its text size, kept for every window, its
 * switches (on until switched off), and, for the first paint, its theme, else
 * the OS scheme.
 */
function startupAppearance(): Theme {
  const stored = parseStoredAppearance(
    readSmallFile(userFile("appearance.json"), MAX_APPEARANCE_BYTES),
  );
  textSize = stored.textSize ?? textSize;
  mascot = stored.mascot ?? mascot;
  autoUpdate = stored.autoUpdate ?? autoUpdate;
  return stored.theme ?? (nativeTheme.shouldUseDarkColors ? "dark" : "light");
}

function saveAppearance() {
  writeSmallFile(
    userFile("appearance.json"),
    formatStoredAppearance({ theme: lastTheme, textSize, mascot, autoUpdate }),
  );
}

/** A failed load (offline, in development) is retried when the machine wakes or the window is focused. */
function retryMain() {
  const window = liveMain();
  if (!mainFailed || !window) return;
  mainFailed = false;
  void window.loadURL(webUrl).catch(() => {});
}

function createMainWindow(url: string) {
  const theme = startupAppearance();
  lastTheme = theme;
  const window = new BrowserWindow(
    browserWindowOptions(
      paper[theme],
      {
        preload: join(import.meta.dirname, "main-preload.cjs"),
        version: app.getVersion(),
        deviceId,
      },
      windowIcon,
      textSize,
    ),
  );
  keepTitle(window);
  // Hidden until the first paint is ready, so the paper never shows empty; a
  // load that never gets there (offline) still gets a window after a moment.
  const show = () => {
    clearTimeout(fallback);
    if (!window.isDestroyed() && !window.isVisible()) window.show();
  };
  const fallback = setTimeout(show, SHOW_FALLBACK_MS);
  window.once("ready-to-show", show);
  window.once("show", () => {
    if (autoUpdate) checksStopped ??= startUpdateChecks(updater);
  });
  window.webContents.on("did-fail-load", (_event, errorCode, _description, _url, isMainFrame) => {
    if (isMainFrame && errorCode !== ERR_ABORTED) mainFailed = true;
  });
  window.webContents.on("did-finish-load", () => {
    mainFailed = false;
  });
  window.on("focus", retryMain);
  // Once per window, not per subscribe: every reload subscribes again.
  const contentsId = window.webContents.id;
  window.webContents.once("destroyed", () => {
    subscriptions.delete(contentsId);
    egressSubscriptions.delete(contentsId);
  });
  // `window-all-closed` never fires while the pet exists, so the main window owns quitting.
  window.on("closed", () => {
    clearTimeout(fallback);
    if (main === window) main = null;
    if (process.platform !== "darwin") app.quit();
  });
  main = window;
  void window.loadURL(url).catch(() => {});
}

/** Creates, restores, or focuses the main window; an intent changes only the URL fragment. */
function showMain(intent?: PetIntent) {
  const url = intent ? mainIntentUrl(webUrl, intent) : webUrl;
  const window = liveMain();
  if (!window) {
    createMainWindow(url);
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (intent) void window.loadURL(url).catch(() => {});
}

/**
 * hush://connections/wordpress: the application password WordPress handed
 * back goes to the API in a request body, from main; the renderer never sees
 * the link, and any other hush:// link does nothing. Until start() has run,
 * one link (the last) waits for it.
 */
function openDeepLink(raw: string) {
  if (!started) {
    pendingLink = raw;
    return;
  }
  const handoff = parseWordPressHandoff(raw);
  if (!handoff) return;
  showMain();
  void postWordPressHandoff(sessionFetch, new URL(webUrl).origin, handoff);
}

function livePet(): BrowserWindow | null {
  return pet && !pet.isDestroyed() ? pet : null;
}

/** The work area of the display nearest the anchor, so the pet can live on any monitor. */
function workAreaAt(anchor: PetAnchor): Rectangle {
  return screen.getDisplayNearestPoint({ x: anchor.cx, y: anchor.bottom - 1 }).workArea;
}

function defaultAnchor(): PetAnchor {
  return defaultPetAnchor(screen.getPrimaryDisplay().workArea, petWindowSize());
}

function positionFile(): string {
  return userFile("pet-position.json");
}

/** The saved position clamped onto a current display; the default when there is none. */
function restoreAnchor(): PetAnchor {
  const text = readSmallFile(positionFile(), MAX_POSITION_BYTES);
  const stored = text === null ? null : parseStoredAnchor(text);
  return stored ? clampAnchor(stored, petWindowSize(), workAreaAt(stored)) : defaultAnchor();
}

/** Atomic and only `{cx, bottom}`. Best effort and never logged. */
function savePosition() {
  clearTimeout(petSave);
  petSave = undefined;
  if (!petAnchor) return;
  writeSmallFile(positionFile(), formatStoredAnchor(petAnchor));
}

function scheduleSave() {
  clearTimeout(petSave);
  petSave = setTimeout(savePosition, PET_SAVE_DELAY_MS);
}

/** The pet reports its content in CSS pixels; at a larger text size it covers more screen. */
function petWindowSize(): PetSize {
  return scalePetSize(petSize, textSize);
}

/** Bottom-center stays on the anchor, so growing or shrinking never moves the mascot. */
function place() {
  const window = livePet();
  if (window && petAnchor) {
    window.setBounds(petBoundsAt(petAnchor, petWindowSize(), workAreaAt(petAnchor)));
  }
}

/** After a display change, pull the pet onto the nearest remaining work area. */
function reclamp() {
  if (petAnchor) petAnchor = clampAnchor(petAnchor, petWindowSize(), workAreaAt(petAnchor));
  place();
}

function loadPet() {
  void livePet()
    ?.loadURL(petUrl(webUrl))
    .catch(() => {});
}

/**
 * Hidden until its renderer reports a size again, so a dead page never blocks
 * clicks. Nothing is retried once the mascot is off: a timer must not bring
 * back what the owner just switched away.
 */
function retryPet() {
  livePet()?.hide();
  dragAnchor = null;
  if (petRetry || !mascot) return;
  petRetry = setTimeout(() => {
    petRetry = undefined;
    if (mascot) loadPet();
  }, PET_RETRY_MS);
}

/** One pet, and only while the mascot is on. */
function createPet() {
  if (!mascot || livePet()) return;
  const window = new BrowserWindow(
    petWindowOptions(join(import.meta.dirname, "pet-preload.cjs"), textSize),
  );
  keepTitle(window);
  // Follows Spaces on macOS; a no-op on Windows. Not visibleOnFullScreen: that hides the Dock icon.
  window.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true });
  // Cmd+W / Alt+F4 while the pet has focus must not close it; quitting still does.
  window.on("close", (event) => {
    if (!quitting) event.preventDefault();
  });
  window.on("closed", () => {
    if (pet === window) pet = null;
  });
  window.webContents.on("did-fail-load", (_event, errorCode, _description, _url, isMainFrame) => {
    if (isMainFrame && errorCode !== ERR_ABORTED) retryPet();
  });
  window.webContents.on("render-process-gone", () => retryPet());
  pet = window;
  petAnchor = restoreAnchor();
  place();
  loadPet();
}

type Sender = { sender: WebContents; senderFrame: WebFrameMain | null };

/** Only the given window's own top frame, on the app origin, may drive its channels. */
function isSenderOf(window: BrowserWindow | null, event: Sender): boolean {
  const frame = event.senderFrame;
  return (
    window !== null &&
    event.sender === window.webContents &&
    frame !== null &&
    frame === event.sender.mainFrame &&
    isSameOrigin(frame.url, webUrl)
  );
}

function isPetSender(event: IpcMainEvent): boolean {
  return isSenderOf(livePet(), event);
}

/** The pet can only prepare this account's existing network choice, never supply a device. */
async function onPetPrepareConnection(event: Sender): Promise<void> {
  if (!isSenderOf(livePet(), event)) throw new Error("Connection unavailable.");
  const ready = await prepareEgress(sessionFetch, new URL(webUrl).origin, deviceId);
  if (!ready) throw new Error("Connection unavailable.");
  await egress?.sync();
}

/** The main window's bridge channels; the pet, with its own preload, never qualifies. */
function isMainSender(event: Sender): boolean {
  return isSenderOf(liveMain(), event);
}

function onPetResize(event: IpcMainEvent, width: unknown, height: unknown) {
  if (!isPetSender(event)) return;
  const size = parsePetSize(width, height);
  if (!size) return;
  petSize = size;
  place();
  // First valid size: the renderer is alive and laid out. Never steal focus.
  const current = livePet();
  if (current && !current.isVisible()) current.showInactive();
}

function onPetOpen(event: IpcMainEvent, raw: unknown) {
  if (!isPetSender(event)) return;
  const intent = parsePetIntent(raw);
  if (intent) showMain(intent);
}

/**
 * The window is not OS-movable; only these validated steps move it. A drag
 * starts where the pet actually is and then follows the pointer unclamped, so
 * it can cross onto another display; the pet itself is always clamped.
 */
function onPetDrag(event: IpcMainEvent, dx: unknown, dy: unknown) {
  if (!isPetSender(event) || !petAnchor) return;
  const delta = parseDragDelta(dx, dy);
  if (!delta) return;
  const from = dragAnchor ?? clampAnchor(petAnchor, petWindowSize(), workAreaAt(petAnchor));
  dragAnchor = moveAnchor(from, delta);
  petAnchor = clampAnchor(dragAnchor, petWindowSize(), workAreaAt(dragAnchor));
  place();
}

function onPetDragEnd(event: IpcMainEvent) {
  if (!isPetSender(event)) return;
  dragAnchor = null;
  scheduleSave();
}

function onPetReset(event: IpcMainEvent) {
  if (!isPetSender(event)) return;
  dragAnchor = null;
  petAnchor = defaultAnchor();
  place();
  scheduleSave();
}

/** The renderer's theme, kept for the next launch's first paint and applied to the window now. */
function onReportTheme(event: IpcMainEvent, raw: unknown) {
  if (!isMainSender(event)) return;
  const theme = parseTheme(raw);
  if (theme === null || theme === lastTheme) return;
  lastTheme = theme;
  saveAppearance();
  const color = paper[theme];
  if (color) liveMain()?.setBackgroundColor(color);
}

/**
 * The renderer's text size, sent on every load and on every change: each
 * window zooms to it (zoom is per origin, so the pet would follow anyway), the
 * pet's window resizes around its content, and the next launch opens at it.
 */
function onSetTextSize(event: IpcMainEvent, raw: unknown) {
  if (!isMainSender(event)) return;
  const size = parseTextSize(raw);
  if (size === null) return;
  liveMain()?.webContents.setZoomFactor(size);
  livePet()?.webContents.setZoomFactor(size);
  if (size === textSize) return;
  textSize = size;
  saveAppearance();
  place();
}

/**
 * The renderer's mascot switch, sent on every load and on every change. Off
 * destroys the pet window (destroy skips its close veto) and drops any retry;
 * its anchor and size stay, so on brings it back where it was. Kept for the
 * next launch, which then never opens it.
 */
function onSetMascot(event: IpcMainEvent, raw: unknown) {
  if (!isMainSender(event)) return;
  const enabled = parseEnabled(raw);
  if (enabled === null || enabled === mascot) return;
  mascot = enabled;
  saveAppearance();
  if (enabled) {
    if (petSupported(process.platform, process.env)) createPet();
    return;
  }
  clearTimeout(petRetry);
  petRetry = undefined;
  dragAnchor = null;
  livePet()?.destroy();
}

/**
 * The renderer's auto-update switch, sent the same way. Off stops the
 * background checks; on starts them again once the window is showing (its
 * `show` handles the time before). The menu's and the settings' own checks
 * never depend on it.
 */
function onSetAutoUpdate(event: IpcMainEvent, raw: unknown) {
  if (!isMainSender(event)) return;
  const enabled = parseEnabled(raw);
  if (enabled === null || enabled === autoUpdate) return;
  autoUpdate = enabled;
  saveAppearance();
  if (!enabled) {
    checksStopped?.();
    checksStopped = undefined;
    return;
  }
  if (liveMain()?.isVisible()) checksStopped ??= startUpdateChecks(updater);
}

/**
 * Sends the renderer every state of `source` on `channel`. A reload subscribes
 * again and replaces the previous one; `createMainWindow` drops it on `destroyed`.
 */
function forward<T>(
  event: Sender,
  into: ReturnType<typeof createSubscriptions>,
  source: (listener: (state: T) => void) => () => void,
  channel: string,
) {
  if (!isMainSender(event)) return;
  const sender = event.sender;
  const id = sender.id;
  into.set(
    id,
    source((state) => {
      if (sender.isDestroyed()) {
        into.delete(id);
        return;
      }
      sender.send(channel, state);
    }),
  );
}

function onUpdaterSubscribe(event: Sender) {
  forward(event, subscriptions, updater.subscribe, BRIDGE_CHANNELS.updaterState);
}

function onUpdaterUnsubscribe(event: Sender) {
  if (isMainSender(event)) subscriptions.delete(event.sender.id);
}

async function onUpdaterCheck(event: Sender): Promise<void> {
  if (isMainSender(event)) await updater.check();
}

async function onUpdaterInstall(event: Sender): Promise<void> {
  if (isMainSender(event)) await updater.install();
}

function onEgressSubscribe(event: Sender) {
  if (egress) forward(event, egressSubscriptions, egress.subscribe, BRIDGE_CHANNELS.egressState);
}

function onEgressUnsubscribe(event: Sender) {
  if (isMainSender(event)) egressSubscriptions.delete(event.sender.id);
}

/** A bot was routed through this Mac or taken off it: read this install's links again. */
async function onEgressSync(event: Sender): Promise<void> {
  if (isMainSender(event)) await egress?.sync();
}

/** `computer.egressLink` for this install, through the window session and its cookie. */
function fetchLink(): Promise<EgressLinkResult> {
  return fetchEgressLink(sessionFetch, new URL(webUrl).origin, deviceId);
}

/**
 * The link child (link-child.ts) in its own utility process. stdio is ignored,
 * so nothing it does can reach a log; credentials go only through its parent
 * port, never argv or the environment, which other local processes can read.
 */
function spawnLinkChild(events: LinkChildEvents): LinkChild {
  const child = utilityProcess.fork(join(import.meta.dirname, "link-child.js"), [], {
    serviceName: "Hush link",
    stdio: "ignore",
  });
  linkProcess = child;
  child.on("message", (message) => {
    const statuses = parseChildState(message);
    if (statuses) events.state(statuses);
  });
  child.once("exit", () => {
    if (linkProcess === child) linkProcess = null;
    events.exit();
  });
  return {
    post: (message) => child.postMessage(message),
    stop() {
      child.postMessage({ type: "stop" } satisfies ChildMessage);
      setTimeout(() => child.kill(), LINK_STOP_MS).unref();
    },
  };
}

/** dist/changelog.json, built from CHANGELOG.md; read once, inside the asar when packaged. */
function releases(): Release[] {
  if (changelog === undefined) {
    let text: string | null = null;
    try {
      text = readFileSync(join(import.meta.dirname, "changelog.json"), "utf8");
      if (text.length > MAX_CHANGELOG_BYTES) text = null;
    } catch {
      text = null;
    }
    changelog = parseChangelogJson(text);
  }
  return changelog;
}

/**
 * The release notes since the version this install last ran, once. The first
 * run only records the version; a version change marks it seen before
 * returning, so an interrupted dialog never comes back.
 */
function whatsNew(): WhatsNew | null {
  const file = userFile("whats-new.json");
  const current = app.getVersion();
  const seen = parseSeenVersion(readSmallFile(file, MAX_SEEN_BYTES));
  if (seen === current) return null;
  writeSmallFile(file, formatSeenVersion(current));
  if (seen === null) return null;
  const items = whatsNewBetween(releases(), seen, current);
  return items.length > 0 ? { version: current, items } : null;
}

function onWhatsNew(event: Sender): WhatsNew | null {
  return isMainSender(event) ? whatsNew() : null;
}

/** The main app frame may request the fixed font set, never choose a file or directory. */
async function onLoadClaudeFonts(event: Sender, ...args: unknown[]): Promise<ClaudeFont[]> {
  if (!isMainSender(event) || args.length !== 0) return [];
  return loadClaudeFonts();
}

/**
 * The app origin's static files come from the bundled web app; everything
 * else on it, and every other origin, goes to the network through the same
 * session, cookies included. Registered once, on the default session that
 * both windows share.
 */
function serveBundledRenderer() {
  const origin = new URL(webUrl);
  const handler = createRendererHandler({
    origin: origin.origin,
    root: join(import.meta.dirname, "renderer"),
    passThrough: (request) =>
      session.defaultSession.fetch(request, { bypassCustomProtocolHandlers: true }),
  });
  session.defaultSession.protocol.handle(origin.protocol.slice(0, -1), handler);
}

/** Deny by default; the main window on the app origin gets the few it needs. */
function restrictPermissions() {
  const defaults = session.defaultSession;
  defaults.setPermissionRequestHandler((contents, permission, callback, details) => {
    const mediaTypes = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
    callback(
      contents === liveMain()?.webContents &&
        permissionAllowed(permission, details.requestingUrl, webUrl, mediaTypes),
    );
  });
  defaults.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (contents === null || contents !== liveMain()?.webContents) return false;
    const url = details.requestingUrl || requestingOrigin;
    return permissionAllowed(permission, url, webUrl, details.mediaType ? [details.mediaType] : []);
  });
}

function installMenu() {
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
    iconPath: join(app.getAppPath(), "assets", "icon.png"),
  });
  const template = menuTemplate(process.platform, updater.state().status !== "disabled", {
    checkForUpdates: () => void checkFromMenu(updater),
    showAbout: () => app.showAboutPanel(),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function start() {
  try {
    app.dock?.setIcon(iconPath);
  } catch {
    // The stock icon stays.
  }
  updater = createDesktopUpdater({
    url: updateUrl,
    // `quitting` stays set even if the install stalls or fails: Squirrel may
    // still finish and close every window, and the pet must not veto that.
    onInstall: () => {
      quitting = true;
      savePosition();
    },
  });
  if (rendererBundled(process.env, app.isPackaged)) serveBundledRenderer();
  restrictPermissions();
  installMenu();
  const deviceFile = userFile("device.json");
  deviceId = loadDeviceId(
    () => readSmallFile(deviceFile, MAX_DEVICE_BYTES),
    (text) => writeSmallFile(deviceFile, text),
    randomUUID,
  );
  createMainWindow(webUrl);
  egress = createLinkController({ fetchLink, spawn: spawnLinkChild });
  void egress.sync();
  if (petSupported(process.platform, process.env)) {
    if (mascot) createPet();
    // Work areas change with any of these, and a display the pet sat on can vanish.
    screen.on("display-added", reclamp);
    screen.on("display-removed", reclamp);
    screen.on("display-metrics-changed", reclamp);
  }
  ipcMain.on(PET_CHANNELS.resize, onPetResize);
  ipcMain.on(PET_CHANNELS.open, onPetOpen);
  ipcMain.on(PET_CHANNELS.drag, onPetDrag);
  ipcMain.on(PET_CHANNELS.dragEnd, onPetDragEnd);
  ipcMain.on(PET_CHANNELS.reset, onPetReset);
  ipcMain.handle(PET_CHANNELS.prepareConnection, onPetPrepareConnection);
  ipcMain.on(BRIDGE_CHANNELS.reportTheme, onReportTheme);
  ipcMain.on(BRIDGE_CHANNELS.setTextSize, onSetTextSize);
  ipcMain.on(BRIDGE_CHANNELS.setMascot, onSetMascot);
  ipcMain.on(BRIDGE_CHANNELS.setAutoUpdate, onSetAutoUpdate);
  ipcMain.handle(BRIDGE_CHANNELS.updaterSubscribe, onUpdaterSubscribe);
  ipcMain.handle(BRIDGE_CHANNELS.updaterUnsubscribe, onUpdaterUnsubscribe);
  ipcMain.handle(BRIDGE_CHANNELS.updaterCheck, onUpdaterCheck);
  ipcMain.handle(BRIDGE_CHANNELS.updaterInstall, onUpdaterInstall);
  ipcMain.handle(BRIDGE_CHANNELS.whatsNew, onWhatsNew);
  ipcMain.handle(BRIDGE_CHANNELS.loadClaudeFonts, onLoadClaudeFonts);
  ipcMain.handle(BRIDGE_CHANNELS.egressSubscribe, onEgressSubscribe);
  ipcMain.handle(BRIDGE_CHANNELS.egressUnsubscribe, onEgressUnsubscribe);
  ipcMain.handle(BRIDGE_CHANNELS.egressSync, onEgressSync);
  powerMonitor.on("resume", retryMain);
  // Asleep, the Mac carries nothing; awake, it asks for fresh credentials.
  powerMonitor.on("suspend", () => egress?.suspend());
  powerMonitor.on("resume", () => void egress?.resume());
  // Signing in or out (or a renewed session) re-reads the links; signed out holds none.
  session.defaultSession.cookies.on("changed", (_event, cookie) => {
    if (isSessionCookie(cookie.name)) void egress?.sync();
  });
  // A Dock click must reopen a closed main window even though the pet is still open.
  app.on("activate", () => showMain());
  started = true;
  // The link this launch was started with: argv on Windows and Linux, open-url on macOS.
  const launchLink = pendingLink ?? deepLinkFromArgv(process.argv);
  pendingLink = null;
  if (launchLink) openDeepLink(launchLink);
}

app.on("web-contents-created", (_event, contents) => lockToOrigin(contents));
// macOS hands hush:// links here, before ready when the link launched the app.
app.on("open-url", (event, url) => {
  event.preventDefault();
  openDeepLink(url);
});
app.on("before-quit", () => {
  quitting = true;
  // Closed links let the relay refuse the bots' browsers at once rather than after silence.
  egress?.stop();
  // A drag that just ended still gets saved.
  if (petSave) savePosition();
});
app.on("will-quit", () => {
  checksStopped?.();
  subscriptions.clear();
  egressSubscriptions.clear();
  // A child still running ends with the app.
  linkProcess?.kill();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// Before the single-instance lock, which keys on this path.
app.setPath("userData", join(app.getPath("appData"), PROFILE_DIR));
// One instance, so two pets never stack; a second launch focuses the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // The OS hands hush:// links to this app, in development (`electron .`) too.
  const client = protocolClientArgs(process.defaultApp, process.execPath, process.argv, resolve);
  if (client) app.setAsDefaultProtocolClient(...client);
  app.on("second-instance", (_event, argv) => {
    // A second launch before start() has a window coming anyway; its link waits.
    if (started) showMain();
    const link = deepLinkFromArgv(argv);
    if (link) openDeepLink(link);
  });
  void app.whenReady().then(start);
}
