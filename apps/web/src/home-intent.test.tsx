import type { Bot, ChatPreview, ComputerControl, Message, SystemStatus } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Home } from "./screens/Home";
import { FEED_NOW, WAITING_REDDIT_POST } from "./test-marketing";
import { flush } from "./test-solid";
import { createTestStream, delivered } from "./test-stream";
import { HOME_PROPS } from "./test-support";

const bots = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn() }));
const chat = vi.hoisted(() => ({
  get: vi.fn(),
  send: vi.fn(),
  stop: vi.fn(),
  previews: vi.fn(),
}));
const events = vi.hoisted(() => ({ subscribe: vi.fn() }));
const computer = vi.hoisted(() => ({
  status: vi.fn(),
  start: vi.fn(),
  input: vi.fn(),
  takeOver: vi.fn(),
  returnControl: vi.fn(),
  openApp: vi.fn(),
  openRequestedApp: vi.fn(),
  openPost: vi.fn(),
  finishSignIn: vi.fn(),
}));
const system = vi.hoisted(() => ({ status: vi.fn() }));
const feed = vi.hoisted(() => ({ get: vi.fn() }));
const items = vi.hoisted(() => ({ markPosted: vi.fn(), dismiss: vi.fn() }));
const grants = vi.hoisted(() => ({ list: vi.fn(), revoke: vi.fn() }));
const connections = vi.hoisted(() => ({ list: vi.fn() }));
const autopilot = vi.hoisted(() => ({ get: vi.fn() }));
const schedules = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}));
const spaces = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  delete: vi.fn(),
}));
const pages = vi.hoisted(() => ({
  list: vi.fn(),
  all: vi.fn(),
  search: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  move: vi.fn(),
  delete: vi.fn(),
}));
const skills = vi.hoisted(() => ({
  list: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("./lib/rpc", () => ({
  rpc: {
    bots,
    chat,
    events,
    computer,
    system,
    schedules,
    spaces,
    pages,
    skills,
    feed,
    items,
    grants,
    connections,
    autopilot,
  },
}));

const NO_COMPUTERS: SystemStatus["computers"] = {
  cloud: "none",
  host: "none",
  egress: false,
};

const ARCHIVE: Bot = {
  id: "test-archive-bot",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const FIELD: Bot = {
  id: "test-field-bot",
  name: "Field notes",
  description: "Keeps research together.",
  character: "patch",
  createdAt: "2026-01-02T00:00:00.000Z",
};
/** The Feed fixtures' rows belong to this CMO; Social is one of its task sessions. */
const CMO: Bot = {
  ...ARCHIVE,
  id: "test-cmo",
  name: "CMO",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "test-space",
};
const SOCIAL: Bot = { ...ARCHIVE, id: "test-cmo-task", name: "Social", parentBotId: CMO.id };

const NEEDS_YOU: ChatPreview["control"] = { holder: "bot", request: { reason: "Sign in" } };

const preview = (botId: string, overrides: Partial<ChatPreview> = {}): ChatPreview => ({
  botId,
  message: null,
  run: null,
  control: BOT_CONTROL,
  ...overrides,
});

const reply = (seq: number): Message => ({
  id: `reply-${seq}`,
  seq,
  role: "bot",
  blocks: [{ kind: "text", text: "Fresh findings." }],
  createdAt: "2026-10-05T09:00:00.000Z",
});

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  bots.list.mockResolvedValue({ bots: [ARCHIVE, FIELD] });
  chat.get.mockResolvedValue({ messages: [], cursor: 0, run: null, live: null });
  chat.previews.mockResolvedValue({ previews: [preview(ARCHIVE.id), preview(FIELD.id)] });
  // A stream that stays open without ever yielding; abort simply abandons it.
  events.subscribe.mockImplementation(async () => createTestStream());
  computer.status.mockResolvedValue({ status: { state: "unavailable" }, control: BOT_CONTROL });
  computer.returnControl.mockResolvedValue({ control: BOT_CONTROL });
  system.status.mockResolvedValue({
    modelConnected: false,
    model: null,
    computers: NO_COMPUTERS,
  });
  schedules.list.mockResolvedValue({ schedules: [] });
  spaces.list.mockResolvedValue({ spaces: [] });
  pages.list.mockResolvedValue({ pages: [] });
  pages.all.mockResolvedValue({ pages: [] });
  pages.search.mockResolvedValue({ pages: [] });
  skills.list.mockResolvedValue({ skills: [] });
  feed.get.mockResolvedValue(structuredClone(FEED_NOW));
  grants.list.mockResolvedValue({ grants: [] });
  connections.list.mockResolvedValue({ connections: [], destinations: [] });
  // An API from before autopilot.
  autopilot.get.mockRejectedValue(new ORPCError("NOT_FOUND", { status: 404 }));
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (document as { visibilityState?: string }).visibilityState;
});

/** Lets chained async work (list → snapshot → status) settle. */
const settle = () => flush(10);

function isSelected(bot: Bot): boolean {
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  return navigation.getByRole("button", { name: bot.name }).getAttribute("aria-current") === "true";
}

async function sendHash(hash: string) {
  window.history.replaceState(null, "", `/${hash}`);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await settle();
}

test("a call link at launch selects its bot over the first one and opens the Call dialog", async () => {
  window.history.replaceState(null, "", `/#view=call&bot=${FIELD.id}`);
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const dialog = await screen.findByRole("dialog", { name: `Call ${FIELD.name}` });
  expect(within(dialog).getByText("Not connected")).toBeTruthy();
  expect(screen.getByRole("heading", { name: FIELD.name })).toBeTruthy();
  // The first bot never loaded on the way.
  expect(chat.get).toHaveBeenCalledTimes(1);
  expect(chat.get).toHaveBeenCalledWith({
    botId: FIELD.id,
    questions: true,
    marketingCards: true,
    appRequests: true,
  });
  // Consumed: the fragment is gone, without a new history entry.
  expect(window.location.hash).toBe("");
  expect(chat.send).not.toHaveBeenCalled();
});

test("a call link for another bot lands after the switch has reset the workspace", async () => {
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
  fireEvent.click(screen.getByRole("button", { name: "Slack" }));
  expect(screen.getByRole("dialog", { name: "Slack" })).toBeTruthy();

  await sendHash(`#view=call&bot=${FIELD.id}`);

  expect(await screen.findByRole("dialog", { name: `Call ${FIELD.name}` })).toBeTruthy();
  expect(screen.getByRole("heading", { name: FIELD.name })).toBeTruthy();
  expect(window.location.hash).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  // The same link again still lands: the cleared fragment makes it a fresh change.
  await sendHash(`#view=call&bot=${FIELD.id}`);
  expect(await screen.findByRole("dialog", { name: `Call ${FIELD.name}` })).toBeTruthy();
});

test("a link closes the new bot's chat and the status viewer on its way to the chat", async () => {
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  expect(screen.getByRole("textbox", { name: "Bot name" })).toBeTruthy();

  await sendHash(`#view=chat&bot=${FIELD.id}`);

  expect(await screen.findByRole("heading", { name: FIELD.name })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Bot name" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: `Options for ${ARCHIVE.name}` }));
  fireEvent.click(screen.getByRole("menuitem", { name: "View status" }));
  expect(screen.getByRole("dialog", { name: `${ARCHIVE.name}’s status` })).toBeTruthy();

  await sendHash(`#view=chat&bot=${ARCHIVE.id}`);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await screen.findByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
});

test("a chat link selects a bot that needs you without opening or taking over its computer", async () => {
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id), preview(FIELD.id, { control: NEEDS_YOU })],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();

  await sendHash(`#view=chat&bot=${ARCHIVE.id}`);
  await settle();
  // Archive needs nothing: its chat stays as it was.
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();

  await sendHash(`#view=chat&bot=${FIELD.id}`);
  expect(await screen.findByRole("heading", { name: FIELD.name })).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(computer.takeOver).not.toHaveBeenCalled();
  expect(computer.input).not.toHaveBeenCalled();
});

test("a chat link brings a bot open on its Schedule back to the chat", async () => {
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
  const views = within(screen.getByRole("navigation", { name: "Workspace tools" }));
  fireEvent.click(await views.findByRole("button", { name: "Schedule 0" }));
  expect(screen.getByRole("heading", { name: "Schedule" })).toBeTruthy();

  await sendHash(`#view=chat&bot=${ARCHIVE.id}`);

  expect(await screen.findByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Schedule" })).toBeNull();
  expect(screen.getByRole("textbox", { name: `Message ${ARCHIVE.name}` })).toBeTruthy();
  expect(views.getByRole("button", { name: "Schedule 0" }).getAttribute("aria-current")).toBeNull();
  // Already open: the link changes the view, not the chat.
  expect(chat.get).toHaveBeenCalledTimes(1);
});

test("unknown or malformed links are dropped", async () => {
  window.history.replaceState(null, "", "/#view=call&bot=test-unknown-bot");
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
  expect(window.location.hash).toBe("");

  await sendHash("#view=call&bot=../../elsewhere");
  await sendHash("#view=computer");
  await settle();
  expect(window.location.hash).toBe("");
  expect(screen.getByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(chat.get).toHaveBeenCalledTimes(1);
  expect(isSelected(ARCHIVE)).toBe(true);
});

test("a hidden window reads nothing until it is shown again", async () => {
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [ARCHIVE.id]: 1, [FIELD.id]: 0 }));
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id, { message: reply(4) }), preview(FIELD.id)],
  });
  chat.get.mockResolvedValue({ messages: [reply(4)], cursor: 4, run: null, live: null });
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
  await settle();
  expect(JSON.parse(localStorage.getItem("hush-chat-seen") ?? "{}")[ARCHIVE.id]).toBe(1);

  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem("hush-chat-seen") ?? "{}")[ARCHIVE.id]).toBe(4),
  );
});

