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
  bots: { list: vi.fn(), createSession: vi.fn(), archive: vi.fn(), restore: vi.fn() },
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
const PINTEREST: Bot = {
  ...ROOT,
  id: "test-pinterest",
  parentBotId: ROOT.id,
  name: "Pinterest",
  task: "Collect Pinterest board ideas.",
};
/** A shelved copy: the store reconciles bots in place, so fixtures are never handed over as they are. */
const archived = (bot: Bot): Bot => ({ ...bot, archivedAt: "2026-01-02T00:00:00.000Z" });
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
  expect(screen.queryByRole("heading", { name: ROOT.name })).toBeNull();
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

  // A reply after a failed tool call: never Done, and the reason reaches every reader.
  await emit(INSTAGRAM.id, { type: "run.started", seq: 9, runId: "run-failed-tool" });
  await emit(INSTAGRAM.id, {
    type: "message.created",
    seq: 10,
    message: {
      ...message(INSTAGRAM.id),
      id: "message-failed-tool",
      seq: 10,
      runId: "run-failed-tool",
    },
  });
  await emit(INSTAGRAM.id, {
    type: "run.completed",
    seq: 11,
    runId: "run-failed-tool",
    outcome: "incomplete",
    reason: "unverified",
  });
  expect(state(INSTAGRAM).textContent).toBe("Incomplete");
  expect(state(INSTAGRAM).title).toBe("Not verified");
  expect(row(INSTAGRAM).getAttribute("aria-description")).toBe("Incomplete. Not verified");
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

/** The sub task bar over the stage, found by its words. */
const sessionAlert = async (words: string) =>
  (await screen.findByText(words)).closest<HTMLElement>(".sub-task-error") as HTMLElement;

