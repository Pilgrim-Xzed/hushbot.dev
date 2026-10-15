import type { ComputerActionInput } from "@hush/contracts";
import { COMPUTER_INPUT_MAX_ACTIONS } from "@hush/contracts";

/** Helpers that turn browser events on the screen image into desktop actions. */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/**
 * Maps a pointer position over the rendered image (object-fit: contain) to
 * desktop pixels; null when the pointer is in the letterbox or outside.
 */
export function pointerToDesktop(
  box: Box,
  natural: Size,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  if (natural.width <= 0 || natural.height <= 0 || box.width <= 0 || box.height <= 0) return null;
  const scale = Math.min(box.width / natural.width, box.height / natural.height);
  const renderedWidth = natural.width * scale;
  const renderedHeight = natural.height * scale;
  const offsetX = box.left + (box.width - renderedWidth) / 2;
  const offsetY = box.top + (box.height - renderedHeight) / 2;
  const x = (clientX - offsetX) / scale;
  const y = (clientY - offsetY) / scale;
  if (x < 0 || y < 0 || x >= natural.width || y >= natural.height) return null;
  return { x: Math.floor(x), y: Math.floor(y) };
}

/**
 * Inverse of `pointerToDesktop`: a desktop pixel as CSS px relative to the
 * box, for overlays drawn over the rendered image; null when the point lies
 * outside the desktop or nothing is laid out yet.
 */
export function desktopToPointer(
  box: Box,
  natural: Size,
  x: number,
  y: number,
): { left: number; top: number } | null {
  if (natural.width <= 0 || natural.height <= 0 || box.width <= 0 || box.height <= 0) return null;
  if (x < 0 || y < 0 || x >= natural.width || y >= natural.height) return null;
  const scale = Math.min(box.width / natural.width, box.height / natural.height);
  const offsetX = (box.width - natural.width * scale) / 2;
  const offsetY = (box.height - natural.height * scale) / 2;
  return { left: offsetX + x * scale, top: offsetY + y * scale };
}

const BUTTONS: Record<number, "left" | "middle" | "right"> = { 0: "left", 1: "middle", 2: "right" };

export function pointerToClick(
  button: number,
  point: { x: number; y: number },
): ComputerActionInput | null {
  const name = BUTTONS[button];
  return name ? { type: "click", x: point.x, y: point.y, button: name } : null;
}

/** Wheel distance that equals one desktop scroll click. */
export const WHEEL_STEP = 40;

/**
 * Trackpads report many tiny deltas; they are accumulated and only whole
 * steps become scroll actions, with the remainder carried forward.
 */
export function accumulateWheel(
  carried: number,
  deltaY: number,
  point: { x: number; y: number },
): { carried: number; action: ComputerActionInput | null } {
  const total = carried + deltaY;
  const steps = Math.trunc(total / WHEEL_STEP);
  if (steps === 0) return { carried: total, action: null };
  const amount = Math.min(10, Math.abs(steps));
  return {
    carried: total - steps * WHEEL_STEP,
    action: {
      type: "scroll",
      x: point.x,
      y: point.y,
      direction: steps < 0 ? "up" : "down",
      amount,
    },
  };
}

/** Browser key names that differ from X keysyms. */
const KEYSYMS: Record<string, string> = {
  Enter: "Return",
  Backspace: "BackSpace",
  Tab: "Tab",
  Escape: "Escape",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "Page_Up",
  PageDown: "Page_Down",
  Insert: "Insert",
  " ": "space",
  "-": "minus",
  "=": "equal",
  "+": "plus",
  "/": "slash",
  "\\": "backslash",
  ".": "period",
  ",": "comma",
  ";": "semicolon",
  "'": "apostrophe",
  "`": "grave",
  "[": "bracketleft",
  "]": "bracketright",
};

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "AltGraph"]);
const KEY_CHORD = /^[A-Za-z0-9_]+(\+[A-Za-z0-9_]+)*$/;

export interface KeyLike {
  key: string;
  /** Physical key, used when Option composes `key` into another character. */
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  getModifierState?: (key: string) => boolean;
}

/** Shift+Escape is never forwarded: it always hands control back. */
export function isReleaseChord(event: KeyLike): boolean {
  return event.key === "Escape" && event.shiftKey && !event.ctrlKey && !event.altKey;
}

/** Recovers the plain key from `code` for KeyA..KeyZ and Digit0..Digit9. */
function keyFromCode(code: string | undefined): string | null {
  if (!code) return null;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter?.[1]) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(code);
  return digit?.[1] ?? null;
}

/**
 * Printable keys become typed text; everything else becomes an X key chord.
 * The host's ⌘ maps to ctrl so the usual shortcuts land on the Linux desktop,
 * Option-produced symbols and AltGraph characters are text, not Linux Alt shortcuts.
 * Chords with ctrl/⌘ still use the physical key when Option composes a character.
 */