test("marks written by another window merge in and are never rolled back", async () => {
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [ARCHIVE.id]: 0, [FIELD.id]: 2 }));
  chat.previews.mockResolvedValue({
    previews: [preview(ARCHIVE.id), preview(FIELD.id, { message: reply(5) })],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const fieldRow = within(navigation.getByRole("button", { name: FIELD.name }));
  expect(await fieldRow.findByText("3")).toBeTruthy();

  // The pet marked its own message seen: Home picks it up and keeps it.
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [ARCHIVE.id]: 0, [FIELD.id]: 5 }));
  window.dispatchEvent(new StorageEvent("storage", { key: "hush-chat-seen" }));
  await settle();
  expect(fieldRow.queryByText("3")).toBeNull();
  expect(fieldRow.queryByLabelText(/unread/)).toBeNull();
  expect(JSON.parse(localStorage.getItem("hush-chat-seen") ?? "{}")[FIELD.id]).toBe(5);
});

test("Connect apps opens the selected computer immediately and waits for a real handoff", async () => {
  let finish: (result: { status: { state: "running" }; control: ComputerControl }) => void =
    () => {};
  computer.openApp.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: ARCHIVE.name });
  fireEvent.click(screen.getByRole("button", { name: "Connect apps" }));
  fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
  expect(screen.queryByRole("dialog", { name: "Connect apps" })).toBeNull();
  expect(screen.getByRole("button", { name: "Close computer" })).toBeTruthy();
  expect(screen.getByText("Opening on your computer…")).toBeTruthy();
  expect(computer.openApp).toHaveBeenCalledExactlyOnceWith({ botId: ARCHIVE.id, appId: "gmail" });
  expect(computer.start).not.toHaveBeenCalled();
  const control: ComputerControl = {
    holder: "owner",
    request: null,
    signIn: {
      id: "private-gmail",
      botId: ARCHIVE.id,
      appId: "gmail",
      startedAt: "2026-10-13T00:00:00.000Z",
    },
  };
  computer.status.mockResolvedValue({ status: { state: "running" }, control });
  finish({ status: { state: "running" }, control });
  await settle();
  expect(await screen.findByText("Private sign-in")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  expect(screen.queryByText("Connected")).toBeNull();
});

