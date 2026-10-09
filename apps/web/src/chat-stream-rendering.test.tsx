import type { Bot, BotEvent, LiveEvent, Message, StreamFrame } from "@hush/contracts";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { ChatThread } from "./ChatThread";
import type * as MarkdownModule from "./lib/markdown";
import type * as ReceiptModule from "./lib/message-receipt";
import type { BotChat, WorkspaceStore } from "./lib/workspace-store";
import { createWorkspaceStore, emptyBotChat } from "./lib/workspace-store";
import { flush } from "./test-solid";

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
/** The reply shell the run claims: no blocks until they stream in. Fresh each time: the store owns what it is given. */
const shell = (): Message => ({ ...REPLY, blocks: [] });

const event = (event: BotEvent): StreamFrame => ({ kind: "event", botId: BOT.id, event });
const live = (event: LiveEvent): StreamFrame => ({ kind: "live", botId: BOT.id, event });
const block = (block: Message["blocks"][number]): StreamFrame =>
  live({ type: "block.updated", runId: "active-run", messageId: REPLY.id, block });
const delta = (blockId: string, delta: string): StreamFrame =>
  live({ type: "block.delta", runId: "active-run", messageId: REPLY.id, blockId, delta });

/** The very same nodes, in order: `toEqual` would accept re-created look-alikes. */
const sameNodes = (nodes: ArrayLike<Element>, previous: readonly Element[]): boolean =>
  nodes.length === previous.length &&
  Array.from(nodes).every((node, index) => node === previous[index]);

