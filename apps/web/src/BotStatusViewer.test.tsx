import type { Bot, Message, Run } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BotStatusViewer, STORY_ITEM_MS } from "./BotStatusViewer";
import { buildStory } from "./lib/bot-status-story";
import { renderWithProps } from "./test-solid";

const BOT: Bot = {
  id: "viewer-bot",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  computerType: "confidential",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const QUIP = "Paper brain. Very real opinions.";

const reply: Message = {
  id: "viewer-reply",
  seq: 7,
  role: "bot",
  blocks: [{ kind: "text", text: "Report is ready." }],
  runId: "run-done",
  createdAt: "2026-10-05T12:00:00.000Z",
};

const activeRun: Run = { id: "run-live", status: "running", createdAt: reply.createdAt };

/** mood, working, reply, computer — the full four-item story. */
const fullStory = () =>
  buildStory({
    bot: BOT,
    quip: QUIP,
    preview: { botId: BOT.id, message: reply, run: activeRun, control: BOT_CONTROL },
    computer: "running",
  });

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the viewer renders the story's tracks, header, and mood card with focus on close", () => {
  const { container } = render(() => (
    <BotStatusViewer bot={BOT} items={fullStory()} onStatus={() => {}} onClose={() => {}} />
  ));

  const dialog = screen.getByRole("dialog", { name: `${BOT.name}’s status` });
  expect(dialog.hasAttribute("open")).toBe(true);
  expect(container.querySelectorAll(".bot-status-track")).toHaveLength(4);
  expect(screen.getByText(BOT.name)).toBeTruthy();
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close status" }));
  // The first bar is the active one; nothing is done yet.
  expect(container.querySelector(".bot-status-fill[data-active]")).toBeTruthy();
  expect(container.querySelector(".bot-status-fill[data-done]")).toBeNull();
});

test("the story auto-advances through every item and closes after the last", () => {
  vi.useFakeTimers();
  const onClose = vi.fn();
  const { container } = render(() => (
    <BotStatusViewer bot={BOT} items={fullStory()} onStatus={() => {}} onClose={onClose} />
  ));

  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
  vi.advanceTimersByTime(STORY_ITEM_MS);
  expect(screen.getByText("Working…")).toBeTruthy();
  expect(container.querySelectorAll(".bot-status-fill[data-done]")).toHaveLength(1);

  vi.advanceTimersByTime(STORY_ITEM_MS);
  expect(screen.getByText("Report is ready.")).toBeTruthy();
  // The reply item surfaces its time in the header.
  expect(
    screen.getByRole("dialog").querySelectorAll(`time[datetime="${reply.createdAt}"]`).length,
  ).toBeGreaterThan(0);

  vi.advanceTimersByTime(STORY_ITEM_MS);
  expect(screen.getByText("Running")).toBeTruthy();
  const snapshot = container.querySelector<HTMLImageElement>(".bot-status-screen img");
  expect(snapshot?.getAttribute("src")).toBe(`/computers/${BOT.id}/screen.png`);
  expect(onClose).not.toHaveBeenCalled();

  vi.advanceTimersByTime(STORY_ITEM_MS);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("clicking the stage navigates: the start third goes back, the rest forward", () => {
  render(() => (
    <BotStatusViewer bot={BOT} items={fullStory()} onStatus={() => {}} onClose={() => {}} />
  ));
  const dialog = screen.getByRole("dialog");
  dialog.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 600 }) as DOMRect;

  fireEvent.click(dialog, { clientX: 250 });
  expect(screen.getByText("Working…")).toBeTruthy();
  fireEvent.click(dialog, { clientX: 50 });
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
  // Going back from the first item stays put.
  fireEvent.click(dialog, { clientX: 50 });
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
});