test("an archived task waits behind a collapsed Archived toggle, never working, and restores from its row", async () => {
  rpc.bots.list.mockResolvedValue({
    bots: [{ ...ROOT }, { ...INSTAGRAM }, { ...FACEBOOK }, archived(PINTEREST)],
  });
  // The server's previews leave archived tasks out.
  rpc.chat.previews.mockResolvedValue({
    previews: [makePreview(ROOT), makePreview(INSTAGRAM, "running"), makePreview(FACEBOOK)],
  });
  rpc.bots.restore.mockResolvedValue({ bot: { ...PINTEREST } });
  rpc.bots.archive.mockResolvedValue({ bot: archived(PINTEREST) });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const open = within(await screen.findByRole("group", { name: "Scout tasks" }));
  await waitFor(() => expect(open.getByText("Working")).toBeTruthy());
  expect(open.queryByRole("button", { name: "Pinterest task" })).toBeNull();
  // A stray run on the shelved task: its row shows it, but only open tasks count toward the
  // parent's work.
  await emit(PINTEREST.id, { type: "run.started", seq: 1, runId: `run-${PINTEREST.id}` });
  expect(screen.getByText("1 task working")).toBeTruthy();

  const toggle = screen.getByRole("button", { name: "Archived 1" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const shelfList = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
  expect(shelfList?.hidden).toBe(true);
  expect(screen.queryByRole("group", { name: "Scout archived tasks" })).toBeNull();

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(shelfList?.hidden).toBe(false);
  const shelf = within(screen.getByRole("group", { name: "Scout archived tasks" }));
  const row = shelf.getByRole("button", { name: "Pinterest task" });
  expect(row.hasAttribute("aria-description")).toBe(false);
  expect(row.querySelector(".task-state-dot")?.hasAttribute("data-running")).toBe(true);
  // A shelved row shows no state word, as it carries no description.
  expect(row.querySelector(".bot-session-state")?.hasAttribute("data-idle")).toBe(true);
  // A shelved row restores; it offers no Archive.
  expect(shelf.queryByRole("button", { name: "Archive Pinterest" })).toBeNull();
  const restore = shelf.getByRole("button", { name: "Restore Pinterest" });
  expect(restore.title).toBe("Restore");
  // Stopped, it still shows no word.
  await emit(PINTEREST.id, {
    type: "run.cancelled",
    seq: 2,
    runId: `run-${PINTEREST.id}`,
    outcome: "stopped",
    reason: "owner_stop",
  });
  expect(row.querySelector(".task-state-dot")?.hasAttribute("data-running")).toBe(false);
  expect(row.querySelector(".bot-session-state")?.hasAttribute("data-idle")).toBe(true);

  restore.focus();
  fireEvent.click(restore);
  await waitFor(() => expect(open.getByRole("button", { name: "Pinterest task" })).toBeTruthy());
  expect(rpc.bots.restore).toHaveBeenCalledExactlyOnceWith({ botId: PINTEREST.id });
  expect(screen.queryByRole("button", { name: /^Archived/ })).toBeNull();
  // The pressed button went with its row: focus follows the task to its restored row.
  await waitFor(() =>
    expect(document.activeElement).toBe(open.getByRole("button", { name: "Pinterest task" })),
  );
  const archive = open.getByRole("button", { name: "Archive Pinterest" });
  // Restoring from the row leaves the open chat where it was, and sends nothing.
  expect(screen.getByRole("heading", { name: ROOT.name })).toBeTruthy();
  expect(rpc.chat.send).not.toHaveBeenCalled();
  expect(rpc.bots.list).toHaveBeenCalledOnce();

  // Shelved again from its row: focus lands on the parent's Archived toggle.
  archive.focus();
  fireEvent.click(archive);
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Archived 1" })),
  );
  expect(rpc.bots.archive).toHaveBeenCalledExactlyOnceWith({ botId: PINTEREST.id });
});

test("an archived chat opens from its id read-only with Restore, and a full parent says so with Try again", async () => {
  rpc.bots.list.mockResolvedValue({
    bots: [{ ...ROOT }, { ...INSTAGRAM }, { ...FACEBOOK }, archived(PINTEREST)],
  });
  rpc.chat.get.mockImplementation(async ({ botId }: { botId: string }) => ({
    messages: [message(botId)],
    cursor: 1,
    run: null,
    live: null,
  }));
  rpc.bots.restore
    .mockRejectedValueOnce(
      new ORPCError("LIMIT_REACHED", { status: 409, data: { limit: "sessions" } }),
    )
    .mockResolvedValueOnce({ bot: { ...PINTEREST } });
  render(() => <Home {...HOME_PROPS} initialBotId={PINTEREST.id} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: "Scout / Pinterest" })).toBeTruthy();
  expect((await conversation(PINTEREST)).getByText(`History for ${PINTEREST.id}`)).toBeTruthy();
  // Its group opens on its own while it is the open chat; the row carries no status words.
  const toggle = screen.getByRole("button", { name: "Archived 1" });
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  const row = within(screen.getByRole("group", { name: "Scout archived tasks" })).getByRole(
    "button",
    { name: "Pinterest task" },
  );
  expect(row.getAttribute("aria-current")).toBe("page");
  expect(row.hasAttribute("aria-description")).toBe(false);
  // Collapsed by the owner, it stays collapsed while other tasks are shelved.
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await delivered(stream.push({ kind: "bot", bot: archived(FACEBOOK) }));
  expect(toggle.textContent).toBe("Archived 2");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const composer = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Pinterest" });
  expect(composer.readOnly).toBe(true);
  expect(document.getElementById("composer-status")?.textContent).toBe("Archived.");

  // The parent is full: the bar says what to do, and Try again asks once more.
  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  const bar = await sessionAlert("This bot has reached its sub task limit. Archive a task first.");
  expect(bar.getAttribute("role")).toBe("alert");
  expect(rpc.bots.restore).toHaveBeenCalledExactlyOnceWith({ botId: PINTEREST.id });
  expect(composer.readOnly).toBe(true);

  fireEvent.click(within(bar).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(composer.readOnly).toBe(false));
  expect(rpc.bots.restore).toHaveBeenCalledTimes(2);
  expect(rpc.bots.restore).toHaveBeenLastCalledWith({ botId: PINTEREST.id });
  expect(screen.queryByText("This bot has reached its sub task limit. Archive a task first.")).toBe(
    null,
  );
  expect(document.getElementById("composer-status")?.textContent).toBe("");
  expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  expect(
    within(screen.getByRole("group", { name: "Scout tasks" })).getByRole("button", {
      name: "Pinterest task",
    }),
  ).toBeTruthy();
  expect(rpc.chat.send).not.toHaveBeenCalled();
});