/** A store with the run started and its reply claimed, rendered in the thread. */
function startRun(frames: StreamFrame[] = []): {
  store: WorkspaceStore;
  view: ReturnType<typeof render>;
} {
  const store = createWorkspaceStore();
  store.apply([
    event({ type: "run.started", seq: 1, runId: "active-run" }),
    event({ type: "message.created", seq: 2, message: shell() }),
    ...frames,
  ]);
  const view = render(() => <ChatThread bot={BOT} chat={store.state.chats[BOT.id] as BotChat} />);
  return { store, view };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test("thinking transitions to actual tool activity and a reply without a working sentence or empty bubble", () => {
  const store = createWorkspaceStore();
  store.apply([event({ type: "run.started", seq: 1, runId: "active-run" })]);
  const view = render(() => <ChatThread bot={BOT} chat={store.state.chats[BOT.id] as BotChat} />);
  const pending = screen.getByRole("article", { name: "Scout's response" });
  expect(within(pending).getByRole("status").textContent).toBe("Thinking");
  expect(pending.querySelector(".msg-bubble")).toBeNull();
  expect(screen.queryByText(/is working/)).toBeNull();

  // The run claims its reply: the indicator moves into the message, still without a bubble.
  store.apply([event({ type: "message.created", seq: 2, message: shell() })]);
  expect(screen.queryByRole("article", { name: "Scout's response" })).toBeNull();
  const reply = screen.getByRole("article", { name: "Scout's message" });
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  expect(reply.querySelector(".msg-bubble")).toBeNull();

  store.apply([
    block({
      kind: "tool",
      id: "k1",
      name: "computer_observe",
      callId: "observe-screen",
      status: "running",
    }),
  ]);
  expect(within(reply).getByRole("status").textContent).toBe("Looking at the screen");
  expect(reply.querySelector(".activity-mark")).toBeTruthy();
  expect(screen.queryByText("computer_observe")).toBeNull();
  const details = reply.querySelector("details");
  expect(details).toBeTruthy();
  expect(within(details!).getByText("Running")).toBeTruthy();
  expect(within(details!).queryByText("Stopped")).toBeNull();

  store.apply([
    block({
      kind: "tool",
      id: "k1",
      name: "computer_observe",
      callId: "observe-screen",
      status: "complete",
      durationMs: 120,
    }),
  ]);
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  expect(reply.querySelector("details")).toBe(details);
  expect(within(details!).getByText("Complete")).toBeTruthy();
  expect(reply.querySelector(".msg-bubble")).toBeNull();

  // An empty text block is not a bubble yet; its first words are, and the indicator leaves.
  store.apply([block({ kind: "text", id: "t1", text: "", status: "streaming" })]);
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  store.apply([delta("t1", "Your browser is open.")]);
  expect(within(reply).queryByRole("status")).toBeNull();
  expect(reply.querySelector(".activity-mark")).toBeNull();
  expect(screen.getByText("Your browser is open.")).toBeTruthy();
  const paragraph = reply.querySelector(".msg-bubble p");
  expect(paragraph).toBeTruthy();
  expect(work.markdown).not.toHaveBeenCalled();

  const settled: Message = {
    ...REPLY,
    blocks: [
      {
        kind: "tool",
        id: "k1",
        name: "computer_observe",
        callId: "observe-screen",
        status: "complete",
        durationMs: 120,
      },
      { kind: "text", id: "t1", text: "Your browser is open." },
    ],
  };
  store.apply([
    block({ kind: "text", id: "t1", text: "Your browser is open.", status: "done" }),
    event({ type: "message.updated", seq: 3, message: settled }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  expect(view.container.querySelector(".activity-mark")).toBeNull();
  expect(screen.queryByText(/is working/)).toBeNull();
  expect(screen.getByText("Your browser is open.")).toBeTruthy();
  expect(reply.querySelector(".msg-bubble p")).toBe(paragraph);
  expect(reply.querySelector("details")).toBe(details);
  expect(work.markdown).not.toHaveBeenCalled();
});

test("a durable reply replaces live content before the terminal event without a second working bubble", () => {
  const { store } = startRun([
    block({ kind: "text", id: "t1", text: "", status: "streaming" }),
    delta("t1", "The result"),
  ]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  expect(reply.querySelectorAll(".msg-bubble")).toHaveLength(1);
  store.apply([
    block({ kind: "text", id: "t1", text: "The result is ready.", status: "done" }),
    event({
      type: "message.updated",
      seq: 3,
      message: { ...REPLY, blocks: [{ kind: "text", id: "t1", text: "The result is ready." }] },
    }),
  ]);
  expect(store.state.chats[BOT.id]?.run?.status).toBe("running");
  expect(screen.getByRole("article", { name: "Scout's message" })).toBe(reply);
  expect(screen.queryByRole("article", { name: "Scout's response" })).toBeNull();
  expect(reply.querySelectorAll(".msg-bubble")).toHaveLength(1);
  expect(reply.querySelector(".chat-activity")).toBeNull();
  expect(screen.queryByText("Scout is working")).toBeNull();
});

test("parallel calls show one live status, then retain matching outcomes in collapsed activity", () => {
  const { store, view } = startRun([
    block({ kind: "tool", id: "k1", name: "shell", callId: "first", status: "running" }),
    block({ kind: "tool", id: "k2", name: "shell", callId: "second", status: "running" }),
  ]);
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  // Two calls in a row are one activity.
  expect(view.container.querySelectorAll("details")).toHaveLength(1);
  store.apply([
    block({
      kind: "tool",
      id: "k2",
      name: "shell",
      callId: "second",
      status: "error",
      durationMs: 30,
    }),
  ]);
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  expect(view.container.querySelector(".msg-bubble")).toBeNull();
  store.apply([
    block({
      kind: "tool",
      id: "k1",
      name: "shell",
      callId: "first",
      status: "complete",
      durationMs: 2400,
    }),
  ]);
  expect(screen.getByRole("status").textContent).toBe("Thinking");
  const message: Message = {
    ...REPLY,
    blocks: [
      {
        kind: "tool",
        id: "k1",
        name: "shell",
        callId: "first",
        status: "complete",
        durationMs: 2400,
      },
      { kind: "tool", id: "k2", name: "shell", callId: "second", status: "error", durationMs: 30 },
      { kind: "text", id: "t1", text: "The result is ready." },
    ],
  };
  store.apply([
    block({ kind: "text", id: "t1", text: "The result is ready.", status: "done" }),
    event({ type: "message.updated", seq: 3, message }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  const details = screen.getByText("Activity").closest("details")!;
  expect(details.open).toBe(false);
  expect(details.closest(".msg-bubble")).toBeNull();
  expect(details.querySelector("summary")?.textContent).toBe("ActivityFailed");
  fireEvent.click(details.querySelector("summary")!);
  const rows = within(details).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(within(rows[0]!).getByText("Complete")).toBeTruthy();
  expect(within(rows[0]!).getByText("2s")).toBeTruthy();
  expect(within(rows[1]!).getByText("Failed")).toBeTruthy();
  expect(within(rows[1]!).getByText("<1s")).toBeTruthy();
  // Unrelated updates leave the reader's disclosure and recorded rows intact.
  store.apply([
    event({ type: "computer.status", seq: 5, surface: "own", status: { state: "running" } }),
  ]);
  expect(details.open).toBe(true);
  expect(within(details).getAllByRole("listitem")[0]).toBe(rows[0]);
});

test("the thinking line shows while the last block is a running tool", () => {
  const { store } = startRun([
    block({ kind: "text", id: "t1", text: "Looking now.", status: "done" }),
    block({ kind: "tool", id: "k1", name: "page_read", callId: "c1", status: "running" }),
  ]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  expect(within(reply).getByRole("status").textContent).toBe("Reading a page");
  expect(reply.querySelector(".chat-activity")).toBeTruthy();
  // The indicator sits after the blocks, before the footer.
  const body = reply.querySelector(".msg-body")!;
  const order = [...body.children].map((child) => child.className);
  expect(order.indexOf("chat-activity")).toBeGreaterThan(order.indexOf("steps"));
  expect(order.indexOf("chat-activity")).toBeLessThan(order.indexOf("msg-footer"));

  store.apply([
    block({
      kind: "tool",
      id: "k1",
      name: "page_read",
      callId: "c1",
      status: "complete",
      durationMs: 10,
    }),
  ]);
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  store.apply([
    block({ kind: "text", id: "t2", text: "", status: "streaming" }),
    delta("t2", "Found it."),
  ]);
  expect(within(reply).queryByRole("status")).toBeNull();
});

test("streaming text appears live and the final message keeps its paragraph nodes", () => {
  const { store } = startRun([block({ kind: "text", id: "t1", text: "", status: "streaming" })]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  store.apply([delta("t1", "First paragraph.")]);
  const bubble = reply.querySelector(".msg-bubble");
  expect(bubble?.querySelector(".markdown p")?.textContent).toBe("First paragraph.");
  // A blank line closes the first paragraph: from here on it is never re-made.
  store.apply([delta("t1", " More words."), delta("t1", "\n\nSecond")]);
  const paragraphs = reply.querySelectorAll(".msg-bubble .markdown p");
  expect(paragraphs).toHaveLength(2);
  const first = paragraphs[0];
  expect(first?.textContent).toBe("First paragraph. More words.");
  expect(paragraphs[1]?.textContent).toBe("Second");
  store.apply([delta("t1", " paragraph."), delta("t1", " And the end.")]);
  expect(reply.querySelector(".msg-bubble")).toBe(bubble);
  expect(reply.querySelectorAll(".msg-bubble .markdown p")[0]).toBe(first);
  const second = reply.querySelectorAll(".msg-bubble .markdown p")[1];
  expect(second?.textContent).toBe("Second paragraph. And the end.");

  const text = "First paragraph. More words.\n\nSecond paragraph. And the end.";
  store.apply([
    block({ kind: "text", id: "t1", text, status: "done" }),
    event({
      type: "message.updated",
      seq: 3,
      message: { ...REPLY, blocks: [{ kind: "text", id: "t1", text }] },
    }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  expect(store.state.chats[BOT.id]?.live).toBeNull();
  const final = reply.querySelectorAll(".msg-bubble .markdown p");
  expect(final).toHaveLength(2);
  expect(final[0]).toBe(first);
  expect(final[1]).toBe(second);
  expect(within(reply).getByRole("button", { name: "Copy response" })).toBeTruthy();
  expect(work.markdown).not.toHaveBeenCalled();
});

test("a reply claimed before its run.started arrives still streams in place", () => {
  // The executor writes the shell at claim and announces the run only afterwards.
  const store = createWorkspaceStore();
  store.apply([event({ type: "message.created", seq: 1, message: shell() })]);
  render(() => <ChatThread bot={BOT} chat={store.state.chats[BOT.id] as BotChat} />);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  expect(screen.queryByRole("status")).toBeNull();
  expect(reply.querySelector(".msg-bubble")).toBeNull();

  store.apply([event({ type: "run.started", seq: 2, runId: "active-run" })]);
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  expect(screen.queryByRole("article", { name: "Scout's response" })).toBeNull();

  store.apply([
    block({ kind: "text", id: "t1", text: "", status: "streaming" }),
    delta("t1", "Opening.\n\nNext"),
  ]);
  const paragraph = reply.querySelector(".msg-bubble .markdown p");
  expect(paragraph?.textContent).toBe("Opening.");
  expect(within(reply).queryByRole("status")).toBeNull();
  for (let index = 0; index < 5; index += 1) store.apply([delta("t1", " word")]);
  expect(reply.querySelector(".msg-bubble .markdown p")).toBe(paragraph);
  expect(reply.querySelectorAll(".msg-bubble .markdown p")[1]?.textContent).toBe(
    `Next${" word".repeat(5)}`,
  );
  expect(work.markdown).not.toHaveBeenCalled();

  const text = `Opening.\n\nNext${" word".repeat(5)}`;
  store.apply([
    block({ kind: "text", id: "t1", text, status: "done" }),
    event({
      type: "message.updated",
      seq: 3,
      message: { ...REPLY, blocks: [{ kind: "text", id: "t1", text }] },
    }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  expect(reply.querySelector(".msg-bubble .markdown p")).toBe(paragraph);
  expect(work.markdown).not.toHaveBeenCalled();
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
  render(() => (
    <ChatThread bot={BOT} chat={{ ...emptyBotChat(), messages: [message], cursor: 3 }} />
  ));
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

test("a stored call still running was interrupted and reads Stopped", () => {
  const message: Message = {
    ...REPLY,
    blocks: [{ kind: "tool", id: "k1", name: "shell", callId: "c1", status: "running" }],
  };
  render(() => (
    <ChatThread bot={BOT} chat={{ ...emptyBotChat(), messages: [message], cursor: 3 }} />
  ));
  const details = screen.getByText("Activity").closest("details")!;
  expect(details.querySelector("summary")?.textContent).toBe("ActivityStopped");
  const [row] = within(details).getAllByRole("listitem");
  expect(row?.getAttribute("data-status")).toBe("stopped");
  expect(within(row!).getByText("Stopped")).toBeTruthy();
  expect(within(details).queryByText("Running")).toBeNull();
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
  const store = createWorkspaceStore();
  store.loadChat(BOT.id, { messages, cursor: 480, run: null, live: null });
  store.apply([
    event({ type: "run.started", seq: 481, runId: "active-run" }),
    event({ type: "message.created", seq: 482, message: { ...shell(), seq: 482 } }),
    block({ kind: "text", id: "t1", text: "", status: "streaming" }),
    delta("t1", "Opening.\n\nNext"),
  ]);
  render(() => <ChatThread bot={BOT} chat={store.state.chats[BOT.id] as BotChat} />);
  const original = screen.getByText("Stored answer 0");
  const bubbles = [...document.querySelectorAll(".msg-bubble")];
  expect(bubbles).toHaveLength(481);
  const paragraph = document.querySelector("article:last-of-type .msg-bubble p");
  expect(paragraph?.textContent).toBe("Opening.");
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
    store.apply([delta("t1", " next")]);
  }
  expect(work.markdown).not.toHaveBeenCalled();
  expect(measureHeight).not.toHaveBeenCalled();
  expect(measureClient).not.toHaveBeenCalled();
  expect(writeScroll).not.toHaveBeenCalled();
  expect(work.receipts).not.toHaveBeenCalled();
  expect(screen.getByText("Stored answer 0")).toBe(original);
  expect(sameNodes(document.querySelectorAll(".msg-bubble"), bubbles)).toBe(true);
  expect(document.querySelector("article:last-of-type .msg-bubble p")).toBe(paragraph);
  expect(document.querySelectorAll("article:last-of-type .msg-bubble p")[1]?.textContent).toBe(
    `Next${" next".repeat(25)}`,
  );

  const text = `Opening.\n\nNext${" next".repeat(25)}`;
  store.apply([
    block({ kind: "text", id: "t1", text, status: "done" }),
    event({
      type: "message.updated",
      seq: 483,
      message: { ...REPLY, seq: 482, blocks: [{ kind: "text", id: "t1", text }] },
    }),
    event({ type: "run.completed", seq: 484, runId: "active-run" }),
  ]);
  expect(work.markdown).not.toHaveBeenCalled();
  expect(work.receipts).toHaveBeenCalledOnce();
  expect(measureHeight).toHaveBeenCalledOnce();
  expect(writeScroll).toHaveBeenCalledExactlyOnceWith(12_000);
  expect(screen.getByText("Stored answer 0")).toBe(original);
  expect(sameNodes(document.querySelectorAll(".msg-bubble"), bubbles)).toBe(true);
  expect(document.querySelector("article:last-of-type .msg-bubble p")).toBe(paragraph);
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
  render(() => (
    <ChatThread bot={BOT} chat={{ ...emptyBotChat(), messages: [message], cursor: 3 }} />
  ));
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

test("blocks render in order: text, one activity for a tool group, text, image", () => {
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  const message: Message = {
    ...REPLY,
    blocks: [
      { kind: "text", id: "t1", text: "Let me look." },
      {
        kind: "tool",
        id: "k1",
        name: "computer_observe",
        callId: "c1",
        status: "complete",
        durationMs: 900,
      },
      {
        kind: "tool",
        id: "k2",
        name: "shell",
        callId: "c2",
        status: "complete",
        durationMs: 1_500,
      },
      { kind: "text", id: "t2", text: "Here it is." },
      {
        kind: "image",
        id: "i1",
        imageId: "sample-image",
        width: 1280,
        height: 800,
        mediaType: "image/png",
        alt: "Computer screenshot",
      },
    ],
  };
  render(() => (
    <ChatThread bot={BOT} chat={{ ...emptyBotChat(), messages: [message], cursor: 3 }} />
  ));
  const article = screen.getByRole("article");
  const content = article.querySelectorAll(".msg-body > :is(.msg-bubble, .steps, .chat-image)");
  expect([...content].map((child) => child.className)).toEqual([
    "msg-bubble",
    "steps",
    "msg-bubble",
    "chat-image",
  ]);
  expect(content[0]?.textContent).toBe("Let me look.");
  expect(content[2]?.textContent).toBe("Here it is.");
  const details = article.querySelector("details")!;
  expect(details.querySelector("summary")?.textContent).toBe("Activity");
  const rows = within(details).getAllByRole("listitem");
  expect(rows.map((row) => row.querySelector(".step-label")?.textContent)).toEqual([
    "Screen capture",
    "Command",
  ]);
  expect(rows.map((row) => row.querySelector(".step-duration")?.textContent)).toEqual([
    "<1s",
    "2s",
  ]);
  expect(within(details).getAllByText("Complete")).toHaveLength(2);
  expect(screen.queryByText("computer_observe")).toBeNull();
  expect(within(article).getByRole("button", { name: "Copy response" })).toBeTruthy();
});

test("a screenshot fetched while live keeps its bytes and nodes when the stored reply takes over", async () => {
  const png = () =>
    new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": "image/png" } });
  const fetchImage = vi.fn().mockImplementation(async () => png());
  vi.stubGlobal("fetch", fetchImage);
  const revokeUrl = vi.fn();
  const NativeURL = URL;
  vi.stubGlobal(
    "URL",
    class extends NativeURL {
      static override createObjectURL = () => "blob:sample-capture";
      static override revokeObjectURL = revokeUrl;
    },
  );
  const image: Message["blocks"][number] = {
    kind: "image",
    id: "i1",
    imageId: "3b1d6f2e-0d8c-4a6e-9f1b-2c7d4e5f6a7b",
    width: 1280,
    height: 800,
    mediaType: "image/png",
    alt: "Computer screenshot",
  };
  const { store } = startRun([block(image)]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  const figure = reply.querySelector(".chat-image");
  expect(figure).toBeTruthy();
  const img = await waitFor(() => {
    const node = reply.querySelector(".chat-image img");
    expect(node?.getAttribute("src")).toBe("blob:sample-capture");
    return node;
  });
  expect(fetchImage).toHaveBeenCalledOnce();
  const signal = fetchImage.mock.calls[0]?.[1].signal as AbortSignal;

  store.apply([
    event({ type: "message.updated", seq: 3, message: { ...REPLY, blocks: [image] } }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  expect(store.state.chats[BOT.id]?.live).toBeNull();
  await flush(4);
  expect(fetchImage).toHaveBeenCalledOnce();
  expect(signal.aborted).toBe(false);
  expect(revokeUrl).not.toHaveBeenCalled();
  expect(reply.querySelector(".chat-image")).toBe(figure);
  expect(reply.querySelector(".chat-image img")).toBe(img);
  expect(reply.querySelector(".chat-image-state")?.textContent).toBe("Loading image…");
});
