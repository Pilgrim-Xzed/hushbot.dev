import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Expression } from "./lib/pet-expression";
import { DRAG_THRESHOLD_PX, EXPRESSIONS } from "./lib/pet-expression";
import { PetMascot } from "./PetMascot";
import { renderWithProps } from "./test-solid";

function makeBridge() {
  return {
    resize: vi.fn(),
    open: vi.fn(),
    dragBy: vi.fn(),
    dragEnd: vi.fn(),
    resetPosition: vi.fn(),
  };
}

let bridge: ReturnType<typeof makeBridge>;

beforeEach(() => {
  bridge = makeBridge();
  window.hushPet = bridge;
});

afterEach(() => {
  delete window.hushPet;
  vi.useRealTimers();
});

/** What each expression draws over the mascot, by overlay part. */
const OVERLAYS: Record<Expression, { part: string; count: number } | null> = {
  dangling: { part: ".pet-sway", count: 1 },
  oops: { part: ".pet-drop", count: 1 },
  alert: { part: ".pet-bubble", count: 1 },
  happy: { part: ".pet-spark", count: 3 },
  sending: { part: ".pet-flick", count: 1 },
  working: null,
  listening: { part: ".pet-hear", count: 1 },
  sleepy: { part: ".pet-z", count: 3 },
  idle: null,
};

function mount(
  overrides: Partial<Parameters<typeof PetMascot>[0]> = {},
  handlers = { onDragChange: vi.fn(), onBoop: vi.fn() },
) {
  const view = renderWithProps(PetMascot, {
    label: "Hush",
    expression: "idle",
    reducedMotion: false,
    ...handlers,
    ...overrides,
  });
  const stage = screen.getByRole("img", { name: "Hush" });
  stage.setPointerCapture = vi.fn();
  return { ...view, stage, ...handlers };
}

const image = (stage: HTMLElement) => stage.querySelector(".pet-mascot")?.getAttribute("src");
const figure = (stage: HTMLElement) => stage.querySelector<HTMLElement>(".pet-figure");

const at = (x: number, y: number, extra: Record<string, number> = {}) => ({
  button: 0,
  pointerId: 1,
  screenX: x,
  screenY: y,
  ...extra,
});

async function frame() {
  await vi.advanceTimersByTimeAsync(16);
}

test("each expression draws its own overlay, decorative only, and the gif only while working", () => {
  for (const expression of EXPRESSIONS) {
    const { stage, unmount } = mount({ expression });
    expect(stage.dataset.expression).toBe(expression);
    expect(stage.dataset.still).toBeUndefined();
    expect(image(stage)).toBe(
      expression === "working" ? "/assets/hush-working.gif" : "/assets/hush.png",
    );
    const overlay = OVERLAYS[expression];
    const svg = stage.querySelector(".pet-overlay");
    if (overlay) {
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(stage.querySelectorAll(overlay.part)).toHaveLength(overlay.count);
    } else {
      expect(svg).toBeNull();
    }
    unmount();
  }
});

test("another bot's art stays put in every expression, and unnamed it is decoration", () => {
  const view = renderWithProps(PetMascot, {
    expression: "working",
    reducedMotion: false,
    art: "/assets/bots/scout-confidential.png",
    onDragChange: vi.fn(),
    onBoop: vi.fn(),
  });
  const stage = view.container.querySelector<HTMLElement>(".pet-stage");
  if (!stage) throw new Error("Mascot is missing");
  expect(image(stage)).toBe("/assets/bots/scout-confidential.png");
  expect(stage.getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByRole("img")).toBeNull();
  // Curious is a chat's face: a question, in the alert's bubble.
  view.setProps({ expression: "curious" });
  expect(stage.dataset.expression).toBe("curious");
  expect(stage.querySelectorAll(".pet-query")).toHaveLength(1);
});