test("Archive is hidden on a working task, a run under way asks to stop first, and the bar clears once archived", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [{ ...ROOT }, { ...INSTAGRAM }, { ...FACEBOOK }] });
  rpc.chat.previews.mockResolvedValue({
    previews: [makePreview(ROOT), makePreview(INSTAGRAM, "running"), makePreview(FACEBOOK, "done")],
  });
  rpc.bots.archive
    .mockRejectedValueOnce(new ORPCError("RUN_ACTIVE", { status: 409, message: "A run is active" }))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ bot: archived(FACEBOOK) });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const open = within(await screen.findByRole("group", { name: "Scout tasks" }));
  await waitFor(() => expect(open.getByText("Working")).toBeTruthy());
  expect(open.queryByRole("button", { name: "Archive Instagram" })).toBeNull();
  const archive = open.getByRole("button", { name: "Archive Facebook" });
  expect(archive.title).toBe("Archive");

  // A run started meanwhile: nothing is stopped here, the owner is asked to stop it first.
  fireEvent.click(archive);
  const busy = await sessionAlert("Stop this task before archiving it.");
  expect(busy.getAttribute("role")).toBe("alert");
  expect(rpc.bots.archive).toHaveBeenCalledExactlyOnceWith({ botId: FACEBOOK.id });
  expect(rpc.chat.stop).not.toHaveBeenCalled();
  expect(open.getByRole("button", { name: "Facebook task" })).toBeTruthy();

  fireEvent.click(within(busy).getByRole("button", { name: "Try again" }));
  const failed = await sessionAlert("Couldn’t archive. Try again.");
  expect(rpc.bots.archive).toHaveBeenCalledTimes(2);

  fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(open.queryByRole("button", { name: "Facebook task" })).toBeNull());
  expect(rpc.bots.archive).toHaveBeenCalledTimes(3);
  expect(rpc.bots.archive).toHaveBeenLastCalledWith({ botId: FACEBOOK.id });
  expect(screen.queryByText("Couldn’t archive. Try again.")).toBeNull();
  expect(screen.queryByText("Stop this task before archiving it.")).toBeNull();
  const toggle = screen.getByRole("button", { name: "Archived 1" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  // This tab still holds its finished preview, yet the shelved row shows no word.
  fireEvent.click(toggle);
  const shelved = within(screen.getByRole("group", { name: "Scout archived tasks" })).getByRole(
    "button",
    { name: "Facebook task" },
  );
  expect(shelved.querySelector(".bot-session-state")?.textContent).toBe("Finished");
  expect(shelved.querySelector(".bot-session-state")?.hasAttribute("data-idle")).toBe(true);

  // The working task offers Archive once its run has ended.
  await emit(INSTAGRAM.id, {
    type: "run.completed",
    seq: 1,
    runId: `run-${INSTAGRAM.id}`,
    outcome: "achieved",
    reason: "reply",
  });
  expect(open.getByRole("button", { name: "Archive Instagram" })).toBeTruthy();
  expect(rpc.chat.stop).not.toHaveBeenCalled();
});

