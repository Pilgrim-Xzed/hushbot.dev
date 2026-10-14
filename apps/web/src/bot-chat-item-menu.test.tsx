import type { Bot, ChatPreview } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { BotChatItem } from "./BotChatItem";
import { flush } from "./test-solid";

const BOT: Bot = {
  id: "menu-bot",
  name: "Scout",
  description: "Finds useful things.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const PREVIEW: ChatPreview = {
  botId: BOT.id,
  message: {
    id: "menu-reply",
    seq: 5,
    role: "bot",
    blocks: [{ kind: "text", text: "Your report is ready." }],
    createdAt: "2026-01-01T12:00:00.000Z",
  },
  run: null,
  control: BOT_CONTROL,
};

const renderRow = (props: Partial<Parameters<typeof BotChatItem>[0]> = {}) =>
  render(() => (
    <BotChatItem
      bot={BOT}
      selected={false}
      preview={PREVIEW}
      story={[]}
      statusUnseen={false}
      unread={3}
      onSelect={() => {}}
      onOpenStatus={() => {}}
      onOpenComputer={() => {}}
      {...props}
    />
  ));

const trigger = () => screen.getByRole("button", { name: "Options for Scout" });
const openMenu = () => fireEvent.click(trigger());

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("the portrait carries the open chat's computer state and whether its pane shows", () => {
  renderRow({ computer: { state: "running", open: true } });
  const portrait = screen.getByRole("button", { name: "Scout’s computer" });
  expect(portrait.getAttribute("aria-description")).toBe("Running");
  expect(portrait.getAttribute("aria-pressed")).toBe("true");
  expect(portrait.title).toBe("Hide computer · Running");
});

test("the portrait opens the computer and the chat retains its accessible preview and unread count", () => {
  const onSelect = vi.fn();
  const onOpenComputer = vi.fn();
  renderRow({ onSelect, onOpenComputer });
  const chat = screen.getByRole("button", {
    name: "Scout",
    description: /Your report is ready\. 3 unread/,
  });
  const portrait = screen.getByRole("button", { name: "Scout’s computer" });
  expect(portrait.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(portrait);
  expect(onOpenComputer).toHaveBeenCalledOnce();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(chat);
  expect(onSelect).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menu")).toBeNull();
});

test("drafts and active runs keep readable descriptions without exposing a suppressed unread badge", () => {
  const draft = renderRow({ draft: "Finish this thought" });
  expect(
    screen.getByRole("button", { name: "Scout", description: "Draft: Finish this thought" }),
  ).toBeTruthy();
  expect(screen.queryByRole("img", { name: /unread/ })).toBeNull();
  draft.unmount();
  renderRow({
    unread: 0,
    preview: {
      ...PREVIEW,
      message: { ...PREVIEW.message!, role: "user", runId: "active-run" },
      run: { id: "active-run", status: "running", createdAt: BOT.createdAt },
    },
  });
  expect(
    screen.getByRole("button", { name: "Scout", description: "Latest: Sent Working…" }),
  ).toBeTruthy();
  expect(screen.getByRole("img", { name: "Sent" })).toBeTruthy();
});

test("a streaming reply reads as working before the run reports it, and waits while queued", () => {
  const queued = {
    ...PREVIEW,
    message: { ...PREVIEW.message!, role: "user" as const, runId: "queued-run" },
    run: { id: "queued-run", status: "queued" as const, createdAt: BOT.createdAt },
  };
  const view = renderRow({ unread: 0, preview: queued });
  expect(screen.getByRole("button", { name: "Scout", description: /Waiting…/ })).toBeTruthy();
  view.unmount();
  renderRow({
    unread: 0,
    preview: queued,
    live: {
      runId: "queued-run",
      message: { ...PREVIEW.message!, id: "live-reply", seq: 6, blocks: [] },
    },
  });
  expect(screen.getByRole("button", { name: "Scout", description: /Working…/ })).toBeTruthy();
  expect(screen.queryByText(/Waiting…/)).toBeNull();
});

test("the menu pins without selecting the chat and returns focus to its trigger", () => {
  const onTogglePin = vi.fn();
  const onSelect = vi.fn();
  const view = renderRow({ onTogglePin, onSelect });
  openMenu();
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  const menu = screen.getByRole("menu", { name: "Options for Scout" });
  // The portal mounts the menu under the body, outside its row.
  expect(menu.closest(".bot-chat-item")).toBeNull();
  expect(menu.parentElement?.parentElement).toBe(document.body);
  const pin = screen.getByRole("menuitem", { name: "Pin" });
  expect(document.activeElement).toBe(pin);
  fireEvent.click(pin);
  expect(onTogglePin).toHaveBeenCalledOnce();
  expect(onSelect).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger());
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  view.unmount();
  renderRow({ pinned: true, onTogglePin });
  expect(screen.getByRole("img", { name: "Pinned" })).toBeTruthy();
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
  expect(onTogglePin).toHaveBeenCalledTimes(2);
});

