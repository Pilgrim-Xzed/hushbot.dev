import type { Bot, Message } from "@hush/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ChatThread } from "./ChatThread";
import type { ChatState } from "./lib/chat-store";
import { initialChatState, reduceChatEvent } from "./lib/chat-store";

const BOT: Bot = {
  id: "test-transcript-bot",
  name: "Notebook",
  description: "",
  character: "hush",
  computerType: "container",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const MESSAGE: Message = {
  id: "test-transcript-message",
  seq: 1,
  role: "bot",
  blocks: [{ kind: "text", text: "A saved response." }],
  createdAt: "2026-01-01T00:00:00.000Z",
};

afterEach(() => cleanup());

test("computer-only updates do not trigger transcript scroll measurement", () => {
  const chat = initialChatState({ messages: [MESSAGE], cursor: 1, run: null });
  const view = render(<ChatThread bot={BOT} chat={chat} />);
  const log = screen.getByRole("log");
  const measure = vi.fn(() => 640);
  Object.defineProperty(log, "scrollHeight", { configurable: true, get: measure });
  let changed: ChatState = { ...chat, computer: "running" };
  view.rerender(<ChatThread bot={BOT} chat={changed} />);
  changed = { ...changed, pointer: { x: 25, y: 80, seq: 2, kind: "click" }, cursor: 2 };
  view.rerender(<ChatThread bot={BOT} chat={changed} />);
  changed = {
    ...changed,
    control: { holder: "owner", request: null },
    local: { ...changed.local, computer: "running" },
  };
  view.rerender(<ChatThread bot={BOT} chat={changed} />);
  expect(measure).not.toHaveBeenCalled();
  expect(screen.getByText("A saved response.")).toBeTruthy();

  const message: Message = {
    ...MESSAGE,
    id: "test-next-message",
    seq: 3,
    blocks: [{ kind: "text", text: "A new reply." }],
  };
  view.rerender(
    <ChatThread bot={BOT} chat={{ ...changed, messages: [...changed.messages, message] }} />,
  );
  expect(measure).toHaveBeenCalled();
  expect(screen.getByText("A new reply.")).toBeTruthy();
});

test("activity, run completion, and bot identity refresh the transcript without showing pending text", () => {
  let chat = initialChatState({ messages: [], cursor: 0, run: null });
  const view = render(<ChatThread bot={BOT} chat={chat} />);
  chat = reduceChatEvent(chat, { type: "run.started", seq: 1, runId: "test-run" });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(screen.getByRole("status").textContent).toBe("Thinking");
  chat = reduceChatEvent(chat, {
    type: "progress",
    seq: 2,
    runId: "test-run",
    delta: "Thinking through the request.",
  });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(screen.queryByText("Thinking through the request.")).toBeNull();
  chat = { ...chat, liveSteps: [{ label: "Read page", count: 1, status: "running" }] };
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(screen.getByRole("status").textContent).toBe("Reading a page");
  view.rerender(<ChatThread bot={{ ...BOT, name: "Scout" }} chat={chat} />);
  expect(screen.getByRole("log", { name: "Conversation with Scout" })).toBeTruthy();
  chat = {
    ...chat,
    liveRunId: null,
    run: { id: "test-run", status: "cancelled", createdAt: BOT.createdAt },
  };
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(screen.getByText("Response stopped.")).toBeTruthy();
  expect(screen.queryByText("Thinking through the request.")).toBeNull();
});
