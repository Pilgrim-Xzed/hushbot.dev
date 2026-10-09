import { renderHook } from "@solidjs/testing-library";
import { afterEach, expect, test } from "vitest";
import { createDocumentVisibility } from "./document-visibility";

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  // The own property shadowed the prototype accessor; dropping it restores jsdom's.
  Reflect.deleteProperty(document, "visibilityState");
});

test("starts from the current state and follows visibilitychange until disposed", () => {
  const { result, cleanup } = renderHook(() => createDocumentVisibility());
  expect(result()).toBe(true);
  setVisibility("hidden");
  expect(result()).toBe(false);
  setVisibility("visible");
  expect(result()).toBe(true);
  cleanup();
  setVisibility("hidden");
  expect(result()).toBe(true);
});

test("reads a hidden document at creation", () => {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  expect(renderHook(() => createDocumentVisibility()).result()).toBe(false);
});
