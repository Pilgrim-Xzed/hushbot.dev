import { renderHook } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { createMediaQuery } from "./media-query";

afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeMatchMedia(initial: boolean) {
  const listeners = new Set<(event: { matches: boolean }) => void>();
  const queries: string[] = [];
  vi.stubGlobal("matchMedia", (query: string) => {
    queries.push(query);
    return {
      matches: initial,
      media: query,
      addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void) =>
        listeners.delete(listener),
    };
  });
  return {
    queries,
    change(matches: boolean) {
      for (const listener of listeners) listener({ matches });
    },
    get size() {
      return listeners.size;
    },
  };
}

test("reports the current match and follows changes until disposed", () => {
  const media = fakeMatchMedia(false);
  const { result, cleanup } = renderHook(() => createMediaQuery("(max-width: 1100px)"));
  expect(media.queries).toEqual(["(max-width: 1100px)"]);
  expect(result()).toBe(false);
  media.change(true);
  expect(result()).toBe(true);
  cleanup();
  expect(media.size).toBe(0);
});

test("is false without matchMedia and static with a listener-less stub", () => {
  vi.stubGlobal("matchMedia", undefined);
  expect(renderHook(() => createMediaQuery("(prefers-reduced-motion: reduce)")).result()).toBe(
    false,
  );
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  expect(renderHook(() => createMediaQuery("(prefers-reduced-motion: reduce)")).result()).toBe(
    true,
  );
});