test("Connect apps keeps the computer available on failure and retries without a second Start call", async () => {
  const control: ComputerControl = {
    holder: "owner",
    request: null,
    signIn: {
      id: "private-slack",
      botId: ARCHIVE.id,
      appId: "slack",
      startedAt: "2026-10-13T00:00:00.000Z",
    },
  };
  computer.openApp
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockImplementationOnce(async () => {
      computer.status.mockResolvedValue({ status: { state: "running" }, control });
      return { status: { state: "running" }, control };
    });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: ARCHIVE.name });
  fireEvent.click(screen.getByRole("button", { name: "Connect apps" }));
  fireEvent.click(screen.getByRole("button", { name: "Connect Slack" }));
  const notice = await screen.findByRole("complementary", { name: "App connection" });
  await within(notice).findByRole("alert");
  expect(screen.getByRole("button", { name: "Close computer" })).toBeTruthy();
  expect(computer.returnControl).not.toHaveBeenCalled();
  fireEvent.click(within(notice).getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Private sign-in")).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "App connection" })).toBeNull();
  expect(computer.openApp).toHaveBeenCalledTimes(2);
  expect(computer.start).not.toHaveBeenCalled();
});

test("Connect apps routes an unsubscribed account to plans before any computer action", async () => {
  const onPlans = vi.fn();
  render(() => (
    <Home
      {...HOME_PROPS}
      me={{ ...HOME_PROPS.me, subscription: null }}
      onPlans={onPlans}
      onSignOut={() => {}}
    />
  ));
  await screen.findByRole("heading", { name: ARCHIVE.name });
  fireEvent.click(screen.getByRole("button", { name: "Connect apps" }));
  expect(onPlans).toHaveBeenCalledOnce();
  expect(computer.openApp).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "Connect apps" })).toBeNull();
});

