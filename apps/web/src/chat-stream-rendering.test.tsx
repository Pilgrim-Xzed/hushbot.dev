import type { Bot, Message } from "@hush/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ChatThread } from "./ChatThread";
import { initialChatState, reduceChatEvent } from "./lib/chat-store";
import type * as MarkdownModule from "./lib/markdown";
import type * as ReceiptModule from "./lib/message-receipt";

const work = vi.hoisted(() => ({ markdown: vi.fn(), receipts: vi.fn() }));
vi.mock("./lib/markdown", async () => {
  const actual = await vi.importActual<typeof MarkdownModule>("./lib/markdown");
  return {
    ...actual,
    Markdown: (props: { source: string }) => {
      work.markdown(props.source);
      return <actual.Markdown {...props} />;
    },
  };
});
vi.mock("./lib/message-receipt", async () => {
  const actual = await vi.importActual<typeof ReceiptModule>("./lib/message-receipt");
  return {
    ...actual,
    getMessageReceipts: (...args: Parameters<typeof actual.getMessageReceipts>) => {
      work.receipts();
      return actual.getMessageReceipts(...args);
    },
  };
});

const BOT: Bot = {
  id: "render-bot",
  name: "Scout",
  description: "",
  character: "lens",
  computerType: "container",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const REPLY: Message = {
  id: "reply",
  role: "bot",
  seq: 3,
  runId: "active-run",
  createdAt: BOT.createdAt,
  blocks: [{ kind: "text", text: "The result is ready." }],
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test("thinking transitions to actual tool activity and a reply without a working sentence or empty bubble", () => {
  let chat = reduceChatEvent(initialChatState({ messages: [], cursor: 0, run: null }), {
    type: "run.started",
    seq: 1,
    runId: "active-run",
  });
  const view = render(<ChatThread bot={BOT} chat={chat} />);
  const live = screen.getByRole("article", { name: "Scout's response" });
  expect(within(live).getByRole("status").textContent).toBe("Thinking");
  expect(live.querySelector(".msg-bubble")).toBeNull();
  expect(screen.queryByText(/is working/)).toBeNull();

  chat = reduceChatEvent(chat, {
    type: "tool.called",
    seq: 2,
    runId: "active-run",
    name: "computer_observe",
    callId: "observe-screen",
  });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(within(live).getByRole("status").textContent).toBe("Looking at the screen");
  expect(live.querySelector(".activity-mark")).toBeTruthy();
  expect(live.querySelector("details")).toBeNull();
  expect(screen.queryByText("computer_observe")).toBeNull();

  chat = reduceChatEvent(chat, {
    type: "tool.completed",
    seq: 3,
    runId: "active-run",
    name: "computer_observe",
    callId: "observe-screen",
    outcome: "ok",
    durationMs: 120,
  });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(within(live).getByRole("status").textContent).toBe("Thinking");
  expect(live.querySelector(".msg-bubble")).toBeNull();

  chat = reduceChatEvent(chat, {
    type: "progress",
    seq: 4,
    runId: "active-run",
    delta: "Your browser is open.",
  });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(within(live).getByRole("status").textContent).toBe("Thinking");
  expect(live.querySelector(".msg-bubble")).toBeNull();
  expect(screen.queryByText("Your browser is open.")).toBeNull();
  expect(work.markdown).not.toHaveBeenCalled();

  chat = reduceChatEvent(chat, { type: "message.created", seq: 5, message: REPLY });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(view.container.querySelector(".activity-mark")).toBeNull();
  expect(screen.queryByText(/is working/)).toBeNull();
  expect(screen.getByText("The result is ready.")).toBeTruthy();
  expect(work.markdown).toHaveBeenCalledExactlyOnceWith("The result is ready.");
});

test("a durable reply replaces live content before the terminal event without a second working bubble", () => {
  let chat = reduceChatEvent(initialChatState({ messages: [], cursor: 0, run: null }), {
    type: "run.started",
    seq: 1,
    runId: "active-run",
  });
  chat = reduceChatEvent(chat, {
    type: "progress",
    seq: 2,
    runId: "active-run",
    delta: "The result",
  });
  const view = render(<ChatThread bot={BOT} chat={chat} />);
  expect(screen.getByRole("article", { name: "Scout's response" })).toBeTruthy();
  chat = reduceChatEvent(chat, { type: "message.created", seq: 3, message: REPLY });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(chat.run?.status).toBe("running");
  expect(screen.getByRole("article", { name: "Scout's message" })).toBeTruthy();
  expect(screen.queryByRole("article", { name: "Scout's response" })).toBeNull();
  expect(screen.queryByText("Scout is working")).toBeNull();
});

test("parallel calls show one live status, then retain matching outcomes in collapsed activity", () => {
  let chat = initialChatState({ messages: [], cursor: 0, run: null });
  for (const [index, callId] of ["first", "second"].entries()) {
    chat = reduceChatEvent(chat, {
      type: "tool.called",
      seq: index + 1,
      runId: "active-run",
      name: "shell",
      callId,
    });
  }
  const view = render(<ChatThread bot={BOT} chat={chat} />);
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  expect(view.container.querySelector("details")).toBeNull();
  chat = reduceChatEvent(chat, {
    type: "tool.completed",
    seq: 3,
    runId: "active-run",
    name: "shell",
    callId: "second",
    outcome: "error",
    durationMs: 30,
  });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  expect(view.container.querySelector(".msg-bubble")).toBeNull();
  chat = reduceChatEvent(chat, {
    type: "tool.completed",
    seq: 4,
    runId: "active-run",
    name: "shell",
    callId: "first",
    outcome: "ok",
    durationMs: 2400,
  });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  expect(screen.getByRole("status").textContent).toBe("Thinking");
  const message: Message = {
    ...REPLY,
    blocks: [{ kind: "steps", steps: chat.liveSteps }, ...REPLY.blocks],
  };
  chat = reduceChatEvent(chat, { type: "message.created", seq: 5, message });
  view.rerender(<ChatThread bot={BOT} chat={chat} />);
  const details = screen.getByText("Activity").closest("details")!;
  expect(details.open).toBe(false);
  expect(details.closest(".msg-bubble")).toBeNull();
  expect(details.querySelector("summary")?.textContent).toBe("ActivityFailed");
  fireEvent.click(details.querySelector("summary")!);
  const rows = within(details).getAllByRole("listitem");
  expect(within(rows[0]!).getByText("Complete")).toBeTruthy();
  expect(within(rows[0]!).getByText("2s")).toBeTruthy();
  expect(within(rows[1]!).getByText("Failed")).toBeTruthy();
  expect(within(rows[1]!).getByText("<1s")).toBeTruthy();
  // Unrelated updates leave the reader's disclosure and recorded rows intact.
  view.rerender(<ChatThread bot={BOT} chat={{ ...chat, computer: "running" }} />);
  expect(details.open).toBe(true);
  expect(within(details).getAllByRole("listitem")[0]).toBe(rows[0]);
});

test("durable legacy steps stay neutral while recorded failures and interrupted calls stay explicit", () => {
  const message: Message = {
    ...REPLY,
    blocks: [
      {
        kind: "steps",
        steps: [
          { label: "Old activity", count: 4 },
          { label: "Read file", count: 1, callId: "failed", status: "error", durationMs: 1200 },
          { label: "Use desktop", count: 1, callId: "stopped", status: "stopped" },
        ],
      },
    ],
  };
  render(
    <ChatThread bot={BOT} chat={initialChatState({ messages: [message], cursor: 3, run: null })} />,
  );
  const details = screen.getByText("Activity").closest("details")!;
  fireEvent.click(details.querySelector("summary")!);
  const rows = within(details).getAllByRole("listitem");
  expect(within(rows[0]!).getByText("Recorded")).toBeTruthy();
  expect(within(rows[1]!).getByText("Failed")).toBeTruthy();
  expect(within(rows[2]!).getByText("Stopped")).toBeTruthy();
  expect(within(details).queryByText("Complete")).toBeNull();
  expect(screen.getByRole("article").querySelector(".msg-bubble")).toBeNull();
  expect(details.querySelector("summary")?.textContent).not.toMatch(/steps/);
});

test("25 live deltas do bounded work with 480 stored messages and preserve existing content identity", () => {
  const messages: Message[] = Array.from({ length: 240 }, (_, index) => [
    {
      id: `question-${index}`,
      seq: index * 2 + 1,
      role: "user" as const,
      runId: `run-${index}`,
      blocks: [{ kind: "text" as const, text: `Question ${index}` }],
      createdAt: BOT.createdAt,
    },
    {
      id: `answer-${index}`,
      seq: index * 2 + 2,
      role: "bot" as const,
      runId: `run-${index}`,
      blocks: [{ kind: "text" as const, text: `**Stored answer ${index}**` }],
      createdAt: BOT.createdAt,
    },
  ]).flat();
  let chat = {
    ...initialChatState({ messages, cursor: 480, run: null }),
    liveRunId: "active-run",
    liveText: "Opening",
  };
  const view = render(<ChatThread bot={BOT} chat={chat} />);
  const original = screen.getByText("Stored answer 0");
  expect(work.markdown).toHaveBeenCalledTimes(240);
  expect(work.receipts).toHaveBeenCalledOnce();
  work.markdown.mockClear();
  work.receipts.mockClear();
  const scroller = screen.getByRole("log");
  const measureHeight = vi.fn(() => 12_000);
  const measureClient = vi.fn(() => 640);
  const writeScroll = vi.fn();
  Object.defineProperties(scroller, {
    scrollHeight: { get: measureHeight, configurable: true },
    clientHeight: { get: measureClient, configurable: true },
    scrollTop: { get: () => 11_360, set: writeScroll, configurable: true },
  });
  for (let index = 0; index < 25; index += 1) {
    chat = { ...chat, liveText: `${chat.liveText} next` };
    view.rerender(<ChatThread bot={BOT} chat={chat} />);
  }
  expect(work.markdown).not.toHaveBeenCalled();
  expect(measureHeight).not.toHaveBeenCalled();
  expect(measureClient).not.toHaveBeenCalled();
  expect(writeScroll).not.toHaveBeenCalled();
  expect(work.receipts).not.toHaveBeenCalled();
  expect(screen.getByText("Stored answer 0")).toBe(original);

  const final = { ...REPLY, seq: 481 };
  view.rerender(
    <ChatThread
      bot={BOT}
      chat={{ ...chat, messages: [...messages, final], liveRunId: null, liveText: "" }}
    />,
  );
  expect(work.markdown).toHaveBeenCalledExactlyOnceWith("The result is ready.");
  expect(work.receipts).toHaveBeenCalledOnce();
  expect(measureHeight).toHaveBeenCalledOnce();
  expect(writeScroll).toHaveBeenCalledExactlyOnceWith(12_000);
  expect(screen.getByText("Stored answer 0")).toBe(original);
});

test("final text bubbles and standalone images preserve order with activity outside both", () => {
  const fetchImage = vi.fn();
  vi.stubGlobal("fetch", fetchImage);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  const image = {
    kind: "image" as const,
    imageId: "sample-image",
    width: 1280,
    height: 800,
    mediaType: "image/png" as const,
    alt: "Computer screenshot" as const,
  };
  const message: Message = {
    ...REPLY,
    blocks: [
      { kind: "text", text: "Before the screenshot." },
      {
        kind: "steps",
        steps: [{ label: "Look at screen", count: 1, status: "complete" }],
        durationMs: 1_000,
      },
      image,
      { kind: "text", text: "After the screenshot." },
      { kind: "steps", steps: [{ label: "Read file", count: 1 }], durationMs: 1_000 },
      { ...image, imageId: "another-image" },
      { kind: "text", text: "" },
    ],
  };
  render(
    <ChatThread bot={BOT} chat={initialChatState({ messages: [message], cursor: 3, run: null })} />,
  );
  const article = screen.getByRole("article");
  const bubbles = article.querySelectorAll(".msg-bubble");
  expect(bubbles).toHaveLength(2);
  expect(article.querySelectorAll("details")).toHaveLength(1);
  // These recorded intervals may overlap, so they cannot establish a total duration.
  expect(article.querySelector("summary")?.textContent).toBe("Activity");
  expect(article.querySelector(".msg-bubble details")).toBeNull();
  expect(article.querySelector(".msg-bubble .chat-image")).toBeNull();
  const content = article.querySelectorAll(".msg-bubble, .chat-image");
  expect([...content].map((child) => child.className)).toEqual([
    "msg-bubble",
    "chat-image",
    "msg-bubble",
    "chat-image",
  ]);
  expect(content[0]?.textContent).toBe("Before the screenshot.");
  expect(content[2]?.textContent).toBe("After the screenshot.");
  expect(fetchImage).not.toHaveBeenCalled();
});