export function keyEventToAction(event: KeyLike): ComputerActionInput | null {
  if (MODIFIER_KEYS.has(event.key) || isReleaseChord(event)) return null;
  const chorded = event.ctrlKey || event.altKey || event.metaKey;
  const altGraph = event.getModifierState?.("AltGraph") === true;
  // Keep symbols produced by Option (for example Option+3 → #). Plain
  // Alt+letters/digits remain shortcuts, as do Alt+navigation keys.
  const optionText =
    event.altKey && !event.ctrlKey && !event.metaKey && !/^[A-Za-z0-9]$/.test(event.key);
  if ((!chorded || optionText || (altGraph && !event.metaKey)) && event.key.length === 1) {
    return { type: "type", text: event.key };
  }
  let keysym = KEYSYMS[event.key];
  if (!keysym) {
    if (/^F([1-9]|1[0-2])$/.test(event.key)) keysym = event.key;
    else if (event.key.length === 1 && /[A-Za-z0-9]/.test(event.key)) {
      keysym = event.key.toLowerCase();
    } else if (event.altKey && event.key.length === 1) {
      keysym = keyFromCode(event.code) ?? undefined;
    }
  }
  if (!keysym) return null;
  const modifiers: string[] = [];
  if (event.ctrlKey || event.metaKey) modifiers.push("ctrl");
  if (event.altKey) modifiers.push("alt");
  if (event.shiftKey && (chorded || event.key.length > 1)) modifiers.push("shift");
  const keys = [...modifiers, keysym].join("+");
  return KEY_CHORD.test(keys) ? { type: "key", keys } : null;
}

/** Typed text per action: pushAction merges up to this, a paste is cut at it. 1,000 characters type in about 12 s of the computer's 60 s batch budget. */
export const TYPE_MAX = 1000;
const SCROLL_MAX = 10;

/** At most about thirty hover updates per second, independent of mouse event rate. */
export const HOVER_INTERVAL_MS = 34;

/**
 * Forward the first hover immediately, then only the latest point each interval.
 * Flush before an ordered key/scroll action; cancel before a positioned click,
 * when control ends, or when the screen unmounts. No RPC is started here.
 */
export function createHoverThrottle(emit: (action: ComputerActionInput) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { x: number; y: number } | null = null;
  let last: { x: number; y: number } | null = null;

  const deliver = () => {
    const point = pending;
    pending = null;
    if (!point || (point.x === last?.x && point.y === last.y)) return;
    last = point;
    emit({ type: "move", ...point });
  };
  const tick = () => {
    timer = undefined;
    if (!pending) return;
    deliver();
    timer = setTimeout(tick, HOVER_INTERVAL_MS);
  };

  return {
    push(point: { x: number; y: number }) {
      pending = { ...point };
      if (timer !== undefined) return;
      deliver();
      timer = setTimeout(tick, HOVER_INTERVAL_MS);
    },
    flush() {
      if (!pending) return;
      deliver();
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(tick, HOVER_INTERVAL_MS);
    },
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      pending = null;
      last = null;
    },
  };
}

/**
 * Appends an action, retaining only the latest consecutive move, merging
 * consecutive text, and bounding consecutive same-direction scrolls.
 */
export function pushAction(queue: ComputerActionInput[], action: ComputerActionInput): void {
  const last = queue.at(-1);
  if (action.type === "move" && last?.type === "move") {
    queue[queue.length - 1] = action;
    return;
  }
  if (
    action.type === "type" &&
    last?.type === "type" &&
    last.text.length + action.text.length <= TYPE_MAX
  ) {
    queue[queue.length - 1] = { type: "type", text: last.text + action.text };
    return;
  }
  if (action.type === "scroll" && last?.type === "scroll" && last.direction === action.direction) {
    queue[queue.length - 1] = {
      ...action,
      amount: Math.min(SCROLL_MAX, (last.amount ?? 3) + (action.amount ?? 3)),
    };
    return;
  }
  queue.push(action);
}

/** A pasted text as typing, in pieces the schema and the batch budget take; whole code points, never a split surrogate. */
export function pasteActions(text: string): ComputerActionInput[] {
  const points = Array.from(text);
  const out: ComputerActionInput[] = [];
  for (let at = 0; at < points.length; at += TYPE_MAX) {
    out.push({ type: "type", text: points.slice(at, at + TYPE_MAX).join("") });
  }
  return out;
}

/** The computer budgets a batch at 0.2 s per action plus 12 ms per typed character and refuses past 60 s (control.py _batch_seconds); a batch sent here stays under 48 s. */
export const BATCH_SECONDS_MAX = 48;

export function batchSeconds(actions: readonly ComputerActionInput[]): number {
  let total = 0;
  for (const action of actions) {
    if (action.type === "type") total += 0.2 + Array.from(action.text).length * 0.012;
    else if (action.type === "wait") total += action.ms / 1000;
    else total += 0.2;
  }
  return total;
}

/** Takes the next batch off the queue: at most COMPUTER_INPUT_MAX_ACTIONS actions and BATCH_SECONDS_MAX seconds, always at least one. */
export function takeBatch(queue: ComputerActionInput[]): ComputerActionInput[] {
  let count = 0;
  let seconds = 0;
  while (count < queue.length && count < COMPUTER_INPUT_MAX_ACTIONS) {
    const next = batchSeconds([queue[count]!]);
    if (count > 0 && seconds + next > BATCH_SECONDS_MAX) break;
    seconds += next;
    count += 1;
  }
  return queue.splice(0, count);
}
