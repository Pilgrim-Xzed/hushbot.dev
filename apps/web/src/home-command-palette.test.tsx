import type { Bot } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BOT_PINS_STORAGE_KEY } from "./lib/bot-pins";
import { Home } from "./screens/Home";
import { flush, renderWithProps } from "./test-solid";
import { createTestStream } from "./test-stream";
import { HOME_PROPS } from "./test-support";

const rpc = vi.hoisted(() => ({
  bots: { list: vi.fn() },
  chat: { get: vi.fn(), previews: vi.fn() },
  events: { subscribe: vi.fn() },
  computer: { status: vi.fn() },
  system: { status: vi.fn() },
  schedules: { list: vi.fn() },
  skills: { list: vi.fn() },
  spaces: { list: vi.fn() },
  pages: { all: vi.fn() },
}));
vi.mock("./lib/rpc", () => ({ rpc }));

const BOT: Bot = {
  id: "test-notebook",
  name: "Notebook",
  description: "Quiet notes",
  character: "hush",
  computerType: "container",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const OTHER: Bot = {
  ...BOT,
  id: "test-scout",
  name: "Scout",
  description: "Research companion",
  character: "scout",
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  rpc.bots.list.mockResolvedValue({ bots: [BOT, OTHER] });
  rpc.chat.get.mockResolvedValue({ messages: [], cursor: 0, run: null, live: null });
  rpc.chat.previews.mockResolvedValue({ previews: [] });
  // A stream that stays open without ever yielding; abort simply abandons it.
  rpc.events.subscribe.mockImplementation(async () => createTestStream());
  rpc.computer.status.mockResolvedValue({ status: { state: "unavailable" }, control: BOT_CONTROL });
  rpc.system.status.mockResolvedValue({
    modelConnected: false,
    privateModelConnected: false,
    model: null,
    computers: { confidential: "none", cloud: "none", container: "none", host: "none" },
  });
  rpc.schedules.list.mockResolvedValue({ schedules: [] });
  rpc.skills.list.mockResolvedValue({ skills: [] });
  rpc.spaces.list.mockResolvedValue({ spaces: [] });
  rpc.pages.all.mockResolvedValue({ pages: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const props = { ...HOME_PROPS, onSignOut: () => {} };

async function openHome() {
  render(() => <Home {...props} />);
  expect(await screen.findByRole("heading", { name: BOT.name })).toBeTruthy();
  await flush(8);
}

function choose(query: string) {
  const input = screen.getByRole("combobox");
  fireEvent.input(input, { target: { value: query } });
  fireEvent.keyDown(input, { key: "Enter" });
}

test("Cmd/Ctrl+K searches bots and opens workspace tools without a duplicate sidebar search", async () => {
  await openHome();
  expect(screen.queryByRole("searchbox", { name: "Find a bot" })).toBeNull();
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  expect(screen.getByRole("dialog", { name: "Search workspace" })).toBeTruthy();
  const before = rpc.chat.get.mock.calls.length;
  fireEvent.input(screen.getByRole("combobox"), { target: { value: "research companion" } });
  expect(rpc.chat.get).toHaveBeenCalledTimes(before);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(await screen.findByRole("heading", { name: OTHER.name })).toBeTruthy();
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  choose("Schedule");
  expect(await screen.findByRole("heading", { name: "Schedule" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Search workspace" }));
  choose("Skills");
  expect(await screen.findByRole("heading", { name: "Skills" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
  expect(screen.getByRole("textbox", { name: `Message ${OTHER.name}` })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Search workspace" }));
  choose("Settings");
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("search opens Home and bot creation, with no keyboard interception inside another modal", async () => {
  await openHome();
  fireEvent.click(screen.getByRole("button", { name: "Search workspace" }));
  choose("Workspace overview");
  expect(await screen.findByRole("heading", { name: HOME_PROPS.me.team?.name })).toBeTruthy();
  const otherDialog = document.createElement("dialog");
  otherDialog.setAttribute("open", "");
  document.body.append(otherDialog);
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  expect(screen.queryByRole("dialog", { name: "Search workspace" })).toBeNull();
  otherDialog.remove();
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  choose("New bot");
  await waitFor(() => expect(screen.getByLabelText("Name")).toBeTruthy());
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("inactive Home releases its keyboard shortcut and closes an open palette", async () => {
  const view = renderWithProps(Home, { ...props, active: true });
  expect(await screen.findByRole("heading", { name: BOT.name })).toBeTruthy();
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  expect(screen.getByRole("dialog", { name: "Search workspace" })).toBeTruthy();
  view.setProps({ active: false });
  expect(screen.queryByRole("dialog", { name: "Search workspace" })).toBeNull();
  expect(fireEvent.keyDown(window, { key: "k", ctrlKey: true })).toBe(true);
  expect(screen.queryByRole("dialog", { name: "Search workspace" })).toBeNull();
  view.setProps({ active: true });
  expect(fireEvent.keyDown(window, { key: "k", ctrlKey: true })).toBe(false);
  expect(screen.getByRole("dialog", { name: "Search workspace" })).toBeTruthy();
});

test("an open connection dialog retains its shortcut and the header exposes only computer controls", async () => {
  await openHome();
  expect(screen.queryByRole("button", { name: `Call ${BOT.name}` })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open Slack" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
  fireEvent.click(screen.getByRole("button", { name: "Slack" }));
  expect(screen.getByRole("dialog", { name: "Slack" })).toBeTruthy();
  expect(fireEvent.keyDown(window, { key: "k", metaKey: true })).toBe(true);
  expect(screen.queryByRole("dialog", { name: "Search workspace" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Slack" })).toBeTruthy();
});

function sidebarOrder() {
  return [
    ...screen.getByRole("navigation", { name: "Bots" }).querySelectorAll(".bot-chat-select"),
  ].map((button) => button.getAttribute("aria-label"));
}

test("pinning groups bots first without opening their chats or losing keyboard focus", async () => {
  await openHome();
  const sidebar = within(screen.getByRole("navigation", { name: "Bots" }));
  expect(sidebarOrder()).toEqual([BOT.name, OTHER.name]);
  const options = sidebar.getByRole("button", { name: `Options for ${OTHER.name}` });
  options.focus();
  fireEvent.click(options);
  fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
  expect(sidebarOrder()).toEqual([OTHER.name, BOT.name]);
  expect(sidebar.getByRole("heading", { name: "Pinned" })).toBeTruthy();
  expect(sidebar.getByRole("heading", { name: "Bots" })).toBeTruthy();
  expect(document.activeElement).toBe(options);
  fireEvent.click(options);
  const unpin = screen.getByRole("menuitem", { name: "Unpin" });
  expect(localStorage.getItem(BOT_PINS_STORAGE_KEY)).toBe(JSON.stringify([OTHER.id]));
  expect(screen.getByRole("heading", { name: BOT.name })).toBeTruthy();
  fireEvent.click(unpin);
  expect(sidebarOrder()).toEqual([BOT.name, OTHER.name]);
  expect(sidebar.queryByRole("heading", { name: "Pinned" })).toBeNull();
  expect(localStorage.getItem(BOT_PINS_STORAGE_KEY)).toBe("[]");
});

test("pins restore, synchronize across windows, and still work when storage fails", async () => {
  localStorage.setItem(BOT_PINS_STORAGE_KEY, JSON.stringify([OTHER.id]));
  await openHome();
  expect(sidebarOrder()).toEqual([OTHER.name, BOT.name]);
  localStorage.setItem(BOT_PINS_STORAGE_KEY, "[]");
  window.dispatchEvent(new StorageEvent("storage", { key: BOT_PINS_STORAGE_KEY }));
  expect(sidebarOrder()).toEqual([BOT.name, OTHER.name]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  fireEvent.click(screen.getByRole("button", { name: `Options for ${OTHER.name}` }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
  expect(sidebarOrder()).toEqual([OTHER.name, BOT.name]);
  fireEvent.click(screen.getByRole("button", { name: `Options for ${OTHER.name}` }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
  expect(sidebarOrder()).toEqual([BOT.name, OTHER.name]);
});