test("a send refused as ARCHIVED refetches the list, keeps the pending send, and sends it unchanged after Restore", async () => {
  rpc.bots.list
    .mockResolvedValueOnce({ bots: [{ ...ROOT }, { ...INSTAGRAM }, { ...FACEBOOK }] })
    .mockResolvedValue({ bots: [{ ...ROOT }, archived(INSTAGRAM), { ...FACEBOOK }] });
  rpc.chat.get.mockImplementation(async ({ botId }: { botId: string }) => ({
    messages: [message(botId)],
    cursor: 1,
    run: null,
    live: null,
  }));
  rpc.chat.send.mockRejectedValueOnce(
    new ORPCError("ARCHIVED", { status: 409, message: "Task archived" }),
  );
  rpc.bots.restore.mockResolvedValue({ bot: { ...INSTAGRAM } });
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  expect((await conversation(INSTAGRAM)).getByText(`History for ${INSTAGRAM.id}`)).toBeTruthy();
  const composer = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Instagram" });
  const status = () => document.getElementById("composer-status")?.textContent;
  fireEvent.input(composer, { target: { value: "Add three captions." } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);

  // Archived in another window: the list is read again and says so.
  await waitFor(() => expect(rpc.bots.list).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(status()).toBe("Archived."));
  expect(composer.readOnly).toBe(true);
  expect(composer.value).toBe("");
  expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByText("Something went wrong.")).toBeNull();
  expect(rpc.chat.send).toHaveBeenCalledOnce();
  const first = rpc.chat.send.mock.calls[0]?.[0];
  const kept = JSON.parse(sessionStorage.getItem(PENDING_SENDS_KEY) ?? "null");
  expect(kept?.sends?.[INSTAGRAM.id]).toMatchObject({
    nonce: first.clientNonce,
    text: "Add three captions.",
  });

  // Restored: the kept send goes out once, under the same nonce, and settles.
  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(rpc.chat.send).toHaveBeenCalledTimes(2));
  expect(rpc.bots.restore).toHaveBeenCalledExactlyOnceWith({ botId: INSTAGRAM.id });
  expect(rpc.chat.send.mock.calls[1]?.[0]).toEqual(first);
  await waitFor(() => expect(sessionStorage.getItem(PENDING_SENDS_KEY)).toBeNull());
  expect(composer.readOnly).toBe(false);
  expect(status()).toBe("");
  expect(rpc.bots.list).toHaveBeenCalledTimes(2);
});

test("a task restored without being opened says how its last run ended", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [{ ...ROOT }, { ...INSTAGRAM }, archived(PINTEREST)] });
  // The previews leave archived tasks out; read again once it is restored, they carry it.
  rpc.chat.previews
    .mockResolvedValueOnce({ previews: [makePreview(ROOT), makePreview(INSTAGRAM)] })
    .mockResolvedValue({
      previews: [
        makePreview(ROOT),
        makePreview(INSTAGRAM),
        makePreview(PINTEREST, "done", { outcome: "incomplete", reason: "unverified" }),
      ],
    });
  rpc.bots.restore.mockResolvedValue({ bot: { ...PINTEREST } });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Archived 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Restore Pinterest" }));

  const row = () =>
    within(screen.getByRole("group", { name: "Scout tasks" })).getByRole("button", {
      name: "Pinterest task",
    });
  await waitFor(() =>
    expect(row().querySelector(".bot-session-state")?.textContent).toBe("Incomplete"),
  );
  expect(row().getAttribute("aria-description")).toBe("Incomplete. Not verified");
  expect(rpc.chat.previews).toHaveBeenCalledTimes(2);
  expect(rpc.chat.get).not.toHaveBeenCalledWith(expect.objectContaining({ botId: PINTEREST.id }));
});

test("a reconnect reads the bot list again, so an archive made elsewhere meanwhile shows", async () => {
  rpc.bots.list
    .mockResolvedValueOnce({ bots: [{ ...ROOT }, { ...INSTAGRAM }, { ...FACEBOOK }] })
    .mockResolvedValue({ bots: [{ ...ROOT }, { ...INSTAGRAM }, archived(FACEBOOK)] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const open = within(await screen.findByRole("group", { name: "Scout tasks" }));
  await delivered(stream.push({ kind: "connected" }));
  expect(open.getByRole("button", { name: "Facebook task" })).toBeTruthy();
  expect(rpc.bots.list).toHaveBeenCalledOnce();

  // Connected again after a drop: bot frames missed meanwhile are only in the list.
  await delivered(stream.push({ kind: "connected" }));
  await waitFor(() => expect(rpc.bots.list).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(open.queryByRole("button", { name: "Facebook task" })).toBeNull());
  expect(screen.getByRole("button", { name: "Archived 1" })).toBeTruthy();
  expect(open.getByRole("button", { name: "Instagram task" })).toBeTruthy();
});

test("a list read again on reconnect leaves the overview open", async () => {
  rpc.bots.list
    .mockResolvedValueOnce({ bots: [{ ...ROOT }, { ...INSTAGRAM }, { ...FACEBOOK }] })
    .mockResolvedValue({ bots: [{ ...ROOT }, { ...INSTAGRAM }, archived(FACEBOOK)] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ROOT.name })).toBeTruthy();
  await delivered(stream.push({ kind: "connected" }));
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(await screen.findByRole("button", { name: "All bots (1)" })).toBeTruthy();

  // Only the first list picks a chat: the one read again reconciles the bots and nothing else.
  await delivered(stream.push({ kind: "connected" }));
  await waitFor(() => expect(rpc.bots.list).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "Archived 1" })).toBeTruthy());
  expect(screen.getByRole("button", { name: "All bots (1)" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: ROOT.name })).toBeNull();
});