test("Open on the bot computer selects the item's bot and shows its screen", async () => {
  bots.list.mockResolvedValue({ bots: [CMO, SOCIAL] });
  chat.previews.mockResolvedValue({ previews: [preview(CMO.id), preview(SOCIAL.id)] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: { ...NO_COMPUTERS, cloud: "e2b" },
  });
  const control: ComputerControl = { holder: "owner", request: null };
  computer.openPost.mockImplementation(async () => {
    computer.status.mockResolvedValue({ status: { state: "running" }, control });
    return { status: { state: "running" }, control };
  });
  render(() => <Home {...HOME_PROPS} initialBotId={SOCIAL.id} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: `${CMO.name} / ${SOCIAL.name}` });
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  fireEvent.click(await views.findByRole("button", { name: "Feed" }));
  const stage = within(screen.getByRole("main"));
  /** The compact row opens on Review; after a remount it is compact again. */
  const openOnComputer = async () => {
    if (!stage.queryByRole("button", { name: "Open on the bot computer" })) {
      fireEvent.click(
        await stage.findByRole("button", { name: `Review ${WAITING_REDDIT_POST.title}` }),
      );
    }
    return stage.getByRole("button", { name: "Open on the bot computer" });
  };
  fireEvent.click(await openOnComputer());
  await settle();
  expect(isSelected(CMO)).toBe(true);
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(computer.openPost).toHaveBeenCalledExactlyOnceWith({
    botId: CMO.id,
    id: WAITING_REDDIT_POST.id,
    version: WAITING_REDDIT_POST.version,
  });
  expect(computer.start).not.toHaveBeenCalled();
  expect(computer.takeOver).not.toHaveBeenCalled();

  // A standing private sign-in refuses the composer: the row says so, in fixed words.
  computer.openPost.mockRejectedValue(new ORPCError("BAD_REQUEST"));
  fireEvent.click(await openOnComputer());
  expect(await stage.findByText("Finish private sign-in, then try again.")).toBeTruthy();
  expect(computer.openPost).toHaveBeenCalledTimes(2);
  expect(computer.start).not.toHaveBeenCalled();
});