test("arrow keys navigate and a next past the last item closes", () => {
  const onClose = vi.fn();
  render(() => (
    <BotStatusViewer bot={BOT} items={fullStory()} onStatus={() => {}} onClose={onClose} />
  ));
  const dialog = screen.getByRole("dialog");

  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  expect(screen.getByText("Working…")).toBeTruthy();
  fireEvent.keyDown(dialog, { key: "ArrowLeft" });
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
  fireEvent.keyDown(dialog, { key: "ArrowLeft" });
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  expect(screen.getByText("Running")).toBeTruthy();
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("holding the pointer or losing window focus pauses the timer until release", () => {
  vi.useFakeTimers();
  const onClose = vi.fn();
  render(() => (
    <BotStatusViewer bot={BOT} items={fullStory()} onStatus={() => {}} onClose={onClose} />
  ));
  const dialog = screen.getByRole("dialog");

  fireEvent.pointerDown(dialog);
  vi.advanceTimersByTime(STORY_ITEM_MS * 3);
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.pointerUp(dialog);
  // Browsers fire a trailing click when a hold is released; it must resume,
  // never navigate.
  fireEvent.click(dialog);
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
  vi.advanceTimersByTime(STORY_ITEM_MS);
  expect(screen.getByText("Working…")).toBeTruthy();

  // A blurred window also holds the story.
  fireEvent(window, new Event("blur"));
  vi.advanceTimersByTime(STORY_ITEM_MS * 3);
  expect(screen.getByText("Working…")).toBeTruthy();
  fireEvent(window, new Event("focus"));
  vi.advanceTimersByTime(STORY_ITEM_MS);
  expect(screen.getByText("Report is ready.")).toBeTruthy();
});

test("Escape closes; marking seen is the caller's business", () => {
  const onClose = vi.fn();
  render(() => (
    <BotStatusViewer bot={BOT} items={fullStory()} onStatus={() => {}} onClose={onClose} />
  ));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("reduced motion shows static bars and never auto-advances", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.useFakeTimers();
  const onClose = vi.fn();
  const { container } = render(() => (
    <BotStatusViewer bot={BOT} items={fullStory()} onStatus={() => {}} onClose={onClose} />
  ));

  vi.advanceTimersByTime(STORY_ITEM_MS * 5);
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  // The active bar reads as filled instead of animating.
  expect(
    container.querySelector(".bot-status-fill[data-active]")?.getAttribute("data-static"),
  ).toBe("true");

  // Manual navigation still works.
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
  expect(screen.getByText("Working…")).toBeTruthy();
});

test("tapping the mood card swaps the quip in place without navigating", () => {
  const onStatus = vi.fn();
  const onClose = vi.fn();
  const { container, setProps } = renderWithProps(BotStatusViewer, {
    bot: BOT,
    items: fullStory(),
    onStatus,
    onClose,
  });
  const tracks = () => Array.from(container.querySelectorAll(".bot-status-track"));
  const activeFill = () => container.querySelector(".bot-status-fill[data-active]");

  fireEvent.click(screen.getByRole("button", { name: QUIP }));
  expect(onStatus).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: QUIP })).toBeTruthy();

  // The story is rebuilt whenever any bot's status changes: the same ids as
  // new objects keep every row and the running fill, so its animation never
  // restarts under a timer that kept counting.
  const rows = tracks();
  const fill = activeFill();
  setProps({ items: fullStory() });
  expect(tracks()).toEqual(rows);
  expect(activeFill()).toBe(fill);

  // The caller swaps the quip; the viewer stays on the mood card. The rows
  // stay too, and only the active fill restarts: the mood item's id changed.
  const swapped = buildStory({
    bot: BOT,
    quip: "One more tab should solve it.",
    preview: { botId: BOT.id, message: reply, run: activeRun, control: BOT_CONTROL },
    computer: "running",
  });
  setProps({ items: swapped });
  expect(screen.getByRole("button", { name: "One more tab should solve it." })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(tracks()).toEqual(rows);
  expect(activeFill()).not.toBe(fill);
  expect(activeFill()).toBeTruthy();
});

test("a failed screen snapshot falls back to the computer glyph with no new words", () => {
  const { container } = render(() => (
    <BotStatusViewer bot={BOT} items={fullStory()} onStatus={() => {}} onClose={() => {}} />
  ));
  const dialog = screen.getByRole("dialog");
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  fireEvent.keyDown(dialog, { key: "ArrowRight" });

  const snapshot = container.querySelector<HTMLImageElement>(".bot-status-screen img");
  expect(snapshot).toBeTruthy();
  if (snapshot) fireEvent.error(snapshot);
  expect(container.querySelector(".bot-status-screen img")).toBeNull();
  expect(container.querySelector(".bot-status-screen svg")).toBeTruthy();
  expect(screen.getByText("Running")).toBeTruthy();
});
