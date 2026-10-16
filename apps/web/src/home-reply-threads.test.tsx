import type { Bot, Message } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Home } from "./screens/Home";
import { flush } from "./test-solid";
import type { TestStream } from "./test-stream";
import { createTestStream, delivered } from "./test-stream";
import { HOME_PROPS } from "./test-support";

const rpc = vi.hoisted(() => ({
  bots: { list: vi.fn(), createSession: vi.fn() },
  chat: { get: vi.fn(), send: vi.fn(), stop: vi.fn(), previews: vi.fn() },
  events: { subscribe: vi.fn() },
  computer: { status: vi.fn(), start: vi.fn(), returnControl: vi.fn() },
  system: { status: vi.fn() },
  skills: { list: vi.fn() },
  schedules: { list: vi.fn() },
  spaces: { list: vi.fn() },
  pages: { all: vi.fn() },
  agentMail: { get: vi.fn() },
  agentCards: { status: vi.fn(), list: vi.fn(), ensureSandbox: vi.fn() },
}));
vi.mock("./lib/rpc", () => ({ rpc }));

const ROOT: Bot = {
  id: "test-parent",
  name: "Scout",
  description: "A helpful bot.",
  character: "scout",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const TASK: Bot = { ...ROOT, id: "test-task", name: "Campaign", parentBotId: ROOT.id };
const SOURCE: Message = {
  id: "test-source",
  seq: 2,
  role: "bot",
  createdAt: ROOT.createdAt,
  blocks: [{ kind: "text", text: "Start with a small preview." }],
};
const THREAD: Bot = {
  ...ROOT,
  id: "test-thread",
  parentBotId: ROOT.id,
  name: "Preview planning",
  threadSourceBotId: ROOT.id,
  threadSourceMessageId: SOURCE.id,
};
const messages = (): Message[] => [
  {
    ...SOURCE,
    id: "test-prompt",
    seq: 1,
    role: "user",
    blocks: [{ kind: "text", text: "Draft a fictional launch plan." }],
  },
  structuredClone(SOURCE),
];

let stream: TestStream;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  rpc.bots.list.mockResolvedValue({ bots: [{ ...ROOT }, { ...TASK }] });
  rpc.bots.createSession.mockResolvedValue({ bot: { ...THREAD } });
  rpc.chat.get.mockImplementation(async ({ botId }: { botId: string }) => ({
    messages: botId === ROOT.id ? messages() : [],
    cursor: botId === ROOT.id ? 2 : 0,
    run: null,
    live: null,
  }));
  rpc.chat.previews.mockResolvedValue({
    previews: [ROOT, TASK].map((bot) => ({
      botId: bot.id,
      message: bot.id === ROOT.id ? SOURCE : null,
      run: null,
      control: BOT_CONTROL,
    })),
  });
  rpc.chat.send.mockResolvedValue({ runId: "test-new-run" });
  stream = createTestStream();
  rpc.events.subscribe.mockImplementation(async () => stream);
  rpc.computer.status.mockResolvedValue({ status: { state: "unavailable" }, control: BOT_CONTROL });
  rpc.system.status.mockResolvedValue({
    modelConnected: true,
    model: "local-test",
    computers: { cloud: "none", host: "none" },
  });
  rpc.skills.list.mockResolvedValue({ skills: [] });
  rpc.schedules.list.mockResolvedValue({ schedules: [] });
  rpc.spaces.list.mockResolvedValue({ spaces: [] });
  rpc.pages.all.mockResolvedValue({ pages: [] });
  rpc.agentMail.get.mockResolvedValue({ available: false, mailbox: null });
  rpc.agentCards.status.mockResolvedValue({
    available: false,
    mode: null,
    connected: false,
    setupConfigured: false,
    onboardingStatus: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(initialBotId?: string) {
  render(() => <Home {...HOME_PROPS} initialBotId={initialBotId} onSignOut={() => {}} />);
}

async function openReply() {
  fireEvent.click(await screen.findByRole("button", { name: "Reply in thread" }));
  await screen.findByRole("heading", { name: "Scout / Preview planning" });
}

test("reply threads retain read-only context and isolated drafts without sending or copying cards", async () => {
  SOURCE.blocks.push({
    kind: "question",
    id: "test-question",
    question: "Which preview?",
    options: [{ label: "A short preview" }, { label: "A full preview" }],
  });
  try {
    mount();
    const sourceComposer = await screen.findByRole("textbox", { name: "Message Scout" });
    fireEvent.input(sourceComposer, { target: { value: "Main conversation draft" } });
    await openReply();
    expect(rpc.bots.createSession).toHaveBeenCalledExactlyOnceWith({
      botId: ROOT.id,
      sourceMessageId: SOURCE.id,
    });
    const origin = within(screen.getByRole("complementary", { name: "Original reply" }));
    expect(origin.getByText(/Start with a small preview/)).toBeTruthy();
    expect(origin.queryByRole("button", { name: "A short preview" })).toBeNull();
    expect(screen.queryByRole("log")?.textContent ?? "").not.toContain(
      "Start with a small preview.",
    );
    const composer = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Scout" });
    expect(composer.placeholder).toBe("Reply in thread…");
    expect(composer.value).toBe("");
    fireEvent.input(composer, { target: { value: "Thread-only draft" } });
    fireEvent.click(origin.getByRole("button", { name: "Original reply" }));
    await screen.findByRole("heading", { name: "Scout" });
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Scout" }).value).toBe(
      "Main conversation draft",
    );
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-message-id")).toBe(SOURCE.id),
    );
    const resumedComposer = screen.getByRole("textbox", { name: "Message Scout" });
    resumedComposer.focus();
    await delivered(
      stream.push({
        kind: "event",
        botId: ROOT.id,
        event: {
          type: "message.created",
          seq: 3,
          message: {
            ...SOURCE,
            id: "test-later",
            seq: 3,
            blocks: [{ kind: "text", text: "A later response." }],
          },
        },
      }),
    );
    expect(document.activeElement).toBe(resumedComposer);
    fireEvent.click(screen.getByRole("button", { name: "Open thread" }));
    await screen.findByRole("heading", { name: "Scout / Preview planning" });
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Scout" }).value).toBe(
      "Thread-only draft",
    );
    expect(rpc.bots.createSession).toHaveBeenCalledOnce();
    expect(rpc.chat.send).not.toHaveBeenCalled();
    expect(rpc.chat.stop).not.toHaveBeenCalled();
  } finally {
    SOURCE.blocks = [{ kind: "text", text: "Start with a small preview." }];
  }
});

