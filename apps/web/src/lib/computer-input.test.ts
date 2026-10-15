import type { ComputerActionInput } from "@hush/contracts";
import { COMPUTER_INPUT_MAX_ACTIONS } from "@hush/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accumulateWheel,
  BATCH_SECONDS_MAX,
  batchSeconds,
  createHoverThrottle,
  desktopToPointer,
  HOVER_INTERVAL_MS,
  isReleaseChord,
  keyEventToAction,
  pasteActions,
  pointerToClick,
  pointerToDesktop,
  pushAction,
  TYPE_MAX,
  takeBatch,
} from "./computer-input";

const natural = { width: 1280, height: 800 };

describe("pointerToDesktop", () => {
  it("scales a pointer over an image that fills its box", () => {
    const box = { left: 100, top: 50, width: 320, height: 200 };
    expect(pointerToDesktop(box, natural, 100, 50)).toEqual({ x: 0, y: 0 });
    expect(pointerToDesktop(box, natural, 260, 150)).toEqual({ x: 640, y: 400 });
    expect(pointerToDesktop(box, natural, 419, 249)).toEqual({ x: 1276, y: 796 });
  });

  it("accounts for letterboxing and rejects the bars", () => {
    // A 400x400 box shows the 16:10 image as 400x250, centered vertically.
    const box = { left: 0, top: 0, width: 400, height: 400 };
    expect(pointerToDesktop(box, natural, 200, 200)).toEqual({ x: 640, y: 400 });
    expect(pointerToDesktop(box, natural, 200, 20)).toBeNull();
    expect(pointerToDesktop(box, natural, 500, 200)).toBeNull();
  });
});

describe("desktopToPointer", () => {
  it("places a desktop pixel over the image relative to its box", () => {
    const box = { left: 100, top: 50, width: 320, height: 200 };
    expect(desktopToPointer(box, natural, 0, 0)).toEqual({ left: 0, top: 0 });
    expect(desktopToPointer(box, natural, 640, 400)).toEqual({ left: 160, top: 100 });
    expect(desktopToPointer(box, natural, 1279, 799)).toEqual({ left: 319.75, top: 199.75 });
  });

  it("offsets into the letterbox and inverts pointerToDesktop", () => {
    const box = { left: 0, top: 0, width: 400, height: 400 };
    expect(desktopToPointer(box, natural, 640, 400)).toEqual({ left: 200, top: 200 });
    expect(desktopToPointer(box, natural, 0, 0)).toEqual({ left: 0, top: 75 });
    const placed = desktopToPointer(box, natural, 320, 200);
    expect(placed).not.toBeNull();
    if (placed) {
      expect(pointerToDesktop(box, natural, placed.left, placed.top)).toEqual({ x: 320, y: 200 });
    }
  });

  it("rejects points outside the desktop or an unmeasured image", () => {
    const box = { left: 0, top: 0, width: 320, height: 200 };
    expect(desktopToPointer(box, natural, 1280, 10)).toBeNull();
    expect(desktopToPointer(box, natural, 10, 800)).toBeNull();
    expect(desktopToPointer(box, natural, -1, 10)).toBeNull();
    expect(desktopToPointer(box, { width: 0, height: 0 }, 10, 10)).toBeNull();
    expect(desktopToPointer({ ...box, width: 0 }, natural, 10, 10)).toBeNull();
  });
});