test("under reduced motion nothing animates, yet every overlay still shows", () => {
  for (const expression of EXPRESSIONS) {
    const { stage, unmount } = mount({ expression, reducedMotion: true });
    expect(stage.dataset.still).toBe("true");
    expect(image(stage)).toBe("/assets/hush.png");
    const overlay = OVERLAYS[expression];
    if (overlay) expect(stage.querySelectorAll(overlay.part)).toHaveLength(overlay.count);
    unmount();
  }
});

test("a new cue replays the motion", () => {
  const { stage, setProps } = mount({ expression: "happy", cue: "1" });
  const before = figure(stage);
  const overlay = stage.querySelector(".pet-overlay");
  expect(before).not.toBeNull();
  expect(overlay).not.toBeNull();
  setProps({ cue: "1" });
  expect(figure(stage)).toBe(before);
  expect(stage.querySelector(".pet-overlay")).toBe(overlay);
  setProps({ cue: "2" });
  // Remounted: the finished hop and twinkle start over.
  const after = figure(stage);
  expect(after).not.toBe(before);
  expect(stage.querySelector(".pet-overlay")).not.toBe(overlay);
  expect(stage.querySelectorAll(".pet-spark")).toHaveLength(3);
  // A cue with nothing drawn over the mascot remounts the figure alone.
  setProps({ expression: "idle", cue: "3" });
  expect(stage.querySelector(".pet-overlay")).toBeNull();
  expect(figure(stage)).not.toBe(after);
});

test("a cue rebuilt from changing state remounts only when its value changes", () => {
  // Pet derives the cue from its moments object, which changes on every touch.
  const [moments, setMoments] = createSignal({ cheeredAt: 1 as number | undefined });
  render(() => (
    <PetMascot
      label="Hush"
      expression="happy"
      reducedMotion={false}
      cue={`${moments().cheeredAt ?? 0}`}
      onDragChange={vi.fn()}
      onBoop={vi.fn()}
    />
  ));
  const stage = screen.getByRole("img", { name: "Hush" });
  const before = figure(stage);
  const overlay = stage.querySelector(".pet-overlay");
  setMoments({ cheeredAt: 1 });
  expect(figure(stage)).toBe(before);
  expect(stage.querySelector(".pet-overlay")).toBe(overlay);
  setMoments({ cheeredAt: 2 });
  expect(figure(stage)).not.toBe(before);
  expect(stage.querySelector(".pet-overlay")).not.toBe(overlay);
});

test("a drag starts past the threshold and moves the window once per frame by the pointer's travel", async () => {
  vi.useFakeTimers();
  const { stage, onDragChange, onBoop } = mount();
  expect(stage.dataset.movable).toBe("true");

  fireEvent.pointerDown(stage, at(100, 100));
  expect(stage.setPointerCapture).toHaveBeenCalledWith(1);
  // Within the threshold: still a press.
  fireEvent.pointerMove(stage, at(100 + DRAG_THRESHOLD_PX, 100));
  await frame();
  expect(onDragChange).not.toHaveBeenCalled();
  expect(bridge.dragBy).not.toHaveBeenCalled();

  fireEvent.pointerMove(stage, at(106, 100));
  expect(onDragChange).toHaveBeenCalledExactlyOnceWith(true);
  fireEvent.pointerMove(stage, at(110, 98));
  // Coalesced: nothing until the frame, then the whole travel since the press.
  expect(bridge.dragBy).not.toHaveBeenCalled();
  await frame();
  expect(bridge.dragBy).toHaveBeenCalledExactlyOnceWith(10, -2);
  // Dragging right swings the feet left: clockwise, a positive angle.
  expect(figure(stage)?.style.getPropertyValue("--pet-swing")).toMatch(/^[1-9][\d.]*deg$/);

  fireEvent.pointerMove(stage, at(115, 99));
  fireEvent.pointerMove(stage, at(120, 100));
  await frame();
  expect(bridge.dragBy).toHaveBeenCalledTimes(2);
  expect(bridge.dragBy).toHaveBeenLastCalledWith(10, 2);

  // A move with no frame yet is sent before the drag ends.
  fireEvent.pointerMove(stage, at(125, 100));
  fireEvent.pointerUp(stage, at(125, 100));
  expect(bridge.dragBy).toHaveBeenLastCalledWith(5, 0);
  expect(bridge.dragEnd).toHaveBeenCalledOnce();
  expect(bridge.dragBy.mock.invocationCallOrder.at(-1)).toBeLessThan(
    bridge.dragEnd.mock.invocationCallOrder[0] ?? 0,
  );
  expect(onDragChange).toHaveBeenLastCalledWith(false);
  expect(onBoop).not.toHaveBeenCalled();
  expect(figure(stage)?.style.getPropertyValue("--pet-swing")).toBe("0deg");

  // Nothing is left to send after the release.
  await frame();
  expect(bridge.dragBy).toHaveBeenCalledTimes(3);
});