test("Threads reopens a saved follow-up without another create and restores its draft", async () => {
  mount();
  await openReply();
  fireEvent.input(screen.getByRole("textbox", { name: "Message Scout" }), {
    target: { value: "Keep this draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Threads" }));
  expect(await screen.findByRole("heading", { name: "Threads" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open thread: Preview planning" }));
  await screen.findByRole("heading", { name: "Scout / Preview planning" });
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Scout" }).value).toBe(
    "Keep this draft",
  );
  expect(rpc.bots.createSession).toHaveBeenCalledOnce();
  expect(rpc.chat.send).not.toHaveBeenCalled();
});

test.each(["another bot", "Home"])(
  "returning from %s does not repeat an earlier Original reply jump",
  async (destination) => {
    const other: Bot = { ...ROOT, id: "test-other-bot", name: "Notebook" };
    rpc.bots.list.mockResolvedValue({ bots: [{ ...ROOT }, { ...TASK }, other] });
    mount();
    await openReply();
    fireEvent.click(screen.getByRole("button", { name: "Original reply" }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-message-id")).toBe(SOURCE.id),
    );
    const bots = within(screen.getByRole("navigation", { name: "Bots" }));
    if (destination === "another bot") {
      fireEvent.click(bots.getByRole("button", { name: other.name }));
      await screen.findByRole("heading", { name: other.name });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Home" }));
      await screen.findByRole("button", { name: "All bots (2)" });
    }
    const returnToBot = bots.getByRole("button", { name: ROOT.name });
    returnToBot.focus();
    fireEvent.click(returnToBot);
    await screen.findByRole("log", { name: "Conversation with Scout" });
    await flush(10);
    expect(document.activeElement).toBe(returnToBot);

    // A later explicit request still jumps to its source.
    fireEvent.click(screen.getByRole("button", { name: "Open thread" }));
    await screen.findByRole("heading", { name: "Scout / Preview planning" });
    fireEvent.click(screen.getByRole("button", { name: "Original reply" }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-message-id")).toBe(SOURCE.id),
    );
  },
);

test("a failed creation retries the same source with the source draft intact", async () => {
  rpc.bots.createSession.mockRejectedValueOnce(new Error("Offline"));
  mount();
  fireEvent.input(await screen.findByRole("textbox", { name: "Message Scout" }), {
    target: { value: "Keep my draft" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Reply in thread" }));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Couldn’t open thread. Try again.",
  );
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Scout" }).value).toBe(
    "Keep my draft",
  );
  await openReply();
  expect(rpc.bots.createSession).toHaveBeenCalledTimes(2);
  expect(rpc.bots.createSession.mock.calls[1]).toEqual(rpc.bots.createSession.mock.calls[0]);
  expect(rpc.chat.send).not.toHaveBeenCalled();
});

test("delayed creation adds a thread without taking over the newly selected conversation", async () => {
  let finish!: (result: { bot: Bot }) => void;
  rpc.bots.createSession.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Reply in thread" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Opening…" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Campaign task" }));
  finish({ bot: { ...THREAD } });
  await flush(10);
  expect(screen.getByRole("heading", { name: "Scout / Campaign" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Threads" }));
  expect(await screen.findByRole("button", { name: "Open thread: Preview planning" })).toBeTruthy();
  expect(rpc.bots.createSession).toHaveBeenCalledOnce();
  expect(rpc.chat.stop).not.toHaveBeenCalled();
});

test.each([false, true])("a running source reply cannot open a thread (live=%s)", async (live) => {
  const source: Message = { ...SOURCE, runId: "test-running" };
  rpc.chat.get.mockResolvedValue({
    messages: [source],
    cursor: 2,
    run: { id: "test-running", status: "running", createdAt: ROOT.createdAt },
    live: live ? { runId: "test-running", message: source } : null,
  });
  mount();
  await screen.findByRole("log", { name: "Conversation with Scout" });
  await flush(10);
  expect(screen.queryByRole("button", { name: "Reply in thread" })).toBeNull();
  expect(rpc.bots.createSession).not.toHaveBeenCalled();
});

test("an archived reply thread leaves Threads, sits in the parent's Archived group read-only, and the reply's thread button opens it without createSession", async () => {
  rpc.bots.list.mockResolvedValue({
    bots: [{ ...ROOT }, { ...TASK }, { ...THREAD, archivedAt: "2026-01-02T00:00:00.000Z" }],
  });
  mount();
  await screen.findByRole("log", { name: "Conversation with Scout" });
  // Threads lists open threads only.
  fireEvent.click(screen.getByRole("button", { name: "Threads" }));
  expect(await screen.findByRole("heading", { name: "Threads" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open thread: Preview planning" })).toBeNull();
  expect(screen.getByText("Reply to a bot’s message to start a thread.")).toBeTruthy();
  // It waits with the parent's archived tasks instead, never among the open ones.
  const toggle = screen.getByRole("button", { name: "Archived 1" });
  fireEvent.click(toggle);
  const shelf = within(screen.getByRole("group", { name: "Scout archived tasks" }));
  expect(shelf.getByRole("button", { name: "Preview planning task" })).toBeTruthy();
  expect(shelf.getByRole("button", { name: "Restore Preview planning" })).toBeTruthy();
  expect(
    within(screen.getByRole("group", { name: "Scout tasks" })).queryByRole("button", {
      name: "Preview planning task",
    }),
  ).toBeNull();

  // Back on the source reply: its thread opens as it is, and no second thread is made.
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: ROOT.name,
    }),
  );
  await screen.findByRole("log", { name: "Conversation with Scout" });
  expect(screen.queryByRole("button", { name: "Reply in thread" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Open thread" }));
  await screen.findByRole("heading", { name: "Scout / Preview planning" });
  const composer = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Scout" });
  expect(composer.readOnly).toBe(true);
  expect(document.getElementById("composer-status")?.textContent).toBe("Archived.");
  expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(rpc.bots.createSession).not.toHaveBeenCalled();
  expect(rpc.chat.send).not.toHaveBeenCalled();
});

test("a thread opened directly fetches missing source context without sending", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [{ ...ROOT }, { ...THREAD }] });
  mount(THREAD.id);
  const origin = within(await screen.findByRole("complementary", { name: "Original reply" }));
  expect(await origin.findByText("Start with a small preview.")).toBeTruthy();
  expect(rpc.chat.get).toHaveBeenCalledWith({ botId: ROOT.id });
  expect(rpc.bots.createSession).not.toHaveBeenCalled();
  expect(rpc.chat.send).not.toHaveBeenCalled();
});