test("a list read again that fails leaves the bots on screen, with no failure said", async () => {
  rpc.bots.list
    .mockResolvedValueOnce({ bots: [{ ...ROOT }, { ...INSTAGRAM }, { ...FACEBOOK }] })
    .mockRejectedValue(new TypeError("Failed to fetch"));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ROOT.name })).toBeTruthy();
  await delivered(stream.push({ kind: "connected" }));
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(await screen.findByRole("button", { name: "All bots (1)" })).toBeTruthy();

  await delivered(stream.push({ kind: "connected" }));
  await waitFor(() => expect(rpc.bots.list).toHaveBeenCalledTimes(2));
  await settle();
  expect(screen.queryByText("Couldn’t load your bots. Reload to try again.")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "All bots (1)" })).toBeTruthy();
  const open = within(screen.getByRole("group", { name: "Scout tasks" }));
  expect(open.getByRole("button", { name: "Facebook task" })).toBeTruthy();
});

test("Archive and Restore refused on a row under another parent open that task, so the bar is seen", async () => {
  const WRITER: Bot = { ...ROOT, id: "test-writer", name: "Writer" };
  rpc.bots.list.mockResolvedValue({
    bots: [{ ...ROOT }, { ...WRITER }, { ...INSTAGRAM }, { ...FACEBOOK }, archived(PINTEREST)],
  });
  rpc.bots.restore.mockRejectedValue(
    new ORPCError("LIMIT_REACHED", { status: 409, data: { limit: "sessions" } }),
  );
  rpc.bots.archive.mockRejectedValue(
    new ORPCError("RUN_ACTIVE", { status: 409, message: "A run is active" }),
  );
  render(() => <Home {...HOME_PROPS} initialBotId={WRITER.id} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: WRITER.name })).toBeTruthy();

  // Writer's chat is open; the row acted on is Scout's: its task opens with the reason.
  fireEvent.click(screen.getByRole("button", { name: "Archived 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Restore Pinterest" }));
  const full = await sessionAlert("This bot has reached its sub task limit. Archive a task first.");
  expect(full.getAttribute("role")).toBe("alert");
  expect(screen.getByRole("heading", { name: "Scout / Pinterest" })).toBeTruthy();
  expect(rpc.bots.restore).toHaveBeenCalledExactlyOnceWith({ botId: PINTEREST.id });

  // From the overview too; the new refusal replaces the earlier one about Scout's tasks.
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(await screen.findByRole("button", { name: "All bots (2)" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Archive Facebook" }));
  const busy = await sessionAlert("Stop this task before archiving it.");
  expect(busy.getAttribute("role")).toBe("alert");
  expect(screen.getByRole("heading", { name: "Scout / Facebook" })).toBeTruthy();
  expect(
    screen.queryByText("This bot has reached its sub task limit. Archive a task first."),
  ).toBeNull();
  expect(rpc.bots.archive).toHaveBeenCalledExactlyOnceWith({ botId: FACEBOOK.id });
  expect(rpc.chat.stop).not.toHaveBeenCalled();
});

test("an archived chat answers nothing: its question card is disabled, and an empty one offers no starters", async () => {
  rpc.bots.list.mockResolvedValue({
    bots: [{ ...ROOT }, { ...INSTAGRAM }, archived(FACEBOOK), archived(PINTEREST)],
  });
  rpc.chat.get.mockImplementation(async ({ botId }: { botId: string }) =>
    botId === PINTEREST.id
      ? {
          messages: [
            {
              ...message(botId),
              blocks: [
                { kind: "text", text: `History for ${botId}` },
                {
                  kind: "question",
                  id: "test-question",
                  question: "Which boards first?",
                  options: [{ label: "Recipes" }, { label: "Travel" }],
                },
              ],
            },
          ],
          cursor: 1,
          run: null,
          live: null,
        }
      : { messages: [], cursor: 0, run: null, live: null },
  );
  render(() => <Home {...HOME_PROPS} initialBotId={PINTEREST.id} onSignOut={() => {}} />);
  const log = await conversation(PINTEREST);
  const question = within(log.getByRole("radiogroup", { name: "Which boards first?" }));
  const recipes = question.getByRole("radio", { name: "Recipes" });
  expect(recipes.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(recipes);
  await settle();
  expect(recipes.getAttribute("aria-checked")).toBe("false");
  expect(rpc.chat.send).not.toHaveBeenCalled();

  // An open task with nothing said yet offers starters; a shelved one does not.
  fireEvent.click(screen.getByRole("button", { name: "Instagram task" }));
  await screen.findByRole("heading", { name: "Scout / Instagram" });
  expect(await screen.findByRole("region", { name: "Conversation starters" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Facebook task" }));
  await screen.findByRole("heading", { name: "Scout / Facebook" });
  await settle();
  expect(document.getElementById("composer-status")?.textContent).toBe("Archived.");
  expect(screen.queryByRole("region", { name: "Conversation starters" })).toBeNull();
  expect(rpc.chat.send).not.toHaveBeenCalled();
});

test("a send deferred as ARCHIVED goes out when the task is restored elsewhere, or after an attempt the restore overtook", async () => {
  rpc.bots.list
    .mockResolvedValueOnce({ bots: [{ ...ROOT }, { ...INSTAGRAM }, { ...FACEBOOK }] })
    .mockResolvedValue({ bots: [{ ...ROOT }, archived(INSTAGRAM), { ...FACEBOOK }] });
  rpc.chat.get.mockImplementation(async ({ botId }: { botId: string }) => ({
    messages: [message(botId)],
    cursor: 1,
    run: null,
    live: null,
  }));
  const refusal = () => new ORPCError("ARCHIVED", { status: 409, message: "Task archived" });
  let refuseHeld: (error: unknown) => void = () => {};
  rpc.chat.send
    .mockRejectedValueOnce(refusal())
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuseHeld = reject;
        }),
    )
    .mockRejectedValueOnce(refusal());
  rpc.bots.restore.mockResolvedValue({ bot: { ...INSTAGRAM } });
  render(() => <Home {...HOME_PROPS} initialBotId={INSTAGRAM.id} onSignOut={() => {}} />);
  expect((await conversation(INSTAGRAM)).getByText(`History for ${INSTAGRAM.id}`)).toBeTruthy();
  await delivered(stream.push({ kind: "connected" }));
  const composer = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Instagram" });
  const status = () => document.getElementById("composer-status")?.textContent;
  fireEvent.input(composer, { target: { value: "Add three captions." } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await waitFor(() => expect(status()).toBe("Archived."));
  const first = rpc.chat.send.mock.calls[0]?.[0];

  // A reconnect tries the send once more and that attempt is still out when Restore lands here:
  // the attempt meets the archive, and the send goes again right after it.
  await delivered(stream.push({ kind: "connected" }));
  await waitFor(() => expect(rpc.chat.send).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(rpc.bots.list).toHaveBeenCalledTimes(3));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(composer.readOnly).toBe(false));
  expect(rpc.chat.send).toHaveBeenCalledTimes(2);
  refuseHeld(refusal());
  await waitFor(() => expect(rpc.chat.send).toHaveBeenCalledTimes(3));
  expect(rpc.chat.send.mock.calls[2]?.[0]).toEqual(first);

  // That one met an archive made in another window; the restore there reaches this tab as a
  // bot frame only, and the send goes out unchanged.
  await waitFor(() => expect(rpc.bots.list).toHaveBeenCalledTimes(5));
  await settle();
  expect(status()).toBe("Archived.");
  await delivered(stream.push({ kind: "bot", bot: { ...INSTAGRAM } }));
  await waitFor(() => expect(rpc.chat.send).toHaveBeenCalledTimes(4));
  expect(rpc.chat.send.mock.calls[3]?.[0]).toEqual(first);
  await waitFor(() => expect(sessionStorage.getItem(PENDING_SENDS_KEY)).toBeNull());
  expect(composer.readOnly).toBe(false);
  expect(status()).toBe("");
});