describe("keyEventToAction", () => {
  const key = (overrides: Partial<Parameters<typeof keyEventToAction>[0]>) =>
    keyEventToAction({
      key: "a",
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      ...overrides,
    });

  it("types printable characters, shift already applied", () => {
    expect(key({ key: "a" })).toEqual({ type: "type", text: "a" });
    expect(key({ key: "A", shiftKey: true })).toEqual({ type: "type", text: "A" });
    expect(key({ key: "?" })).toEqual({ type: "type", text: "?" });
  });

  it("maps special keys to X keysyms", () => {
    expect(key({ key: "Enter" })).toEqual({ type: "key", keys: "Return" });
    expect(key({ key: "Backspace" })).toEqual({ type: "key", keys: "BackSpace" });
    expect(key({ key: "ArrowDown" })).toEqual({ type: "key", keys: "Down" });
    expect(key({ key: "PageUp" })).toEqual({ type: "key", keys: "Page_Up" });
    expect(key({ key: "F5" })).toEqual({ type: "key", keys: "F5" });
    expect(key({ key: "Tab", shiftKey: true })).toEqual({ type: "key", keys: "shift+Tab" });
  });

  it("builds chords, treating the host command key as ctrl", () => {
    expect(key({ key: "l", ctrlKey: true })).toEqual({ type: "key", keys: "ctrl+l" });
    expect(key({ key: "c", metaKey: true })).toEqual({ type: "key", keys: "ctrl+c" });
    expect(key({ key: "Tab", altKey: true })).toEqual({ type: "key", keys: "alt+Tab" });
    expect(key({ key: "T", ctrlKey: true, shiftKey: true })).toEqual({
      type: "key",
      keys: "ctrl+shift+t",
    });
    expect(key({ key: "=", ctrlKey: true })).toEqual({ type: "key", keys: "ctrl+equal" });
  });

  it("types Option-produced symbols instead of forwarding Alt shortcuts", () => {
    for (const [text, code] of [
      ["#", "Digit3"],
      ["å", "KeyA"],
      ["¡", "Digit1"],
      ["≠", "Equal"],
      ["+", "Unknown"],
    ]) {
      expect(key({ key: text, altKey: true, code })).toEqual({ type: "type", text });
    }
    expect(key({ key: "#", shiftKey: true })).toEqual({ type: "type", text: "#" });
  });

  it("types AltGraph characters even when the browser reports Ctrl+Alt", () => {
    for (const text of ["#", "@", "€", "{", "a"]) {
      expect(
        key({
          key: text,
          ctrlKey: true,
          altKey: true,
          getModifierState: (modifier) => modifier === "AltGraph",
        }),
      ).toEqual({ type: "type", text });
    }
  });

  it("preserves Alt shortcuts and explicit Ctrl/Command+Option chords", () => {
    expect(key({ key: "a", altKey: true })).toEqual({ type: "key", keys: "alt+a" });
    expect(key({ key: "3", altKey: true })).toEqual({ type: "key", keys: "alt+3" });
    expect(key({ key: "ArrowLeft", altKey: true })).toEqual({ type: "key", keys: "alt+Left" });
    expect(key({ key: "å", altKey: true, metaKey: true, code: "KeyA" })).toEqual({
      type: "key",
      keys: "ctrl+alt+a",
    });
    expect(key({ key: "#", altKey: true, ctrlKey: true, code: "Digit3" })).toEqual({
      type: "key",
      keys: "ctrl+alt+3",
    });
    expect(key({ key: "å", altKey: true, ctrlKey: true, code: "Unknown" })).toBeNull();
  });

  it("ignores lone modifiers, unmappable keys, and the release chord", () => {
    expect(key({ key: "Shift", shiftKey: true })).toBeNull();
    expect(key({ key: "Meta", metaKey: true })).toBeNull();
    expect(key({ key: "Dead" })).toBeNull();
    expect(key({ key: "Escape", shiftKey: true })).toBeNull();
    expect(key({ key: "Escape" })).toEqual({ type: "key", keys: "Escape" });
  });
});

describe("isReleaseChord", () => {
  it("is Shift+Escape alone", () => {
    const base = { key: "Escape", ctrlKey: false, altKey: false, metaKey: false, shiftKey: true };
    expect(isReleaseChord(base)).toBe(true);
    expect(isReleaseChord({ ...base, ctrlKey: true })).toBe(false);
    expect(isReleaseChord({ ...base, shiftKey: false })).toBe(false);
  });
});

