import { renderHook } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { createOutsidePointer } from "./outside-pointer";

const menu = document.createElement("div");
const trigger = document.createElement("button");
const elsewhere = document.createElement("p");
document.body.append(menu, trigger, elsewhere);

const press = (node: Node) => node.dispatchEvent(new Event("pointerdown", { bubbles: true }));

afterEach(() => {
  vi.restoreAllMocks();
});

test("fires for presses outside the element and ignores those inside", () => {
  const onOutside = vi.fn();
  const { cleanup } = renderHook(() => createOutsidePointer(() => menu, onOutside));
  press(menu);
  expect(onOutside).not.toHaveBeenCalled();
  press(elsewhere);
  expect(onOutside).toHaveBeenCalledOnce();
  cleanup();
  press(elsewhere);
  expect(onOutside).toHaveBeenCalledOnce();
});

test("treats every listed element as inside", () => {
  const onOutside = vi.fn();
  renderHook(() => createOutsidePointer(() => [menu, trigger, undefined], onOutside));
  press(menu);
  press(trigger);
  expect(onOutside).not.toHaveBeenCalled();
  press(elsewhere);
  expect(onOutside).toHaveBeenCalledOnce();
});

test("listens only while enabled", () => {
  const onOutside = vi.fn();
  const [enabled, setEnabled] = createSignal(false);
  renderHook(() => createOutsidePointer(() => menu, onOutside, enabled));
  press(elsewhere);
  expect(onOutside).not.toHaveBeenCalled();
  setEnabled(true);
  press(elsewhere);
  expect(onOutside).toHaveBeenCalledOnce();
  setEnabled(false);
  press(elsewhere);
  expect(onOutside).toHaveBeenCalledOnce();
});

test("a press before the element exists counts as outside", () => {
  const onOutside = vi.fn();
  renderHook(() => createOutsidePointer(() => undefined, onOutside));
  press(elsewhere);
  expect(onOutside).toHaveBeenCalledOnce();
});
