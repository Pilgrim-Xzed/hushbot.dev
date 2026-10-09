import { renderHook } from "@solidjs/testing-library";
import { createEffect } from "solid-js";
import { expect, test } from "vitest";
import { createExternalStore } from "./external-store";

function fakeStore(initial: string) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: string) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get size() {
      return listeners.size;
    },
  };
}

test("reads the store now and follows every notification", () => {
  const store = fakeStore("light");
  const seen: string[] = [];
  const { result } = renderHook(() => {
    const theme = createExternalStore(store.subscribe, store.get);
    createEffect(() => seen.push(theme()));
    return theme;
  });
  expect(result()).toBe("light");
  store.set("dark");
  expect(result()).toBe("dark");
  expect(seen).toEqual(["light", "dark"]);
});

test("unsubscribes when its owner is disposed", () => {
  const store = fakeStore("mono");
  const { result, cleanup } = renderHook(() => createExternalStore(store.subscribe, store.get));
  expect(store.size).toBe(1);
  cleanup();
  expect(store.size).toBe(0);
  store.set("rose");
  expect(result()).toBe("mono");
});
