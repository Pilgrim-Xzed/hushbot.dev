/** The sidebar's inline size in pixels; remembered per device. */

/** OnSell's 216px context panel plus its 52px navigation rail. */
export const SIDEBAR_WIDTH_DEFAULT = 268;
export const SIDEBAR_WIDTH_MIN = 236;
export const SIDEBAR_WIDTH_MAX = 396;
/** One keyboard step of the resize handle. */
export const SIDEBAR_WIDTH_STEP = 16;

const STORAGE_KEY = "hush-sidebar-width";

export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.round(Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, value)));
}

/** The width that puts the handle, on the sidebar's inline-end edge, under a pointer at `clientX`. */
export function widthFromPointer(sidebarLeft: number, clientX: number): number {
  return clampSidebarWidth(clientX - sidebarLeft);
}

/** A per-device convenience only; absent or blocked storage means the default. */
export function storedSidebarWidth(): number | undefined {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === null) return undefined;
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : undefined;
  } catch {
    return undefined;
  }
}

export function storeSidebarWidth(width: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(clampSidebarWidth(width)));
  } catch {
    // Storage may be unavailable; the width still applies for this session.
  }
}
