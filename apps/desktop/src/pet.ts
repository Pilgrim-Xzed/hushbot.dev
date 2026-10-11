/**
 * The desktop pet: a small always-on-top window the user can drag anywhere. It
 * starts at the bottom-right of the primary display's work area. Everything
 * here is pure so it stays unit-testable without the Electron runtime.
 * Security-sensitive: the parsers below are the only gate between the pet
 * renderer's IPC (and its stored position) and the main process.
 */

import type { Rectangle } from "electron";

/** IPC channels. The sandboxed preload cannot import this file, so it repeats
 * these literals; a test keeps the two in sync. */
export const PET_CHANNELS = {
  resize: "pet:resize",
  open: "pet:open",
  drag: "pet:drag",
  dragEnd: "pet:drag-end",
  reset: "pet:reset",
  prepareConnection: "pet:prepare-connection",
} as const;

export const PET_MARGIN = 16;
export const PET_INITIAL = { width: 168, height: 140 } as const;
export const PET_MIN = { width: 48, height: 48 } as const;
export const PET_MAX = { width: 480, height: 320 } as const;
/** Largest single drag step the renderer may report, in DIPs. */
export const PET_DRAG_MAX = 4096;
/** Any stored or dragged anchor coordinate stays within ±this many DIPs. */
export const PET_COORD_MAX = 100_000;

export type PetSize = { width: number; height: number };
/**
 * Where the pet sits: its bottom-center point in absolute screen DIPs. The web
 * content is centered and bottom-aligned, so resizing around this point never
 * moves the mascot.
 */
export type PetAnchor = { cx: number; bottom: number };
export type PetDelta = { dx: number; dy: number };
export type PetView = "chat" | "call";
export type PetIntent = { view: PetView; botId?: string };

const PET_VIEWS: ReadonlySet<unknown> = new Set<PetView>(["chat", "call"]);
/** Opaque bot ids: covers UUIDs and cuids, nothing that could carry a path or text. */
const BOT_ID = /^[A-Za-z0-9_-]{1,64}$/;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Rounded to a whole number, never -0. */
function toInt(value: number): number {
  return Math.round(value) + 0;
}

/** A renderer-reported content size, rounded up and clamped; null when not two finite numbers. */
export function parsePetSize(width: unknown, height: unknown): PetSize | null {
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return {
    width: clamp(Math.ceil(width), PET_MIN.width, PET_MAX.width),
    height: clamp(Math.ceil(height), PET_MIN.height, PET_MAX.height),
  };
}

/**
 * The window size for content the renderer measured in CSS pixels: the text
 * size zooms every window, so the same content covers more of the screen.
 */
export function scalePetSize(size: PetSize, zoom: number): PetSize {
  return { width: Math.ceil(size.width * zoom), height: Math.ceil(size.height * zoom) };
}

/** The pet's size in whole DIPs, never larger than the work area. */
function fitSize(size: PetSize, workArea: Rectangle): PetSize {
  return {
    width: Math.floor(Math.min(size.width, workArea.width)),
    height: Math.floor(Math.min(size.height, workArea.height)),
  };
}

/** The anchor of integer bounds; `petBoundsAt` maps it back to exactly those bounds. */
function anchorOf(bounds: Rectangle): PetAnchor {
  return { cx: bounds.x + Math.floor(bounds.width / 2), bottom: bounds.y + bounds.height };
}

/**
 * Integer bounds whose bottom-center sits on the anchor, shifted (never shrunk,
 * beyond the work-area cap) so the whole window lies inside the work area, which
 * already excludes the menu bar, Dock, and taskbar.
 */
export function petBoundsAt(anchor: PetAnchor, size: PetSize, workArea: Rectangle): Rectangle {
  const { width, height } = fitSize(size, workArea);
  const left = Math.ceil(workArea.x);
  const top = Math.ceil(workArea.y);
  const right = Math.floor(workArea.x + workArea.width) - width;
  const bottom = Math.floor(workArea.y + workArea.height) - height;
  return {
    x: clamp(toInt(anchor.cx - width / 2), left, Math.max(left, right)),
    y: clamp(toInt(anchor.bottom - height), top, Math.max(top, bottom)),
    width,
    height,
  };
}

/** The anchor the clamped bounds imply: where the pet actually is. */
export function clampAnchor(anchor: PetAnchor, size: PetSize, workArea: Rectangle): PetAnchor {
  return anchorOf(petBoundsAt(anchor, size, workArea));
}

/** Bottom-right of the work area with a margin: where the pet starts and resets to. */
export function defaultPetAnchor(workArea: Rectangle, size: PetSize): PetAnchor {
  const { width, height } = fitSize(size, workArea);
  const corner = anchorOf({
    x: toInt(workArea.x + workArea.width - PET_MARGIN - width),
    y: toInt(workArea.y + workArea.height - PET_MARGIN - height),
    width,
    height,
  });
  return clampAnchor(corner, size, workArea);
}

function isDragStep(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= PET_DRAG_MAX;
}

/** A renderer-reported pointer movement in screen DIPs, rounded; null for anything else. */
export function parseDragDelta(dx: unknown, dy: unknown): PetDelta | null {
  if (!isDragStep(dx) || !isDragStep(dy)) return null;
  return { dx: toInt(dx), dy: toInt(dy) };
}

/** The anchor moved by a drag step, kept within ±PET_COORD_MAX. */
export function moveAnchor(anchor: PetAnchor, delta: PetDelta): PetAnchor {
  return {
    cx: clamp(anchor.cx + delta.dx, -PET_COORD_MAX, PET_COORD_MAX),
    bottom: clamp(anchor.bottom + delta.dy, -PET_COORD_MAX, PET_COORD_MAX),
  };
}

function isStoredCoord(value: unknown): value is number {
  return Number.isInteger(value) && Math.abs(value as number) <= PET_COORD_MAX;
}

/** The stored position file's text: the anchor and nothing else. */
export function formatStoredAnchor(anchor: PetAnchor): string {
  return JSON.stringify({ cx: toInt(anchor.cx), bottom: toInt(anchor.bottom) });
}

/** A position read back from disk; null for anything but two in-range integers. */
export function parseStoredAnchor(text: string): PetAnchor | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { cx, bottom } = raw as Record<string, unknown>;
  if (!isStoredCoord(cx) || !isStoredCoord(bottom)) return null;
  return { cx: cx + 0, bottom: bottom + 0 };
}

/** `{view, botId?}` from the pet renderer; null for anything else. */
export function parsePetIntent(raw: unknown): PetIntent | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { view, botId } = raw as Record<string, unknown>;
  if (!PET_VIEWS.has(view)) return null;
  const petView = view as PetView;
  if (botId === undefined) return { view: petView };
  if (typeof botId !== "string" || !BOT_ID.test(botId)) return null;
  return { view: petView, botId };
}

/** The app URL with only the fragment set (`#view=…&bot=…`): a same-document navigation. */
export function mainIntentUrl(webUrl: string, intent: PetIntent): string {
  const url = new URL(webUrl);
  const params = new URLSearchParams({ view: intent.view });
  if (intent.botId !== undefined) params.set("bot", intent.botId);
  url.hash = params.toString();
  return url.href;
}

/** The pet surface on the same origin, so it shares the session cookie and storage. */
export function petUrl(webUrl: string): string {
  return new URL("/?view=pet", webUrl).href;
}

/** Wayland can neither position a window nor keep it on top, so the pet is off there. */
export function petSupported(
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (platform !== "linux") return true;
  return !env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== "wayland";
}