describe("pointer and wheel", () => {
  it("maps mouse buttons", () => {
    expect(pointerToClick(0, { x: 1, y: 2 })).toEqual({
      type: "click",
      x: 1,
      y: 2,
      button: "left",
    });
    expect(pointerToClick(2, { x: 1, y: 2 })).toEqual({
      type: "click",
      x: 1,
      y: 2,
      button: "right",
    });
    expect(pointerToClick(4, { x: 1, y: 2 })).toBeNull();
  });

  it("coalesces trackpad deltas into whole scroll steps with carry", () => {
    const point = { x: 5, y: 6 };
    const first = accumulateWheel(0, 15, point);
    expect(first).toEqual({ carried: 15, action: null });
    const second = accumulateWheel(first.carried, 30, point);
    expect(second.action).toEqual({ type: "scroll", x: 5, y: 6, direction: "down", amount: 1 });
    expect(second.carried).toBe(5);
    const up = accumulateWheel(0, -120, point);
    expect(up.action).toMatchObject({ direction: "up", amount: 3 });
    expect(up.carried).toBe(0);
    expect(accumulateWheel(0, 4000, point).action).toMatchObject({ amount: 10 });
  });
});

describe("pushAction", () => {
  it("keeps only the newest consecutive move without reordering clicks or typing", () => {
    const queue: Parameters<typeof pushAction>[0] = [];
    pushAction(queue, { type: "move", x: 1, y: 2 });
    pushAction(queue, { type: "move", x: 5, y: 6 });
    pushAction(queue, { type: "click", x: 5, y: 6, button: "left" });
    pushAction(queue, { type: "move", x: 8, y: 9 });
    pushAction(queue, { type: "move", x: 10, y: 11 });
    pushAction(queue, { type: "type", text: "a" });
    pushAction(queue, { type: "move", x: 12, y: 13 });
    expect(queue).toEqual([
      { type: "move", x: 5, y: 6 },
      { type: "click", x: 5, y: 6, button: "left" },
      { type: "move", x: 10, y: 11 },
      { type: "type", text: "a" },
      { type: "move", x: 12, y: 13 },
    ]);
  });

  it("merges consecutive typed text and keeps other actions apart", () => {
    const queue: Parameters<typeof pushAction>[0] = [];
    pushAction(queue, { type: "type", text: "h" });
    pushAction(queue, { type: "type", text: "i" });
    pushAction(queue, { type: "key", keys: "Return" });
    pushAction(queue, { type: "type", text: "!" });
    expect(queue).toEqual([
      { type: "type", text: "hi" },
      { type: "key", keys: "Return" },
      { type: "type", text: "!" },
    ]);
  });

  it("merges same-direction scrolls into one bounded scroll", () => {
    const queue: Parameters<typeof pushAction>[0] = [];
    pushAction(queue, { type: "scroll", x: 1, y: 1, direction: "down", amount: 4 });
    pushAction(queue, { type: "scroll", x: 2, y: 2, direction: "down", amount: 8 });
    pushAction(queue, { type: "scroll", x: 3, y: 3, direction: "up", amount: 1 });
    expect(queue).toEqual([
      { type: "scroll", x: 2, y: 2, direction: "down", amount: 10 },
      { type: "scroll", x: 3, y: 3, direction: "up", amount: 1 },
    ]);
  });
});

