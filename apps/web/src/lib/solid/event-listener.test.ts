import { renderHook } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, test, vi } from "vitest";
import { createEventListener } from "./event-listener";

test("listens on a plain target until its owner is disposed", () => {
  const handler = vi.fn();
  const { cleanup } = renderHook(() => createEventListener(window, "resize", handler));
  window.dispatchEvent(new Event("resize"));
  expect(handler).toHaveBeenCalledOnce();
  cleanup();
  window.dispatchEvent(new Event("resize"));
  expect(handler).toHaveBeenCalledOnce();
});

test("follows an accessor: nothing until it resolves, rewired when it changes", () => {
  const first = document.createElement("button");
  const second = document.createElement("button");
  const handler = vi.fn();
  const [target, setTarget] = createSignal<HTMLElement | undefined>(undefined);
  const { cleanup } = renderHook(() => createEventListener(target, "click", handler));
  first.click();
  expect(handler).not.toHaveBeenCalled();

  setTarget(first);
  first.click();
  expect(handler).toHaveBeenCalledTimes(1);

  setTarget(second);
  first.click();
  second.click();
  expect(handler).toHaveBeenCalledTimes(2);

  cleanup();
  second.click();
  expect(handler).toHaveBeenCalledTimes(2);
});

test("passes listener options through, including capture", () => {
  const order: string[] = [];
  const inner = document.createElement("div");
  document.body.append(inner);
  const { cleanup } = renderHook(() => {
    createEventListener(document, "pointerdown", () => order.push("capture"), true);
    createEventListener(inner, "pointerdown", () => order.push("target"));
  });
  inner.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(order).toEqual(["capture", "target"]);
  cleanup();
  inner.remove();
});