test.each(["continue", "skip"] as const)(
  "a contextual app request opens its bound app and %s preserves the draft and explicit control handoff",
  async (action) => {
    const stream = createTestStream();
    events.subscribe.mockResolvedValue(stream);
    bots.list.mockResolvedValue({ bots: [ARCHIVE] });
    system.status.mockResolvedValue({
      modelConnected: true,
      model: "test/model",
      computers: NO_COMPUTERS,
    });
    let appOpened = false;
    const privateControl = {
      holder: "owner" as const,
      request: null,
      signIn: {
        id: "private-linkedin",
        botId: ARCHIVE.id,
        appId: "linkedin" as const,
        requestBlockId: "linkedin-request",
        startedAt: "2026-10-13T00:00:00.000Z",
      },
    };
    computer.status.mockImplementation(async () => ({
      status: { state: "running" },
      control: appOpened ? privateControl : BOT_CONTROL,
    }));
    computer.openRequestedApp.mockImplementation(async () => {
      appOpened = true;
      return { status: { state: "running" }, control: privateControl };
    });
    chat.send.mockResolvedValue({ runId: "request-continuation" });
    chat.get.mockResolvedValue({
      messages: [
        {
          ...reply(1),
          blocks: [
            {
              kind: "app",
              id: "linkedin-request",
              appId: "linkedin",
              reason: "Read recent campaign results.",
            },
          ],
        },
      ],
      cursor: 1,
      run: null,
      live: null,
    });
    render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
    const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message Archive",
    });
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.input(input, { target: { value: "Keep this thought for later." } });
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(computer.openRequestedApp).toHaveBeenCalledExactlyOnceWith({
        botId: ARCHIVE.id,
        blockId: "linkedin-request",
      }),
    );
    expect(computer.openApp).not.toHaveBeenCalled();
    expect(chat.send).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Connect apps" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Close computer" }));
    await flush(5);
    expect(computer.returnControl).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", {
        name: action === "continue" ? "Done" : "Continue without app",
      }),
    );
    await waitFor(() =>
      expect(chat.send).toHaveBeenCalledExactlyOnceWith({
        botId: ARCHIVE.id,
        text: "Respond to this app request.",
        clientNonce: expect.any(String),
        appAnswer: { blockId: "linkedin-request", action },
        questions: true,
        marketingCards: true,
        appRequests: true,
        effort: "medium",
        autoApprove: false,
      }),
    );
    await delivered(
      stream.push({
        kind: "event",
        botId: ARCHIVE.id,
        event: {
          type: "message.created",
          seq: 2,
          message: {
            ...reply(2),
            role: "user",
            blocks: [{ kind: "text", text: "App request response." }],
          },
        },
      }),
    );
    expect(computer.returnControl).not.toHaveBeenCalled();
    expect(input.value).toBe("Keep this thought for later.");
    expect(screen.queryByText("Connected")).toBeNull();
  },
);

