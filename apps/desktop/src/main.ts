import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { IpcMainEvent, Rectangle, WebContents } from "electron";
import { app, BrowserWindow, ipcMain, nativeTheme, screen, shell } from "electron";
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
} from "./pet.js";
import { isAllowedUrl, isSameOrigin, packagedWebUrl, resolveWebUrl } from "./url-policy.js";
import { appIconPath, browserWindowOptions, petWindowOptions } from "./window-options.js";
import { readWindowPaper } from "./window-theme.js";

/** Packaging writes the web app's address into the app's package.json. */
function readPackagedWebUrl(): string | undefined {
  try {
    return packagedWebUrl(readFileSync(join(app.getAppPath(), "package.json"), "utf8"));
  } catch {
    return undefined;
  }
}

const webUrl = resolveWebUrl(process.env.HUSH_WEB_URL, readPackagedWebUrl());
const iconPath = appIconPath(process.platform, app.getAppPath());
/** macOS shows the icon in the Dock; elsewhere each window carries it. */
const windowIcon = process.platform === "darwin" ? undefined : iconPath;
/**
 * The profile folder is an identifier, not UI: it stays "Hush" so renaming the
 * product never strands cookies, storage, or the pet position.
 */
const PROFILE_DIR = "Hush";
const PET_RETRY_MS = 3000;
const PET_SAVE_DELAY_MS = 300;
const MAX_POSITION_BYTES = 256;
/** net::ERR_ABORTED: a load superseded or blocked (e.g. by the origin lock), not a failure. */
const ERR_ABORTED = -3;

let main: BrowserWindow | null = null;
let pet: BrowserWindow | null = null;
let petSize: PetSize = { ...PET_INITIAL };
/** Where the pet is (clamped onto a display); resizing keeps it, dragging moves it. */
let petAnchor: PetAnchor | null = null;
/** During a drag, the unclamped anchor that follows the pointer, so it can cross displays. */
let dragAnchor: PetAnchor | null = null;
let petRetry: ReturnType<typeof setTimeout> | undefined;
let petSave: ReturnType<typeof setTimeout> | undefined;
let quitting = false;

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

function createMainWindow(url: string) {
  const window = new BrowserWindow(
    browserWindowOptions(
      readWindowPaper(new URL("./tokens.css", import.meta.url), nativeTheme.shouldUseDarkColors),
      windowIcon,
    ),
  );
  keepTitle(window);
  // `window-all-closed` never fires while the pet exists, so the main window owns quitting.
  window.on("closed", () => {
    if (main === window) main = null;
    if (process.platform !== "darwin") app.quit();
  });
  main = window;
  void window.loadURL(url).catch(() => {});
}

/** Creates, restores, or focuses the main window; an intent changes only the URL fragment. */
function showMain(intent?: PetIntent) {
  const url = intent ? mainIntentUrl(webUrl, intent) : webUrl;
  if (!main || main.isDestroyed()) {
    createMainWindow(url);
    return;
  }
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
  if (intent) void main.loadURL(url).catch(() => {});
}

function livePet(): BrowserWindow | null {
  return pet && !pet.isDestroyed() ? pet : null;
}

/** The work area of the display nearest the anchor, so the pet can live on any monitor. */
function workAreaAt(anchor: PetAnchor): Rectangle {
  return screen.getDisplayNearestPoint({ x: anchor.cx, y: anchor.bottom - 1 }).workArea;
}

function defaultAnchor(): PetAnchor {
  return defaultPetAnchor(screen.getPrimaryDisplay().workArea, petSize);
}

function positionFile(): string {
  return join(app.getPath("userData"), "pet-position.json");
}

/** The saved position clamped onto a current display; the default when there is none. */
function restoreAnchor(): PetAnchor {
  let stored: PetAnchor | null = null;
  try {
    // Non-blocking, so a FIFO in its place cannot stall startup.
    const fd = openSync(positionFile(), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      // A valid file is a few dozen bytes; anything else is not ours to parse.
      const stat = fstatSync(fd);
      if (stat.isFile() && stat.size <= MAX_POSITION_BYTES) {
        stored = parseStoredAnchor(readFileSync(fd, "utf8"));
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Nothing saved yet.
  }
  return stored ? clampAnchor(stored, petSize, workAreaAt(stored)) : defaultAnchor();
}

/** Atomic (temp file + rename) and only `{cx, bottom}`. Best effort and never logged. */
function savePosition() {
  clearTimeout(petSave);
  petSave = undefined;
  if (!petAnchor) return;
  const file = positionFile();
  const temp = `${file}.tmp`;
  try {
    writeFileSync(temp, formatStoredAnchor(petAnchor));
    renameSync(temp, file);
  } catch {
    // The pet keeps its in-memory position.
  }
}

function scheduleSave() {
  clearTimeout(petSave);
  petSave = setTimeout(savePosition, PET_SAVE_DELAY_MS);
}

/** Bottom-center stays on the anchor, so growing or shrinking never moves the mascot. */
function place() {
  const window = livePet();
  if (window && petAnchor) window.setBounds(petBoundsAt(petAnchor, petSize, workAreaAt(petAnchor)));
}

/** After a display change, pull the pet onto the nearest remaining work area. */
function reclamp() {
  if (petAnchor) petAnchor = clampAnchor(petAnchor, petSize, workAreaAt(petAnchor));
  place();
}

function loadPet() {
  void livePet()
    ?.loadURL(petUrl(webUrl))
    .catch(() => {});
}

/** Hidden until its renderer reports a size again, so a dead page never blocks clicks. */
function retryPet() {
  livePet()?.hide();
  dragAnchor = null;
  if (petRetry) return;
  petRetry = setTimeout(() => {
    petRetry = undefined;
    loadPet();
  }, PET_RETRY_MS);
}

function createPet() {
  const window = new BrowserWindow(petWindowOptions(join(import.meta.dirname, "pet-preload.cjs")));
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

/** Only the pet's own top frame, on the app origin, may drive the pet channels. */
function isPetSender(event: IpcMainEvent): boolean {
  const current = livePet();
  const frame = event.senderFrame;
  return (
    current !== null &&
    event.sender === current.webContents &&
    frame !== null &&
    frame === event.sender.mainFrame &&
    isSameOrigin(frame.url, webUrl)
  );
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
  const from = dragAnchor ?? clampAnchor(petAnchor, petSize, workAreaAt(petAnchor));
  dragAnchor = moveAnchor(from, delta);
  petAnchor = clampAnchor(dragAnchor, petSize, workAreaAt(dragAnchor));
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

function start() {
  try {
    app.dock?.setIcon(iconPath);
  } catch {
    // The stock icon stays.
  }
  createMainWindow(webUrl);
  if (petSupported(process.platform, process.env)) {
    createPet();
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
  // A Dock click must reopen a closed main window even though the pet is still open.
  app.on("activate", () => showMain());
}

app.on("web-contents-created", (_event, contents) => lockToOrigin(contents));
app.on("before-quit", () => {
  quitting = true;
  // A drag that just ended still gets saved.
  if (petSave) savePosition();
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
  app.on("second-instance", () => showMain());
  void app.whenReady().then(start);
}
