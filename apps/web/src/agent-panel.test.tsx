import type { Bot, ComputerState } from "@hush/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AgentPanel, WorkspaceConnectionDialog } from "./AgentPanel";
import { initialChatState } from "./lib/chat-store";

const BOT: Bot = {
  id: "test-agent",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  computerType: "confidential",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function emptyChat(computer: ComputerState = "unavailable") {
  return { ...initialChatState({ messages: [], cursor: 0, run: null }), computer };
}

function actions() {
  return { onCall: vi.fn(), onSlack: vi.fn(), onComputer: vi.fn(), onClose: vi.fn() };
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
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("chat options expose actual identity and connection actions without invented activity", () => {
  const callbacks = actions();
  render(<AgentPanel bot={BOT} chat={emptyChat()} modelConnected={false} {...callbacks} />);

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

test("agent details show a computer thumbnail and current tool activity without another live screen", () => {
  const chat = {
    ...emptyChat("running"),
    liveRunId: "test-run",
    liveSteps: [
      { label: "Look at screen", count: 2 },
      { label: "Use desktop", count: 1 },
    ],
  };
  render(<AgentPanel bot={BOT} chat={chat} modelConnected {...actions()} />);

  expect(screen.getByText("Working")).toBeTruthy();
  expect(screen.getByText("Running")).toBeTruthy();
  expect(screen.getByAltText("Computer preview").getAttribute("src")).toBe(
    `/computers/${BOT.id}/screen.png`,
  );
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
  expect(screen.queryByAltText("Computer screen")).toBeNull();
  const activity = openActivity();
  expect(activity.getByText("Live")).toBeTruthy();
  expect(activity.getByText("Look at screen")).toBeTruthy();
  expect(activity.getByText("×2")).toBeTruthy();
  expect(activity.getByText("Use desktop")).toBeTruthy();
});

test("a computer not known yet reads Connecting, never Not connected", () => {
  const chat = initialChatState({ messages: [], cursor: 0, run: null });
  expect(chat.computer).toBeNull();
  render(<AgentPanel bot={BOT} chat={chat} modelConnected {...actions()} />);

  const computer = within(screen.getByRole("region", { name: "Computers" }));
  const state = computer.getByText("Connecting…");
  expect(state.hasAttribute("data-state")).toBe(false);
  expect(computer.queryByText("Not connected")).toBeNull();
  expect(computer.queryByAltText("Computer preview")).toBeNull();
});

test("a thumbnail that fails to load falls back to the glyph and re-checks the computer", () => {
  const onScreenError = vi.fn();
  const { rerender } = render(
    <AgentPanel
      bot={BOT}
      chat={emptyChat("running")}
      modelConnected
      onScreenError={onScreenError}
      {...actions()}
    />,
  );
  fireEvent.error(screen.getByAltText("Computer preview"));
  expect(screen.queryByAltText("Computer preview")).toBeNull();
  expect(onScreenError).toHaveBeenCalledOnce();

  // Once the state moves on, a later run gets its preview back.
  for (const computer of ["off", "running"] as const) {
    rerender(
      <AgentPanel
        bot={BOT}
        chat={emptyChat(computer)}
        modelConnected
        onScreenError={onScreenError}
        {...actions()}
      />,
    );
  }
  expect(screen.getByAltText("Computer preview")).toBeTruthy();
});

test("recent activity comes from stored tool steps and does not expose message prose", () => {
  const chat = initialChatState({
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
  render(<AgentPanel bot={BOT} chat={chat} modelConnected {...actions()} />);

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
  const chat = initialChatState({
    cursor: 3,
    run: null,
    messages: [
      { ...message, id: "test-scheduled", role: "user", scheduleId: "test-schedule" },
      { ...message, id: "test-reply", role: "bot", seq: 2 },
      { ...message, id: "test-sent", role: "user", seq: 3 },
    ],
  });
  render(<AgentPanel bot={BOT} chat={chat} modelConnected {...actions()} />);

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
  const { unmount } = render(
    <AgentPanel bot={BOT} chat={emptyChat()} modelConnected={false} {...callbacks} />,
  );

  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close chat options" }));
  fireEvent.keyDown(document, { key: "Escape" });
  expect(callbacks.onClose).toHaveBeenCalledOnce();
  unmount();
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});

test("the dropdown dismisses outside its anchor without treating the toggle as an outside click", () => {
  const callbacks = actions();
  render(
    <>
      <div className="agent-menu-anchor">
        <button type="button">Agent trigger</button>
        <AgentPanel bot={BOT} chat={emptyChat()} modelConnected={false} {...callbacks} />
      </div>
      <button type="button">Outside action</button>
    </>,
  );

  fireEvent.pointerDown(screen.getByRole("button", { name: "Agent trigger" }));
  fireEvent.pointerDown(screen.getByRole("button", { name: "Call" }));
  expect(callbacks.onClose).not.toHaveBeenCalled();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Outside action" }));
  expect(callbacks.onClose).toHaveBeenCalledOnce();
});

test("a connection dialog keeps its parent dropdown open while it handles dismissal", () => {
  const callbacks = actions();
  const closeDialog = vi.fn();
  render(
    <>
      <AgentPanel bot={BOT} chat={emptyChat()} modelConnected={false} {...callbacks} />
      <WorkspaceConnectionDialog kind="call" bot={BOT} onClose={closeDialog} />
    </>,
  );
  const dialog = screen.getByRole("dialog", { name: `Call ${BOT.name}` });

  fireEvent.pointerDown(within(dialog).getByRole("button", { name: "Done" }));
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent(dialog, new Event("cancel", { cancelable: true }));

  expect(callbacks.onClose).not.toHaveBeenCalled();
  expect(closeDialog).toHaveBeenCalledOnce();
});

test.each(["call", "slack"] as const)(
  "%s connection details are honest, dismissible, and make no request",
  (kind) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const onClose = vi.fn();
    const { rerender } = render(
      <WorkspaceConnectionDialog kind={kind} bot={BOT} onClose={onClose} />,
    );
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
    rerender(<WorkspaceConnectionDialog kind={null} bot={BOT} onClose={onClose} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);
