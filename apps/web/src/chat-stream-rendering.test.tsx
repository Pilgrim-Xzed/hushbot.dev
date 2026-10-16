import type {
  Bot,
  BotEvent,
  LiveEvent,
  Message,
  StreamFrame,
  WorkflowBlock,
} from "@hush/contracts";
import { WORKFLOW_BRIEF_PHASE, WORKFLOW_SITE_PHASE, WORKFLOW_SITEMAP_STEP } from "@hush/contracts";
import { render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { ACTIVITY_DWELL_MS, ChatThread } from "./ChatThread";
import type * as MarkdownModule from "./lib/markdown";
import type { BotChat, WorkspaceStore } from "./lib/workspace-store";
import { createWorkspaceStore, emptyBotChat } from "./lib/workspace-store";
import { flush } from "./test-solid";

const work = vi.hoisted(() => ({ markdown: vi.fn() }));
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

const BOT: Bot = {
  id: "render-bot",
  name: "Scout",
  description: "",
  character: "lens",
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

/** Opens a reply's folded steps, as a click on its summary does. */
function openSteps(details: HTMLDetailsElement | null | undefined): void {
  if (!details) throw new Error("No steps line");
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("thinking transitions to the live tool status, and the answer after a call lands with the run, its step folded", () => {
  vi.useFakeTimers();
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
  // The live line says what it is doing; the reply records no activity.
  expect(reply.querySelector("details")).toBeNull();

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
  // A quick tool still holds the line long enough to read, then rolls away.
  expect(within(reply).getByRole("status").textContent).toBe("Looking at the screen");
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  expect(reply.querySelector("details")).toBeNull();
  expect(reply.querySelector(".msg-bubble")).toBeNull();

  // Words after a call may be notes another call folds away, so the bot is
  // still at work, not typing to the owner, and not a word shows yet.
  store.apply([block({ kind: "text", id: "t1", text: "", status: "streaming" })]);
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  store.apply([delta("t1", "Your browser is open.")]);
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  expect(screen.queryByText("Your browser is open.")).toBeNull();
  store.apply([block({ kind: "text", id: "t1", text: "Your browser is open.", status: "done" })]);
  expect(screen.queryByText("Your browser is open.")).toBeNull();
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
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
  // The answer lands with the run; the call is one quiet, closed line above it.
  expect(screen.getByText("Your browser is open.")).toBeTruthy();
  const order = [...(reply.querySelector(".msg-body")?.children ?? [])].map(
    (child) => child.className,
  );
  expect(order.indexOf("msg-bubble")).toBe(order.indexOf("msg-steps") + 1);
  expect(reply.querySelectorAll("details")).toHaveLength(1);
  expect(reply.querySelector(".msg-steps summary")?.textContent).toBe("1 step");
  expect(reply.querySelector(".msg-steps")?.hasAttribute("open")).toBe(false);
  expect(screen.queryByText("computer_observe")).toBeNull();
  expect(screen.queryByText("Look at screen")).toBeNull();
  expect(work.markdown).not.toHaveBeenCalled();
});

test("a durable reply replaces live content before the terminal event without a second working bubble", () => {
  const { store } = startRun([
    block({ kind: "text", id: "t1", text: "", status: "streaming" }),
    delta("t1", "The result"),
  ]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  // Nothing of the open block shows; its words arrive whole with the block that closes.
  expect(reply.querySelectorAll(".msg-bubble")).toHaveLength(0);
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
  // Still running: the one line under the reply says what comes next, at once, and leaves with the run.
  expect(reply.querySelectorAll(".chat-activity")).toHaveLength(1);
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  expect(screen.queryByText("Scout is working")).toBeNull();
  store.apply([event({ type: "run.completed", seq: 4, runId: "active-run" })]);
  expect(reply.querySelector(".chat-activity")).toBeNull();
  expect(reply.querySelectorAll(".msg-bubble")).toHaveLength(1);
});

test("parallel calls show one live status, and the finished reply shows only its answer", () => {
  vi.useFakeTimers();
  const { store, view } = startRun([
    block({ kind: "tool", id: "k1", name: "shell", callId: "first", status: "running" }),
    block({ kind: "tool", id: "k2", name: "shell", callId: "second", status: "running" }),
  ]);
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  expect(view.container.querySelector("details")).toBeNull();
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
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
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
  // The calls, even the failed one, are the bot's own work: only the answer
  // is a message, and the calls fold into one closed line that opens to them.
  const reply = screen.getByRole("article", { name: "Scout's message" });
  expect([...reply.querySelectorAll(".msg-bubble")].map((bubble) => bubble.textContent)).toEqual([
    "The result is ready.",
  ]);
  const steps = reply.querySelector<HTMLDetailsElement>(".msg-steps");
  expect(steps?.querySelector("summary")?.textContent).toBe("2 steps");
  expect(within(reply).queryByText("Shell")).toBeNull();
  expect(within(reply).queryByText("failed")).toBeNull();
  openSteps(steps);
  expect([...(steps?.querySelectorAll("li") ?? [])].map((item) => item.textContent)).toEqual([
    "Shell",
    "Shellfailed",
  ]);
});

test("the thinking line shows while the last block is a running tool", () => {
  vi.useFakeTimers();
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
  expect(order.indexOf("chat-activity")).toBeGreaterThan(order.indexOf("msg-bubble"));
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
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  store.apply([block({ kind: "text", id: "t2", text: "", status: "streaming" })]);
  // It writes after a call: still at work until the run ends with its answer.
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  store.apply([event({ type: "run.completed", seq: 3, runId: "active-run" })]);
  // Nothing settled into the reply here, so its empty row goes with the line.
  expect(screen.queryByRole("status")).toBeNull();
});

test("a run reads Thinking, Typing for its first words, then its tool, and Thinking while it writes after a call", () => {
  vi.useFakeTimers();
  const { store } = startRun();
  const reply = screen.getByRole("article", { name: "Scout's message" });
  const status = () => within(reply).getByRole("status").textContent;
  expect(status()).toBe("Thinking");

  store.apply([block({ kind: "text", id: "t1", text: "", status: "streaming" })]);
  expect(status()).toBe("Typing");
  // The words landed: the line says the next state at once, nothing of the old one lingers.
  store.apply([block({ kind: "text", id: "t1", text: "Let me check.", status: "done" })]);
  expect(status()).toBe("Thinking");
  store.apply([
    block({ kind: "tool", id: "k1", name: "pages_search", callId: "c1", status: "running" }),
  ]);
  expect(status()).toBe("Searching pages");

  store.apply([
    block({ kind: "tool", id: "k1", name: "pages_search", callId: "c1", status: "complete" }),
    block({ kind: "text", id: "t2", text: "", status: "streaming" }),
  ]);
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(status()).toBe("Thinking");
  // The words before the call were a message; the ones after it wait for the run.
  store.apply([block({ kind: "text", id: "t2", text: "Found it.", status: "done" })]);
  expect([...reply.querySelectorAll(".msg-bubble")].map((bubble) => bubble.textContent)).toEqual([
    "Let me check.",
  ]);
  store.apply([event({ type: "run.completed", seq: 3, runId: "active-run" })]);
  expect(screen.queryByRole("status")).toBeNull();
});

test("a bubble that lands clears the labels still waiting their turn", () => {
  vi.useFakeTimers();
  const { store } = startRun([
    block({ kind: "tool", id: "k1", name: "spaces_list", callId: "c1", status: "running" }),
  ]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  const status = () => within(reply).getByRole("status").textContent;
  const leaving = () => reply.querySelector(".activity-label[data-leaving]");
  expect(status()).toBe("Reviewing spaces");

  // The tool finishes and the words open inside one dwell: the line still reads the tool.
  store.apply([
    block({ kind: "tool", id: "k1", name: "spaces_list", callId: "c1", status: "complete" }),
    block({ kind: "text", id: "t1", text: "", status: "streaming" }),
  ]);
  expect(status()).toBe("Reviewing spaces");
  // Words after a call that only land are held: no bubble, nothing dropped.
  store.apply([block({ kind: "text", id: "t1", text: "Two pages fit.", status: "done" })]);
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  expect(status()).toBe("Reviewing spaces");
  // A question closes the reply, so its lead-in is a message: it lands before
  // the dwell is up, and the queued Thinking is dropped with the rest.
  store.apply([block({ kind: "tool", id: "k2", name: "ask", callId: "c2", status: "running" })]);
  expect(reply.querySelector(".msg-bubble")?.textContent).toBe("Two pages fit.");
  expect(status()).toBe("Waiting for you");
  expect(leaving()?.textContent).toBe("Reviewing spaces");
  expect(leaving()?.getAttribute("aria-hidden")).toBe("true");
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(status()).toBe("Waiting for you");
  expect(leaving()).toBeNull();
});

test("words that closed while the run goes on read Thinking: nothing is being written", () => {
  vi.useFakeTimers();
  const { store } = startRun([block({ kind: "text", id: "t1", text: "", status: "streaming" })]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  const status = () => within(reply).getByRole("status").textContent;
  expect(status()).toBe("Typing");
  // The step ended on its words; the next one is still deciding what to do.
  store.apply([block({ kind: "text", id: "t1", text: "Let me check.", status: "done" })]);
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(status()).toBe("Thinking");
  store.apply([block({ kind: "text", id: "t2", text: "", status: "streaming" })]);
  expect(status()).toBe("Typing");
});

test("a question asked live rises in; the same question from the history sits still", () => {
  const asked = {
    kind: "question" as const,
    id: "asked",
    question: "Where should we start?",
    options: [{ label: "Quick summary" }, { label: "Deep dive" }],
  };
  const { store, view } = startRun();
  store.apply([block(asked)]);
  const card = () => view.container.querySelector<HTMLElement>(".question-card");
  expect(card()?.dataset.state).toBe("open");
  expect(card()?.hasAttribute("data-entering")).toBe(true);
  view.unmount();

  // Opened later, the stored reply's question is already there: no entrance.
  const later = createWorkspaceStore();
  later.loadChat(BOT.id, {
    messages: [{ ...REPLY, blocks: [asked] }],
    cursor: 4,
    run: { id: "active-run", status: "done", createdAt: BOT.createdAt },
    live: null,
  });
  const reopened = render(() => (
    <ChatThread bot={BOT} chat={later.state.chats[BOT.id] as BotChat} />
  ));
  const stored = reopened.container.querySelector<HTMLElement>(".question-card");
  expect(stored?.dataset.state).toBe("open");
  expect(stored?.hasAttribute("data-entering")).toBe(false);
});

test("quick activities each get their turn, in order, rolling away as the next arrives", () => {
  vi.useFakeTimers();
  const { store } = startRun([
    block({ kind: "tool", id: "k1", name: "spaces_list", callId: "c1", status: "running" }),
  ]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  const status = () => within(reply).getByRole("status").textContent;
  const leaving = () => reply.querySelector(".activity-label[data-leaving]");
  expect(status()).toBe("Reviewing spaces");

  // Both tools finish inside one dwell; the thinking between them is skipped.
  store.apply([
    block({ kind: "tool", id: "k1", name: "spaces_list", callId: "c1", status: "complete" }),
    block({ kind: "tool", id: "k2", name: "pages_search", callId: "c2", status: "running" }),
  ]);
  store.apply([
    block({ kind: "tool", id: "k2", name: "pages_search", callId: "c2", status: "complete" }),
  ]);
  expect(status()).toBe("Reviewing spaces");
  expect(leaving()).toBeNull();

  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(status()).toBe("Searching pages");
  // The finished state rolls away, hidden from assistive tech, then leaves.
  expect(leaving()?.textContent).toBe("Reviewing spaces");
  expect(leaving()?.getAttribute("aria-hidden")).toBe("true");
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(status()).toBe("Thinking");
  expect(leaving()?.textContent).toBe("Searching pages");
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(leaving()).toBeNull();
});

test("a reply's words arrive whole when their block closes, and the stored copy keeps their nodes", () => {
  const { store } = startRun([block({ kind: "text", id: "t1", text: "", status: "streaming" })]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  expect(within(reply).getByRole("status").textContent).toBe("Typing");
  // Text as it is written, from an older server, shows nothing either.
  store.apply([delta("t1", "First paragraph."), delta("t1", " More words.\n\nSecond")]);
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  expect(work.markdown).not.toHaveBeenCalled();

  const text = "First paragraph. More words.\n\nSecond paragraph. And the end.";
  store.apply([block({ kind: "text", id: "t1", text, status: "done" })]);
  const bubble = reply.querySelector(".msg-bubble");
  const paragraphs = reply.querySelectorAll(".msg-bubble .markdown p");
  expect(paragraphs).toHaveLength(2);
  const [first, second] = paragraphs;
  expect(first?.textContent).toBe("First paragraph. More words.");
  expect(second?.textContent).toBe("Second paragraph. And the end.");

  store.apply([
    event({
      type: "message.updated",
      seq: 3,
      message: { ...REPLY, blocks: [{ kind: "text", id: "t1", text }] },
    }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  expect(store.state.chats[BOT.id]?.live).toBeNull();
  expect(reply.querySelector(".msg-bubble")).toBe(bubble);
  const final = reply.querySelectorAll(".msg-bubble .markdown p");
  expect(final).toHaveLength(2);
  expect(final[0]).toBe(first);
  expect(final[1]).toBe(second);
  expect(within(reply).getByRole("button", { name: "Copy response" })).toBeTruthy();
  expect(work.markdown).not.toHaveBeenCalled();
});

test("a reply claimed before its run.started arrives still fills in place", () => {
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

  store.apply([block({ kind: "text", id: "t1", text: "", status: "streaming" })]);
  expect(within(reply).getByRole("status").textContent).toBe("Typing");
  expect(reply.querySelector(".msg-bubble")).toBeNull();

  const text = `Opening.\n\nNext${" word".repeat(5)}`;
  store.apply([block({ kind: "text", id: "t1", text, status: "done" })]);
  const paragraph = reply.querySelector(".msg-bubble .markdown p");
  expect(paragraph?.textContent).toBe("Opening.");
  expect(reply.querySelectorAll(".msg-bubble .markdown p")[1]?.textContent).toBe(
    `Next${" word".repeat(5)}`,
  );
  expect(work.markdown).not.toHaveBeenCalled();

  store.apply([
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

test("recorded steps never show, and a stored call, interrupted or not, is one closed line before the answer", () => {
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
      { kind: "tool", id: "k1", name: "shell", callId: "c1", status: "running" },
      { kind: "text", id: "t1", text: "Here is what I found." },
    ],
  };
  render(() => (
    <ChatThread bot={BOT} chat={{ ...emptyBotChat(), messages: [message], cursor: 3 }} />
  ));
  const article = screen.getByRole("article");
  for (const word of ["Activity", "Recorded", "Failed", "Stopped", "Running", "Shell"]) {
    expect(within(article).queryByText(word)).toBeNull();
  }
  expect(within(article).queryByRole("status")).toBeNull();
  expect([...article.querySelectorAll(".msg-bubble")].map((bubble) => bubble.textContent)).toEqual([
    "Here is what I found.",
  ]);
  const steps = article.querySelector<HTMLDetailsElement>(".msg-steps");
  expect(article.querySelectorAll("details")).toHaveLength(1);
  expect(steps?.querySelector("summary")?.textContent).toBe("1 step");
  openSteps(steps);
  // The call, never the old recorded steps.
  expect([...(steps?.querySelectorAll("li") ?? [])].map((item) => item.textContent)).toEqual([
    "Shell",
  ]);
  expect(within(article).queryByText("Old activity")).toBeNull();
});

test("25 stray deltas do no work with 480 stored messages, and the closing block renders once", () => {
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
  ]);
  render(() => <ChatThread bot={BOT} chat={store.state.chats[BOT.id] as BotChat} />);
  const original = screen.getByText("Stored answer 0");
  const bubbles = [...document.querySelectorAll(".msg-bubble")];
  expect(bubbles).toHaveLength(480);
  const last = () => document.querySelector("article:last-of-type .msg-bubble");
  expect(last()).toBeNull();
  expect(work.markdown).toHaveBeenCalledTimes(240);
  work.markdown.mockClear();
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
  expect(screen.getByText("Stored answer 0")).toBe(original);
  expect(sameNodes(document.querySelectorAll(".msg-bubble"), bubbles)).toBe(true);
  expect(last()).toBeNull();

  // The closing block brings the whole reply at once; nothing stored is touched.
  const text = `Opening.\n\nNext${" next".repeat(25)}`;
  store.apply([block({ kind: "text", id: "t1", text, status: "done" })]);
  const arrived = last();
  const paragraph = arrived?.querySelector("p");
  expect(paragraph?.textContent).toBe("Opening.");
  expect(arrived?.querySelectorAll("p")[1]?.textContent).toBe(`Next${" next".repeat(25)}`);
  expect(work.markdown).not.toHaveBeenCalled();
  expect(screen.getByText("Stored answer 0")).toBe(original);
  expect(
    sameNodes(document.querySelectorAll(".msg-bubble"), [...bubbles, arrived as Element]),
  ).toBe(true);

  store.apply([
    event({
      type: "message.updated",
      seq: 483,
      message: { ...REPLY, seq: 482, blocks: [{ kind: "text", id: "t1", text }] },
    }),
    event({ type: "run.completed", seq: 484, runId: "active-run" }),
  ]);
  expect(work.markdown).not.toHaveBeenCalled();
  expect(measureHeight).toHaveBeenCalledOnce();
  expect(writeScroll).toHaveBeenCalledExactlyOnceWith(12_000);
  expect(screen.getByText("Stored answer 0")).toBe(original);
  expect(last()).toBe(arrived);
  expect(arrived?.querySelector("p")).toBe(paragraph);
});

test("final text bubbles and standalone images preserve order, with recorded steps hidden", () => {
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
  expect(article.querySelector("details")).toBeNull();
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

test("blocks render in order with tool calls folded: text, steps, text, image", () => {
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
  const content = article.querySelectorAll(".msg-body > :is(.msg-bubble, .msg-steps, .chat-image)");
  expect([...content].map((child) => child.className)).toEqual([
    "msg-bubble",
    "msg-steps",
    "msg-bubble",
    "chat-image",
  ]);
  expect(content[0]?.textContent).toBe("Let me look.");
  expect(content[1]?.querySelector("summary")?.textContent).toBe("2 steps");
  expect(content[2]?.textContent).toBe("Here it is.");
  expect(screen.queryByText("computer_observe")).toBeNull();
  expect(within(article).getByRole("button", { name: "Copy response" })).toBeTruthy();
});

test("notes between calls stay out of the conversation, live and settled, and open from the steps line", () => {
  vi.useFakeTimers();
  const ack = "Checking the box now.";
  const note = "Let me look — that command's output isn't in my context anymore.";
  const answer = "The report is ready: three pages, built from the notes you pasted.";
  const { store } = startRun([block({ kind: "text", id: "t1", text: "", status: "streaming" })]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  const status = () => within(reply).getByRole("status").textContent;
  const bubbles = () =>
    [...reply.querySelectorAll(".msg-bubble")].map((bubble) => bubble.textContent);
  // The line before the work is typed and lands as a message, as a colleague's would.
  expect(status()).toBe("Typing");
  store.apply([
    block({ kind: "text", id: "t1", text: ack, status: "done" }),
    block({ kind: "tool", id: "k1", name: "shell", callId: "c1", status: "running" }),
  ]);
  expect(bubbles()).toEqual([ack]);
  expect(status()).toBe("Running a command");
  // The note the model writes between calls never becomes a message.
  store.apply([
    block({ kind: "tool", id: "k1", name: "shell", callId: "c1", status: "error" }),
    block({ kind: "text", id: "t2", text: "", status: "streaming" }),
  ]);
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(status()).toBe("Thinking");
  store.apply([
    block({ kind: "text", id: "t2", text: note, status: "done" }),
    block({ kind: "tool", id: "k2", name: "computer_observe", callId: "c2", status: "running" }),
  ]);
  expect(bubbles()).toEqual([ack]);
  expect(within(reply).queryByText(/in my context/)).toBeNull();
  expect(reply.querySelector(".msg-steps")).toBeNull();
  store.apply([
    block({ kind: "tool", id: "k2", name: "computer_observe", callId: "c2", status: "complete" }),
    block({ kind: "text", id: "t3", text: answer, status: "done" }),
  ]);
  expect(bubbles()).toEqual([ack]);

  const settled: Message = {
    ...REPLY,
    blocks: [
      { kind: "text", id: "t1", text: ack },
      { kind: "tool", id: "k1", name: "shell", callId: "c1", status: "error" },
      { kind: "text", id: "t2", text: note },
      { kind: "tool", id: "k2", name: "computer_observe", callId: "c2", status: "complete" },
      { kind: "text", id: "t3", text: answer },
    ],
  };
  store.apply([
    event({ type: "message.updated", seq: 3, message: settled }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  // Two messages, one quiet line between them, closed.
  expect(bubbles()).toEqual([ack, answer]);
  const content = reply.querySelectorAll(".msg-body > :is(.msg-bubble, .msg-steps)");
  expect([...content].map((child) => child.className)).toEqual([
    "msg-bubble",
    "msg-steps",
    "msg-bubble",
  ]);
  const steps = reply.querySelector<HTMLDetailsElement>(".msg-steps");
  expect(steps?.querySelector("summary")?.textContent).toBe("2 steps");
  expect(within(reply).queryByText(/in my context/)).toBeNull();
  expect(work.markdown).not.toHaveBeenCalled();
  // Opened, it shows the work in order: the calls by name and the note, muted.
  openSteps(steps);
  expect(
    [...(steps?.querySelectorAll(":scope > ol > li") ?? [])].map((item) => item.textContent),
  ).toEqual(["Shellfailed", note, "Look at screen"]);
  expect(steps?.querySelector(".msg-steps-note")?.textContent).toBe(note);
  expect(work.markdown).toHaveBeenCalledWith(note);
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

test("a research reply's card arrives with the run, grows in place as pages are read, and sums up once the run settles", () => {
  vi.useFakeTimers();
  const reading: WorkflowBlock = {
    kind: "workflow",
    id: "research",
    title: "acme.example",
    status: "running",
    phases: [
      {
        ...WORKFLOW_SITE_PHASE,
        status: "running",
        steps: [{ ...WORKFLOW_SITEMAP_STEP, status: "running" }],
      },
    ],
  };
  const { store } = startRun([block(reading)]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  const card = reply.querySelector(".workflow-card");
  const cells = () =>
    [...reply.querySelectorAll<HTMLElement>(".workflow-bar-track > i")].map(
      (cell) => cell.dataset.status,
    );
  const status = () => within(reply).getByRole("status").textContent;
  expect(card).toBeTruthy();
  expect(reply.querySelector(".workflow-title")?.textContent).toBe("Reading acme.example");
  expect(status()).toBe("Reading pages");
  expect(reply.querySelector(".chat-activity")).toBeNull();
  expect(reply.querySelector(".msg-bubble")).toBeNull();

  // Pages land in the same card, in place: a step of its bar each.
  const listed = { ...WORKFLOW_SITEMAP_STEP, status: "done" as const, detail: "3 pages listed" };
  store.apply([
    block({
      ...reading,
      phases: [
        {
          ...WORKFLOW_SITE_PHASE,
          status: "running",
          steps: [listed, { id: "home", label: "/", status: "running" }],
        },
      ],
    }),
  ]);
  expect(reply.querySelector(".workflow-card")).toBe(card);
  expect(cells()).toEqual(["done", "running"]);

  // Words the bot narrates while it works stay out; the card's activity tells it.
  const sitePhase = {
    ...WORKFLOW_SITE_PHASE,
    status: "done" as const,
    durationMs: 2_000,
    steps: [listed, { id: "home", label: "/", status: "done" as const, durationMs: 1_500 }],
  };
  store.apply([
    block({
      ...reading,
      phases: [sitePhase, { ...WORKFLOW_BRIEF_PHASE, status: "running", steps: [] }],
    }),
    block({ kind: "text", id: "t1", text: "", status: "streaming" }),
  ]);
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(status()).toBe("Typing");

  const written = {
    id: "write",
    label: "Writing the brief",
    status: "done" as const,
    durationMs: 3_000,
  };
  const done: WorkflowBlock = {
    ...reading,
    status: "done",
    durationMs: 12_000,
    phases: [
      sitePhase,
      { ...WORKFLOW_BRIEF_PHASE, status: "done", durationMs: 10_000, steps: [written] },
    ],
  };
  store.apply([
    block({ kind: "text", id: "t1", text: "Let me write the brief.", status: "done" }),
    block({
      kind: "tool",
      id: "k1",
      name: "page_write",
      callId: "c1",
      status: "complete",
      durationMs: 3_000,
    }),
    block({ kind: "text", id: "t2", text: "", status: "streaming" }),
  ]);
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  const message: Message = {
    ...REPLY,
    blocks: [
      done,
      { kind: "text", id: "t1", text: "Let me write the brief." },
      {
        kind: "tool",
        id: "k1",
        name: "page_write",
        callId: "c1",
        status: "complete",
        durationMs: 3_000,
      },
      { kind: "text", id: "t2", text: "The brief is ready." },
    ],
  };
  store.apply([
    block({ kind: "text", id: "t2", text: "The brief is ready.", status: "done" }),
    event({ type: "message.updated", seq: 3, message }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  // Settled: only the answer shows, and the same card sums up what it did.
  expect([...reply.querySelectorAll(".msg-bubble")].map((bubble) => bubble.textContent)).toEqual([
    "The brief is ready.",
  ]);
  expect(reply.querySelector(".workflow-card")).toBe(card);
  expect(reply.querySelector(".workflow-title")?.textContent).toBe("Read acme.example");
  expect(reply.querySelector(".workflow-caption")?.textContent).toBe("Research · 12s");
  expect(reply.querySelector(".workflow-outcome")?.textContent).toBe("1 page read");
  expect(cells()).toEqual(["done", "done", "done"]);
  expect(
    within(reply).getByRole("button", { name: "Read acme.example, workflow, done, 12 seconds" }),
  ).toBeTruthy();
  expect(within(reply).queryByRole("status")).toBeNull();
});

test("a research reply's question keeps its node as the run settles, and the words after its last working tool appear", () => {
  const reading: WorkflowBlock = {
    kind: "workflow",
    id: "research",
    title: "acme.example",
    status: "running",
    phases: [{ ...WORKFLOW_BRIEF_PHASE, status: "running", steps: [] }],
  };
  const tail: Message["blocks"] = [
    { kind: "text", id: "t1", text: "Let me look at the site.", status: "done" },
    { kind: "tool", id: "k1", name: "page_read", callId: "c1", status: "complete" },
    { kind: "text", id: "t2", text: "Here is what I found.", status: "done" },
    { kind: "tool", id: "k2", name: "ask", callId: "c2", status: "complete" },
    {
      kind: "question",
      id: "q1",
      question: "Which audience first?",
      options: [{ label: "Founders" }, { label: "Marketers" }],
    },
  ];
  const { store } = startRun([block(reading), ...tail.map(block)]);
  const reply = screen.getByRole("article", { name: "Scout's message" });
  const card = reply.querySelector(".question-card");
  expect(card).toBeTruthy();
  expect(reply.querySelector(".msg-bubble")).toBeNull();

  const done: WorkflowBlock = {
    ...reading,
    status: "done",
    durationMs: 9_000,
    phases: [{ ...WORKFLOW_BRIEF_PHASE, status: "done", durationMs: 9_000, steps: [] }],
  };
  store.apply([
    block(done),
    event({ type: "message.updated", seq: 3, message: { ...REPLY, blocks: [done, ...tail] } }),
    event({ type: "run.completed", seq: 4, runId: "active-run" }),
  ]);
  // The question stands where it was; only the words after the work join it.
  expect(reply.querySelector(".question-card")).toBe(card);
  expect([...reply.querySelectorAll(".msg-bubble")].map((bubble) => bubble.textContent)).toEqual([
    "Here is what I found.",
  ]);
  expect(screen.queryByText("Let me look at the site.")).toBeNull();
});