describe("createHoverThrottle", () => {
  afterEach(() => vi.useRealTimers());

  it("forwards the first point immediately and the final point of a burst within one interval", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const hover = createHoverThrottle(emit);
    hover.push({ x: 1, y: 2 });
    hover.push({ x: 3, y: 4 });
    hover.push({ x: 5, y: 6 });
    expect(emit.mock.calls).toEqual([[{ type: "move", x: 1, y: 2 }]]);

    vi.advanceTimersByTime(HOVER_INTERVAL_MS - 1);
    expect(emit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(emit.mock.calls).toEqual([
      [{ type: "move", x: 1, y: 2 }],
      [{ type: "move", x: 5, y: 6 }],
    ]);
    vi.advanceTimersByTime(HOVER_INTERVAL_MS * 2);
    hover.push({ x: 7, y: 8 });
    expect(emit).toHaveBeenLastCalledWith({ type: "move", x: 7, y: 8 });
    hover.cancel();
  });

  it("bounds continuous motion and does not resend an unchanged desktop pixel", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const hover = createHoverThrottle(emit);
    for (let time = 0; time < 1_000; time += 1) {
      hover.push({ x: time, y: 2 });
      vi.advanceTimersByTime(1);
    }
    expect(emit).toHaveBeenCalledTimes(30);
    vi.advanceTimersByTime(HOVER_INTERVAL_MS);
    expect(emit).toHaveBeenLastCalledWith({ type: "move", x: 999, y: 2 });
    const count = emit.mock.calls.length;
    hover.push({ x: 999, y: 2 });
    vi.advanceTimersByTime(HOVER_INTERVAL_MS * 2);
    expect(emit).toHaveBeenCalledTimes(count);
    hover.cancel();
  });

  it("flushes the pending point before another action and cancels deferred work on release", () => {
    vi.useFakeTimers();
    const queue: Parameters<typeof pushAction>[0] = [];
    const hover = createHoverThrottle((action) => pushAction(queue, action));
    hover.push({ x: 1, y: 2 });
    hover.push({ x: 3, y: 4 });
    hover.flush();
    pushAction(queue, { type: "key", keys: "Return" });
    expect(queue).toEqual([
      { type: "move", x: 3, y: 4 },
      { type: "key", keys: "Return" },
    ]);

    hover.push({ x: 5, y: 6 });
    hover.cancel();
    vi.advanceTimersByTime(HOVER_INTERVAL_MS * 2);
    expect(queue).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
    // Taking control again permits the same coordinates to be sent afresh.
    hover.push({ x: 3, y: 4 });
    expect(queue.at(-1)).toEqual({ type: "move", x: 3, y: 4 });
    hover.cancel();
  });
});

describe("paste", () => {
  const longType = (): ComputerActionInput => ({ type: "type", text: "x".repeat(TYPE_MAX) });

  it("cuts a paste at 1,000 code points without splitting a surrogate pair", () => {
    expect(TYPE_MAX).toBe(1000);
    const emoji = "😀".repeat(1000);
    expect(pasteActions(`${emoji}a`)).toEqual([
      { type: "type", text: emoji },
      { type: "type", text: "a" },
    ]);
    expect(
      pasteActions("x".repeat(2500)).map((action) =>
        action.type === "type" ? action.text.length : null,
      ),
    ).toEqual([1000, 1000, 500]);
    expect(pasteActions("")).toEqual([]);
  });

  it("merges typed text only up to TYPE_MAX", () => {
    const queue: ComputerActionInput[] = [];
    pushAction(queue, { type: "type", text: "a".repeat(600) });
    pushAction(queue, { type: "type", text: "b".repeat(400) });
    expect(queue).toEqual([{ type: "type", text: "a".repeat(600) + "b".repeat(400) }]);
    pushAction(queue, { type: "type", text: "c" });
    expect(queue).toHaveLength(2);
    for (const action of pasteActions("d".repeat(2500))) pushAction(queue, action);
    expect(queue.map((action) => (action.type === "type" ? action.text.length : null))).toEqual([
      1000, 1, 1000, 1000, 500,
    ]);
  });

  it("takes at most 16 actions and stops before 48 seconds, always at least one", () => {
    expect(BATCH_SECONDS_MAX).toBe(48);
    expect(batchSeconds([longType()])).toBeCloseTo(12.2);
    expect(
      batchSeconds([
        { type: "key", keys: "Return" },
        { type: "wait", ms: 500 },
      ]),
    ).toBeCloseTo(0.7);
    const queue = [longType(), longType(), longType(), longType()];
    expect(takeBatch(queue)).toHaveLength(3);
    expect(takeBatch(queue)).toHaveLength(1);
    expect(queue).toHaveLength(0);
    expect(takeBatch([longType()])).toHaveLength(1);
    const click = (at: number): ComputerActionInput => ({ type: "click", x: at, y: at });
    const clicks = Array.from({ length: COMPUTER_INPUT_MAX_ACTIONS }, (_, at) => click(at));
    expect(takeBatch(clicks)).toHaveLength(COMPUTER_INPUT_MAX_ACTIONS);
    expect(clicks).toHaveLength(0);
    const many = Array.from({ length: COMPUTER_INPUT_MAX_ACTIONS + 4 }, (_, at) => click(at));
    expect(takeBatch(many)).toHaveLength(COMPUTER_INPUT_MAX_ACTIONS);
    expect(many).toHaveLength(4);
    expect(takeBatch([])).toEqual([]);
  });
});
