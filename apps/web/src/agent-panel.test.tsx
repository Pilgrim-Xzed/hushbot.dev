import type { Bot, ComputerState, Message, Run } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { AgentPanel, LocalComputerDialog, WorkspaceConnectionDialog } from "./AgentPanel";
import { ACTIVITY_DWELL_MS } from "./ChatThread";
import { ChatTopbar } from "./ChatTopbar";
import type { BotChat } from "./lib/workspace-store";
import { emptyBotChat } from "./lib/workspace-store";
import { renderWithProps } from "./test-solid";

const BOT: Bot = {
  id: "test-agent",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};

/** A loaded chat, as `chat.get` leaves it. */
function loadedChat(snapshot: { messages: Message[]; cursor: number; run: Run | null }): BotChat {
  return { ...emptyBotChat(), ...snapshot, loaded: true };
}

function emptyChat(computer: ComputerState = "unavailable"): BotChat {
  return { ...loadedChat({ messages: [], cursor: 0, run: null }), computer };
}

function actions() {
  return { onCall: vi.fn(), onSlack: vi.fn(), onComputer: vi.fn(), onClose: vi.fn() };
}

const CMO: Bot = {
  ...BOT,
  id: "test-cmo",
  name: "CMO",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "test-marketing-space",
};

function topbarProps(bot: Bot, parent: Bot) {
  return {
    bot,
    parent,
    chat: emptyChat(),
    system: null,
    stageView: "chat" as const,
    sessionCreating: false,
    optionsOpen: true,
    optionsId: "test-chat-options",
    computerOpen: false,
    computerId: "test-computer",
    onToggleComputer: vi.fn(),
    hostAvailable: false,
    localLabel: "This computer",
    locked: false,
    onParent: vi.fn(),
    onRename: vi.fn(),
    onCreateTask: vi.fn(),
    onToggleOptions: vi.fn(),
    onCloseOptions: vi.fn(),
    onCall: vi.fn(),
    onSlack: vi.fn(),
    onResources: vi.fn(),
    onTemplateSpace: vi.fn(),
    onRetryTemplateSetup: vi.fn(),
    onComputer: vi.fn(),
    onOpenLocalComputer: vi.fn(),
    onAllowLocal: vi.fn(),
    onRevokeLocal: vi.fn(),
    onScreenError: vi.fn(),
  };
}

