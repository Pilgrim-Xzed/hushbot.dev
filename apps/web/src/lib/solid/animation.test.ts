import { expect, test, vi } from "vitest";
import { restartAnimation } from "./animation";

test("cancels then plays every animation in the subtree", () => {
  const calls: string[] = [];
  const animation = (name: string) => ({
    cancel: () => calls.push(`cancel:${name}`),
    play: () => calls.push(`play:${name}`),
  });
  const el = document.createElement("div");
  const getAnimations = vi.fn(() => [animation("pulse"), animation("swing")]);
  Object.assign(el, { getAnimations });
  restartAnimation(el);
  expect(getAnimations).toHaveBeenCalledWith({ subtree: true });
  expect(calls).toEqual(["cancel:pulse", "play:pulse", "cancel:swing", "play:swing"]);
});

test("does nothing where the Web Animations API is missing", () => {
  const el = document.createElement("div");
  expect(typeof el.getAnimations).toBe("undefined");
  expect(() => restartAnimation(el)).not.toThrow();
});