test("the swing eases back once the pointer rests, and stays put under reduced motion", async () => {
  vi.useFakeTimers();
  const first = mount();
  fireEvent.pointerDown(first.stage, at(100, 100));
  fireEvent.pointerMove(first.stage, at(140, 100));
  await frame();
  expect(figure(first.stage)?.style.getPropertyValue("--pet-swing")).not.toBe("0deg");
  await vi.advanceTimersByTimeAsync(200);
  expect(figure(first.stage)?.style.getPropertyValue("--pet-swing")).toBe("0deg");
  fireEvent.pointerUp(first.stage, at(140, 100));
  first.unmount();

  const still = mount({ reducedMotion: true });
  fireEvent.pointerDown(still.stage, at(100, 100));
  fireEvent.pointerMove(still.stage, at(140, 100));
  await frame();
  expect(bridge.dragBy).toHaveBeenLastCalledWith(40, 0);
  expect(figure(still.stage)?.style.getPropertyValue("--pet-swing")).toBe("");
});

test("fractional travel is sent in whole pixels without drifting", async () => {
  vi.useFakeTimers();
  const { stage } = mount();
  fireEvent.pointerDown(stage, at(0, 0));
  fireEvent.pointerMove(stage, at(5, 0));
  await frame();
  expect(bridge.dragBy).toHaveBeenLastCalledWith(5, 0);
  fireEvent.pointerMove(stage, at(5.4, 0));
  await frame();
  expect(bridge.dragBy).toHaveBeenCalledTimes(1);
  fireEvent.pointerMove(stage, at(5.8, 0));
  await frame();
  expect(bridge.dragBy).toHaveBeenLastCalledWith(1, 0);
  fireEvent.pointerMove(stage, at(7.2, 0));
  await frame();
  // 7.2 travelled: 5 + 1 sent, the rest rounds to 1.
  expect(bridge.dragBy).toHaveBeenLastCalledWith(1, 0);
  expect(bridge.dragBy.mock.calls.reduce((sum, [dx]) => sum + dx, 0)).toBe(7);
});

test("a cancelled drag still ends, and is no boop", async () => {
  vi.useFakeTimers();
  const { stage, onDragChange, onBoop } = mount();
  fireEvent.pointerDown(stage, at(10, 10));
  fireEvent.pointerMove(stage, at(10, 30));
  fireEvent.pointerCancel(stage, at(10, 30));
  expect(bridge.dragBy).toHaveBeenCalledExactlyOnceWith(0, 20);
  expect(bridge.dragEnd).toHaveBeenCalledOnce();
  expect(onDragChange).toHaveBeenLastCalledWith(false);
  expect(onBoop).not.toHaveBeenCalled();
});

