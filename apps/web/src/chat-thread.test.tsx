import type { Bot, Message } from "@hush/contracts";
import { render, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { ChatThread } from "./ChatThread";
import type { BotChat } from "./lib/workspace-store";
import { createWorkspaceStore, emptyBotChat } from "./lib/workspace-store";
import { renderWithProps } from "./test-solid";

const BOT: Bot = {
  id: "test-transcript-bot",
  name: "Notebook",
  description: "",
  character: "hush",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const MESSAGE: Message = {
  id: "test-transcript-message",
  seq: 1,
  role: "bot",
  blocks: [{ kind: "text", text: "A saved response." }],
  createdAt: "2026-01-01T00:00:00.000Z",
};

test("computer-only updates do not trigger transcript scroll measurement", () => {
  const chat: BotChat = { ...emptyBotChat(), messages: [MESSAGE], cursor: 1 };
  const view = renderWithProps(ChatThread, { bot: BOT, chat });
  const log = screen.getByRole("log");
  const measure = vi.fn(() => 640);
  Object.defineProperty(log, "scrollHeight", { configurable: true, get: measure });
  let changed: BotChat = { ...chat, computer: "running" };
  view.setProps({ chat: changed });
  changed = { ...changed, pointer: { x: 25, y: 80, seq: 2, kind: "click" }, cursor: 2 };
  view.setProps({ chat: changed });
  changed = {
    ...changed,
    control: { holder: "owner", request: null },
    local: { ...changed.local, computer: "running" },
  };
  view.setProps({ chat: changed });
  expect(measure).not.toHaveBeenCalled();
  expect(screen.getByText("A saved response.")).toBeTruthy();

  const message: Message = {
    ...MESSAGE,
    id: "test-next-message",
    seq: 3,
    blocks: [{ kind: "text", text: "A new reply." }],
  };
  view.setProps({ chat: { ...changed, messages: [...changed.messages, message] } });
  expect(measure).toHaveBeenCalled();
  expect(screen.getByText("A new reply.")).toBeTruthy();
});

test("computer events applied through the store never measure the transcript either", () => {
  const store = createWorkspaceStore();
  store.apply([
    { kind: "event", botId: BOT.id, event: { type: "message.created", seq: 1, message: MESSAGE } },
  ]);
  render(() => <ChatThread bot={BOT} chat={store.state.chats[BOT.id] as BotChat} />);
  const log = screen.getByRole("log");
  const measure = vi.fn(() => 640);
  Object.defineProperty(log, "scrollHeight", { configurable: true, get: measure });
  store.apply([
    {
      kind: "event",
      botId: BOT.id,
      event: { type: "computer.status", seq: 2, surface: "own", status: { state: "running" } },
    },
    {
      kind: "event",
      botId: BOT.id,
      event: {
        type: "computer.action",
        seq: 3,
        runId: "test-run",
        surface: "own",
        kind: "click",
        x: 25,
        y: 80,
      },
    },
    {
      kind: "event",
      botId: BOT.id,
      event: {
        type: "computer.control",
        seq: 4,
        surface: "own",
        control: { holder: "owner", request: null },
      },
    },
  ]);
  store.applyLocalComputer(BOT.id, { status: { state: "running" } });
  expect(measure).not.toHaveBeenCalled();
  store.apply([
    {
      kind: "event",
      botId: BOT.id,
      event: {
        type: "message.created",
        seq: 5,
        message: {
          ...MESSAGE,
          id: "test-next-message",
          seq: 5,
          blocks: [{ kind: "text", text: "A new reply." }],
        },
      },
    },
  ]);
  expect(measure).toHaveBeenCalledOnce();
  expect(screen.getByText("A new reply.")).toBeTruthy();
});

test("activity, run completion, and bot identity refresh the transcript", () => {
  const store = createWorkspaceStore();
  store.apply([
    { kind: "event", botId: BOT.id, event: { type: "run.started", seq: 1, runId: "test-run" } },
  ]);
  const view = renderWithProps(ChatThread, {
    bot: BOT,
    chat: store.state.chats[BOT.id] as BotChat,
  });
  expect(screen.getByRole("status").textContent).toBe("Thinking");
  expect(screen.getByRole("article", { name: "Notebook's response" })).toBeTruthy();

  // The run claims its reply: the working indicator moves into that message.
  store.apply([
    {
      kind: "event",
      botId: BOT.id,
      event: {
        type: "message.created",
        seq: 2,
        message: { ...MESSAGE, id: "test-reply", seq: 2, runId: "test-run", blocks: [] },
      },
    },
    {
      kind: "live",
      botId: BOT.id,
      event: {
        type: "block.updated",
        runId: "test-run",
        messageId: "test-reply",
        block: {
          kind: "tool",
          id: "tool-1",
          name: "page_read",
          callId: "call-1",
          status: "running",
        },
      },
    },
  ]);
  expect(screen.queryByRole("article", { name: "Notebook's response" })).toBeNull();
  const reply = screen.getByRole("article", { name: "Notebook's message" });
  expect(screen.getByRole("status").textContent).toBe("Reading a page");
  expect(reply.querySelector(".chat-activity")).toBeTruthy();
  expect(screen.queryByText("page_read")).toBeNull();

  view.setProps({ bot: { ...BOT, name: "Scout" } });
  expect(screen.getByRole("log", { name: "Conversation with Scout" })).toBeTruthy();

  store.apply([
    { kind: "event", botId: BOT.id, event: { type: "run.cancelled", seq: 3, runId: "test-run" } },
  ]);
  expect(screen.getByText("Stopped")).toBeTruthy();
  // The reply said nothing before it stopped: its empty row goes, and the run's line says how it ended.
  expect(reply.isConnected).toBe(false);
  expect(document.querySelector(".chat-activity")).toBeNull();
  expect(screen.queryByRole("article", { name: /response/ })).toBeNull();
});