test("a reloaded private hold resumes its origin and Done retries the exact hold without a connection claim", async () => {
  const signIn = {
    id: "private-reloaded",
    botId: ARCHIVE.id,
    appId: "linkedin" as const,
    startedAt: "2026-10-13T00:00:00.000Z",
  };
  const control: ComputerControl = { holder: "owner", request: null, signIn };
  computer.status.mockResolvedValue({ status: { state: "running" }, control });
  computer.finishSignIn
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockResolvedValueOnce({ control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} initialBotId={FIELD.id} onSignOut={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Resume sign-in" }));
  expect(await screen.findByRole("heading", { name: ARCHIVE.name })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Close computer" }));
  await settle();
  expect(computer.returnControl).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Resume sign-in" }));
  fireEvent.click(await screen.findByRole("button", { name: "Done" }));
  expect(await screen.findByText("Couldn’t finish sign-in. Try again.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(computer.finishSignIn).toHaveBeenCalledTimes(2));
  expect(computer.finishSignIn.mock.calls).toEqual([
    [{ botId: ARCHIVE.id, signInId: signIn.id }],
    [{ botId: ARCHIVE.id, signInId: signIn.id }],
  ]);
  expect(computer.openApp).not.toHaveBeenCalled();
  expect(computer.returnControl).not.toHaveBeenCalled();
  expect(chat.send).not.toHaveBeenCalled();
  expect(screen.queryByText("Connected")).toBeNull();
});

test("private computer Done resumes its exact app task and preserves the retry nonce and composer", async () => {
  const signIn = {
    id: "private-task",
    botId: ARCHIVE.id,
    appId: "linkedin" as const,
    requestBlockId: "task-request",
    startedAt: "2026-10-13T00:00:00.000Z",
  };
  computer.status.mockResolvedValue({
    status: { state: "running" },
    control: { holder: "owner", request: null, signIn },
  });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  chat.get.mockResolvedValue({
    messages: [
      {
        ...reply(1),
        blocks: [
          {
            kind: "app",
            id: signIn.requestBlockId,
            appId: "linkedin",
            reason: "Check campaign results.",
          },
        ],
      },
    ],
    cursor: 1,
    run: null,
    live: null,
  });
  chat.send
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockResolvedValueOnce({ runId: "resumed-task" });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Resume sign-in" }));
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message Archive",
  });
  fireEvent.input(input, { target: { value: "Keep this unrelated draft." } });
  const computerPane = within(screen.getByRole("complementary", { name: "Computer" }));
  fireEvent.click(computerPane.getByRole("button", { name: "Done" }));
  await computerPane.findByText("Couldn’t finish sign-in. Try again.");
  const first = structuredClone(chat.send.mock.calls[0]?.[0]);
  expect(first).toEqual(
    expect.objectContaining({
      botId: ARCHIVE.id,
      appAnswer: { blockId: "task-request", action: "continue" },
      clientNonce: expect.any(String),
      questions: true,
      marketingCards: true,
      appRequests: true,
    }),
  );
  fireEvent.click(computerPane.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(chat.send).toHaveBeenCalledTimes(2));
  expect(chat.send.mock.calls[1]?.[0]).toEqual(first);
  expect(input.value).toBe("Keep this unrelated draft.");
  expect(computer.finishSignIn).not.toHaveBeenCalled();
  expect(computer.returnControl).not.toHaveBeenCalled();
});

test.each([
  { surface: "bar", newerHold: false, refusal: "CONFLICT", expiredPlan: false },
  { surface: "bar", newerHold: true, refusal: "CONFLICT", expiredPlan: false },
  { surface: "card", newerHold: false, refusal: "CONFLICT", expiredPlan: false },
  { surface: "card", newerHold: true, refusal: "CONFLICT", expiredPlan: false },
  { surface: "bar", newerHold: false, refusal: "RUN_ACTIVE", expiredPlan: false },
  { surface: "card", newerHold: false, refusal: "RUN_ACTIVE", expiredPlan: false },
  { surface: "bar", newerHold: false, refusal: "SUBSCRIPTION_REQUIRED", expiredPlan: false },
  { surface: "card", newerHold: false, refusal: "SUBSCRIPTION_REQUIRED", expiredPlan: false },
  { surface: "bar", newerHold: false, refusal: "LIMIT_REACHED", expiredPlan: false },
  { surface: "card", newerHold: false, refusal: "LIMIT_REACHED", expiredPlan: false },
  { surface: "card", newerHold: false, refusal: "SUBSCRIPTION_REQUIRED", expiredPlan: true },
])(
  "$surface Done after $refusal releases only its hold (newer: $newerHold, expired plan: $expiredPlan)",
  async ({ surface, newerHold, refusal, expiredPlan }) => {
    const signIn = {
      id: "expired-task-hold",
      botId: ARCHIVE.id,
      appId: "linkedin" as const,
      requestBlockId: "expired-task-request",
      startedAt: "2026-10-13T00:00:00.000Z",
    };
    computer.status.mockResolvedValue({
      status: { state: "running" },
      control: { holder: "owner", request: null, signIn },
    });
    chat.get.mockResolvedValue({
      messages: [
        {
          ...reply(1),
          blocks: [
            {
              kind: "app",
              id: signIn.requestBlockId,
              appId: "linkedin",
              reason: "Check campaign results.",
            },
          ],
        },
      ],
      cursor: 1,
      run: null,
      live: null,
    });
    chat.send.mockRejectedValue(
      new ORPCError(refusal, { message: "Continuation is unavailable." }),
    );
    if (newerHold) computer.finishSignIn.mockRejectedValue(new ORPCError("CONFLICT"));
    else computer.finishSignIn.mockResolvedValue({ control: BOT_CONTROL });
    render(() => (
      <Home
        {...HOME_PROPS}
        me={expiredPlan ? { ...HOME_PROPS.me, subscription: null } : HOME_PROPS.me}
        onSignOut={() => {}}
      />
    ));
    fireEvent.click(await screen.findByRole("button", { name: "Resume sign-in" }));
    const pane = within(screen.getByRole("complementary", { name: "Computer" }));
    if (surface === "card") fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
    fireEvent.click(
      surface === "bar"
        ? pane.getByRole("button", { name: "Done" })
        : screen.getByRole("button", { name: "Done" }),
    );
    await waitFor(() =>
      expect(computer.finishSignIn).toHaveBeenCalledExactlyOnceWith({
        botId: ARCHIVE.id,
        signInId: signIn.id,
      }),
    );
    if (newerHold)
      expect(
        await screen.findByText(
          surface === "bar"
            ? "Couldn’t finish sign-in. Try again."
            : "Couldn’t confirm the response.",
        ),
      ).toBeTruthy();
    else await waitFor(() => expect(screen.queryByRole("button", { name: "Done" })).toBeNull());
    expect(screen.queryByText("Response sent")).toBeNull();
    expect(computer.returnControl).not.toHaveBeenCalled();
    expect(screen.queryByText("Connected")).toBeNull();
  },
);
