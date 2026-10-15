import type { Bot, BotEvent, ChatPreview, Message } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PENDING_SENDS_KEY } from "./lib/pending-sends";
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
const INSTAGRAM: Bot = {
  ...ROOT,
  id: "test-instagram",
  parentBotId: ROOT.id,
  name: "Instagram",
  task: "Plan a week of Instagram posts.",
};
const BLANK: Bot = { ...ROOT, id: "test-blank", parentBotId: ROOT.id, name: "Sub task" };
const FACEBOOK: Bot = {
  ...ROOT,
  id: "test-facebook",
  parentBotId: ROOT.id,
  name: "Facebook",
  task: "Research Facebook content ideas.",
};
const makePreview = (
  bot: Bot,
  status?: "running" | "done",
  run: Partial<NonNullable<ChatPreview["run"]>> = {},
): ChatPreview => ({
  botId: bot.id,
  message: null,
  run: status ? { id: `run-${bot.id}`, status, createdAt: ROOT.createdAt, ...run } : null,
  control: BOT_CONTROL,
});
const message = (botId: string): Message => ({
  id: `message-${botId}`,
  seq: 1,
  role: "bot",
  createdAt: ROOT.createdAt,
  blocks: [{ kind: "text", text: `History for ${botId}` }],
});

/** The account stream the test feeds by hand; frames queue until the stream asks. */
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
  stream = createTestStream();
  rpc.bots.list.mockResolvedValue({ bots: [ROOT, INSTAGRAM, FACEBOOK] });
  // A fresh copy per test: the workspace store reconciles bots in place, so a
  // rename in one test would otherwise rewrite the shared fixture.
  rpc.bots.createSession.mockResolvedValue({ bot: { ...BLANK } });
  rpc.chat.get.mockResolvedValue({ messages: [], cursor: 0, run: null, live: null });
  rpc.chat.previews.mockResolvedValue({
    previews: [ROOT, INSTAGRAM, FACEBOOK].map((bot) => makePreview(bot)),
  });
  rpc.chat.send.mockResolvedValue({ runId: "new-run" });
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (document as { visibilityState?: string }).visibilityState;
});

/** Lets chained async work (list → snapshot → status) settle. */
const settle = () => flush(10);

/** A durable event for one bot, applied by the store before this resolves. */
const emit = (botId: string, event: BotEvent) =>
  delivered(stream.push({ kind: "event", botId, event }));

/** The open conversation's transcript; the sidebar mirrors the same text, so queries scope here. */
const conversation = async (bot: Bot) =>
  within(await screen.findByRole("log", { name: `Conversation with ${bot.name}` }));