function openActivity() {
  const summary = screen.getByText("Recent activity").closest("summary");
  const details = summary?.closest("details");
  if (!summary || !details) throw new Error("Activity disclosure is missing");
  expect(details.open).toBe(false);
  fireEvent.click(summary);
  expect(details.open).toBe(true);
  return within(details);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("chat options expose actual identity and connection actions without invented activity", () => {
  const callbacks = actions();
  render(() => <AgentPanel bot={BOT} chat={emptyChat()} modelConnected={false} {...callbacks} />);

  const panel = within(screen.getByRole("complementary", { name: "Chat options" }));
  expect(panel.getByRole("heading", { name: BOT.name })).toBeTruthy();
  expect(panel.getByText(BOT.description)).toBeTruthy();
  expect(panel.getByText("No model connected")).toBeTruthy();
  expect(openActivity().getByText("No activity yet.")).toBeTruthy();
  expect(panel.queryByAltText("Computer screen")).toBeNull();
  expect(panel.queryByRole("button", { name: "Start" })).toBeNull();
  fireEvent.click(panel.getByRole("button", { name: "Call" }));
  fireEvent.click(panel.getByRole("button", { name: "Slack" }));
  fireEvent.click(panel.getByRole("button", { name: "Open computer" }));
  fireEvent.click(panel.getByRole("button", { name: "Close chat options" }));
  for (const action of Object.values(callbacks)) expect(action).toHaveBeenCalledOnce();
});

test("a template space sits directly above Mailbox, and only when given", () => {
  const onOpen = vi.fn();
  const { unmount } = render(() => (
    <AgentPanel bot={BOT} chat={emptyChat()} modelConnected onResources={vi.fn()} {...actions()} />
  ));
  expect(screen.queryByRole("button", { name: "Open marketing space" })).toBeNull();
  unmount();

  render(() => (
    <AgentPanel
      bot={CMO}
      chat={emptyChat()}
      modelConnected
      onResources={vi.fn()}
      templateSpace={{ bot: CMO, onOpen, onRetry: vi.fn() }}
      {...actions()}
    />
  ));
  const entry = screen.getByRole("button", { name: "Open marketing space" });
  const mailbox = screen.getByRole("button", { name: "Open workspace mailbox" });
  expect(entry.nextElementSibling).toBe(mailbox);
  fireEvent.click(entry);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(CMO.templateSpaceId);
});

test("a CMO's task session reaches its parent's space and retries the parent's setup", async () => {
  const session: Bot = { ...BOT, id: "test-session", name: "Launch", parentBotId: CMO.id };
  const pending: Bot = { ...CMO, templateSetup: "pending", templateSpaceId: undefined };
  const props = topbarProps(session, pending);
  props.onRetryTemplateSetup.mockResolvedValue(CMO);
  const view = renderWithProps(ChatTopbar, props);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(props.onRetryTemplateSetup).toHaveBeenCalledExactlyOnceWith(CMO.id);

  view.setProps({ parent: CMO });
  fireEvent.click(await screen.findByRole("button", { name: "Open marketing space" }));
  expect(props.onTemplateSpace).toHaveBeenCalledExactlyOnceWith(CMO.templateSpaceId);
});

test("bots without the CMO template have no template space row", () => {
  const bot: Bot = { ...BOT, templateSetup: "ready", templateSpaceId: "test-space" };
  render(() => <ChatTopbar {...topbarProps(bot, bot)} />);
  expect(screen.getByRole("complementary", { name: "Chat options" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open marketing space" })).toBeNull();
  expect(screen.queryByText("Setup incomplete")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("agent details show a computer thumbnail and current tool activity without another live screen", () => {
  const chat: BotChat = {
    ...emptyChat("running"),
    run: { id: "test-run", status: "running", createdAt: "2026-01-01T00:00:00.000Z" },
    live: {
      runId: "test-run",
      message: {
        id: "test-live",
        seq: 2,
        role: "bot",
        createdAt: "2026-01-01T00:00:00.000Z",
        blocks: [
          { kind: "tool", id: "b1", name: "computer_observe", callId: "c1", status: "complete" },
          { kind: "tool", id: "b2", name: "computer_observe", callId: "c2", status: "complete" },
          { kind: "tool", id: "b3", name: "computer_act", callId: "c3", status: "running" },
          { kind: "text", id: "b4", text: "Looking at the desktop now.", status: "streaming" },
        ],
      },
    },
  };
  render(() => <AgentPanel bot={BOT} chat={chat} modelConnected {...actions()} />);

  expect(screen.getByText("Working")).toBeTruthy();
  expect(screen.getByText("Running")).toBeTruthy();
  expect(screen.getByAltText("Computer preview").getAttribute("src")).toBe(
    `/computers/${BOT.id}/screen.png`,
  );
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
  expect(screen.queryByAltText("Computer screen")).toBeNull();
  const activity = openActivity();
  expect(activity.getByText("Live")).toBeTruthy();
  // Consecutive calls of one tool fold into a count, as stored steps do.
  expect(activity.getByText("Look at screen")).toBeTruthy();
  expect(activity.getByText("×2")).toBeTruthy();
  expect(activity.getByText("Use desktop")).toBeTruthy();
  expect(activity.getAllByRole("listitem")).toHaveLength(2);
  expect(activity.queryByText("Looking at the desktop now.")).toBeNull();
});

test("live activity rows update in place while the reply streams", () => {
  const liveChat = (status: "running" | "complete", text: string): BotChat => ({
    ...emptyChat("running"),
    run: { id: "test-run", status: "running", createdAt: "2026-01-01T00:00:00.000Z" },
    live: {
      runId: "test-run",
      message: {
        id: "test-live",
        seq: 2,
        role: "bot",
        createdAt: "2026-01-01T00:00:00.000Z",
        blocks: [
          { kind: "tool", id: "b1", name: "computer_observe", callId: "c1", status },
          { kind: "text", id: "b2", text, status: "streaming" },
        ],
      },
    },
  });
  const view = renderWithProps(AgentPanel, {
    bot: BOT,
    chat: liveChat("running", "Looking"),
    modelConnected: true,
    ...actions(),
  });
  const activity = openActivity();
  const row = activity.getByRole("listitem");

  view.setProps({ chat: liveChat("complete", "Looking at the desktop now.") });
  expect(activity.getByRole("listitem")).toBe(row);
  expect(activity.getByText("Look at screen")).toBeTruthy();
});

test("a computer not known yet reads Connecting, never Not connected", () => {
  const chat = loadedChat({ messages: [], cursor: 0, run: null });
  expect(chat.computer).toBeNull();
  render(() => <AgentPanel bot={BOT} chat={chat} modelConnected {...actions()} />);

  const computer = within(screen.getByRole("region", { name: "Computers" }));
  const state = computer.getByText("Connecting…");
  expect(state.hasAttribute("data-state")).toBe(false);
  expect(computer.queryByText("Not connected")).toBeNull();
  expect(computer.queryByAltText("Computer preview")).toBeNull();
});

test("a thumbnail that fails to load falls back to the glyph and re-checks the computer", () => {
  const onScreenError = vi.fn();
  const view = renderWithProps(AgentPanel, {
    bot: BOT,
    chat: emptyChat("running"),
    modelConnected: true,
    onScreenError,
    ...actions(),
  });
  fireEvent.error(screen.getByAltText("Computer preview"));
  expect(screen.queryByAltText("Computer preview")).toBeNull();
  expect(onScreenError).toHaveBeenCalledOnce();

  // Once the state moves on, a later run gets its preview back.
  for (const computer of ["off", "running"] as const) {
    view.setProps({ chat: emptyChat(computer) });
  }
  expect(screen.getByAltText("Computer preview")).toBeTruthy();
});

test("recent activity comes from stored tool steps and does not expose message prose", () => {
  const chat = loadedChat({
    cursor: 1,
    run: null,
    messages: [
      {
        id: "test-message",
        role: "bot",
        seq: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        blocks: [
          { kind: "text", text: "Example message content stays in the conversation." },
          { kind: "steps", steps: [{ label: "Read file", count: 3 }] },
        ],
      },
    ],
  });
  render(() => <AgentPanel bot={BOT} chat={chat} modelConnected {...actions()} />);

  const activity = openActivity();
  expect(activity.getByText("Read file")).toBeTruthy();
  expect(activity.getByText("×3")).toBeTruthy();
  expect(activity.queryByText("Live")).toBeNull();
  expect(activity.queryByText("Example message content stays in the conversation.")).toBeNull();
});

test("without tool steps, a scheduled instruction reads Scheduled, not Message sent", () => {
  const message = {
    seq: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    blocks: [{ kind: "text" as const, text: "Example instruction stays in the conversation." }],
  };
  const chat = loadedChat({
    cursor: 3,
    run: null,
    messages: [
      { ...message, id: "test-scheduled", role: "user", scheduleId: "test-schedule" },
      { ...message, id: "test-reply", role: "bot", seq: 2 },
      { ...message, id: "test-sent", role: "user", seq: 3 },
    ],
  });
  render(() => <AgentPanel bot={BOT} chat={chat} modelConnected {...actions()} />);

  const activity = openActivity();
  expect(activity.getByText("Scheduled")).toBeTruthy();
  expect(activity.getByText("Reply received")).toBeTruthy();
  expect(activity.getByText("Message sent")).toBeTruthy();
  expect(activity.queryByText("Example instruction stays in the conversation.")).toBeNull();
});

test("details focus their close control and return focus to the trigger on dismissal", () => {
  const trigger = document.createElement("button");
  document.body.appendChild(trigger);
  trigger.focus();
  const callbacks = actions();
  const { unmount } = render(() => (
    <AgentPanel bot={BOT} chat={emptyChat()} modelConnected={false} {...callbacks} />
  ));

  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close chat options" }));
  fireEvent.keyDown(document, { key: "Escape" });
  expect(callbacks.onClose).toHaveBeenCalledOnce();
  unmount();
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});

test("the dropdown dismisses outside its anchor without treating the toggle as an outside click", () => {
  const callbacks = actions();
  render(() => (
    <>
      <div class="agent-menu-anchor">
        <button type="button">Agent trigger</button>
        <AgentPanel bot={BOT} chat={emptyChat()} modelConnected={false} {...callbacks} />
      </div>
      <button type="button">Outside action</button>
    </>
  ));

  fireEvent.pointerDown(screen.getByRole("button", { name: "Agent trigger" }));
  fireEvent.pointerDown(screen.getByRole("button", { name: "Call" }));
  expect(callbacks.onClose).not.toHaveBeenCalled();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Outside action" }));
  expect(callbacks.onClose).toHaveBeenCalledOnce();
});

test("a connection dialog keeps its parent dropdown open while it handles dismissal", () => {
  const callbacks = actions();
  const closeDialog = vi.fn();
  render(() => (
    <>
      <AgentPanel bot={BOT} chat={emptyChat()} modelConnected={false} {...callbacks} />
      <WorkspaceConnectionDialog kind="call" bot={BOT} onClose={closeDialog} />
    </>
  ));
  const dialog = screen.getByRole("dialog", { name: `Call ${BOT.name}` });

  fireEvent.pointerDown(within(dialog).getByRole("button", { name: "Done" }));
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent(dialog, new Event("cancel", { cancelable: true }));

  expect(callbacks.onClose).not.toHaveBeenCalled();
  expect(closeDialog).toHaveBeenCalledOnce();
});

test("a connection dialog that starts closed opens as a modal once a kind is chosen", () => {
  const onClose = vi.fn();
  const view = renderWithProps(WorkspaceConnectionDialog, {
    kind: null as "call" | "slack" | null,
    bot: BOT,
    onClose,
  });
  expect(screen.queryByRole("dialog")).toBeNull();

  view.setProps({ kind: "call" });
  const dialog = screen.getByRole("dialog", { name: `Call ${BOT.name}` });
  expect(dialog.hasAttribute("open")).toBe(true);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(onClose).toHaveBeenCalledOnce();

  // Closing and choosing again opens a fresh dialog the same way.
  view.setProps({ kind: null });
  expect(screen.queryByRole("dialog")).toBeNull();
  view.setProps({ kind: "slack" });
  expect(screen.getByRole("dialog", { name: "Slack" }).hasAttribute("open")).toBe(true);
});

test("the local computer dialog opens as a modal from closed and offers Allow", () => {
  const onAllow = vi.fn();
  const onClose = vi.fn();
  const view = renderWithProps(LocalComputerDialog, {
    open: false,
    bot: BOT,
    label: "This computer",
    onAllow,
    onClose,
  });
  expect(screen.queryByRole("dialog")).toBeNull();

  view.setProps({ open: true });
  const dialog = screen.getByRole("dialog", { name: "Allow This computer" });
  expect(dialog.hasAttribute("open")).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "Allow" }));
  expect(onAllow).toHaveBeenCalledOnce();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(onClose).toHaveBeenCalledOnce();
  view.setProps({ open: false });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each(["call", "slack"] as const)(
  "%s connection details are honest, dismissible, and make no request",
  (kind) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const onClose = vi.fn();
    const view = renderWithProps(WorkspaceConnectionDialog, {
      kind: kind as "call" | "slack" | null,
      bot: BOT,
      onClose,
    });
    const dialog = screen.getByRole("dialog", {
      name: kind === "call" ? `Call ${BOT.name}` : "Slack",
    });

    expect(within(dialog).getByText("Not connected")).toBeTruthy();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Connect" })).toBeNull();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
    view.setProps({ kind: null });
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test("a Connections entry sits above Mailbox, only when given, and opens the connections", () => {
  const { unmount } = render(() => (
    <AgentPanel bot={BOT} chat={emptyChat()} modelConnected onResources={vi.fn()} {...actions()} />
  ));
  expect(screen.queryByRole("button", { name: "Open connections" })).toBeNull();
  unmount();

  const onConnections = vi.fn();
  render(() => (
    <AgentPanel
      bot={CMO}
      chat={emptyChat()}
      modelConnected
      onResources={vi.fn()}
      onConnections={onConnections}
      {...actions()}
    />
  ));
  const entry = screen.getByRole("button", { name: "Open connections" });
  expect(entry.nextElementSibling).toBe(
    screen.getByRole("button", { name: "Open workspace mailbox" }),
  );
  fireEvent.click(entry);
  expect(onConnections).toHaveBeenCalledOnce();
});

test("the topbar offers connections for a CMO and its task sessions, naming the root bot", () => {
  const session: Bot = { ...BOT, id: "test-session", name: "Launch", parentBotId: CMO.id };
  const props = { ...topbarProps(session, CMO), onConnections: vi.fn() };
  const { unmount } = render(() => <ChatTopbar {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Open connections" }));
  expect(props.onConnections).toHaveBeenCalledExactlyOnceWith(CMO.id);
  unmount();

  render(() => <ChatTopbar {...topbarProps(BOT, BOT)} onConnections={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Open connections" })).toBeNull();
});

test("the heading says what the bot is doing while it works, in the reply row's words, and only then", () => {
  vi.useFakeTimers();
  const working: BotChat = {
    ...emptyChat(),
    run: { id: "run-1", status: "running", createdAt: BOT.createdAt },
    live: {
      runId: "run-1",
      message: {
        id: "reply",
        role: "bot",
        seq: 2,
        runId: "run-1",
        createdAt: BOT.createdAt,
        blocks: [{ kind: "tool", id: "k1", name: "shell", callId: "c1", status: "running" }],
      },
    },
  };
  const { setProps } = renderWithProps(ChatTopbar, { ...topbarProps(BOT, BOT), chat: working });
  const status = () => document.querySelector(".agent-heading-status");
  // The words now showing; a state rolling away is still in the DOM for a beat.
  const now = () => status()?.querySelector(".activity-now")?.textContent;
  expect(now()).toBe("Running a command");
  // The reply row is the one live region for these words; the heading only shows them.
  expect(status()?.querySelector("[role='status']")).toBeNull();
  expect(status()?.querySelector("[aria-hidden='true']")).toBeTruthy();

  // Writing after a call: those words wait for the run (they may be notes the
  // steps fold), so the heading, like the row, says the bot is still at work.
  setProps({
    chat: {
      ...working,
      live: {
        runId: "run-1",
        message: {
          ...working.live!.message,
          blocks: [
            ...working.live!.message.blocks,
            { kind: "text", id: "t1", text: "", status: "streaming" },
          ],
        },
      },
    },
  });
  // Each state is shown long enough to read before the next takes its place.
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(now()).toBe("Thinking");

  // Settled: nothing under the name.
  setProps({ chat: { ...working, run: { ...working.run!, status: "done" }, live: null } });
  expect(status()).toBeNull();
  vi.useRealTimers();
});

test("after the run ends on a question, the heading keeps Waiting for you, unannounced, until it is answered", () => {
  const asked: Message = {
    id: "reply-asking",
    role: "bot",
    seq: 2,
    runId: "run-1",
    createdAt: BOT.createdAt,
    blocks: [
      { kind: "text", id: "t1", text: "Which first?", status: "done" },
      {
        kind: "question",
        id: "q1",
        question: "Which first?",
        options: [{ label: "Notes" }, { label: "Mail" }],
      },
    ],
  };
  const settled = (message: Message): BotChat => ({
    ...emptyChat(),
    messages: [message],
    run: { id: "run-1", status: "done", createdAt: BOT.createdAt },
  });
  const { setProps } = renderWithProps(ChatTopbar, {
    ...topbarProps(BOT, BOT),
    chat: settled(asked),
  });
  const status = () => document.querySelector(".agent-heading-status");
  expect(status()?.querySelector(".activity-now")?.textContent).toBe("Waiting for you");
  expect(status()?.querySelector("[role='status']")).toBeNull();

  // Answered: the word leaves with the wait.
  const answered: Message = {
    ...asked,
    blocks: asked.blocks.map((block) =>
      block.kind === "question" ? { ...block, answer: { selected: [0] } } : block,
    ),
  };
  setProps({ chat: settled(answered) });
  expect(status()).toBeNull();
});