test("keyboard and right click open the menu, and keyboard navigation wraps and restores focus", () => {
  renderRow({ onTogglePin: vi.fn(), onMarkUnread: vi.fn() });
  const chat = screen.getByRole("button", { name: "Scout" });
  chat.focus();
  fireEvent.keyDown(chat, { key: "F10", shiftKey: true });
  const pin = screen.getByRole("menuitem", { name: "Pin" });
  const copy = screen.getByRole("menuitem", { name: "Copy conversation ID" });
  expect(document.activeElement).toBe(pin);
  fireEvent.keyDown(pin, { key: "ArrowUp" });
  expect(document.activeElement).toBe(copy);
  fireEvent.keyDown(copy, { key: "ArrowDown" });
  expect(document.activeElement).toBe(pin);
  fireEvent.keyDown(pin, { key: "End" });
  expect(document.activeElement).toBe(copy);
  fireEvent.keyDown(copy, { key: "Home" });
  expect(document.activeElement).toBe(pin);
  fireEvent.keyDown(pin, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Mark as unread" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(chat);
  fireEvent.contextMenu(chat, { clientX: 100, clientY: 200 });
  expect(screen.getByRole("menu").style.left).toBe("100px");
  expect(screen.getByRole("menu").style.top).toBe("200px");
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(chat);
});

test("the menu stays inside viewport edges and closes on an outside press or viewport change", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 220,
    bottom: 180,
    width: 220,
    height: 180,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  renderRow();
  const chat = screen.getByRole("button", { name: "Scout" });
  fireEvent.contextMenu(chat, { clientX: window.innerWidth - 1, clientY: window.innerHeight - 1 });
  const menu = screen.getByRole("menu");
  expect(menu.style.left).toBe(`${window.innerWidth - 228}px`);
  expect(menu.style.top).toBe(`${window.innerHeight - 188}px`);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
  openMenu();
  fireEvent(window, new Event("resize"));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

test("only supported actions appear and each optional action calls its existing callback", () => {
  const onMarkUnread = vi.fn();
  const onOpenStatus = vi.fn();
  renderRow({ onMarkUnread, onOpenStatus });
  openMenu();
  expect(screen.queryByRole("menuitem", { name: "Pin" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: /Rename|Delete|Move|Hide/ })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Mark as unread" }));
  expect(onMarkUnread).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menu")).toBeNull();
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "View status" }));
  expect(onOpenStatus).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menu")).toBeNull();
});

test("copy writes only the opaque conversation ID and reports clipboard failure without claiming success", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  renderRow();
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy conversation ID" }));
  await flush(2);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(BOT.id);
  expect(screen.getByRole("status").textContent).toBe("Conversation ID copied");
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  writeText.mockRejectedValueOnce(new Error("Unavailable"));
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy conversation ID" }));
  await flush(2);
  expect(screen.getByRole("status").textContent).toBe("Couldn’t copy ID");
  expect(screen.queryByRole("menuitem", { name: "Copied" })).toBeNull();
});
