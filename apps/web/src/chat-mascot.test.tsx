import { fireEvent } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChatMascot, HEARD_MS, MOODS } from "./ChatMascot";
import { HAPPY_BOOP_MS } from "./lib/pet-expression";
import { renderWithProps } from "./test-solid";

const ART = "/assets/bots/scout-confidential.png";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(props: { heard?: string; cheer?: string } = {}) {
  const view = renderWithProps(ChatMascot, { art: ART, heard: "", ...props });
  const stage = view.container.querySelector<HTMLElement>(".pet-stage");
  if (!stage) throw new Error("Mascot is missing");
  stage.setPointerCapture = vi.fn();
  return { ...view, stage, face: () => stage.dataset.expression };
}

test("left alone, the bot moves through its moods in turn, then starts over", async () => {
  const { stage, face } = mount();
  expect(stage.querySelector(".pet-mascot")?.getAttribute("src")).toBe(ART);
  expect(stage.getAttribute("aria-hidden")).toBe("true");
  for (const mood of [...MOODS, MOODS[0]]) {
    expect(face()).toBe(mood?.expression);
    await vi.advanceTimersByTimeAsync(mood?.ms ?? 0);
  }
});

test("it listens while the owner types, then settles back", async () => {
  const { setProps, face } = mount({ heard: "a draft from before" });
  // What was already there when it arrived is not news.
  expect(face()).toBe("idle");
  setProps({ heard: "H" });
  expect(face()).toBe("listening");
  await vi.advanceTimersByTimeAsync(HEARD_MS - 100);
  setProps({ heard: "Hi" });
  await vi.advanceTimersByTimeAsync(HEARD_MS - 100);
  expect(face()).toBe("listening");
  await vi.advanceTimersByTimeAsync(100);
  expect(face()).toBe("idle");
});

test("pointing at it makes it listen", () => {
  const { container, face } = mount();
  const mascot = container.querySelector(".chat-mascot");
  if (!mascot) throw new Error("Mascot is missing");
  fireEvent.pointerEnter(mascot);
  expect(face()).toBe("listening");
  fireEvent.pointerLeave(mascot);
  expect(face()).toBe("idle");
});

test("a boop or a new look cheers it, replaying the hop each time", async () => {
  const { stage, setProps, face } = mount({ cheer: "hush" });
  expect(face()).toBe("idle");
  fireEvent.pointerDown(stage, { button: 0, pointerId: 1, screenX: 10, screenY: 10 });
  fireEvent.pointerUp(stage, { button: 0, pointerId: 1, screenX: 10, screenY: 10 });
  expect(face()).toBe("happy");
  const hop = stage.querySelector(".pet-figure");

  await vi.advanceTimersByTimeAsync(HAPPY_BOOP_MS / 2);
  setProps({ cheer: "scout" });
  expect(face()).toBe("happy");
  expect(stage.querySelector(".pet-figure")).not.toBe(hop);
  // The new cheer lasts its full time.
  await vi.advanceTimersByTimeAsync(HAPPY_BOOP_MS - 1);
  expect(face()).toBe("happy");
  await vi.advanceTimersByTimeAsync(1);
  expect(face()).toBe("idle");
});

test("under reduced motion it rests, yet still answers", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
  }));
  const { stage, setProps, face } = mount();
  expect(stage.dataset.still).toBe("true");
  await vi.advanceTimersByTimeAsync(MOODS.reduce((total, mood) => total + mood.ms, 0));
  expect(face()).toBe("idle");
  setProps({ heard: "Hi" });
  expect(face()).toBe("listening");
});
