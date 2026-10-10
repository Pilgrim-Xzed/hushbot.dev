import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ComposerMascot, DUCK_MS } from "./ComposerMascot";
import { renderWithProps } from "./test-solid";

const ART = "/assets/bots/patch-confidential.png";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(waiting: boolean) {
  const view = renderWithProps(ComposerMascot, { art: ART, heard: "", waiting });
  return { ...view, perch: () => view.container.querySelector<HTMLElement>(".composer-mascot") };
}

test("it peeks while the chat waits, then ducks behind the field and leaves", async () => {
  const { perch, setProps } = mount(true);
  expect(perch()?.querySelector(".pet-mascot")?.getAttribute("src")).toBe(ART);
  expect(perch()?.hasAttribute("data-away")).toBe(false);

  setProps({ waiting: false });
  // The duck plays out before it goes.
  expect(perch()?.hasAttribute("data-away")).toBe(true);
  await vi.advanceTimersByTimeAsync(DUCK_MS - 1);
  expect(perch()).not.toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(perch()).toBeNull();
});

test("a chat that already has messages never shows it", () => {
  const { perch } = mount(false);
  expect(perch()).toBeNull();
});

test("a chat emptied back to waiting brings it back at once", () => {
  const { perch, setProps } = mount(true);
  setProps({ waiting: false });
  setProps({ waiting: true });
  expect(perch()?.hasAttribute("data-away")).toBe(false);
});

test("under reduced motion it leaves without the duck", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
  }));
  const { perch, setProps } = mount(true);
  setProps({ waiting: false });
  expect(perch()).toBeNull();
});
