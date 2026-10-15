/** How much of the workspace the open computer takes, as a percentage. */

export const COMPUTER_SHARE_DEFAULT = 44;
export const COMPUTER_SHARE_MIN = 28;
export const COMPUTER_SHARE_MAX = 75;
/** One keyboard step of the resize handle. */
export const COMPUTER_SHARE_STEP = 2;

/** The chat keeps at least this inline size; CSS enforces the same floor. */
export const CHAT_MIN_INLINE_SIZE = 420;

const STORAGE_KEY = "hush-computer-share";

export function clampShare(value: number): number {
  if (!Number.isFinite(value)) return COMPUTER_SHARE_DEFAULT;
  return Math.round(Math.min(COMPUTER_SHARE_MAX, Math.max(COMPUTER_SHARE_MIN, value)));
}

/** The largest share the workspace can actually render once the chat keeps its floor. */
export function maxShareForWidth(width: number): number {
  if (width <= 0) return COMPUTER_SHARE_MAX;
  return clampShare(((width - CHAT_MIN_INLINE_SIZE) / width) * 100);
}

/** The share that puts the handle under a pointer at `clientX` within the workspace box. */
export function shareFromPointer(
  workspace: { left: number; width: number },
  clientX: number,
): number {
  if (workspace.width <= 0) return COMPUTER_SHARE_DEFAULT;
  return clampShare(((workspace.left + workspace.width - clientX) / workspace.width) * 100);
}

/** A per-device convenience only; absent or blocked storage means the default. */
export function storedShare(): number | undefined {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === null) return undefined;
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? clampShare(parsed) : undefined;
  } catch {
    return undefined;
  }
}

export function storeShare(share: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(clampShare(share)));
  } catch {
    // Storage may be unavailable; the share still applies for this session.
  }
}