test("groups child tasks under their parent while the dashboard counts only root bots", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [INSTAGRAM, ROOT, FACEBOOK] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ROOT.name })).toBeTruthy();
  expect(rpc.chat.get).toHaveBeenCalledExactlyOnceWith({
    botId: ROOT.id,
    questions: true,
    marketingCards: true,
    appRequests: true,
  });
  const group = within(screen.getByRole("group", { name: "Scout tasks" }));
  expect(group.getByRole("button", { name: "Instagram task" })).toBeTruthy();
  expect(group.getByRole("button", { name: "Facebook task" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(await screen.findByRole("button", { name: "All bots (1)" })).toBeTruthy();
});

test("switches isolated histories and drafts without opening the computer or stopping another task", async () => {
  rpc.chat.get.mockImplementation(async ({ botId }: { botId: string }) => ({
    messages: [message(botId)],
    cursor: 1,
    run: null,
    live: null,
  }));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect((await conversation(ROOT)).getByText(`History for ${ROOT.id}`)).toBeTruthy();
  fireEvent.input(screen.getByRole("textbox", { name: `Message ${ROOT.name}` }), {
    target: { value: "Main draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Instagram task" }));
  expect((await conversation(INSTAGRAM)).getByText(`History for ${INSTAGRAM.id}`)).toBeTruthy();
  expect(screen.queryByRole("log", { name: `Conversation with ${ROOT.name}` })).toBeNull();
  const crumb = screen.getByRole("heading", { name: "Scout / Instagram" });
  // The breadcrumb shows the whole name; CSS cuts it only when the header runs out of room.
  const task = crumb.querySelector(".bot-session-breadcrumb > span");
  expect(task?.textContent).toBe("Instagram");
  expect(task?.getAttribute("title")).toBe("Instagram");
  fireEvent.input(screen.getByRole("textbox", { name: "Message Instagram" }), {
    target: { value: "Instagram draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Return to Scout" }));
  expect((await conversation(ROOT)).getByText(`History for ${ROOT.id}`)).toBeTruthy();
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Message ${ROOT.name}` }).value,
  ).toBe("Main draft");
  fireEvent.click(screen.getByRole("button", { name: "Instagram task" }));
  expect((await conversation(INSTAGRAM)).getByText(`History for ${INSTAGRAM.id}`)).toBeTruthy();
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Instagram" }).value,
  ).toBe("Instagram draft");
  expect(rpc.computer.status).toHaveBeenCalledWith({ botId: INSTAGRAM.id });
  expect(rpc.chat.stop).not.toHaveBeenCalled();
  expect(screen.queryByRole("complementary", { name: /computer/i })).toBeNull();
});

/** Sub task lives in the composer's + menu. */
async function openSubTask() {
  fireEvent.click(await screen.findByRole("button", { name: "Composer actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Sub task" }));
}

test("Sub task opens a blank conversation directly and only starts on explicit send", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [ROOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openSubTask();
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() =>
    expect(rpc.bots.createSession).toHaveBeenCalledExactlyOnceWith({
      botId: ROOT.id,
      clientNonce: expect.any(String),
    }),
  );
  expect(await screen.findByRole("heading", { name: "Scout / Sub task" })).toBeTruthy();
  const composer = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Sub task" });
  await waitFor(() => expect(document.activeElement).toBe(composer));
  expect(composer.value).toBe("");
  expect(rpc.chat.send).not.toHaveBeenCalled();
  expect(screen.queryByRole("navigation", { name: "Scout conversations" })).toBeNull();
  expect(screen.getByRole("button", { name: "Return to Scout" }).textContent).toBe("Parent");
  fireEvent.input(composer, { target: { value: "Plan Instagram content" } });
  // The accepted first message names its sub task without another list call.
  rpc.chat.send.mockResolvedValue({
    runId: "new-run",
    bot: { ...BLANK, name: "Plan Instagram content", task: "Plan Instagram content" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(rpc.chat.send).toHaveBeenCalledExactlyOnceWith(
      {
        botId: BLANK.id,
        text: "Plan Instagram content",
        clientNonce: expect.any(String),
        questions: true,
        marketingCards: true,
        appRequests: true,
        effort: "medium",
        autoApprove: false,
      },
      { signal: expect.any(AbortSignal) },
    ),
  );
  expect(
    await screen.findByRole("heading", { name: "Scout / Plan Instagram content" }),
  ).toBeTruthy();
  expect(rpc.bots.createSession).toHaveBeenCalledOnce();
  expect(rpc.bots.list).toHaveBeenCalledOnce();
});

test("a child opens a root sub task and retries a failed creation with the same nonce and intact draft", async () => {
  rpc.bots.createSession.mockRejectedValueOnce(new Error("Offline"));
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  const composer = await screen.findByRole("textbox", { name: "Message Instagram" });
  fireEvent.input(composer, { target: { value: "Keep this Instagram draft" } });
  await openSubTask();
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(rpc.bots.createSession).toHaveBeenCalledExactlyOnceWith({
    botId: ROOT.id,
    clientNonce: expect.any(String),
  });
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Instagram" }).value,
  ).toBe("Keep this Instagram draft");
  const firstInput = rpc.bots.createSession.mock.calls[0]![0];
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Scout / Sub task" });
  expect(rpc.bots.createSession).toHaveBeenNthCalledWith(2, firstInput);
  expect(rpc.chat.send).not.toHaveBeenCalled();
  fireEvent.input(screen.getByRole("textbox", { name: "Message Sub task" }), {
    target: { value: "Draft for the new thread" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Return to Scout" }));
  fireEvent.click(screen.getByRole("button", { name: "Instagram task" }));
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Instagram" }).value,
  ).toBe("Keep this Instagram draft");
  fireEvent.click(screen.getByRole("button", { name: "Open sub task" }));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Sub task" }).value).toBe(
    "Draft for the new thread",
  );
});

test("a slow session creation cannot steal focus or stop a concurrent task", async () => {
  let finish!: (result: { bot: Bot }) => void;
  rpc.bots.createSession.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  await openSubTask();
  fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
  const opening = screen.getByRole<HTMLButtonElement>("menuitem", { name: "Opening…" });
  expect(opening.disabled).toBe(true);
  fireEvent.click(opening);
  fireEvent.click(screen.getByRole("button", { name: "Facebook task" }));
  finish({ bot: BLANK });
  await settle();
  expect(screen.getByRole("heading", { name: "Scout / Facebook" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open sub task" })).toBeTruthy();
  expect(rpc.bots.createSession).toHaveBeenCalledOnce();
  expect(rpc.chat.stop).not.toHaveBeenCalled();
});

test("failed first send retains the existing blank session and restores its message for retry", async () => {
  // Refused before anything was stored: the words come back to the field.
  rpc.chat.send.mockRejectedValueOnce(new ORPCError("BAD_REQUEST", { status: 400 }));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openSubTask();
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message Sub task",
  });
  fireEvent.input(composer, { target: { value: "A new assignment" } });
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(composer.value).toBe("A new assignment"));
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(rpc.chat.send).toHaveBeenCalledTimes(2));
  expect(rpc.bots.createSession).toHaveBeenCalledOnce();
  expect(screen.getByRole("heading", { name: "Scout / Sub task" })).toBeTruthy();
});

test("a task whose send this tab kept across a reload is not put back in the field", async () => {
  sessionStorage.setItem(
    PENDING_SENDS_KEY,
    JSON.stringify({
      userId: HOME_PROPS.me.userId,
      sends: {
        [INSTAGRAM.id]: {
          nonce: "test-kept-nonce",
          text: INSTAGRAM.task,
          options: {},
          startedAt: 1,
          afterSeq: 0,
        },
      },
    }),
  );
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message Instagram",
  });
  await settle();
  expect(document.getElementById("composer-status")?.textContent).toBe("Sending…");
  expect(composer.value).toBe("");
  // A fresh task with nothing on its way still opens on its task.
  fireEvent.click(screen.getByRole("button", { name: "Facebook task" }));
  const other = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message Facebook",
  });
  await waitFor(() => expect(other.value).toBe(FACEBOOK.task));
});

test("skills stay attached to the root while schedule and chat remain task-scoped", async () => {
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: "Scout / Instagram" })).toBeTruthy();
  await waitFor(() => expect(rpc.skills.list).toHaveBeenCalledWith({ botId: ROOT.id }));
  expect(rpc.skills.list).not.toHaveBeenCalledWith({ botId: INSTAGRAM.id });
  expect(rpc.schedules.list).toHaveBeenCalledWith({ botId: INSTAGRAM.id });
  fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Use a skill" }));
  expect(await screen.findByRole("button", { name: "Back to chat" })).toBeTruthy();
  expect(rpc.skills.list).not.toHaveBeenCalledWith({ botId: INSTAGRAM.id });
});

test("tasks retain concurrent working states and a task's end arrives on the stream, not a poll", async () => {
  rpc.chat.previews.mockResolvedValue({
    previews: [
      makePreview(ROOT),
      makePreview(INSTAGRAM, "running"),
      makePreview(FACEBOOK, "running"),
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const group = within(await screen.findByRole("group", { name: "Scout tasks" }));
  await waitFor(() => expect(group.getAllByText("Working")).toHaveLength(2));
  expect(screen.getByText("2 tasks working")).toBeTruthy();

  // The previews answer seeded the rows once; the stream carries everything after.
  await emit(INSTAGRAM.id, {
    type: "run.completed",
    seq: 1,
    runId: `run-${INSTAGRAM.id}`,
    outcome: "achieved",
    reason: "reply",
  });
  expect(group.getAllByText("Working")).toHaveLength(1);
  expect(group.getByText("Done")).toBeTruthy();
  expect(screen.getByText("1 task working")).toBeTruthy();
  expect(rpc.chat.previews).toHaveBeenCalledOnce();
});

test("a task row says Done only for a run that achieved its task, and why one fell short", async () => {
  rpc.chat.previews.mockResolvedValue({
    previews: [makePreview(ROOT), makePreview(INSTAGRAM, "running"), makePreview(FACEBOOK, "done")],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const group = within(await screen.findByRole("group", { name: "Scout tasks" }));
  const state = (bot: Bot) =>
    group
      .getByRole("button", { name: `${bot.name} task` })
      .querySelector(".bot-session-state") as HTMLElement;
  const row = (bot: Bot) => group.getByRole("button", { name: `${bot.name} task` });
  await waitFor(() => expect(state(INSTAGRAM).textContent).toBe("Working"));
  // A run from before outcomes finished; nobody said it achieved anything.
  expect(state(FACEBOOK).textContent).toBe("Finished");
  expect(state(FACEBOOK).hasAttribute("title")).toBe(false);

  const runId = `run-${INSTAGRAM.id}`;
  await emit(INSTAGRAM.id, {
    type: "run.completed",
    seq: 1,
    runId,
    outcome: "incomplete",
    reason: "budget_exhausted",
  });
  expect(state(INSTAGRAM).textContent).toBe("Incomplete");
  expect(state(INSTAGRAM).title).toBe("Step limit reached");
  // The title is mouse-only; keyboard and screen-reader users hear the reason with the word.
  expect(row(INSTAGRAM).getAttribute("aria-description")).toBe("Incomplete. Step limit reached");

  await emit(INSTAGRAM.id, { type: "run.started", seq: 2, runId: "run-older-server" });
  await emit(INSTAGRAM.id, { type: "run.completed", seq: 3, runId: "run-older-server" });
  expect(state(INSTAGRAM).textContent).toBe("Finished");
  expect(state(INSTAGRAM).hasAttribute("title")).toBe(false);

  await emit(INSTAGRAM.id, { type: "run.started", seq: 4, runId: "run-restarted" });
  await emit(INSTAGRAM.id, {
    type: "run.cancelled",
    seq: 5,
    runId: "run-restarted",
    outcome: "incomplete",
    reason: "process_restart",
  });
  expect(state(INSTAGRAM).textContent).toBe("Incomplete");
  expect(state(INSTAGRAM).title).toBe("Interrupted by a restart");

  // A scheduled human check: the reply has no card, its own run says it waits on the owner.
  await emit(INSTAGRAM.id, { type: "run.started", seq: 6, runId: "run-check" });
  await emit(INSTAGRAM.id, {
    type: "message.created",
    seq: 7,
    message: {
      ...message(INSTAGRAM.id),
      id: "message-check",
      seq: 7,
      runId: "run-check",
    },
  });
  await emit(INSTAGRAM.id, {
    type: "run.completed",
    seq: 8,
    runId: "run-check",
    outcome: "awaiting_input",
    reason: "human_check",
  });
  expect(state(INSTAGRAM).textContent).toBe("Needs you");
  expect(state(INSTAGRAM).title).toBe("Waiting for you");
});

test("a sub task the owner asked to stop reads Stopping", async () => {
  rpc.chat.previews.mockResolvedValue({
    previews: [
      makePreview(ROOT),
      makePreview(INSTAGRAM, "running", { stopRequestedAt: "2026-01-01T00:00:05.000Z" }),
      makePreview(FACEBOOK, "running"),
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const group = within(await screen.findByRole("group", { name: "Scout tasks" }));
  const state = (bot: Bot) =>
    group
      .getByRole("button", { name: `${bot.name} task` })
      .querySelector(".bot-session-state") as HTMLElement;
  const row = (bot: Bot) => group.getByRole("button", { name: `${bot.name} task` });
  await waitFor(() => expect(state(INSTAGRAM).textContent).toBe("Stopping"));
  expect(row(INSTAGRAM).getAttribute("aria-description")).toBe("Stopping");
  expect(state(FACEBOOK).textContent).toBe("Working");
  // Still under way until it settles: it counts among the working tasks.
  expect(screen.getByText("2 tasks working")).toBeTruthy();

  // A run under way before this window loaded never streams its run.started: the server's
  // mark alone moves the row the same way (a parent's stop marks its sub tasks like this).
  await emit(FACEBOOK.id, { type: "run.stopping", seq: 1, runId: `run-${FACEBOOK.id}` });
  expect(state(FACEBOOK).textContent).toBe("Stopping");
  expect(row(FACEBOOK).getAttribute("aria-description")).toBe("Stopping");

  await emit(INSTAGRAM.id, {
    type: "run.cancelled",
    seq: 1,
    runId: `run-${INSTAGRAM.id}`,
    outcome: "stopped",
    reason: "owner_stop",
  });
  expect(state(INSTAGRAM).textContent).toBe("Stopped");
  expect(screen.getByText("1 task working")).toBeTruthy();
  // Rows only read the mark; nothing here asked anything to stop.
  expect(rpc.chat.stop).not.toHaveBeenCalled();
});

test("a sub task spawned by a running bot appears under its parent from a bot frame", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [ROOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ROOT.name })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Scout tasks" })).toBeNull();

  await delivered(stream.push({ kind: "bot", bot: INSTAGRAM }));
  const group = within(screen.getByRole("group", { name: "Scout tasks" }));
  expect(group.getByRole("button", { name: "Instagram task" })).toBeTruthy();
  await emit(INSTAGRAM.id, { type: "run.started", seq: 1, runId: `run-${INSTAGRAM.id}` });
  expect(group.getByText("Working")).toBeTruthy();
  expect(screen.getByText("1 task working")).toBeTruthy();
  expect(rpc.bots.list).toHaveBeenCalledOnce();

  // The task is a conversation of its own.
  fireEvent.click(group.getByRole("button", { name: "Instagram task" }));
  expect(await screen.findByRole("heading", { name: "Scout / Instagram" })).toBeTruthy();
  expect(rpc.chat.get).toHaveBeenLastCalledWith({
    botId: INSTAGRAM.id,
    questions: true,
    marketingCards: true,
    appRequests: true,
  });
});

test("an event for a task in the background lands in its own chat, never the open one", async () => {
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: "Scout / Instagram" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Facebook task" }));
  expect(await screen.findByRole("heading", { name: "Scout / Facebook" })).toBeTruthy();

  await emit(INSTAGRAM.id, { type: "message.created", seq: 2, message: message(INSTAGRAM.id) });
  expect(screen.queryByText(`History for ${INSTAGRAM.id}`)).toBeNull();
  expect(screen.getByRole("heading", { name: "Scout / Facebook" })).toBeTruthy();
  expect(rpc.chat.stop).not.toHaveBeenCalled();

  // Back on the task, what streamed in while it was in the background is there.
  fireEvent.click(screen.getByRole("button", { name: "Instagram task" }));
  expect((await conversation(INSTAGRAM)).getByText(`History for ${INSTAGRAM.id}`)).toBeTruthy();
});

test("task chat opens shared agent resources from Connect apps and chat options", async () => {
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: "Scout / Instagram" });
  fireEvent.click(screen.getByRole("button", { name: "Connect apps" }));
  fireEvent.click(screen.getByRole("button", { name: "Manage Agent email" }));
  await screen.findByText("AgentMail needs to be configured for this workspace.");
  expect(rpc.agentMail.get).toHaveBeenCalledExactlyOnceWith();
  expect(screen.queryByRole("dialog", { name: "Connect apps" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Instagram task" }));
  fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
  fireEvent.click(screen.getByRole("button", { name: "Open workspace mailbox" }));
  await screen.findByText("AgentMail needs to be configured for this workspace.");
  expect(rpc.agentMail.get).toHaveBeenLastCalledWith();
  expect(rpc.computer.start).not.toHaveBeenCalled();
});

test("Mailbox lives in the rail and the computer panel carries no account", async () => {
  rpc.agentCards.status.mockResolvedValue({
    available: true,
    mode: "production",
    connected: true,
    setupConfigured: false,
    onboardingStatus: null,
  });
  rpc.agentCards.list.mockResolvedValue({
    cards: [
      {
        id: "test-shared-card",
        last4: "4242",
        expiry: null,
        limitCents: 10000,
        balanceCents: 6400,
        status: "open",
        type: "multi_use",
        assignedBotIds: [ROOT.id],
        testMode: false,
      },
    ],
  });
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: "Scout / Instagram" });
  const navigation = within(screen.getByRole("navigation", { name: "Workspace tools" }));
  await navigation.findByRole("button", { name: "Schedule 0" });
  const labels = navigation
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
  expect(labels).toEqual([
    "Hush workspace assistant",
    "Home",
    "Teams",
    "Schedule 0",
    "Spaces",
    "Mailbox",
    "Settings",
  ]);
  expect(screen.queryByRole("region", { name: "Scout account" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open workspace cards" })).toBeNull();
  fireEvent.click(navigation.getByRole("button", { name: "Mailbox" }));
  await screen.findByText("AgentMail needs to be configured for this workspace.");
  expect(rpc.agentMail.get).toHaveBeenCalledExactlyOnceWith();
  fireEvent.click(screen.getByRole("button", { name: "Instagram task" }));
  fireEvent.click(screen.getByRole("button", { name: `${ROOT.name}’s computer` }));
  const panel = within(await screen.findByRole("complementary", { name: "Computer" }));
  expect(panel.queryByRole("region", { name: "Scout account" })).toBeNull();
  expect(panel.queryByText("$64.00")).toBeNull();
  expect(panel.queryByRole("button", { name: /Mailbox/ })).toBeNull();
});

test("workspace Mailbox remains available without any bots", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const mailbox = screen.getByRole<HTMLButtonElement>("button", { name: "Mailbox" });
  expect(mailbox.disabled).toBe(false);
  fireEvent.click(mailbox);
  await screen.findByRole("region", { name: "Workspace mailbox" });
  await screen.findByText("AgentMail needs to be configured for this workspace.");
  expect(rpc.agentMail.get).toHaveBeenCalledExactlyOnceWith();
  expect(rpc.computer.start).not.toHaveBeenCalled();
});