test("a press without a drag boops; a double-click sends the window home", () => {
  const { stage, onDragChange, onBoop } = mount();
  fireEvent.pointerDown(stage, at(50, 50));
  fireEvent.pointerMove(stage, at(52, 51));
  fireEvent.pointerUp(stage, at(52, 51));
  expect(onBoop).toHaveBeenCalledOnce();
  expect(onDragChange).not.toHaveBeenCalled();
  expect(bridge.dragBy).not.toHaveBeenCalled();
  expect(bridge.dragEnd).not.toHaveBeenCalled();

  fireEvent.doubleClick(stage);
  expect(bridge.resetPosition).toHaveBeenCalledOnce();
  // Grabbing the mascot keeps focus where it was, so an open input stays open.
  expect(fireEvent.mouseDown(stage)).toBe(false);
});

test("a drag and a quick click are no double-click home", async () => {
  vi.useFakeTimers();
  const { stage } = mount();
  fireEvent.pointerDown(stage, at(0, 0));
  fireEvent.pointerMove(stage, at(30, 0));
  fireEvent.pointerUp(stage, at(30, 0));
  fireEvent.doubleClick(stage);
  expect(bridge.resetPosition).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(600);
  fireEvent.doubleClick(stage);
  expect(bridge.resetPosition).toHaveBeenCalledOnce();
});

test("a press whose release never came gives way to the next one", async () => {
  vi.useFakeTimers();
  const { stage, onDragChange } = mount();
  fireEvent.pointerDown(stage, at(0, 0));
  fireEvent.pointerMove(stage, at(20, 0));
  // The release went missing; the next press ends that drag first.
  fireEvent.pointerDown(stage, at(20, 0));
  expect(bridge.dragBy).toHaveBeenCalledExactlyOnceWith(20, 0);
  expect(bridge.dragEnd).toHaveBeenCalledOnce();
  expect(onDragChange).toHaveBeenLastCalledWith(false);
  fireEvent.pointerMove(stage, at(20, 30));
  await frame();
  expect(bridge.dragBy).toHaveBeenLastCalledWith(0, 30);
});

test("only the primary button grabs, and only one pointer at a time", () => {
  const { stage, onBoop } = mount();
  fireEvent.pointerDown(stage, at(0, 0, { button: 2 }));
  fireEvent.pointerUp(stage, at(0, 0, { button: 2 }));
  expect(onBoop).not.toHaveBeenCalled();

  fireEvent.pointerDown(stage, at(0, 0));
  fireEvent.pointerDown(stage, at(0, 0, { pointerId: 2 }));
  fireEvent.pointerUp(stage, at(0, 0, { pointerId: 2 }));
  expect(onBoop).not.toHaveBeenCalled();
  fireEvent.pointerUp(stage, at(0, 0));
  expect(onBoop).toHaveBeenCalledOnce();
});

test("in a plain browser the mascot never moves, yet still boops", async () => {
  vi.useFakeTimers();
  delete window.hushPet;
  const { stage, onDragChange, onBoop } = mount();
  expect(stage.dataset.movable).toBeUndefined();
  fireEvent.pointerDown(stage, at(0, 0));
  fireEvent.pointerMove(stage, at(40, 40));
  await frame();
  fireEvent.pointerUp(stage, at(40, 40));
  fireEvent.doubleClick(stage);
  expect(onDragChange).not.toHaveBeenCalled();
  // A press that travelled is not a boop either.
  expect(onBoop).not.toHaveBeenCalled();

  fireEvent.pointerDown(stage, at(0, 0));
  fireEvent.pointerUp(stage, at(0, 0));
  expect(onBoop).toHaveBeenCalledOnce();
});

test("unmounting mid-drag still ends the drag", () => {
  vi.useFakeTimers();
  const { stage, unmount } = mount();
  fireEvent.pointerDown(stage, at(0, 0));
  fireEvent.pointerMove(stage, at(0, 9));
  unmount();
  expect(bridge.dragBy).toHaveBeenCalledExactlyOnceWith(0, 9);
  expect(bridge.dragEnd).toHaveBeenCalledOnce();
});
