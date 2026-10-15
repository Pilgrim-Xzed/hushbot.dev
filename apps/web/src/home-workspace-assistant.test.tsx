import type { Bot, Me } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Home } from "./screens/Home";
import { flush, renderWithProps } from "./test-solid";
import { createTestStream } from "./test-stream";
import { ENTITLED_ME, HOME_PROPS } from "./test-support";

const rpc = vi.hoisted(() => ({
  bots: { list: vi.fn(), workspaceAssistant: vi.fn(), create: vi.fn() },
  chat: { get: vi.fn(), previews: vi.fn(), send: vi.fn() },
  events: { subscribe: vi.fn() },
  computer: { status: vi.fn(), start: vi.fn(), allowLocal: vi.fn() },
  system: { status: vi.fn() },
  schedules: { list: vi.fn() },
  skills: { list: vi.fn() },
}));
vi.mock("./lib/rpc", () => ({ rpc }));

const BOT: Bot = {
  id: "test-notebook",
  name: "Notebook",
  description: "Keeps sample notes.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const OTHER: Bot = { ...BOT, id: "test-scout", name: "Scout", character: "scout" };
const ASSISTANT: Bot = {
  ...BOT,
  id: "test-canonical-workspace-assistant",
  name: "Hush",
  character: "hush",
  description: "Workspace assistant",
  isWorkspaceAssistant: true,
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  rpc.bots.list.mockResolvedValue({ bots: [BOT, OTHER] });
  rpc.bots.workspaceAssistant.mockResolvedValue({ bot: ASSISTANT });
  rpc.chat.get.mockResolvedValue({ messages: [], cursor: 0, run: null, live: null });
  rpc.chat.previews.mockResolvedValue({ previews: [] });
  // A stream that stays open without ever yielding; abort simply abandons it.
  rpc.events.subscribe.mockImplementation(async () => createTestStream());
  rpc.chat.send.mockResolvedValue({ runId: "test-run" });
  rpc.computer.status.mockResolvedValue({ status: { state: "unavailable" }, control: BOT_CONTROL });
  rpc.system.status.mockResolvedValue({
    modelConnected: true,
    model: "offline/test-model",
    computers: { cloud: "none", host: "none" },
  });
  rpc.schedules.list.mockResolvedValue({ schedules: [] });
  rpc.skills.list.mockResolvedValue({ skills: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const props = { ...HOME_PROPS, onSignOut: () => {} };
const assistantEntry = () => screen.getByRole("button", { name: "Open Hush workspace assistant" });

/** Lets chained async work (list → snapshot → status) settle. */
const settle = () => flush(10);

async function openHome() {
  const view = renderWithProps(Home, { ...props, active: true });
  await screen.findByRole("textbox", { name: `Message ${BOT.name}` });
  await settle();
  return view;
}

function chooseBot(bot: Bot) {
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: bot.name,
    }),
  );
}

test("the permanent assistant provisions on demand and sends through its real saved chat", async () => {
  await openHome();
  expect(assistantEntry()).toBeTruthy();
  expect(rpc.bots.workspaceAssistant).not.toHaveBeenCalled();
  fireEvent.click(assistantEntry());
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message Hush" });
  await waitFor(() =>
    expect(rpc.chat.get).toHaveBeenCalledWith({
      botId: ASSISTANT.id,
      questions: true,
      marketingCards: true,
      appRequests: true,
    }),
  );
  fireEvent.input(input, { target: { value: "Help organize the sample workspace." } });
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(rpc.chat.send).toHaveBeenCalledExactlyOnceWith(
      {
        botId: ASSISTANT.id,
        text: "Help organize the sample workspace.",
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
  expect(assistantEntry().getAttribute("aria-current")).toBe("page");
  expect(
    within(screen.getByRole("navigation", { name: "Bots" })).queryByRole("button", {
      name: "Hush",
    }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  const dashboard = within(screen.getByRole("main"));
  expect(dashboard.getByRole("button", { name: `Open ${BOT.name}` })).toBeTruthy();
  expect(dashboard.queryByRole("button", { name: "Open Hush" })).toBeNull();
  expect(assistantEntry()).toBeTruthy();
  fireEvent.click(assistantEntry());
  await screen.findByRole("textbox", { name: "Message Hush" });
  expect(rpc.bots.workspaceAssistant).toHaveBeenCalledOnce();
});

test("Hush opens on the first click from a new bot's chat, and keeps its name", async () => {
  await openHome();
  fireEvent.click(screen.getByRole("button", { name: "New bot" }));
  expect(screen.getByRole("textbox", { name: "Bot name" })).toBeTruthy();
  fireEvent.click(assistantEntry());

  await screen.findByRole("textbox", { name: "Message Hush" });
  expect(screen.queryByRole("textbox", { name: "Bot name" })).toBeNull();
  expect(rpc.bots.workspaceAssistant).toHaveBeenCalledOnce();
  expect(rpc.bots.create).not.toHaveBeenCalled();
  const heading = screen.getByRole("heading", { name: "Hush" });
  expect(within(heading).queryByRole("button")).toBeNull();
});

test("a loaded assistant is reused and its draft stays separate from companion drafts", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [BOT, ASSISTANT, OTHER] });
  await openHome();
  fireEvent.input(screen.getByRole("textbox", { name: `Message ${BOT.name}` }), {
    target: { value: "A companion draft." },
  });
  fireEvent.click(assistantEntry());
  const assistantInput = await screen.findByRole("textbox", { name: "Message Hush" });
  fireEvent.input(assistantInput, { target: { value: "A workspace draft." } });
  chooseBot(BOT);
  expect(
    (await screen.findByRole<HTMLTextAreaElement>("textbox", { name: `Message ${BOT.name}` }))
      .value,
  ).toBe("A companion draft.");
  fireEvent.click(assistantEntry());
  expect(
    (await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message Hush" })).value,
  ).toBe("A workspace draft.");
  expect(rpc.bots.workspaceAssistant).not.toHaveBeenCalled();
  expect(rpc.chat.send).not.toHaveBeenCalled();
});

test("a first-open request is deduplicated across the sidebar and command palette", async () => {
  let finish: (result: { bot: Bot }) => void = () => {};
  rpc.bots.workspaceAssistant.mockImplementation(
    () =>
      new Promise<{ bot: Bot }>((resolve) => {
        finish = resolve;
      }),
  );
  await openHome();
  fireEvent.click(assistantEntry());
  expect((assistantEntry() as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Search workspace" }));
  const search = screen.getByRole("combobox");
  fireEvent.input(search, { target: { value: "workspace assistant" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(rpc.bots.workspaceAssistant).toHaveBeenCalledOnce();
  finish({ bot: ASSISTANT });
  await settle();
  expect(await screen.findByRole("textbox", { name: "Message Hush" })).toBeTruthy();
});

test("a failed first open leaves companions intact and can be retried", async () => {
  rpc.bots.workspaceAssistant.mockRejectedValueOnce(new Error("Offline test failure"));
  await openHome();
  fireEvent.click(assistantEntry());
  expect(await screen.findByText("Couldn’t open Hush. Try again.")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: `Message ${BOT.name}` })).toBeTruthy();
  expect(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: OTHER.name,
    }),
  ).toBeTruthy();
  expect((assistantEntry() as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(assistantEntry());
  expect(await screen.findByRole("textbox", { name: "Message Hush" })).toBeTruthy();
  expect(rpc.bots.workspaceAssistant).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Couldn’t open Hush. Try again.")).toBeNull();
});

test.each(["companion", "settings", "inactive"] as const)(
  "a slow first open does not replace newer %s navigation",
  async (destination) => {
    let finish: (result: { bot: Bot }) => void = () => {};
    rpc.bots.workspaceAssistant.mockImplementation(
      () =>
        new Promise<{ bot: Bot }>((resolve) => {
          finish = resolve;
        }),
    );
    const view = await openHome();
    fireEvent.click(assistantEntry());
    if (destination === "companion") chooseBot(OTHER);
    else if (destination === "settings")
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    else view.setProps({ active: false });
    finish({ bot: ASSISTANT });
    await settle();
    expect(assistantEntry().getAttribute("aria-current")).toBeNull();
    expect(rpc.chat.get).not.toHaveBeenCalledWith({
      botId: ASSISTANT.id,
      questions: true,
      marketingCards: true,
      appRequests: true,
    });
    if (destination === "settings")
      expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
    else
      expect(
        screen.getByRole("textbox", {
          name: `Message ${destination === "companion" ? OTHER.name : BOT.name}`,
        }),
      ).toBeTruthy();
    if (destination === "inactive") view.setProps({ active: true });
    fireEvent.click(assistantEntry());
    expect(await screen.findByRole("textbox", { name: "Message Hush" })).toBeTruthy();
    expect(rpc.bots.workspaceAssistant).toHaveBeenCalledOnce();
  },
);

test("the message composer belongs to chats and is absent from Schedule, Skills and the overview", async () => {
  await openHome();
  const composer = () => screen.queryByRole("textbox", { name: `Message ${BOT.name}` });
  expect(composer()).not.toBeNull();
  const views = within(screen.getByRole("navigation", { name: "Workspace tools" }));
  fireEvent.click(await views.findByRole("button", { name: "Schedule 0" }));
  expect(composer()).toBeNull();
  chooseBot(BOT);
  fireEvent.click(await screen.findByRole("button", { name: "Composer actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Use a skill" }));
  expect(composer()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
  expect(composer()).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(composer()).toBeNull();
});

test("setup opens its saved bot rather than the first list item and is ready for a first message", async () => {
  rpc.bots.list.mockResolvedValue({ bots: [ASSISTANT, BOT, OTHER] });
  render(() => <Home {...props} initialBotId={OTHER.id} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${OTHER.name}`,
  });
  fireEvent.input(input, { target: { value: "Help me plan my first task." } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await waitFor(() =>
    expect(rpc.chat.send).toHaveBeenCalledExactlyOnceWith(
      {
        botId: OTHER.id,
        text: "Help me plan my first task.",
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
  expect(rpc.bots.workspaceAssistant).not.toHaveBeenCalled();
});

test.each([
  { bot: ASSISTANT, subscription: "missing" },
  { bot: ASSISTANT, subscription: "expired" },
  { bot: BOT, subscription: "missing" },
  { bot: BOT, subscription: "expired" },
] as const)(
  "$bot.name with a $subscription subscription preserves drafts and blocks send and start",
  async ({ bot, subscription }) => {
    const me: Me = {
      ...ENTITLED_ME,
      subscription:
        subscription === "missing"
          ? null
          : {
              planId: "classified",
              term: "month",
              status: "expired",
              currentPeriodEnd: "2026-01-01T00:00:00.000Z",
            },
    };
    const onPlans = vi.fn();
    rpc.bots.list.mockResolvedValue({ bots: [bot] });
    rpc.computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
    // The only saved bot is selected normally; this is not the post-creation boot path.
    const view = renderWithProps(Home, { ...props, me, onPlans });
    const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: `Message ${bot.name}`,
    });
    await settle();
    fireEvent.input(input, { target: { value: "Keep this draft until I subscribe." } });
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(rpc.chat.send).not.toHaveBeenCalled();
    expect(input.value).toBe("Keep this draft until I subscribe.");
    const composer = within(screen.getByRole("region", { name: "Message composer" }));
    expect(composer.getByText("Subscribe to send messages.")).toBeTruthy();
    fireEvent.click(composer.getByRole("button", { name: "See plans" }));
    expect(onPlans).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
    fireEvent.click(screen.getByRole("button", { name: "Open computer" }));
    const panel = within(screen.getByRole("complementary", { name: "Computer" }));
    const start = await panel.findByRole<HTMLButtonElement>("button", { name: "Start" });
    expect(start.disabled).toBe(true);
    fireEvent.click(start);
    expect(rpc.computer.start).not.toHaveBeenCalled();
    expect(panel.getByText("Subscribe to start the computer.")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "See plans" }));
    expect(onPlans).toHaveBeenCalledTimes(2);
    fireEvent.click(panel.getByRole("button", { name: "Expand computer" }));
    expect(panel.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    expect(rpc.computer.start).not.toHaveBeenCalled();

    view.setProps({ me: ENTITLED_ME });
    await waitFor(() => expect(start.disabled).toBe(false));
    // The unlock with the pane open on an off computer starts nothing.
    expect(rpc.computer.start).not.toHaveBeenCalled();
    expect(input.value).toBe("Keep this draft until I subscribe.");
    expect(send.disabled).toBe(false);
  },
);

test("skipped setup cannot grant local-machine access from chat options", async () => {
  const onPlans = vi.fn();
  rpc.bots.list.mockResolvedValue({ bots: [ASSISTANT] });
  rpc.system.status.mockResolvedValue({
    modelConnected: true,
    model: "offline/test-model",
    computers: { cloud: "none", host: "macos" },
  });
  render(() => (
    <Home
      {...props}
      me={{ ...ENTITLED_ME, subscription: null }}
      initialBotId={ASSISTANT.id}
      onPlans={onPlans}
    />
  ));
  await screen.findByRole("textbox", { name: "Message Hush" });
  fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
  fireEvent.click(await screen.findByRole("button", { name: "Allow" }));
  expect(onPlans).toHaveBeenCalledOnce();
  expect(rpc.computer.allowLocal).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});
