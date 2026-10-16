import type {
  AddSkillResult,
  AutopilotView,
  BootProgress,
  Bot,
  BotEvent,
  BotSkill,
  ChatPreview,
  ComputerControl,
  ComputerStatus,
  Message,
  QuestionBlock,
  Schedule,
  SeoWorkspace,
  Space,
  SystemStatus,
  TeamSummary,
} from "@hush/contracts";
import {
  BOT_CONTROL,
  INTRO_QUESTION_BLOCK_ID,
  introductionBlocks,
  SCHEDULE_OPTION_DEFAULTS,
  validateMarketingAnswer,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { INTRO_TYPING_MS } from "./ChatThread";
import { BOT_STATUS_LINES } from "./lib/bot-status";
import type { HushDesktop, UpdateState } from "./lib/desktop";
import { setLocalComputerAllowed } from "./lib/local-computer";
import type { PendingSend } from "./lib/pending-sends";
import { PENDING_SENDS_KEY, SEND_ATTEMPT_TIMEOUT_MS } from "./lib/pending-sends";
import { SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_STEP } from "./lib/sidebar-width";
import type { ChatGetOutput } from "./lib/workspace-store";
import { Home } from "./screens/Home";
import { AUTOPILOT_OFF, ROW_X_OFF } from "./test-autopilot";
import { MARKETING_DRAFTS, MARKETING_PLAN } from "./test-marketing";
import { flush, renderWithProps } from "./test-solid";
import { createTestStream, delivered } from "./test-stream";
import { ENTITLED_ME, HOME_PROPS } from "./test-support";

const bots = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  retryTemplateSetup: vi.fn(),
  workspaceAssistant: vi.fn(),
}));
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
  revokeLocal: vi.fn(),
  allowEgress: vi.fn(),
  initializeEgress: vi.fn(),
  revokeEgress: vi.fn(),
}));
const teams = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
const channels = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  messages: vi.fn(),
  send: vi.fn(),
  create: vi.fn(),
}));
const system = vi.hoisted(() => ({ status: vi.fn() }));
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
const feed = vi.hoisted(() => ({ get: vi.fn() }));
const items = vi.hoisted(() => ({
  list: vi.fn(async () => ({ items: [] })),
  markPosted: vi.fn(),
  dismiss: vi.fn(),
  retry: vi.fn(),
}));
const grants = vi.hoisted(() => ({
  list: vi.fn(async () => ({ grants: [] })),
  revoke: vi.fn(),
}));
const connections = vi.hoisted(() => ({
  list: vi.fn(async () => ({ connections: [], destinations: [] })),
  begin: vi.fn(),
  connectToken: vi.fn(),
  check: vi.fn(),
  revoke: vi.fn(),
  destinations: vi.fn(),
}));
const marketingSpace = vi.hoisted(() => ({ get: vi.fn() }));
const autopilot = vi.hoisted(() => ({
  get: vi.fn(async (): Promise<AutopilotView> => Promise.reject(new Error("older API"))),
}));
const seo = vi.hoisted(() => ({ get: vi.fn(), configureAutopilot: vi.fn() }));
vi.mock("./lib/rpc", () => ({
  rpc: {
    marketingSpace,
    autopilot,
    seo,
    bots,
    chat,
    events,
    computer,
    system,
    schedules,
    spaces,
    pages,
    skills,
    teams,
    channels,
    feed,
    items,
    grants,
    connections,
  },
}));

const TEAM: TeamSummary = { ...ENTITLED_ME.team!, role: "owner", memberCount: 1 };
const GENERAL_CHANNEL = {
  id: "channel-general",
  teamId: TEAM.id,
  name: "general",
  visibility: "public" as const,
  createdAt: TEAM.createdAt,
};
const CHANNEL_MEMBERS = [
  { id: TEAM.id, role: "owner" as const, joinedAt: TEAM.createdAt, isYou: true },
];

const OWNER_CONTROL: ComputerControl = { holder: "owner", request: null };
const NO_COMPUTERS: SystemStatus["computers"] = {
  cloud: "none",
  host: "none",
  egress: false,
};
const CLOUD_COMPUTER: SystemStatus["computers"] = { ...NO_COMPUTERS, cloud: "e2b" };

const EXISTING_BOT: Bot = {
  id: "test-existing-bot",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const SAVED_BOT: Bot = {
  id: "test-created-bot",
  name: "Field notes",
  description: "Keeps research together.",
  character: "patch",
  createdAt: "2026-01-02T00:00:00.000Z",
};

function chatIdentity(): HTMLElement {
  const identity = screen
    .getByRole("region", { name: "Agent chat" })
    .querySelector<HTMLElement>(".agent-heading");
  if (!identity) throw new Error("Chat identity is missing");
  return identity;
}

function botActions() {
  return within(screen.getByRole("group", { name: "Bot actions" }));
}

async function openSkills() {
  const actions = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Composer actions",
  });
  await waitFor(() => expect(actions.disabled).toBe(false));
  fireEvent.click(actions);
  const skill = screen.getByRole("menuitem", { name: "Use a skill" });
  expect(skill.textContent).toBe("Use a skill");
  fireEvent.click(skill);
}

/** The open chat's dp, which shows and hides its computer and reads its state. */
function computerDp(): HTMLButtonElement {
  const dp = screen
    .getAllByRole<HTMLButtonElement>("button", { name: /’s computer$/ })
    .find((button) => button.hasAttribute("aria-description"));
  if (!dp) throw new Error("No dp carries the open chat's computer");
  return dp;
}

function computerToggle(state: string): HTMLElement {
  const toggle = computerDp();
  expect(toggle.getAttribute("aria-description")).toBe(state);
  return toggle;
}

/** The status viewer opens from the row's menu; the dp opens the computer. */
function viewStatus(botName: string) {
  fireEvent.click(screen.getByRole("button", { name: `Options for ${botName}` }));
  fireEvent.click(screen.getByRole("menuitem", { name: "View status" }));
}

async function findComputerToggle(state: string): Promise<HTMLElement> {
  return waitFor(() => computerToggle(state));
}

/** Opening the computer is always an explicit owner action. */
async function openComputer() {
  const button = await waitFor(() => {
    const toggle = computerDp();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    return toggle;
  });
  fireEvent.click(button);
}

/** The URL a fetch asked for, whatever form it took. */
function requestUrl(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

/** A screen stream that connects and never sends a frame; aborting ends it as fetch would. */
function silentScreen(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (/\/frame(?:\?|$)/.test(requestUrl(_input))) {
    return Promise.resolve(new Response(null, { status: 501 }));
  }
  return new Promise((_resolve, reject) => {
    const abort = () => reject(new DOMException("Aborted", "AbortError"));
    if (init?.signal?.aborted) abort();
    else init?.signal?.addEventListener("abort", abort, { once: true });
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  // Nothing leaves the test: a mounted screen's stream stays connecting.
  vi.stubGlobal("fetch", vi.fn(silentScreen));
  bots.list.mockResolvedValue({ bots: [] });
  bots.create.mockResolvedValue({ bot: SAVED_BOT });
  chat.get.mockResolvedValue({ messages: [], cursor: 0, run: null, live: null });
  chat.send.mockResolvedValue({ runId: "test-run" });
  chat.previews.mockResolvedValue({ previews: [] });
  // A stream that stays open without ever yielding; abort simply abandons it.
  events.subscribe.mockImplementation(async () => createTestStream());
  computer.status.mockResolvedValue({ status: { state: "unavailable" }, control: BOT_CONTROL });
  computer.start.mockResolvedValue({ status: { state: "running" } });
  computer.input.mockResolvedValue({ ok: true });
  computer.initializeEgress.mockResolvedValue({ ok: true });
  computer.takeOver.mockResolvedValue({ control: OWNER_CONTROL });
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
  teams.list.mockResolvedValue({ teams: [TEAM] });
  channels.list.mockResolvedValue({
    team: TEAM,
    channels: [GENERAL_CHANNEL],
    members: CHANNEL_MEMBERS,
    bots: [],
  });
  channels.get.mockResolvedValue({ channel: GENERAL_CHANNEL, members: CHANNEL_MEMBERS, bots: [] });
  channels.messages.mockResolvedValue({ messages: [] });
  teams.get.mockResolvedValue({
    team: TEAM,
    members: [{ id: TEAM.id, role: "owner", joinedAt: TEAM.createdAt, isYou: true }],
    invites: [],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (window as { hushDesktop?: unknown }).hushDesktop;
  // This device's computer switch is module state; a test that turned it off hands it back.
  setLocalComputerAllowed(true);
});

/** Lets chained async work (list → snapshot → status) settle. */
const settle = () => flush(10);

/** This tab's pending sends as stored, by bot; null when nothing is kept. */
function storedSends(): Record<string, PendingSend> | null {
  const stored = sessionStorage.getItem(PENDING_SENDS_KEY);
  if (stored === null) return null;
  const parsed = JSON.parse(stored) as { userId: string; sends: Record<string, PendingSend> };
  expect(parsed.userId).toBe(ENTITLED_ME.userId);
  return parsed.sends;
}

/** Settle chained async effects (list → snapshot → status) under fake timers. */
async function flushAsyncWork(rounds = 6) {
  await flush(rounds * 2);
}

/** Creates the new bot as drafted. */
async function createNewBot() {
  const website = screen.queryByRole("textbox", { name: "Product website" });
  if (website && !(website as HTMLInputElement).value)
    fireEvent.input(website, { target: { value: "example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await settle();
}

/** The introduction the server stores as a new bot's first message. */
const SAVED_INTRO: Message = {
  id: "test-intro",
  seq: 1,
  role: "bot",
  blocks: introductionBlocks(SAVED_BOT),
  createdAt: SAVED_BOT.createdAt,
};

test("Create saves the new bot and opens its chat, even if an older list response arrives afterward", async () => {
  let finishList: ((result: { bots: Bot[] }) => void) | undefined;
  bots.list.mockImplementationOnce(
    () =>
      new Promise<{ bots: Bot[] }>((resolve) => {
        finishList = resolve;
      }),
  );
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  const { unmount } = render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Bot name" });
  expect(document.activeElement).toBe(name);
  fireEvent.input(name, { target: { value: SAVED_BOT.name } });
  const patch = screen.getByRole<HTMLInputElement>("radio", { name: "Patch" });
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Hush" }).checked).toBe(true);
  fireEvent.click(patch);
  expect(patch.checked).toBe(true);
  expect(screen.getByRole("heading", { name: SAVED_BOT.name })).toBeTruthy();
  expect(bots.create).not.toHaveBeenCalled();

  await createNewBot();

  expect(bots.create).toHaveBeenCalledExactlyOnceWith({
    name: SAVED_BOT.name,
    character: SAVED_BOT.character,
    introduce: true,
  });
  // Nothing is said on the owner's behalf: the bot speaks first.
  expect(chat.send).not.toHaveBeenCalled();
  expect(await screen.findByRole("heading", { name: SAVED_BOT.name })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Bot name" })).toBeNull();

  finishList?.({ bots: [EXISTING_BOT] });
  await settle();

  expect(screen.getByRole("heading", { name: SAVED_BOT.name })).toBeTruthy();
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  const selected = navigation.getByRole("button", { name: SAVED_BOT.name });
  expect(selected.getAttribute("aria-current")).toBe("true");
  expect(chatIdentity().querySelector("img")?.getAttribute("src")).toBe(
    "/assets/bots/patch-confidential.png",
  );

  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  expect(screen.getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
  expect(chatIdentity().querySelector("img")?.getAttribute("src")).toBe(
    "/assets/bots/lens-confidential.png",
  );

  unmount();
  bots.list.mockResolvedValueOnce({ bots: [SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: SAVED_BOT.name })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Bot name" })).toBeNull();
  expect(bots.create).toHaveBeenCalledOnce();
});

test("an unnamed new bot takes its look's name", async () => {
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "Scout" }));
  await createNewBot();
  expect(bots.create).toHaveBeenCalledExactlyOnceWith({
    name: "Scout",
    character: "scout",
    introduce: true,
  });
});

test("creating a CMO preserves template identity and opens its own campaign workspace", async () => {
  const cmo: Bot = {
    ...SAVED_BOT,
    name: "CMO",
    templateId: "cmo",
    templateSetup: "ready",
    templateSpaceId: "test-marketing-space",
  };
  bots.create.mockResolvedValue({ bot: cmo });
  spaces.list.mockResolvedValue({
    spaces: [
      {
        id: cmo.templateSpaceId,
        name: "CMO · Marketing",
        pageCount: 0,
        createdAt: cmo.createdAt,
        updatedAt: cmo.createdAt,
      },
    ],
  });
  pages.all.mockResolvedValue({ pages: [] });
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "Run my marketing" }));
  await createNewBot();
  expect(bots.create).toHaveBeenCalledExactlyOnceWith({
    name: "CMO",
    character: "hush",
    templateId: "cmo",
    clientNonce: expect.any(String),
    introduce: false,
  });
  expect(chat.send).toHaveBeenCalledWith(
    expect.objectContaining({ botId: cmo.id, site: "https://example.com/", setupIntent: "review" }),
  );
  // The marketing space lives in Chat options, not in a header above the chat.
  expect(screen.queryByLabelText("CMO workspace")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
  fireEvent.click(screen.getByRole("button", { name: "Open marketing space" }));
  await settle();
  expect(screen.queryByRole("complementary", { name: "Chat options" })).toBeNull();
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Space" }).value).toBe(
    cmo.templateSpaceId,
  );
});

test("a CMO with incomplete setup retries the saved bot instead of creating a second one", async () => {
  const cmo: Bot = { ...SAVED_BOT, name: "CMO", templateId: "cmo", templateSetup: "pending" };
  bots.create.mockResolvedValue({ bot: cmo });
  bots.retryTemplateSetup.mockResolvedValue({
    bot: { ...cmo, templateSetup: "ready", templateSpaceId: "test-marketing-space" },
  });
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "Run my marketing" }));
  await createNewBot();
  expect(screen.queryByLabelText("CMO workspace")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
  const options = within(screen.getByRole("complementary", { name: "Chat options" }));
  expect(options.getByText("Setup incomplete")).toBeTruthy();
  fireEvent.click(options.getByRole("button", { name: "Retry" }));
  await settle();
  expect(bots.retryTemplateSetup).toHaveBeenCalledExactlyOnceWith({ botId: cmo.id });
  expect(bots.create).toHaveBeenCalledOnce();
  expect(options.getByRole("button", { name: "Open marketing space" })).toBeTruthy();
});

test("a bot created here types its introduction first, and a pick answers its question", async () => {
  vi.useFakeTimers();
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  chat.get.mockResolvedValue({
    messages: [structuredClone(SAVED_INTRO)],
    cursor: 1,
    run: null,
    live: null,
  });
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  await flushAsyncWork();
  await createNewBot();
  await flushAsyncWork();

  const log = within(screen.getByRole("log", { name: `Conversation with ${SAVED_BOT.name}` }));
  expect(log.getByRole("status").textContent).toBe("Typing");
  expect(log.queryByText(/^Hi, I'm/)).toBeNull();
  expect(log.queryByRole("radiogroup")).toBeNull();
  // The transcript takes focus, so the question is one Tab away; the composer stays itself.
  expect(document.activeElement).toBe(
    screen.getByRole("log", { name: `Conversation with ${SAVED_BOT.name}` }),
  );
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  expect(input.placeholder).toBe(`Message ${SAVED_BOT.name}…`);
  expect(screen.queryByRole("region", { name: "Conversation starters" })).toBeNull();

  await vi.advanceTimersByTimeAsync(INTRO_TYPING_MS);
  expect(log.queryByRole("status")).toBeNull();
  expect(
    log.getByText(/^Hi, I'm Field notes\. Let's get things done\. I work on my own/),
  ).toBeTruthy();
  const question = within(
    log.getByRole("radiogroup", { name: "What would you most like help with?" }),
  );
  fireEvent.click(question.getByRole("radio", { name: "Documents and notes" }));
  fireEvent.click(question.getByRole("radio", { name: "Email, calendar and messages" }));
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    {
      botId: SAVED_BOT.id,
      text: "Documents and notes",
      clientNonce: expect.any(String),
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [2] },
      questions: true,
      marketingCards: true,
      appRequests: true,
      effort: "medium",
      autoApprove: false,
    },
    { signal: expect.any(AbortSignal) },
  );
});

test("leaving a new bot before its introduction arrives spends the reveal: it is simply there after", async () => {
  vi.useFakeTimers();
  bots.list.mockResolvedValue({ bots: [{ ...EXISTING_BOT }] });
  chat.get.mockImplementation(async ({ botId }: { botId: string }) =>
    botId === SAVED_BOT.id
      ? { messages: [structuredClone(SAVED_INTRO)], cursor: 1, run: null, live: null }
      : { messages: [], cursor: 0, run: null, live: null },
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await flushAsyncWork();
  fireEvent.click(screen.getByRole("button", { name: "New bot" }));
  await createNewBot();
  await flushAsyncWork();
  const typing = within(screen.getByRole("log", { name: `Conversation with ${SAVED_BOT.name}` }));
  expect(typing.getByRole("status").textContent).toBe("Typing");

  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  await flushAsyncWork();
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await flushAsyncWork();
  const log = within(screen.getByRole("log", { name: `Conversation with ${SAVED_BOT.name}` }));
  expect(log.queryByRole("status")).toBeNull();
  expect(log.getByRole("radiogroup", { name: "What would you most like help with?" })).toBeTruthy();
});

test("a bot is renamed in place from its chat heading", async () => {
  // A copy: the store merges the rename into the record it was given.
  bots.list.mockResolvedValue({ bots: [{ ...EXISTING_BOT }] });
  bots.rename.mockResolvedValueOnce({ bot: { ...EXISTING_BOT, name: "Library" } });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: EXISTING_BOT.name });
  fireEvent.click(within(chatIdentity()).getByRole("button", { name: EXISTING_BOT.name }));
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Bot name" });
  expect(field.value).toBe(EXISTING_BOT.name);
  fireEvent.input(field, { target: { value: "  Library " } });
  fireEvent.keyDown(field, { key: "Enter" });
  await settle();

  expect(bots.rename).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id, name: "Library" });
  expect(screen.getByRole("heading", { name: "Library" })).toBeTruthy();
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  expect(navigation.getByRole("button", { name: "Library" })).toBeTruthy();

  // Escape keeps the name; a failed save keeps the field open to try again.
  fireEvent.click(within(chatIdentity()).getByRole("button", { name: "Library" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), { target: { value: "Gone" } });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Bot name" }), { key: "Escape" });
  expect(screen.getByRole("heading", { name: "Library" })).toBeTruthy();
  bots.rename.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(within(chatIdentity()).getByRole("button", { name: "Library" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: "Stacks" },
  });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Bot name" }), { key: "Enter" });
  await settle();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Bot name" }).value).toBe("Stacks");
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t rename. Try again.");
  expect(screen.getByRole("textbox", { name: "Bot name" }).getAttribute("aria-invalid")).toBe(
    "true",
  );
  expect(bots.rename).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Bot name" }), { key: "Escape" });
});

test("Create hands keyboard focus to the new bot's composer", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: SAVED_BOT.name },
  });
  await createNewBot();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` }),
    ),
  );
});

test("a slow first save never pulls the owner away from where they went meanwhile", async () => {
  let finishCreate: ((result: { bot: Bot }) => void) | undefined;
  bots.create.mockImplementationOnce(
    () =>
      new Promise<{ bot: Bot }>((resolve) => {
        finishCreate = resolve;
      }),
  );
  bots.list.mockResolvedValue({ bots: [{ ...EXISTING_BOT }] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New bot" }));
  // Nothing is current while a new bot is drafted.
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  expect(
    navigation.getByRole("button", { name: EXISTING_BOT.name }).getAttribute("aria-current"),
  ).not.toBe("true");
  await createNewBot();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create" }).disabled).toBe(true);
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  expect(screen.getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();

  finishCreate?.({ bot: SAVED_BOT });
  await settle();
  expect(screen.getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
  expect(navigation.getByRole("button", { name: SAVED_BOT.name })).toBeTruthy();
  expect(bots.create).toHaveBeenCalledOnce();
  expect(chat.send).not.toHaveBeenCalled();
});

test("New bot during a slow first save opens a fresh draft and never saves twice", async () => {
  let finishCreate: ((result: { bot: Bot }) => void) | undefined;
  bots.create.mockImplementationOnce(
    () =>
      new Promise<{ bot: Bot }>((resolve) => {
        finishCreate = resolve;
      }),
  );
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: SAVED_BOT.name },
  });
  await createNewBot();
  fireEvent.click(screen.getAllByRole("button", { name: "New bot" })[0] as HTMLElement);

  const fresh = screen.getByRole<HTMLInputElement>("textbox", { name: "Bot name" });
  expect(fresh.value).toBe("");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create" }).disabled).toBe(false);
  fireEvent.input(fresh, { target: { value: "Sec" } });

  finishCreate?.({ bot: SAVED_BOT });
  await settle();
  // The saved bot joins the list; the fresh draft keeps the owner and their focus.
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  expect(navigation.getByRole("button", { name: SAVED_BOT.name })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Bot name" }).value).toBe("Sec");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Bot name" }));
  expect(bots.create).toHaveBeenCalledOnce();
  expect(chat.send).not.toHaveBeenCalled();
});

test("an open rename stays with its bot when the owner switches bots", async () => {
  const second: Bot = { ...SAVED_BOT, id: "test-second-bot", name: "Second" };
  bots.list.mockResolvedValue({ bots: [{ ...EXISTING_BOT }, { ...second }] });
  let failRename: ((error: Error) => void) | undefined;
  bots.rename.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        failRename = reject;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: EXISTING_BOT.name });
  fireEvent.click(within(chatIdentity()).getByRole("button", { name: EXISTING_BOT.name }));
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: "Research" },
  });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Bot name" }), { key: "Enter" });
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: second.name }));
  failRename?.(new Error("offline"));
  await settle();

  expect(bots.rename).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id, name: "Research" });
  expect(screen.getByRole("heading", { name: second.name })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Bot name" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("New bot opens a fresh draft, and leaving it uncreated saves nothing", async () => {
  bots.list.mockResolvedValueOnce({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
  fireEvent.input(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` }), {
    target: { value: "Keep this draft while choosing another bot." },
  });

  fireEvent.click(screen.getByRole("button", { name: "New bot" }));
  expect(screen.queryByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeNull();
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: "Unfinished bot" },
  });
  expect(screen.getByRole("heading", { name: "Unfinished bot" })).toBeTruthy();
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));

  expect(screen.getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Bot name" })).toBeNull();
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Message ${EXISTING_BOT.name}` })
      .value,
  ).toBe("Keep this draft while choosing another bot.");
  expect(bots.create).not.toHaveBeenCalled();
});

test("composer drafts stay with their bot in memory and cannot send without a model", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const store = vi.spyOn(Storage.prototype, "setItem");
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const { unmount } = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const firstDraft = "Collect the notes.\nKeep the open questions.";
  const secondDraft = "A separate research draft.";
  const firstInput = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  expect(firstInput.value).toBe("");
  fireEvent.input(firstInput, { target: { value: firstDraft } });
  fireEvent.keyDown(firstInput, { key: "Enter", code: "Enter" });
  fireEvent.keyDown(firstInput, { key: "Enter", code: "Enter", ctrlKey: true });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(send.disabled).toBe(true);
  fireEvent.click(send);
  expect(firstInput.value).toBe(firstDraft);

  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  const secondInput = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  expect(secondInput.value).toBe("");
  expect(screen.queryByDisplayValue(firstDraft)).toBeNull();
  fireEvent.input(secondInput, { target: { value: secondDraft } });

  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Message ${EXISTING_BOT.name}` })
      .value,
  ).toBe(firstDraft);
  expect(screen.queryByDisplayValue(secondDraft)).toBeNull();
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Message ${SAVED_BOT.name}` }).value,
  ).toBe(secondDraft);
  expect(bots.list).toHaveBeenCalledOnce();
  expect(bots.create).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  // Seen marks and the sidebar width are per-device conveniences; drafts never persist.
  expect(
    store.mock.calls.filter(([key]) => key !== "hush-chat-seen" && key !== "hush-sidebar-width"),
  ).toEqual([]);

  unmount();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: `Message ${EXISTING_BOT.name}`,
      })
    ).value,
  ).toBe("");
});

test("a connected model enables sending only after a message is entered", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "anthropic/claude-sonnet-4.5",
    computers: CLOUD_COMPUTER,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  fireEvent.input(input, { target: { value: "Sample message" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));
  expect(screen.queryByText("No model connected")).toBeNull();
});

test("a failed chat snapshot permits drafting but blocks sending until Try again restores the chat", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "anthropic/claude-sonnet-4.5",
    computers: CLOUD_COMPUTER,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  chat.get.mockRejectedValueOnce(new Error("Offline test failure"));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  expect(await screen.findByText("Couldn’t load this chat.")).toBeTruthy();
  // The stage reports the failure; the header only names the bot.
  const heading = chatIdentity();
  expect(heading.textContent).toBe("Archive");
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  expect(input.disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start voice chat" }).disabled).toBe(
    true,
  );
  fireEvent.input(input, { target: { value: "Draft while reconnecting" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(send.disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.click(send);
  expect(chat.send).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(send.disabled).toBe(false));
  expect(input.value).toBe("Draft while reconnecting");
  expect(screen.queryByText("Couldn’t load this chat.")).toBeNull();
  expect(heading.textContent).toBe("Archive");
  expect(chat.get).toHaveBeenCalledTimes(2);
});

test("a terminal subscription error disables sending and preserves the draft without retrying forever", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "anthropic/claude-sonnet-4.5",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  let failSubscription: ((error: Error) => void) | undefined;
  events.subscribe.mockImplementation(
    () =>
      new Promise<never>((_resolve, reject) => {
        failSubscription = reject;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "Unsent sample draft" } });

  await waitFor(() => expect(events.subscribe).toHaveBeenCalledOnce());
  failSubscription?.(new ORPCError("UNAUTHORIZED"));
  await settle();

  expect(await screen.findByText("Couldn’t load this chat.")).toBeTruthy();
  expect(input.disabled).toBe(false);
  expect(input.value).toBe("Unsent sample draft");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    true,
  );
  // Nothing retries until Try again or a reselection.
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(events.subscribe).toHaveBeenCalledOnce();
  expect(chat.send).not.toHaveBeenCalled();
});

test("a draft typed during an in-flight send survives and a failed send restores the sent text", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "anthropic/claude-sonnet-4.5",
    computers: CLOUD_COMPUTER,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  let finishSend: (() => void) | undefined;
  chat.send.mockImplementationOnce(
    () =>
      new Promise<{ runId: string }>((resolve) => {
        finishSend = () => resolve({ runId: "test-run" });
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));

  fireEvent.input(input, { target: { value: "First message" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  fireEvent.click(send);
  // The draft clears when the send starts, so finishing cannot wipe later typing.
  await waitFor(() => expect(input.value).toBe(""));
  fireEvent.input(input, { target: { value: "Typed while sending" } });
  finishSend?.();
  await settle();
  expect(input.value).toBe("Typed while sending");
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    {
      botId: EXISTING_BOT.id,
      text: "First message",
      clientNonce: expect.any(String),
      questions: true,
      marketingCards: true,
      appRequests: true,
      effort: "medium",
      autoApprove: false,
    },
    { signal: expect.any(AbortSignal) },
  );

  // A send refused before anything was stored restores the sent text when nothing newer was
  // typed. The button is new: it left with the empty draft and came back with the text.
  chat.send.mockRejectedValueOnce(new ORPCError("BAD_REQUEST", { status: 400 }));
  const sendAgain = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(sendAgain().disabled).toBe(false));
  fireEvent.click(sendAgain());
  expect(await screen.findByText("Something went wrong.")).toBeTruthy();
  expect(input.value).toBe("Typed while sending");

  // A failed send never overwrites a newer draft typed while it was in flight, and never loses
  // its own words either: they come back ahead of it.
  let failSend: ((error: Error) => void) | undefined;
  chat.send.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        failSend = reject;
      }),
  );
  fireEvent.click(sendAgain());
  await waitFor(() => expect(input.value).toBe(""));
  fireEvent.input(input, { target: { value: "Newer draft" } });
  failSend?.(new ORPCError("BAD_REQUEST", { status: 400 }));
  await settle();
  expect(input.value).toBe("Typed while sending\n\nNewer draft");
});

test("a refused screen stream re-checks the computer status and the panel follows it", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status
    .mockResolvedValueOnce({ status: { state: "running" }, control: BOT_CONTROL })
    .mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  let answerStream: ((response: Response) => void) | undefined;
  const fetch = vi.fn(
    (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        answerStream = resolve;
      }),
  );
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    /\/frame(?:\?|$)/.test(requestUrl(input))
      ? Promise.resolve(new Response(null, { status: 501 }))
      : fetch(input, init),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  // The owner opens the live screen explicitly.
  await openComputer();
  expect(await screen.findByRole("img", { name: "Computer screen" })).toBeTruthy();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(requestUrl(fetch.mock.calls[0]?.[0] ?? "")).toBe(`/computers/${EXISTING_BOT.id}/stream`);
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  // The icon-only control exposes the factual state in its accessible description.
  expect(computerToggle("Running")).toBeTruthy();
  // The API refuses the stream of a computer that is no longer running.
  answerStream?.(new Response(null, { status: 404 }));
  await settle();

  await waitFor(() => expect(computer.status).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull());
  // The workspace control keeps the state accessible without a duplicate panel header.
  expect(computerToggle("Off").getAttribute("data-state")).toBe("off");

  // Closing the panel removes its contents and lands focus on the chip,
  // which reopens it.
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  expect(screen.queryByRole("button", { name: "Close computer" })).toBeNull();
  const chip = computerToggle("Off");
  expect(document.activeElement).toBe(chip);
  fireEvent.click(chip);
  expect(screen.getByRole("button", { name: "Close computer" })).toBeTruthy();
});

test("the owner takes over a running computer, operates it, and hands it back", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  const sendFrame = framedScreens();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  await openComputer();
  const frame = await screen.findByRole<HTMLCanvasElement>("img", { name: "Computer screen" });
  // jsdom lays nothing out: give the canvas a rendered box, then a 1280x800
  // desktop frame, which names the screen the owner's pointer maps to.
  frame.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 200 }) as DOMRect;
  await sendFrame();

  // View-only until the owner takes over: nothing is forwarding input yet.
  expect(
    screen.getByRole("group", { name: "Desktop preview" }).getAttribute("tabindex"),
  ).toBeNull();
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Return control" })).toBeNull();
  expect(document.querySelector(".computer-bar-text")?.textContent).toBe(
    `${EXISTING_BOT.name} has control`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  expect(computer.takeOver).toHaveBeenCalledExactlyOnceWith(
    { botId: EXISTING_BOT.id },
    { signal: expect.any(AbortSignal) },
  );
  // Under control the frame is a focusable application surface.
  const desktop = await screen.findByRole("application", { name: "Desktop" });
  expect(desktop.getAttribute("tabindex")).toBe("0");
  expect(document.querySelector(".computer-bar-text")?.textContent).toBe("You have control");

  fireEvent.mouseDown(desktop, { clientX: 160, clientY: 100, button: 0 });
  await waitFor(() =>
    expect(computer.input).toHaveBeenCalledWith({
      botId: EXISTING_BOT.id,
      actions: [{ type: "click", x: 640, y: 400, button: "left" }],
    }),
  );
  fireEvent.keyDown(desktop, { key: "Enter" });
  await waitFor(() =>
    expect(computer.input).toHaveBeenLastCalledWith({
      botId: EXISTING_BOT.id,
      actions: [{ type: "key", keys: "Return" }],
    }),
  );

  // Refused input (the desktop was handed back meanwhile) resyncs through returnControl.
  computer.input.mockRejectedValueOnce(new ORPCError("CONFLICT"));
  fireEvent.keyDown(desktop, { key: "a" });
  await waitFor(() =>
    expect(computer.returnControl).toHaveBeenCalledExactlyOnceWith(
      { botId: EXISTING_BOT.id },
      { signal: expect.any(AbortSignal) },
    ),
  );
  await waitFor(() => expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull());
  expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();

  // Shift+Escape is the keyboard way out: never forwarded, always returns control.
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  await screen.findByRole("application", { name: "Desktop" });
  const callsBefore = computer.input.mock.calls.length;
  fireEvent.keyDown(screen.getByRole("application", { name: "Desktop" }), {
    key: "Escape",
    shiftKey: true,
  });
  expect(computer.returnControl).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Return control" })).toBeNull());
  expect(computer.input.mock.calls.length).toBe(callsBefore);

  // The release chord also works after focus has left the desktop.
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  await screen.findByRole("application", { name: "Desktop" });
  fireEvent.keyDown(document, { key: "Escape", shiftKey: true });
  expect(computer.returnControl).toHaveBeenCalledTimes(3);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Return control" })).toBeNull());
  expect(computer.input.mock.calls.length).toBe(callsBefore);
  // The shared default survives the handoffs: the store replaces control, never merges into it.
  expect(BOT_CONTROL).toEqual({ holder: "bot", request: null });
});

test("a missing handoff response expires, refreshes control and permits a retry", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  let finish: ((result: { control: ComputerControl }) => void) | undefined;
  computer.takeOver.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  await screen.findByRole("button", { name: "Take over" });
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  const signal = computer.takeOver.mock.calls[0]?.[1]?.signal as AbortSignal;
  expect(signal.aborted).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Take over" }).disabled).toBe(true);

  await vi.advanceTimersByTimeAsync(15_000);
  await flushAsyncWork();
  expect(signal.aborted).toBe(true);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t confirm control. Try again.");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Take over" }).disabled).toBe(false);
  expect(computer.status.mock.calls.length).toBeGreaterThan(1);
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();

  // Even a transport that ignores cancellation cannot apply an expired reply.
  finish?.({ control: OWNER_CONTROL });
  await flushAsyncWork();
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  await flushAsyncWork();
  expect(screen.getByRole("application", { name: "Desktop" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a control event confirms a lost response and an older reply cannot undo the next handoff", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  const emit = streamEvents();
  let finishTakeOver: ((result: { control: ComputerControl }) => void) | undefined;
  let finishReturn: ((result: { control: ComputerControl }) => void) | undefined;
  computer.takeOver.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishTakeOver = resolve;
      }),
  );
  computer.returnControl.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishReturn = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  fireEvent.click(await screen.findByRole("button", { name: "Take over" }));
  await emit({ type: "computer.control", surface: "own", seq: 1, control: OWNER_CONTROL });
  const returnButton = screen.getByRole<HTMLButtonElement>("button", { name: "Return control" });
  expect(returnButton.disabled).toBe(false);
  fireEvent.click(returnButton);
  expect(returnButton.disabled).toBe(true);

  finishTakeOver?.({ control: OWNER_CONTROL });
  await settle();
  expect(returnButton.disabled).toBe(true);
  await emit({ type: "computer.control", surface: "own", seq: 2, control: BOT_CONTROL });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Take over" }).disabled).toBe(false);
  finishReturn?.({ control: BOT_CONTROL });
  await settle();
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("leaving the desktop hands it back: closing the panel and switching bots return control", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  await screen.findByRole("application", { name: "Desktop" });
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  await waitFor(() =>
    expect(computer.returnControl).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id }),
  );
  // Reopening shows the bot back in charge.
  fireEvent.click(computerToggle("Running"));
  expect(await screen.findByRole("button", { name: "Take over" })).toBeTruthy();
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  await screen.findByRole("application", { name: "Desktop" });
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: SAVED_BOT.name,
    }),
  );
  expect(computer.returnControl).toHaveBeenCalledTimes(2);
  expect(computer.returnControl).toHaveBeenLastCalledWith({ botId: EXISTING_BOT.id });
  await screen.findByRole("img", { name: "Computer screen" });
  expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
  expect(computer.takeOver).toHaveBeenCalledTimes(2);
  expect(computer.input).not.toHaveBeenCalled();
});

test("a Confidential bot's computer has no duplicate title or shield", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  // Its cloud provider can see the computer; the shield marks private inference alone.
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  const panel = screen.getByRole("complementary", { name: "Computer" });
  expect(panel.querySelector(".computer-title")).toBeNull();
  expect(panel.querySelector(".shield")).toBeNull();
  expect(screen.queryByRole("img", { name: /^Confidential computer/ })).toBeNull();
  expect(computerToggle("Running").querySelector(".shield")).toBeNull();
});

test("a takeover that lands after the panel closed hands the desktop straight back", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  let finishTakeOver: ((result: { control: ComputerControl }) => void) | undefined;
  computer.takeOver.mockImplementationOnce(
    () =>
      new Promise<{ control: ComputerControl }>((resolve) => {
        finishTakeOver = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  // The panel closes while the takeover is still in flight: nothing held yet.
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  expect(computer.returnControl).not.toHaveBeenCalled();

  finishTakeOver?.({ control: OWNER_CONTROL });
  await settle();
  await waitFor(() =>
    expect(computer.returnControl).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id }),
  );
});

test("a takeover that lands after switching bots returns the old bot's desktop", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  let finishTakeOver: ((result: { control: ComputerControl }) => void) | undefined;
  computer.takeOver.mockImplementationOnce(
    () =>
      new Promise<{ control: ComputerControl }>((resolve) => {
        finishTakeOver = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: SAVED_BOT.name,
    }),
  );
  expect(computer.returnControl).not.toHaveBeenCalled();

  finishTakeOver?.({ control: OWNER_CONTROL });
  await settle();
  await waitFor(() =>
    expect(computer.returnControl).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id }),
  );
  // The new bot's workspace never saw owner control.
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
});

test("the control baseline loads after the chat snapshot so no transition is lost", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  let finishGet: ((snapshot: ChatGetOutput) => void) | undefined;
  chat.get.mockImplementationOnce(
    () =>
      new Promise<ChatGetOutput>((resolve) => {
        finishGet = resolve;
      }),
  );
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  await waitFor(() =>
    expect(chat.get).toHaveBeenCalledWith({
      botId: EXISTING_BOT.id,
      questions: true,
      marketingCards: true,
      appRequests: true,
    }),
  );
  // The status snapshot must not predate the cursor it will replay from.
  expect(computer.status).not.toHaveBeenCalled();

  finishGet?.({ messages: [], cursor: 0, run: null, live: null });
  await settle();
  await waitFor(() => expect(computer.status).toHaveBeenCalledWith({ botId: EXISTING_BOT.id }));
  await openComputer();
  expect(await screen.findByRole("img", { name: "Computer screen" })).toBeTruthy();
});

type StatusResult = { status: ComputerStatus; control: ComputerControl };

/**
 * The account stream the test feeds by hand; frames queue until the stream
 * asks. `emit` resolves once the store applied the durable event (one
 * animation frame later); `emit.stream` takes any other frame.
 */
function streamEvents() {
  const stream = createTestStream();
  events.subscribe.mockImplementation(async () => stream);
  const emit = (event: BotEvent, botId: string = EXISTING_BOT.id) =>
    delivered(stream.push({ kind: "event", botId, event }));
  return Object.assign(emit, { stream });
}

const BOOT_PROGRESS: BootProgress = {
  steps: [
    { id: "reserve", weight: 2, expectedMs: 1_000 },
    { id: "boot", weight: 24, expectedMs: 18_000 },
    { id: "verify", weight: 4, expectedMs: 3_000 },
  ],
  active: 1,
  stepStartedAt: "2026-01-01T00:00:01.000Z",
  startedAt: "2026-01-01T00:00:00.000Z",
};

test("a newly created bot keeps chat visible until its computer is opened manually", async () => {
  bots.list.mockResolvedValue({ bots: [SAVED_BOT, EXISTING_BOT] });
  const emit = streamEvents();
  let finishStatus: ((result: StatusResult) => void) | undefined;
  computer.status.mockImplementationOnce(
    () =>
      new Promise<StatusResult>((resolve) => {
        finishStatus = resolve;
      }),
  );
  const view = renderWithProps(Home, {
    ...HOME_PROPS,
    initialBotId: EXISTING_BOT.id,
    initialComputerOpen: true,
    onSignOut: () => {},
  });
  const input = await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  await openComputer();
  const panel = within(screen.getByRole("complementary", { name: "Computer" }));
  expect(input).toBeTruthy();
  await waitFor(() => expect(panel.getByRole("status").textContent).toBe("Connecting…"));
  expect(panel.getByRole("status").querySelector("[data-indeterminate]")).toBeTruthy();
  finishStatus?.({
    status: { state: "starting", progress: BOOT_PROGRESS },
    control: BOT_CONTROL,
  });
  await settle();
  fireEvent.click(panel.getByText("Startup"));
  expect(panel.getByRole("progressbar", { name: "Booting the machine" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBe(input);
  expect(computer.start).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole("button", { name: "Close computer" }));
  await emit({
    type: "computer.status",
    surface: "own",
    seq: 1,
    status: { state: "starting", progress: BOOT_PROGRESS },
  });
  view.setProps({ initialComputerOpen: true });
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
});

test("a newly created unavailable computer stays closed until explicitly opened", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "unavailable" }, control: BOT_CONTROL });
  render(() => (
    <Home {...HOME_PROPS} initialBotId={EXISTING_BOT.id} initialComputerOpen onSignOut={() => {}} />
  ));
  await findComputerToggle("Not connected");
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  await openComputer();
  expect(await screen.findByText("No computer connected")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  expect(computer.start).not.toHaveBeenCalled();
});

test("a newly created Off computer stays off until it is opened or messaged", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  render(() => (
    <Home {...HOME_PROPS} initialBotId={EXISTING_BOT.id} initialComputerOpen onSignOut={() => {}} />
  ));
  await findComputerToggle("Off");
  await settle();
  expect(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  expect(computer.status).toHaveBeenCalledOnce();
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(computer.start).not.toHaveBeenCalled();
});

test("the chat renders and streams before the computer's status answers", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  let finishStatus: ((result: StatusResult) => void) | undefined;
  computer.status.mockImplementationOnce(
    () =>
      new Promise<StatusResult>((resolve) => {
        finishStatus = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  // A slow provider no longer holds the chat on "Connecting…".
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  await waitFor(() =>
    expect(events.subscribe).toHaveBeenCalledExactlyOnceWith(
      { cursors: expect.any(Object) },
      { signal: expect.any(AbortSignal) },
    ),
  );
  expect(computer.status).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id });
  // Unknown is not "Not connected".
  expect(computerToggle("Connecting…")).toBeTruthy();

  finishStatus?.({ status: { state: "running" }, control: BOT_CONTROL });
  await settle();
  expect(computerToggle("Running")).toBeTruthy();
  await openComputer();
  expect(await screen.findByRole("img", { name: "Computer screen" })).toBeTruthy();
});

test("stream events that land before the status answer win over it", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  let finishStatus: ((result: StatusResult) => void) | undefined;
  computer.status.mockImplementationOnce(
    () =>
      new Promise<StatusResult>((resolve) => {
        finishStatus = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await waitFor(() => expect(events.subscribe).toHaveBeenCalled());

  // Boot events update the status without opening the viewer.
  await emit({
    type: "computer.status",
    surface: "own",
    seq: 1,
    status: { state: "starting", progress: BOOT_PROGRESS },
  });
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  await openComputer();
  fireEvent.click(screen.getByText("Startup"));
  expect(screen.getByRole("progressbar", { name: "Booting the machine" })).toBeTruthy();
  await emit({
    type: "computer.control",
    surface: "own",
    seq: 2,
    control: { holder: "bot", request: { reason: "Please sign in to the bank." } },
  });

  // A baseline read before those events must not drag the computer back.
  finishStatus?.({ status: { state: "off" }, control: BOT_CONTROL });
  await settle();
  expect(computerToggle("Starting…").getAttribute("data-state")).toBe("starting");
  expect(screen.getByRole("progressbar", { name: "Booting the machine" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();

  await emit({ type: "computer.status", surface: "own", seq: 3, status: { state: "running" } });
  expect(await screen.findByText("Please sign in to the bank.")).toBeTruthy();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

test("a starting computer's status is re-read every 3s, only while the tab is visible", async () => {
  vi.useFakeTimers();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status
    .mockResolvedValueOnce({ status: { state: "starting" }, control: BOT_CONTROL })
    .mockResolvedValueOnce({
      status: { state: "starting", progress: BOOT_PROGRESS },
      control: BOT_CONTROL,
    })
    .mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  try {
    render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
    await flushAsyncWork();
    expect(computer.status).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
    fireEvent.click(computerDp());
    fireEvent.click(screen.getByText("Startup"));
    // A provider that reports no steps boots behind a moving bar.
    expect(screen.getByRole("progressbar", { name: "Starting…" })).toBeTruthy();

    await vi.advanceTimersByTimeAsync(2_999);
    await settle();
    expect(computer.status).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(computer.status).toHaveBeenCalledTimes(2);
    await flushAsyncWork();
    // The answer carries the boot's steps, which the panel follows.
    expect(screen.getByRole("progressbar", { name: "Booting the machine" })).toBeTruthy();

    // A hidden tab stops asking; showing it again resumes on the same tick.
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(computer.status).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(computer.status).toHaveBeenCalledTimes(3);
    await flushAsyncWork();

    // The boot's end is enough even when no event reports it; polling then stops.
    expect(computerToggle("Running")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(computer.status).toHaveBeenCalledTimes(3);
  } finally {
    delete (document as { hidden?: boolean }).hidden;
  }
});

test("a starting computer on a hidden tab waits to be shown before its status is re-read", async () => {
  vi.useFakeTimers();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "starting" }, control: BOT_CONTROL });
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  try {
    render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
    await flushAsyncWork();
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(computer.status).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(computer.status).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(computer.status).toHaveBeenCalledTimes(3);
  } finally {
    delete (document as { hidden?: boolean }).hidden;
  }
});

test("a status answer that lands after an event moved the boot on is dropped", async () => {
  vi.useFakeTimers();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  let finishPoll: ((result: StatusResult) => void) | undefined;
  computer.status
    .mockResolvedValueOnce({ status: { state: "starting" }, control: BOT_CONTROL })
    .mockImplementationOnce(
      () =>
        new Promise<StatusResult>((resolve) => {
          finishPoll = resolve;
        }),
    );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await flushAsyncWork();
  await vi.advanceTimersByTimeAsync(3_000);
  await settle();
  expect(computer.status).toHaveBeenCalledTimes(2);

  // Both land before the next render: the event first, then the older answer.
  await emit({ type: "computer.status", surface: "own", seq: 1, status: { state: "running" } });
  for (let hop = 0; hop < 10; hop += 1) await Promise.resolve();
  finishPoll?.({ status: { state: "starting" }, control: BOT_CONTROL });
  await settle();
  await flushAsyncWork();
  expect(computerToggle("Running")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(30_000);
  await settle();
  expect(computer.status).toHaveBeenCalledTimes(2);
});

test("the chat header toggles the selected task's computer without losing its draft or taking control", async () => {
  const task: Bot = {
    ...EXISTING_BOT,
    id: "test-task",
    name: "Task",
    parentBotId: EXISTING_BOT.id,
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, task] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} initialBotId={task.id} onSignOut={() => {}} />);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message Task" });
  fireEvent.input(draft, { target: { value: "Keep this thought" } });
  await settle();
  const toggle = botActions().getByRole("button", { name: "Computer" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(computer.start).not.toHaveBeenCalled();

  toggle.focus();
  fireEvent.click(toggle);
  await screen.findByRole("img", { name: "Computer screen" });
  const panel = screen.getByRole("complementary", { name: "Computer" });
  expect(panel.id).toBe(toggle.getAttribute("aria-controls"));
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(computer.start).toHaveBeenCalledExactlyOnceWith({ botId: task.id });
  expect(screen.getByRole("heading", { name: `${EXISTING_BOT.name} / Task` })).toBeTruthy();

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(document.activeElement).toBe(toggle);
  expect(screen.getByRole("textbox", { name: "Message Task" })).toBe(draft);
  expect(draft.value).toBe("Keep this thought");

  fireEvent.click(toggle);
  await screen.findByRole("img", { name: "Computer screen" });
  expect(computer.start).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  expect(document.activeElement).toBe(toggle);
  expect(computer.takeOver).not.toHaveBeenCalled();
  expect(computer.returnControl).not.toHaveBeenCalled();
  expect(computer.input).not.toHaveBeenCalled();
});

test("the header opens an overlay with the sidebar collapsed and restores focus to its visible trigger", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 1100px)",
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const toggle = await screen.findByRole("button", { name: "Computer" });
  fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  toggle.focus();
  fireEvent.click(toggle);
  const close = await screen.findByRole("button", { name: "Close computer" });
  expect(document.activeElement).toBe(close);
  expect(screen.queryByRole("button", { name: "Computer" })).toBeNull();
  fireEvent.click(close);
  expect(screen.getByRole("button", { name: "Computer" })).toBe(toggle);
  expect(document.activeElement).toBe(toggle);
  expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
});

test("closing a computer opened from a now-collapsed sidebar focuses the chat control", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  expect(document.activeElement).toBe(botActions().getByRole("button", { name: "Computer" }));
});

test("closing the computer after switching bots focuses the current chat control", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: SAVED_BOT.name,
    }),
  );
  await screen.findByRole("textbox", { name: `Message ${SAVED_BOT.name}` });
  const close = screen.getByRole("button", { name: "Close computer" });
  close.focus();
  fireEvent.click(close);
  expect(document.activeElement).toBe(botActions().getByRole("button", { name: "Computer" }));
});

test("the overlay layout never auto-opens the computer over the chat", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 1100px)",
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const chip = await findComputerToggle("Running");
  // The running computer stays put until the owner opens it.
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
  const composer = await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  fireEvent.input(composer, { target: { value: "Keep this thought" } });
  fireEvent.click(chip);
  expect(await screen.findByRole("img", { name: "Computer screen" })).toBeTruthy();
  // Covered controls cannot receive keyboard focus; returning preserves the draft.
  expect(screen.queryByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  expect(
    (screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` }) as HTMLTextAreaElement)
      .value,
  ).toBe("Keep this thought");
});

test("the bot's request for help shows its reason and a control event ends owner control", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });

  await emit({
    type: "computer.control",
    surface: "own",
    seq: 1,
    control: { holder: "bot", request: { reason: "Please sign in to the bank." } },
  });
  expect(await screen.findByText("Please sign in to the bank.")).toBeTruthy();
  expect(document.querySelector(".computer-bar-text")?.textContent).toBe(
    `${EXISTING_BOT.name} needs you`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  await screen.findByRole("application", { name: "Desktop" });
  expect(screen.queryByText("Please sign in to the bank.")).toBeNull();

  // The idle hand-back arrives as a control event: the owner's input stops at once.
  await emit({ type: "computer.control", surface: "own", seq: 2, control: BOT_CONTROL });
  await waitFor(() => expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull());
  expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
  expect(computer.returnControl).not.toHaveBeenCalled();
});

test("computer expansion keeps one live screen and restores the chat draft and focus", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  await openComputer();
  const canvas = await screen.findByRole("img", { name: "Computer screen" });
  const draft = await screen.findByRole("textbox", { name: "Message Archive" });
  fireEvent.input(draft, { target: { value: "Keep this thought" } });
  fireEvent.click(screen.getByRole("button", { name: "Expand computer" }));
  const pane = screen.getByRole("complementary", { name: "Computer" });
  expect(pane.getAttribute("data-expanded")).toBe("true");
  expect(screen.getByRole("img", { name: "Computer screen" })).toBe(canvas);
  expect(screen.queryByRole("region", { name: "Agent chat" })).toBeNull();
  expect(screen.getByRole("navigation", { name: "Bots" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();

  fireEvent.keyDown(document, { key: "Escape" });
  expect(pane.hasAttribute("data-expanded")).toBe(false);
  expect(screen.getByRole("textbox", { name: "Message Archive" })).toBe(draft);
  expect(draft.getAttribute("aria-label")).toBe("Message Archive");
  expect((draft as HTMLTextAreaElement).value).toBe("Keep this thought");
  expect(screen.getByRole("img", { name: "Computer screen" })).toBe(canvas);

  fireEvent.click(screen.getByRole("button", { name: "Expand computer workspace" }));
  expect(pane.getAttribute("data-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Close computer" }));
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "Message Archive" })).toBe(draft);
  expect(document.activeElement).toBe(computerToggle("Running"));
});

test("opening an Off computer starts it and offers no control before it is running", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  // A boot in progress: the result resyncs the chip, control waits for "running".
  computer.start.mockResolvedValue({ status: { state: "starting" } });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  await findComputerToggle("Off");
  expect(computer.start).not.toHaveBeenCalled();
  await openComputer();
  await waitFor(() => expect(computer.start).toHaveBeenCalledWith({ botId: EXISTING_BOT.id }));
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  expect((await findComputerToggle("Starting…")).getAttribute("data-state")).toBe("starting");
});

test.each(["off", "error"] as const)(
  "opening a paid %s computer starts it once and never loops after failure",
  async (state) => {
    bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
    const answer = heldStatuses();
    const emit = streamEvents();
    computer.start.mockRejectedValue(new Error("Startup unavailable"));
    render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
    await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
    await answer(EXISTING_BOT.id, { state });
    expect(computer.start).not.toHaveBeenCalled();
    await openComputer();
    await waitFor(() =>
      expect(computer.start).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn’t start the computer. Try again.",
    );
    expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    await emit({ type: "computer.status", surface: "own", seq: 1, status: { state: "error" } });
    await emit({ type: "computer.status", surface: "own", seq: 2, status: { state: "off" } });
    expect(computer.start).toHaveBeenCalledOnce();
    expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("a locked focused computer never starts in the background", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} me={UNPLANNED_ME} onSignOut={() => {}} />);
  await findComputerToggle("Off");
  await flushAsyncWork();
  expect(computer.start).not.toHaveBeenCalled();
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("switching focus never starts a computer; an open pane starts each bot it shows once", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await findComputerToggle("Off");
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await findComputerToggle("Off");
  await settle();
  expect(computer.start).not.toHaveBeenCalled();
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();

  await openComputer();
  await waitFor(() => expect(computer.start).toHaveBeenCalledTimes(1));
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  await waitFor(() => expect(computer.start).toHaveBeenCalledTimes(2));
  expect(computer.start.mock.calls.map(([request]) => request.botId)).toEqual([
    SAVED_BOT.id,
    EXISTING_BOT.id,
  ]);
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
});

test("a pane left open through an idle stop never restarts the computer", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await findComputerToggle("Running");
  await openComputer();
  await emit({ type: "computer.status", surface: "own", seq: 1, status: { state: "off" } });
  expect(computerToggle("Off")).toBeTruthy();
  const panel = within(screen.getByRole("complementary", { name: "Computer" }));
  expect(panel.getByRole("button", { name: "Start" })).toBeTruthy();
  expect(computer.start).not.toHaveBeenCalled();
  await emit({ type: "computer.status", surface: "own", seq: 2, status: { state: "error" } });
  expect(computer.start).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole("button", { name: "Start" }));
  expect(computer.start).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id });
});

test("an opening or a Start click while an app is opening never starts the computer", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  let finish: (result: { status: { state: "running" }; control: ComputerControl }) => void =
    () => {};
  computer.openApp.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await findComputerToggle("Off");
  fireEvent.click(screen.getByRole("button", { name: "Connect apps" }));
  fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
  await settle();
  expect(computer.openApp).toHaveBeenCalledExactlyOnceWith({
    botId: EXISTING_BOT.id,
    appId: "gmail",
  });
  // openApp owns the boot: the pane's opening on an off computer asks for nothing.
  const panel = within(screen.getByRole("complementary", { name: "Computer" }));
  expect(computer.start).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole("button", { name: "Start" }));
  await settle();
  expect(computer.start).not.toHaveBeenCalled();
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  finish({ status: { state: "running" }, control: BOT_CONTROL });
  await findComputerToggle("Running");
  expect(computer.start).not.toHaveBeenCalled();
});

test("a delayed computer start cannot overwrite the next bot's computer status", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  computer.status.mockImplementation(async ({ botId }: { botId: string }) => ({
    status: { state: botId === EXISTING_BOT.id ? "off" : "unavailable" },
    control: BOT_CONTROL,
  }));
  let finishStart: ((result: { status: { state: "running" } }) => void) | undefined;
  computer.start.mockImplementationOnce(
    () =>
      new Promise<{ status: { state: "running" } }>((resolve) => {
        finishStart = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const computerButton = await findComputerToggle("Off");
  await waitFor(() => expect(computerButton.getAttribute("data-state")).toBe("off"));
  // The opening's start is the pending one.
  fireEvent.click(computerButton);
  expect(computer.start).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id });

  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: SAVED_BOT.name,
    }),
  );
  await waitFor(() =>
    expect(chat.get).toHaveBeenLastCalledWith({
      botId: SAVED_BOT.id,
      questions: true,
      marketingCards: true,
      appRequests: true,
    }),
  );
  // A manually opened panel remains open and reports the next computer honestly.
  await findComputerToggle("Not connected");
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();

  finishStart?.({ status: { state: "running" } });
  await settle();

  expect(computerToggle("Not connected").getAttribute("data-state")).toBe("unavailable");
  const panel = screen.getByRole("complementary", { name: "Computer" });
  expect(panel.querySelector(".computer-title")).toBeNull();
  expect(within(panel).getByText("No computer connected")).toBeTruthy();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  expect(computer.input).not.toHaveBeenCalled();
});

test("Chat options opens from a separate control, restores focus on Escape and dismisses outside", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  const identity = chatIdentity();
  expect(identity.tagName).not.toBe("BUTTON");
  expect(identity.hasAttribute("aria-expanded")).toBe(false);
  expect(within(identity).queryByRole("button", { name: "Chat options" })).toBeNull();
  expect(within(identity).getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
  const trigger = screen.getByRole("button", { name: "Chat options" });
  trigger.focus();
  fireEvent.click(trigger);

  const panel = screen.getByRole("complementary", { name: "Chat options" });
  expect(trigger.getAttribute("aria-controls")).toBe(panel.id);
  expect(panel.id).not.toBe("");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(
    within(panel).getByRole("button", { name: "Close chat options" }),
  );
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "Chat options" })).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);

  fireEvent.click(trigger);
  input.focus();
  fireEvent.pointerDown(input);
  expect(screen.queryByRole("complementary", { name: "Chat options" })).toBeNull();
  expect(document.activeElement).toBe(input);
  expect(chat.send).not.toHaveBeenCalled();
});

test("Chat options opens honest Call and Slack dialogs and keeps an unavailable computer discoverable", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const detailsButton = await screen.findByRole("button", { name: "Chat options" });
  const computerButton = await findComputerToggle("Not connected");
  expect(computerButton.getAttribute("aria-description")).toBe("Not connected");
  fireEvent.click(detailsButton);
  const panel = screen.getByRole("complementary", { name: "Chat options" });
  expect(detailsButton.getAttribute("aria-expanded")).toBe("true");
  expect(within(panel).getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();

  fireEvent.click(within(panel).getByRole("button", { name: "Call" }));
  const call = screen.getByRole("dialog", { name: `Call ${EXISTING_BOT.name}` });
  expect(within(call).getByText("Not connected")).toBeTruthy();
  expect(
    within(call).getByText("Voice calling isn’t connected to this workspace yet."),
  ).toBeTruthy();
  fireEvent.click(within(call).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(within(panel).getByRole("button", { name: "Slack" }));
  const slack = screen.getByRole("dialog", { name: "Slack" });
  expect(within(slack).getByText("Not connected")).toBeTruthy();
  expect(within(slack).getByText("Slack isn’t connected to this workspace yet.")).toBeTruthy();
  fireEvent.click(within(slack).getByRole("button", { name: "Done" }));

  fireEvent.click(within(panel).getByRole("button", { name: "Open computer" }));
  expect(screen.queryByRole("complementary", { name: "Chat options" })).toBeNull();
  const computerPanel = screen.getByRole("complementary", { name: "Computer" });
  expect(within(computerPanel).getByText("No computer connected")).toBeTruthy();
  expect(within(computerPanel).queryByRole("button", { name: "Start" })).toBeNull();
  expect(within(computerPanel).queryByRole("button", { name: "Take over" })).toBeNull();
  expect(computerButton.getAttribute("aria-pressed")).toBe("true");
  expect(chat.send).not.toHaveBeenCalled();
  expect(computer.start).not.toHaveBeenCalled();
  expect(computer.input).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("the agent dropdown preserves the running computer pane and the message draft", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  const frame = await screen.findByRole("img", { name: "Computer screen" });
  const computerPanel = screen.getByRole("complementary", { name: "Computer" });
  expect(computerPanel.querySelector(".computer-title")).toBeNull();
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  fireEvent.input(input, { target: { value: "Keep this sample draft" } });

  const heading = screen.getByRole("button", { name: "Chat options" });
  fireEvent.click(heading);
  expect(screen.getByRole("complementary", { name: "Chat options" })).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Computer" })).toBe(computerPanel);
  expect(within(computerPanel).getByRole("img", { name: "Computer screen" })).toBe(frame);
  expect(computerToggle("Running").getAttribute("aria-pressed")).toBe("true");
  expect(input.value).toBe("Keep this sample draft");

  fireEvent.click(screen.getByRole("button", { name: "Close chat options" }));
  expect(screen.queryByRole("complementary", { name: "Chat options" })).toBeNull();
  expect(screen.getByRole("complementary", { name: "Computer" })).toBe(computerPanel);
  expect(within(computerPanel).getByRole("img", { name: "Computer screen" })).toBe(frame);
  expect(input.value).toBe("Keep this sample draft");
  expect(computer.start).not.toHaveBeenCalled();
  expect(computer.input).not.toHaveBeenCalled();
  expect(chat.send).not.toHaveBeenCalled();
});

test("the workspace bar toggles the computer and switches bots while preserving their drafts", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  const { container } = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  const workspace = container.firstElementChild;
  expect(screen.queryByRole("navigation", { name: "Workspace view" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Chat view" })).toBeNull();
  const firstDraft = "A draft for Archive.";
  const secondDraft = "A draft for Field notes.";
  fireEvent.input(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` }), {
    target: { value: firstDraft },
  });

  fireEvent.click(computerDp());
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  // Any close path lands keyboard focus on the chip.
  expect(document.activeElement).toBe(computerToggle("Running"));
  expect(computerDp().getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(computerDp());
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(computerDp().getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(computerDp());
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Close computer tab" })).toBeNull();

  expect(workspace?.getAttribute("data-sidebar-collapsed")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  expect(workspace?.getAttribute("data-sidebar-collapsed")).toBe("true");
  expect(screen.getByRole("button", { name: "Show sidebar" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
  expect(workspace?.getAttribute("data-sidebar-collapsed")).toBeNull();
  expect(screen.getByRole("button", { name: "Hide sidebar" }).getAttribute("aria-expanded")).toBe(
    "true",
  );

  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Previous bot" }).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "Next bot" }));
  const secondInput = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  await waitFor(() => expect(secondInput.disabled).toBe(false));
  expect(secondInput.value).toBe("");
  fireEvent.input(secondInput, { target: { value: secondDraft } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Next bot" }).disabled).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Previous bot" }));
  const firstInput = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(firstInput.disabled).toBe(false));
  expect(firstInput.value).toBe(firstDraft);
  fireEvent.click(screen.getByRole("button", { name: "Next bot" }));
  const returnedInput = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  expect(returnedInput.value).toBe(secondDraft);
  await waitFor(() => expect(returnedInput.disabled).toBe(false));
  expect(chat.send).not.toHaveBeenCalled();
  expect(computer.start).not.toHaveBeenCalled();
  expect(computer.input).not.toHaveBeenCalled();
});

test("switching bots keeps an old snapshot out of the open chat and shows Connecting until the selected chat loads", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  const message: Message = {
    id: "sample-reply",
    seq: 1,
    role: "bot",
    blocks: [{ kind: "text", text: "Notes for the selected bot." }],
    createdAt: "2026-10-05T12:00:00.000Z",
  };
  let finishFirst: ((snapshot: ChatGetOutput) => void) | undefined;
  chat.get.mockImplementation(({ botId }: { botId: string }) =>
    botId === EXISTING_BOT.id
      ? new Promise<ChatGetOutput>((resolve) => {
          finishFirst = resolve;
        })
      : Promise.resolve({ messages: [message], cursor: 0, run: null, live: null }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await waitFor(() =>
    expect(chat.get).toHaveBeenCalledWith({
      botId: EXISTING_BOT.id,
      questions: true,
      marketingCards: true,
      appRequests: true,
    }),
  );

  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: SAVED_BOT.name,
    }),
  );
  const log = await screen.findByRole("log", { name: `Conversation with ${SAVED_BOT.name}` });
  expect(within(log).getByText("Notes for the selected bot.")).toBeTruthy();

  finishFirst?.({
    messages: [
      { ...message, id: "old-reply", blocks: [{ kind: "text", text: "First bot only." }] },
    ],
    cursor: 0,
    run: null,
    live: null,
  });
  await settle();

  // The late snapshot is still the truth for its own bot: it reaches that bot's
  // row, never the open conversation.
  expect(within(log).getByText("Notes for the selected bot.")).toBeTruthy();
  expect(within(log).queryByText("First bot only.")).toBeNull();
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  expect(
    within(navigation.getByRole("button", { name: EXISTING_BOT.name })).getByText(
      "First bot only.",
    ),
  ).toBeTruthy();
  // One account stream serves every bot; switching never resubscribes.
  await waitFor(() => expect(events.subscribe).toHaveBeenCalledOnce());
});

/** Status calls the test answers by hand, per bot, in the order they were asked. */
function heldStatuses() {
  const waiting: Record<string, Array<(result: StatusResult) => void>> = {};
  computer.status.mockImplementation(
    ({ botId }: { botId: string }) =>
      new Promise<StatusResult>((resolve) => {
        waiting[botId] = [...(waiting[botId] ?? []), resolve];
      }),
  );
  return async (botId: string, status: ComputerStatus, control: ComputerControl = BOT_CONTROL) => {
    await waitFor(() => expect(waiting[botId]?.length).toBeGreaterThan(0));
    waiting[botId]?.shift()?.({ status, control });
    await settle();
  };
}

test("switching bots preserves manually opened computer visibility even when unavailable", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const answer = heldStatuses();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await answer(EXISTING_BOT.id, { state: "running" });
  await openComputer();
  expect(await screen.findByRole("img", { name: "Computer screen" })).toBeTruthy();
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));

  // The panel rides the switch: the next computer is connecting, and the
  // previous bot's screen is gone with its bot.
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(computerToggle("Connecting…").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();

  // The open pane starts the next bot it shows.
  await answer(SAVED_BOT.id, { state: "off" });
  const panel = screen.getByRole("complementary", { name: "Computer" });
  expect(panel.querySelector(".computer-title")).toBeNull();
  expect(computer.start).toHaveBeenCalledWith({ botId: SAVED_BOT.id });

  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  await answer(EXISTING_BOT.id, { state: "running" });
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  await answer(SAVED_BOT.id, { state: "unavailable" });
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(computerToggle("Not connected").getAttribute("aria-pressed")).toBe("true");
  expect(computer.start).toHaveBeenCalledOnce();
});

test("switching back to a computer last seen running shows its screen before its status answers", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const answer = heldStatuses();
  const fetch = vi.fn(silentScreen);
  vi.stubGlobal("fetch", fetch);
  const streams = () =>
    fetch.mock.calls.filter(
      ([input]) => requestUrl(input) === `/computers/${EXISTING_BOT.id}/stream`,
    ).length;
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await answer(EXISTING_BOT.id, { state: "running" });
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  await waitFor(() => expect(streams()).toBe(1));
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await answer(SAVED_BOT.id, { state: "off" });

  // The screen comes back with the switch itself: its stream connects while
  // the chat and the status call are still on their way.
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  const frame = screen.getByRole("img", { name: "Computer screen" });
  await waitFor(() => expect(streams()).toBe(2));

  // The answer agrees with the screen, which keeps its one stream.
  await answer(EXISTING_BOT.id, { state: "running" });
  expect(screen.getByRole("img", { name: "Computer screen" })).toBe(frame);
  expect(streams()).toBe(2);
  expect(computerToggle("Running")).toBeTruthy();
});

test("switching back to a computer last seen running shows what the chat remembers while the answer is on its way", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const answer = heldStatuses();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await answer(EXISTING_BOT.id, { state: "running" });
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await answer(SAVED_BOT.id, { state: "off" });

  // The chat is kept across the switch, its computer with it: the chip, the
  // screen and the control bar all read from it at once; the status re-read
  // confirms or corrects.
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  expect(screen.getByRole("img", { name: "Computer screen" })).toBeTruthy();
  expect(computerToggle("Running")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Expand computer" })).toBeTruthy();
  await waitFor(() => expect(computer.status).toHaveBeenCalledTimes(3));

  // The answer says the computer stopped meanwhile: everything follows it.
  await answer(EXISTING_BOT.id, { state: "off" });
  expect(computerToggle("Off")).toBeTruthy();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
});

/**
 * Screen streams the test feeds by hand, one per fetch, with jsdom given the
 * bitmap decoder and 2D context it lacks. Every frame is a 1280x800 desktop.
 */
function framedScreens() {
  const sends: Array<() => void> = [];
  const head = new TextEncoder().encode(
    "--hushframe\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\n",
  );
  const frame = new Uint8Array([...head, 0xff, 0xd8, 0xff, 0xd9, 0x0d, 0x0a]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (/\/frame(?:\?|$)/.test(requestUrl(_input))) {
        return new Response(null, { status: 501 });
      }
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          sends.push(() => controller.enqueue(frame));
          init?.signal?.addEventListener("abort", () => controller.error(new Error("aborted")), {
            once: true,
          });
        },
      });
      return new Response(body, {
        headers: { "content-type": "multipart/x-mixed-replace; boundary=hushframe" },
      });
    }),
  );
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 1280, height: 800, close: vi.fn() })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ({ drawImage: vi.fn() }) as unknown as RenderingContext,
  );
  return async () => {
    await waitFor(() => expect(sends.length).toBeGreaterThan(0));
    sends.at(-1)?.();
    await settle();
  };
}

test("switching between two running bots never reuses the previous bot's screen", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const answer = heldStatuses();
  const sendFrame = framedScreens();
  const { container } = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const canvas = () => screen.getByRole<HTMLCanvasElement>("img", { name: "Computer screen" });
  const pill = () => container.querySelector(".computer-screen-status")?.textContent;
  await answer(EXISTING_BOT.id, { state: "running" });
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  await sendFrame();
  await waitFor(() => expect(canvas().width).toBe(1280));
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await answer(SAVED_BOT.id, { state: "running" });
  await sendFrame();
  await waitFor(() => expect(canvas().width).toBe(1280));
  const previous = canvas();

  // Back to a bot last seen running: its screen connects at once, on a blank
  // canvas of its own that says it is connecting, not reconnecting.
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  const next = canvas();
  expect(next).not.toBe(previous);
  expect([next.width, next.height]).toEqual([0, 0]);
  await waitFor(() => expect(pill()).toBe("Connecting…"));
  expect(next.hasAttribute("data-dim")).toBe(false);
});

test("a failed computer status is asked again until it answers", async () => {
  vi.useFakeTimers();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status
    .mockRejectedValueOnce(new Error("Offline test failure"))
    .mockRejectedValueOnce(new Error("Offline test failure"))
    .mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await flushAsyncWork(10);
  expect(computer.status).toHaveBeenCalledOnce();
  expect(computerToggle("Connecting…")).toBeTruthy();

  vi.advanceTimersByTime(500);
  await settle();
  await flushAsyncWork();
  expect(computer.status).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1_000);
  await settle();
  await flushAsyncWork();
  expect(computer.status).toHaveBeenCalledTimes(3);
  expect(computerToggle("Running")).toBeTruthy();
  // Learning a running status never opens the viewer.
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();

  vi.advanceTimersByTime(10_000);
  await settle();
  await flushAsyncWork();
  expect(computer.status).toHaveBeenCalledTimes(3);
});

test("a chat that fails to load never leaves the computer connecting", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const answer = heldStatuses();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await answer(EXISTING_BOT.id, { state: "running" });
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });

  // The switch keeps the panel open, but the next chat never loads.
  chat.get.mockRejectedValueOnce(new Error("Offline test failure"));
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(await screen.findByText("Couldn’t load this chat.")).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(computerToggle("Not connected")).toBeTruthy();
  expect(screen.queryByText("Connecting…")).toBeNull();
});

test("a status answer for the previous bot never reaches the next one", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const answer = heldStatuses();
  computer.start.mockImplementation(() => new Promise(() => {}));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await waitFor(() => expect(computer.status).toHaveBeenCalledWith({ botId: EXISTING_BOT.id }));
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await answer(SAVED_BOT.id, { state: "off" });
  expect(computerToggle("Off")).toBeTruthy();

  // The first bot's answer lands late, saying its computer runs under the owner.
  await answer(EXISTING_BOT.id, { state: "running" }, OWNER_CONTROL);
  expect(computerToggle("Off").getAttribute("data-state")).toBe("off");
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();

  // Back on the first bot, its computer is asked again, and no desktop was held.
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  expect(computerToggle("Connecting…")).toBeTruthy();
  await waitFor(() => expect(computer.status).toHaveBeenCalledTimes(3));
  expect(computer.returnControl).not.toHaveBeenCalled();
});

test("a status re-check asked before a newer computer event never overrides it", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  const answer = heldStatuses();
  computer.input.mockRejectedValue(new Error("Offline test failure"));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await answer(EXISTING_BOT.id, { state: "running" });
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  const desktop = await screen.findByRole("application", { name: "Desktop" });

  // A failed action re-checks the computer, and an event lands before the answer.
  fireEvent.keyDown(desktop, { key: "a" });
  await waitFor(() => expect(computer.status).toHaveBeenCalledTimes(2));
  await emit({ type: "computer.status", surface: "own", seq: 1, status: { state: "running" } });
  await answer(EXISTING_BOT.id, { state: "off" }, OWNER_CONTROL);
  expect(computerToggle("Running")).toBeTruthy();
  expect(screen.getByRole("application", { name: "Desktop" })).toBeTruthy();

  // A re-check asked after that event is the newest word, so it applies.
  fireEvent.keyDown(screen.getByRole("application", { name: "Desktop" }), { key: "b" });
  await waitFor(() => expect(computer.status).toHaveBeenCalledTimes(3));
  await answer(EXISTING_BOT.id, { state: "off" });
  expect(computerToggle("Off")).toBeTruthy();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
});

test("the sidebar previews each bot's last message with its time and receipt", async () => {
  const sentMessage: Message = {
    id: "preview-sent",
    seq: 3,
    role: "user",
    blocks: [{ kind: "text", text: "Collect the notes." }],
    runId: "run-done",
    createdAt: "2026-01-03T08:30:00.000Z",
  };
  const failedMessage: Message = {
    id: "preview-failed",
    seq: 4,
    role: "user",
    blocks: [{ kind: "text", text: "Sort the archive." }],
    runId: "run-failed",
    createdAt: "2026-01-04T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      {
        botId: EXISTING_BOT.id,
        message: sentMessage,
        run: { id: "run-done", status: "done", createdAt: sentMessage.createdAt },
      },
      {
        botId: SAVED_BOT.id,
        message: failedMessage,
        run: {
          id: "run-failed",
          status: "failed",
          outcome: "failed",
          reason: "provider",
          createdAt: failedMessage.createdAt,
        },
      },
    ],
  });
  chat.get.mockResolvedValue({ messages: [sentMessage], cursor: 3, run: null });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const sentRow = within(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  const failedRow = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(await sentRow.findByText("You: Collect the notes.")).toBeTruthy();
  expect(sentRow.getByRole("img", { name: "Sent" })).toBeTruthy();
  expect(sentRow.queryByText("Something went wrong")).toBeNull();
  expect(failedRow.getByText("You: Sort the archive.")).toBeTruthy();
  // The receipt says delivery only; how the run ended follows as words of its own.
  expect(failedRow.getByRole("img", { name: "Sent" })).toBeTruthy();
  expect(failedRow.getByText("Something went wrong")).toBeTruthy();
  expect(navigation.getByRole("button", { name: SAVED_BOT.name }).getAttribute("title")).toContain(
    "Latest: Sent Something went wrong You: Sort the archive.",
  );
  for (const receipt of navigation.getAllByRole("img", { name: /^(Sent|Read)/ })) {
    expect(receipt.getAttribute("aria-label")).not.toContain("·");
  }
  const nav = screen.getByRole("navigation", { name: "Bots" });
  expect(nav.querySelector(`time[datetime="${sentMessage.createdAt}"]`)).toBeTruthy();
  expect(nav.querySelector(`time[datetime="${failedMessage.createdAt}"]`)).toBeTruthy();
});

test("a run that fell short after the owner's message reads Sent, then Not verified, never Done", async () => {
  const asked: Message = {
    id: "preview-asked",
    seq: 3,
    role: "user",
    blocks: [{ kind: "text", text: "Sort the archive." }],
    runId: "run-short",
    createdAt: "2026-01-04T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      {
        botId: SAVED_BOT.id,
        message: asked,
        run: {
          id: "run-short",
          status: "done",
          outcome: "incomplete",
          reason: "unverified",
          createdAt: asked.createdAt,
        },
      },
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const row = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(await row.findByText("You: Sort the archive.")).toBeTruthy();
  // The receipt says delivery only; the run's own words follow it.
  expect(row.getByRole("img", { name: "Sent" })).toBeTruthy();
  expect(row.getByText("Not verified")).toBeTruthy();
  expect(row.queryByText("Done")).toBeNull();
  expect(navigation.getByRole("button", { name: SAVED_BOT.name }).getAttribute("title")).toContain(
    "Latest: Sent Not verified You: Sort the archive.",
  );
});

test("a reply that said nothing shows how its run ended in the row", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      { botId: EXISTING_BOT.id, message: null, run: null, control: BOT_CONTROL },
      { botId: SAVED_BOT.id, message: null, run: null, control: BOT_CONTROL },
    ],
  });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const row = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(await row.findByText("Say hello")).toBeTruthy();

  await emit({ type: "run.started", seq: 1, runId: "run-empty" }, SAVED_BOT.id);
  await emit(
    {
      type: "message.created",
      seq: 2,
      message: {
        id: "empty-reply",
        seq: 2,
        role: "bot",
        blocks: [],
        runId: "run-empty",
        createdAt: "2026-10-05T10:01:00.000Z",
      },
    },
    SAVED_BOT.id,
  );
  await emit(
    {
      type: "run.completed",
      seq: 3,
      runId: "run-empty",
      outcome: "incomplete",
      reason: "empty_answer",
    },
    SAVED_BOT.id,
  );
  expect(row.getByText("Ended without a reply")).toBeTruthy();
  expect(row.queryByText("Computer activity")).toBeNull();
  // A reply carries no receipt, and the run's words appear once.
  expect(row.queryByRole("img", { name: /^(Sent|Read)$/ })).toBeNull();
  expect(row.getAllByText("Ended without a reply")).toHaveLength(1);
});

test("a reply with only tool calls shows how its run ended, and a wait only once", async () => {
  const toolOnly = (id: string, runId: string): Message => ({
    id,
    seq: 2,
    role: "bot",
    blocks: [
      { kind: "tool", id: `${id}-tool`, name: "page_read", callId: "c1", status: "stopped" },
    ],
    runId,
    createdAt: "2026-10-05T10:01:00.000Z",
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      {
        botId: EXISTING_BOT.id,
        message: toolOnly("tool-failed", "run-tool-failed"),
        run: {
          id: "run-tool-failed",
          status: "failed",
          outcome: "failed",
          reason: "provider",
          createdAt: "2026-10-05T10:00:00.000Z",
        },
        control: BOT_CONTROL,
      },
      {
        botId: SAVED_BOT.id,
        message: toolOnly("tool-check", "run-tool-check"),
        run: {
          id: "run-tool-check",
          status: "done",
          outcome: "awaiting_input",
          reason: "human_check",
          createdAt: "2026-10-05T10:00:00.000Z",
        },
        control: BOT_CONTROL,
      },
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const failed = within(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  expect(await failed.findByText("Something went wrong")).toBeTruthy();
  expect(failed.queryByText("Computer activity")).toBeNull();

  // A run that waits on its owner says so in the chip alone.
  const waiting = navigation.getByRole("button", { name: SAVED_BOT.name });
  expect(within(waiting).getAllByText("Needs you")).toHaveLength(1);
  expect(within(waiting).queryByText("Waiting for you")).toBeNull();
  expect(waiting.getAttribute("title")).not.toContain("Waiting for you");
});

test("the open chat keeps its sidebar preview fresh as events stream", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  chat.previews.mockResolvedValue({
    previews: [{ botId: EXISTING_BOT.id, message: null, run: null }],
  });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(await navigation.findByText("Say hello")).toBeTruthy();

  const question: Message = {
    id: "live-question",
    seq: 1,
    role: "user",
    blocks: [{ kind: "text", text: "Fetch the report." }],
    runId: "run-live",
    createdAt: "2026-10-05T10:00:00.000Z",
  };
  await emit({ type: "message.created", seq: 1, message: question });
  expect(await navigation.findByText("You: Fetch the report.")).toBeTruthy();
  expect(navigation.getByRole("img", { name: "Sent" })).toBeTruthy();

  await emit({ type: "run.started", seq: 2, runId: "run-live" });
  expect(await navigation.findByText("Working…")).toBeTruthy();

  const reply: Message = {
    id: "live-reply",
    seq: 3,
    role: "bot",
    blocks: [{ kind: "text", text: "Report is ready." }],
    runId: "run-live",
    createdAt: "2026-10-05T10:01:00.000Z",
  };
  await emit({ type: "message.created", seq: 3, message: reply });
  await emit({ type: "run.completed", seq: 4, runId: "run-live" });
  expect(await navigation.findByText("Report is ready.")).toBeTruthy();
  expect(navigation.queryByText("Working…")).toBeNull();
  // The bot's own reply carries no receipt.
  expect(navigation.queryByRole("img", { name: "Sent" })).toBeNull();
});

test("a stale previews snapshot never overwrites the open chat's fresher state", async () => {
  const message: Message = {
    id: "tie-break",
    seq: 3,
    role: "user",
    blocks: [{ kind: "text", text: "Collect the notes." }],
    runId: "run-1",
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  let finishPreviews: ((result: { previews: ChatPreview[] }) => void) | undefined;
  chat.previews.mockImplementation(
    () =>
      new Promise<{ previews: ChatPreview[] }>((resolve) => {
        finishPreviews = resolve;
      }),
  );
  // The snapshot already knows the run failed; the previews response below predates that.
  chat.get.mockResolvedValue({
    messages: [message],
    cursor: 3,
    run: { id: "run-1", status: "failed", createdAt: message.createdAt },
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(await navigation.findByRole("img", { name: "Sent" })).toBeTruthy();
  expect(navigation.getByText("Something went wrong")).toBeTruthy();

  finishPreviews?.({
    previews: [
      {
        botId: EXISTING_BOT.id,
        message,
        run: { id: "run-1", status: "running", createdAt: message.createdAt },
        control: BOT_CONTROL,
      },
    ],
  });
  await settle();

  expect(navigation.queryByText("Working…")).toBeNull();
  expect(navigation.getByRole("img", { name: "Sent" })).toBeTruthy();
  expect(navigation.getByText("Something went wrong")).toBeTruthy();
});

test("switching to a still-loading bot never borrows the previous bot's preview", async () => {
  const archiveMessage: Message = {
    id: "archive-only",
    seq: 2,
    role: "user",
    blocks: [{ kind: "text", text: "Archive only message." }],
    runId: "run-a",
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      { botId: EXISTING_BOT.id, message: archiveMessage, run: null },
      { botId: SAVED_BOT.id, message: null, run: null },
    ],
  });
  chat.get.mockImplementation(({ botId }: { botId: string }) =>
    botId === EXISTING_BOT.id
      ? Promise.resolve({ messages: [archiveMessage], cursor: 2, run: null })
      : new Promise(() => {}),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(await navigation.findByText("You: Archive only message.")).toBeTruthy();

  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await waitFor(() =>
    expect(chat.get).toHaveBeenCalledWith({
      botId: SAVED_BOT.id,
      questions: true,
      marketingCards: true,
      appRequests: true,
    }),
  );

  const savedItem = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(savedItem.getByText("Say hello")).toBeTruthy();
  expect(savedItem.queryByText(/Archive only message/)).toBeNull();
  const existingItem = within(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  expect(existingItem.getByText("You: Archive only message.")).toBeTruthy();
});

test("a failed previews fetch still lets the open chat fill its own entry", async () => {
  const message: Message = {
    id: "own-entry",
    seq: 1,
    role: "user",
    blocks: [{ kind: "text", text: "Hello there." }],
    runId: "run-h",
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockRejectedValue(new Error("Offline test failure"));
  chat.get.mockResolvedValue({ messages: [message], cursor: 1, run: null });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(await navigation.findByText("You: Hello there.")).toBeTruthy();
  const savedItem = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(savedItem.getByText("Loading…")).toBeTruthy();
});

const ASKED: QuestionBlock = {
  kind: "question",
  id: "test-question",
  question: "Where should we start?",
  options: [
    { label: "Quick summary", description: "A short overview" },
    { label: "Deep dive", description: "Every detail, with sources" },
  ],
  recommended: 0,
};
const ASKING: Message = {
  id: "test-asking",
  seq: 2,
  role: "bot",
  blocks: [{ kind: "text", id: "test-happy", text: "Happy to help.", status: "done" }, ASKED],
  runId: "test-ask-run",
  createdAt: "2026-10-05T09:00:00.000Z",
};

test("picking an option answers the open question with its label, keeping the draft", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  // A copy: the store owns, and updates, what it is given.
  chat.get.mockResolvedValue({
    messages: [structuredClone(ASKING)],
    cursor: 2,
    run: null,
    live: null,
  });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "A thought for later." } });
  const log = within(await screen.findByRole("log"));
  const deepDive = log.getByRole("radio", { name: "Deep dive" });
  await waitFor(() => expect(deepDive.getAttribute("aria-disabled")).toBeNull());

  fireEvent.click(deepDive);
  await settle();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    {
      botId: EXISTING_BOT.id,
      text: "Deep dive",
      clientNonce: expect.any(String),
      answering: { blockId: ASKED.id, selected: [1] },
      questions: true,
      marketingCards: true,
      appRequests: true,
      effort: "medium",
      autoApprove: false,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(input.value).toBe("A thought for later.");

  // The server marks it answered before the owner's message arrives.
  await emit({
    type: "message.updated",
    seq: 3,
    message: structuredClone({
      ...ASKING,
      blocks: [ASKING.blocks[0]!, { ...ASKED, answer: { selected: [1] } }],
    }),
  });
  await emit({
    type: "message.created",
    seq: 4,
    message: {
      id: "test-answer",
      seq: 3,
      role: "user",
      blocks: [{ kind: "text", text: "Deep dive" }],
      runId: "test-run",
      createdAt: "2026-10-05T09:01:00.000Z",
    },
  });
  // The pick stays in its row, checked, and the rest has folded away.
  expect(log.getAllByRole("radio").map((row) => row.getAttribute("aria-checked"))).toEqual([
    "true",
  ]);
  expect(log.getByRole("radio", { name: "Deep dive" })).toBeTruthy();
  expect(log.queryByRole("textbox", { name: "Your own answer or request" })).toBeNull();
});

test("while a question is open, words sent from the composer answer it in the owner's own words", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  // A copy: the store owns, and updates, what it is given.
  chat.get.mockResolvedValue({
    messages: [structuredClone(ASKING)],
    cursor: 2,
    run: null,
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  await screen.findByRole("log");
  // The card's own field is the visible invitation; the composer stays itself.
  expect(input.placeholder).toBe(`Message ${EXISTING_BOT.name}…`);

  fireEvent.input(input, { target: { value: "Neither, just the steps." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await settle();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    {
      botId: EXISTING_BOT.id,
      text: "Neither, just the steps.",
      clientNonce: expect.any(String),
      answering: { blockId: ASKED.id, selected: [] },
      questions: true,
      marketingCards: true,
      appRequests: true,
      effort: "medium",
      autoApprove: false,
    },
    { signal: expect.any(AbortSignal) },
  );
});

test("an answer or request typed in the card is the owner's message, and the draft stays", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  // A copy: the store owns, and updates, what it is given.
  chat.get.mockResolvedValue({
    messages: [structuredClone(ASKING)],
    cursor: 2,
    run: null,
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "A thought for later." } });
  const own = within(await screen.findByRole("log")).getByRole<HTMLTextAreaElement>("textbox", {
    name: "Your own answer or request",
  });
  await waitFor(() => expect(own.disabled).toBe(false));

  fireEvent.input(own, { target: { value: "  Book a table for Friday  " } });
  fireEvent.keyDown(own, { key: "Enter" });
  await settle();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    {
      botId: EXISTING_BOT.id,
      text: "Book a table for Friday",
      clientNonce: expect.any(String),
      answering: { blockId: ASKED.id, selected: [] },
      questions: true,
      marketingCards: true,
      appRequests: true,
      effort: "medium",
      autoApprove: false,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(input.value).toBe("A thought for later.");
});

test("a marketing approval sends its structured selection without replacing the composer draft", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  chat.get.mockResolvedValue({
    messages: [{ ...structuredClone(ASKING), blocks: [structuredClone(MARKETING_DRAFTS)] }],
    cursor: 2,
    run: null,
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "A thought for later." } });
  // The drafts wait on the owner in the bar on the composer.
  fireEvent.click(
    within(await screen.findByRole("region", { name: "Waiting for you" })).getByRole("button", {
      name: /^Draft review v3, Waiting for you, Review$/,
    }),
  );
  const approve = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "Approve Launch post",
  });
  await waitFor(() => expect(approve.matches(":disabled")).toBe(false));
  fireEvent.click(approve);
  fireEvent.click(screen.getByRole("button", { name: "Approve 1 draft" }));
  await settle();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith({
    botId: EXISTING_BOT.id,
    text: "Respond to this marketing review.",
    clientNonce: expect.any(String),
    marketingAnswer: {
      blockId: MARKETING_DRAFTS.id,
      version: MARKETING_DRAFTS.version,
      action: "approve",
      selectedIds: ["post"],
    },
    questions: true,
    marketingCards: true,
    appRequests: true,
    effort: "medium",
    autoApprove: false,
  });
  expect(input.value).toBe("A thought for later.");
});

test("a confirmed publish-and-reply plan's sign-in chip opens the app on the chat's bot computer", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  computer.openApp.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  const response = validateMarketingAnswer(MARKETING_PLAN, {
    blockId: MARKETING_PLAN.id,
    version: MARKETING_PLAN.version,
    action: "confirm",
    selectedIds: ["linkedin"],
    workMode: "recurring",
    executionMode: "publish_and_reply",
  });
  if (!response) throw new Error("invalid confirmation");
  chat.get.mockResolvedValue({
    messages: [{ ...structuredClone(ASKING), blocks: [{ ...MARKETING_PLAN, response }] }],
    cursor: 2,
    run: null,
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await findComputerToggle("Off");
  fireEvent.click(await screen.findByRole("button", { name: "LinkedIn" }));
  await settle();
  // The same flow as Connect apps, for the bot whose chat holds the plan.
  expect(computer.openApp).toHaveBeenCalledExactlyOnceWith({
    botId: EXISTING_BOT.id,
    appId: "linkedin",
  });
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
});

test("retrying a marketing response does not answer a newer question", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  chat.get.mockResolvedValue({
    messages: [{ ...structuredClone(ASKING), blocks: [structuredClone(MARKETING_DRAFTS)] }],
    cursor: 2,
    run: null,
    live: null,
  });
  chat.send.mockRejectedValueOnce(new Error("Response lost"));
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Draft review v3:/ }));
  const approve = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "Approve Launch post",
  });
  await waitFor(() => expect(approve.matches(":disabled")).toBe(false));
  fireEvent.click(approve);
  fireEvent.click(screen.getByRole("button", { name: "Approve 1 draft" }));
  await screen.findByRole("button", { name: "Retry response" });
  const firstAttempt = structuredClone(chat.send.mock.calls[0]?.[0]);

  // A later reply can arrive even when the first request's response was lost.
  await emit({
    type: "message.created",
    seq: 3,
    message: { ...structuredClone(ASKING), id: "test-newer-question", seq: 3 },
  });
  const question = await screen.findByRole("radiogroup", { name: ASKED.question });
  fireEvent.click(screen.getByRole("button", { name: "Retry response" }));
  await settle();

  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(chat.send.mock.calls[1]?.[0]).toEqual(firstAttempt);
  expect(chat.send.mock.calls[1]?.[0].answering).toBeUndefined();
  expect(
    within(question)
      .getAllByRole("radio")
      .every((item) => item.getAttribute("aria-checked") !== "true"),
  ).toBe(true);
});

test("retrying an app decision keeps its nonce and does not answer a newer question", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  chat.get.mockResolvedValue({
    messages: [
      {
        ...structuredClone(ASKING),
        blocks: [
          {
            kind: "app",
            id: "request-linkedin",
            appId: "linkedin",
            reason: "Read campaign results.",
          },
        ],
      },
    ],
    cursor: 2,
    run: null,
    live: null,
  });
  chat.send.mockRejectedValueOnce(new Error("Response lost"));
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const proceed = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Already signed in",
  });
  await waitFor(() => expect(proceed.disabled).toBe(false));
  fireEvent.click(proceed);
  await screen.findByRole("button", { name: "Retry response" });
  const firstAttempt = structuredClone(chat.send.mock.calls[0]?.[0]);
  await emit({
    type: "message.created",
    seq: 3,
    message: { ...structuredClone(ASKING), id: "newer-question", seq: 3 },
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry response" }));
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(chat.send.mock.calls[1]?.[0]).toEqual(firstAttempt);
  expect(chat.send.mock.calls[1]?.[0]).toMatchObject({
    appAnswer: { blockId: "request-linkedin", action: "continue" },
    answering: undefined,
  });
});

test("a reply that only asks previews in the sidebar as its question", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      {
        botId: EXISTING_BOT.id,
        message: structuredClone({ ...ASKING, blocks: [ASKED] }),
        run: { id: ASKING.runId, status: "done", createdAt: ASKING.createdAt },
        control: BOT_CONTROL,
      },
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(await navigation.findByText("Where should we start?")).toBeTruthy();
});

test("a typed draft previews in the sidebar under its bot", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  expect(navigation.queryByText("Draft:")).toBeNull();

  fireEvent.input(input, { target: { value: "Half-written question" } });
  expect(navigation.getByText("Draft:")).toBeTruthy();
  expect(navigation.getByText("Half-written question")).toBeTruthy();

  // The draft stays pinned to its own bot after switching away.
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(navigation.getByText("Draft:")).toBeTruthy();
  expect(navigation.getByText("Half-written question")).toBeTruthy();
  const savedInput = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  await waitFor(() => expect(savedInput.disabled).toBe(false));
  expect(navigation.getByText("Half-written question")).toBeTruthy();
});

test("every bot carries a playful status and the viewer's mood card swaps it for a fresh one", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  await screen.findByRole("button", { name: `${EXISTING_BOT.name}’s computer` });
  viewStatus(EXISTING_BOT.name);
  const viewer = screen.getByRole("dialog", { name: `${EXISTING_BOT.name}’s status` });
  const quip = () => viewer.querySelector(".bot-status-quip")?.textContent ?? "";
  const lines: readonly string[] = BOT_STATUS_LINES;
  const first = quip();
  expect(lines).toContain(first);

  fireEvent.click(within(viewer).getByRole("button", { name: first }));
  const second = quip();
  expect(second).not.toBe(first);
  expect(lines).toContain(second);
  // Swapping stays on the mood card; nothing navigated or closed.
  expect(screen.getByRole("dialog", { name: `${EXISTING_BOT.name}’s status` })).toBeTruthy();
});

test("View status opens the status viewer and closing returns focus to the portrait", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const dp = await screen.findByRole("button", { name: `${EXISTING_BOT.name}’s computer` });
  expect(screen.queryByRole("dialog", { name: `${EXISTING_BOT.name}’s status` })).toBeNull();

  viewStatus(EXISTING_BOT.name);
  const viewer = screen.getByRole("dialog", { name: `${EXISTING_BOT.name}’s status` });
  fireEvent.click(within(viewer).getByRole("button", { name: "Close status" }));

  expect(screen.queryByRole("dialog", { name: `${EXISTING_BOT.name}’s status` })).toBeNull();
  // Closing lands keyboard focus back on the bot's portrait.
  expect(document.activeElement).toBe(dp);
});

test("the row still selects the chat without opening the status viewer", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await screen.findByRole("heading", { name: SAVED_BOT.name })).toBeTruthy();
  expect(
    navigation.getByRole("button", { name: SAVED_BOT.name }).getAttribute("aria-current"),
  ).toBe("true");
});

test("a background bot's reply arrives on the stream with its unread badge, without polling", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const emit = streamEvents();
  const reply: Message = {
    id: "background-reply",
    seq: 3,
    role: "bot",
    blocks: [{ kind: "text", text: "Fresh findings." }],
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  chat.previews.mockResolvedValue({
    previews: [
      { botId: EXISTING_BOT.id, message: null, run: null },
      { botId: SAVED_BOT.id, message: null, run: null },
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const savedItem = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(await savedItem.findByText("Say hello")).toBeTruthy();

  await emit({ type: "message.created", seq: 3, message: reply }, SAVED_BOT.id);

  // The one previews answer seeded the row; the reply came by the stream.
  expect(chat.previews).toHaveBeenCalledOnce();
  expect(savedItem.getByText("Fresh findings.")).toBeTruthy();
  const badge = savedItem.getByText("3");
  expect(badge.getAttribute("aria-label")).toBe("3 unread");
});

test("a live frame for a run the snapshot already settled never resurrects it", async () => {
  const message: Message = {
    id: "tick-tie-break",
    seq: 3,
    role: "user",
    blocks: [{ kind: "text", text: "Collect the notes." }],
    runId: "run-1",
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  // The snapshot already knows the run failed.
  chat.get.mockResolvedValue({
    messages: [message],
    cursor: 3,
    run: { id: "run-1", status: "failed", createdAt: message.createdAt },
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(await navigation.findByRole("img", { name: "Sent" })).toBeTruthy();
  expect(navigation.getByText("Something went wrong")).toBeTruthy();

  // A reply still streaming when the run failed lands late, as a live frame.
  await delivered(
    emit.stream.push({
      kind: "live",
      botId: EXISTING_BOT.id,
      event: {
        type: "run.live",
        runId: "run-1",
        message: {
          id: "late-live",
          seq: 4,
          role: "bot",
          runId: "run-1",
          blocks: [{ kind: "text", id: "late-text", text: "Still going.", status: "streaming" }],
          createdAt: message.createdAt,
        },
      },
    }),
  );
  expect(navigation.queryByText("Working…")).toBeNull();
  expect(screen.queryByText("Still going.")).toBeNull();
  expect(navigation.getByRole("img", { name: "Sent" })).toBeTruthy();
  expect(navigation.getByText("Something went wrong")).toBeTruthy();
});

test("previews are read once, even on a hidden tab, and the stream keeps the rows fresh", async () => {
  vi.useFakeTimers();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const emit = streamEvents();
  const reply: Message = {
    id: "hidden-reply",
    seq: 1,
    role: "bot",
    blocks: [{ kind: "text", text: "Fresh findings." }],
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  chat.previews.mockResolvedValue({
    previews: [
      { botId: EXISTING_BOT.id, message: null, run: null },
      { botId: SAVED_BOT.id, message: null, run: null },
    ],
  });
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  try {
    render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
    await flushAsyncWork();
    expect(chat.previews).toHaveBeenCalledTimes(1);

    // Hidden or not, nothing polls: the one answer seeds the rows.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chat.previews).toHaveBeenCalledTimes(1);
    const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
    const savedItem = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
    expect(savedItem.getByText("Say hello")).toBeTruthy();

    // A reply that lands while hidden is on the row when the tab is shown again.
    await emit({ type: "message.created", seq: 1, message: reply }, SAVED_BOT.id);
    expect(savedItem.getByText("Fresh findings.")).toBeTruthy();
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chat.previews).toHaveBeenCalledTimes(1);
  } finally {
    delete (document as { hidden?: boolean }).hidden;
  }
});

test("replies past this device's seen mark badge their row until the chat is opened", async () => {
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [SAVED_BOT.id]: 2 }));
  const reply: Message = {
    id: "unread-reply",
    seq: 5,
    role: "bot",
    blocks: [{ kind: "text", text: "Fresh findings." }],
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      { botId: EXISTING_BOT.id, message: null, run: null },
      { botId: SAVED_BOT.id, message: reply, run: null },
    ],
  });
  chat.get.mockImplementation(({ botId }: { botId: string }) =>
    Promise.resolve(
      botId === SAVED_BOT.id
        ? { messages: [reply], cursor: 5, run: null }
        : { messages: [], cursor: 0, run: null },
    ),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const savedItem = within(await navigation.findByRole("button", { name: SAVED_BOT.name }));
  const badge = await savedItem.findByText("3");
  expect(badge.getAttribute("aria-label")).toBe("3 unread");
  expect(badge.closest(".bot-chat-item")?.getAttribute("data-unread")).toBe("true");
  // The selected bot's chat is on screen: its row never carries a badge.
  const existingItem = within(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  expect(existingItem.queryByLabelText(/unread/)).toBeNull();

  // Opening the chat clears the badge immediately and persists the new mark.
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await waitFor(() => expect(savedItem.queryByText("3")).toBeNull());
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem("hush-chat-seen") ?? "{}")[SAVED_BOT.id]).toBe(5),
  );
});

test("a bot first seen on this device adopts its history silently", async () => {
  const reply: Message = {
    id: "old-history",
    seq: 7,
    role: "bot",
    blocks: [{ kind: "text", text: "Seven replies deep." }],
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      { botId: EXISTING_BOT.id, message: null, run: null },
      { botId: SAVED_BOT.id, message: reply, run: null },
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(await navigation.findByText("Seven replies deep.")).toBeTruthy();
  expect(navigation.queryByLabelText(/unread/)).toBeNull();
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem("hush-chat-seen") ?? "{}")[SAVED_BOT.id]).toBe(7),
  );
});

test("a draft suppresses the unread badge while the row keeps its emphasis", async () => {
  localStorage.setItem("hush-chat-seen", JSON.stringify({ [SAVED_BOT.id]: 2 }));
  const reply: Message = {
    id: "late-reply",
    seq: 5,
    role: "bot",
    blocks: [{ kind: "text", text: "Late findings." }],
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));

  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  fireEvent.input(input, { target: { value: "Half-written question" } });
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));

  // The reply arrives while the draft waits: emphasis yes, badge no.
  await emit({ type: "message.created", seq: 5, message: reply }, SAVED_BOT.id);

  const savedRow = navigation
    .getByRole("button", { name: SAVED_BOT.name })
    .closest(".bot-chat-item");
  expect(savedRow?.getAttribute("data-unread")).toBe("true");
  const savedItem = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(savedItem.getByText("Draft:")).toBeTruthy();
  expect(savedItem.queryByText("3")).toBeNull();
  expect(savedItem.queryByLabelText(/unread/)).toBeNull();
});

test("the sidebar resize handle steps with the keyboard, persists, and double-click resets", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const { container, unmount } = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: EXISTING_BOT.name });
  const workspace = container.firstElementChild as HTMLElement;
  expect(workspace.style.getPropertyValue("--sidebar")).toBe(`${SIDEBAR_WIDTH_DEFAULT}px`);
  const handle = screen.getByRole("separator", { name: "Resize sidebar" });
  expect(handle.getAttribute("aria-valuenow")).toBe(String(SIDEBAR_WIDTH_DEFAULT));

  // The handle sits on the sidebar's end edge: right grows, left shrinks.
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  const grownWidth = SIDEBAR_WIDTH_DEFAULT + SIDEBAR_WIDTH_STEP;
  expect(workspace.style.getPropertyValue("--sidebar")).toBe(`${grownWidth}px`);
  expect(handle.getAttribute("aria-valuenow")).toBe(String(grownWidth));
  expect(localStorage.getItem("hush-sidebar-width")).toBe(String(grownWidth));
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(workspace.style.getPropertyValue("--sidebar")).toBe(`${SIDEBAR_WIDTH_DEFAULT}px`);
  expect(localStorage.getItem("hush-sidebar-width")).toBe(String(SIDEBAR_WIDTH_DEFAULT));

  fireEvent.keyDown(handle, { key: "ArrowRight" });
  fireEvent.doubleClick(handle);
  expect(workspace.style.getPropertyValue("--sidebar")).toBe(`${SIDEBAR_WIDTH_DEFAULT}px`);
  expect(localStorage.getItem("hush-sidebar-width")).toBe(String(SIDEBAR_WIDTH_DEFAULT));

  // A folded sidebar has no seam to drag.
  fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  expect(screen.queryByRole("separator", { name: "Resize sidebar" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
  expect(screen.getByRole("separator", { name: "Resize sidebar" })).toBeTruthy();

  // The stored width shapes the next mount.
  unmount();
  localStorage.setItem("hush-sidebar-width", "350");
  const { container: remounted } = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect((remounted.firstElementChild as HTMLElement).style.getPropertyValue("--sidebar")).toBe(
    "350px",
  );
  expect(await screen.findByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
});

test("dragging the sidebar seam follows the pointer and persists only on release", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const { container } = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: EXISTING_BOT.name });
  const workspace = container.firstElementChild as HTMLElement;
  const handle = screen.getByRole("separator", { name: "Resize sidebar" });
  const sidebar = handle.parentElement as HTMLElement;
  sidebar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 600 }) as DOMRect;
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();

  fireEvent.pointerDown(handle, { button: 0, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: 345, pointerId: 1 });
  expect(workspace.style.getPropertyValue("--sidebar")).toBe("345px");
  // Dragging never persists; only the release commits the rendered width.
  expect(localStorage.getItem("hush-sidebar-width")).toBeNull();
  fireEvent.pointerMove(handle, { clientX: 90, pointerId: 1 });
  expect(workspace.style.getPropertyValue("--sidebar")).toBe(`${SIDEBAR_WIDTH_MIN}px`);
  fireEvent.pointerUp(handle, { pointerId: 1 });
  expect(localStorage.getItem("hush-sidebar-width")).toBe(String(SIDEBAR_WIDTH_MIN));
});

test("an empty workspace has no message composer until a bot is selected", async () => {
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await settle();

  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Message composer" })).toBeNull();
  expect(screen.getByRole("heading", { name: HOME_PROPS.me.team?.name })).toBeTruthy();
  expect(bots.list).toHaveBeenCalledOnce();
  expect(bots.create).not.toHaveBeenCalled();
});

const UNPLANNED_ME = { ...ENTITLED_ME, subscription: null };
const planRefusal = (reason: string) =>
  new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason } });

test("the sidebar footer opens apps while Settings keeps access to plans", async () => {
  const onPlans = vi.fn();
  const { container } = render(() => (
    <Home {...HOME_PROPS} onPlans={onPlans} onSignOut={() => {}} />
  ));

  const footer = await waitFor(() => {
    const element = container.querySelector<HTMLElement>(".side-private");
    if (!element) throw new Error("No sidebar footer");
    return element;
  });
  fireEvent.click(within(footer).getByRole("button", { name: "Connect apps" }));
  expect(screen.getByRole("dialog", { name: "Connect apps" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close apps" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Workspace tools" })).getByRole("button", {
      name: "Settings",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Subscription" }));
  fireEvent.click(screen.getByRole("button", { name: "Manage plan" }));
  expect(onPlans).toHaveBeenCalledOnce();
});

test("without a plan, all bot composers preserve drafts but cannot send", async () => {
  const onPlans = vi.fn();
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: CLOUD_COMPUTER,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.send.mockResolvedValue({ runId: "test-run", replayed: false });
  render(() => <Home {...HOME_PROPS} me={UNPLANNED_ME} onPlans={onPlans} onSignOut={() => {}} />);

  expect(await screen.findByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect apps" })).toBeTruthy();

  // A bot needs a plan: drafting works, sending does not.
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "Drafting still works." } });
  expect(input.value).toBe("Drafting still works.");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    true,
  );
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();
  expect(screen.queryByText("No model connected")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();

  // Every bot requires the same subscription.
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  const boxed = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  await waitFor(() => expect(boxed.disabled).toBe(false));
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();
  fireEvent.input(boxed, { target: { value: "A draft for later" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(send.disabled).toBe(true);
  fireEvent.click(send);
  await settle();
  fireEvent.keyDown(boxed, { key: "Enter" });
  expect(chat.send).not.toHaveBeenCalled();
  expect(boxed.value).toBe("A draft for later");
});

test("without a plan, New bot can be explored but Create opens the plans", async () => {
  const onPlans = vi.fn();
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: CLOUD_COMPUTER,
  });
  render(() => <Home {...HOME_PROPS} me={UNPLANNED_ME} onPlans={onPlans} onSignOut={() => {}} />);
  await flushAsyncWork();
  fireEvent.click(screen.getAllByRole("button", { name: "New bot" })[0] as HTMLElement);
  expect(onPlans).not.toHaveBeenCalled();

  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: "Field notes" },
  });
  await createNewBot();
  expect(onPlans).toHaveBeenCalledOnce();
  expect(bots.create).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Bot name" }).value).toBe(
    "Field notes",
  );
});

test("a send refused for the plan locks every bot before the account is re-read", async () => {
  // The re-read never lands, so the client still believes the plan is active.
  const onRefreshMe = vi.fn();
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: CLOUD_COMPUTER,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.send.mockRejectedValueOnce(planRefusal("expired"));
  render(() => <Home {...HOME_PROPS} onRefreshMe={onRefreshMe} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "Still here?" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await settle();
  expect(onRefreshMe).toHaveBeenCalledOnce();
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();

  // The refusal locks every bot.
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  const boxed = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  await waitFor(() => expect(boxed.disabled).toBe(false));
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();
  fireEvent.input(boxed, { target: { value: "Still fine here" } });
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
      true,
    ),
  );

  // Back on the plan-gated bot, the refusal still holds.
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  const lockedInput = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();
  await waitFor(() => expect(lockedInput.disabled).toBe(false));
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();
});

test("a send refused for the plan locks the composer, keeps the send, and sends it once the plan is back", async () => {
  const onRefreshMe = vi.fn();
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: CLOUD_COMPUTER,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  chat.send.mockRejectedValueOnce(planRefusal("expired"));
  const view = renderWithProps(Home, { ...HOME_PROPS, onRefreshMe, onSignOut: () => {} });
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "Still here?" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));

  fireEvent.click(send);
  await settle();

  // The server may hold the message already: the send keeps its words and its nonce.
  expect(onRefreshMe).toHaveBeenCalledOnce();
  expect(input.value).toBe("");
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();
  expect(screen.queryByText("Something went wrong.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  const first = chat.send.mock.calls[0]?.[0];
  expect(storedSends()).toEqual({
    [EXISTING_BOT.id]: expect.objectContaining({ nonce: first.clientNonce, text: "Still here?" }),
  });

  // The fresh answer says the plan lapsed: still locked, and nothing goes out.
  view.setProps({
    me: {
      ...ENTITLED_ME,
      subscription: {
        planId: "classified",
        term: "month",
        status: "expired",
        currentPeriodEnd: "2026-01-01T00:00:00.000Z",
      },
    },
  });
  await settle();
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect apps" })).toBeTruthy();
  expect(chat.send).toHaveBeenCalledOnce();

  // Renewed elsewhere: the kept send goes out once, under the same nonce, and settles.
  view.setProps({ me: { ...ENTITLED_ME } });
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(chat.send.mock.calls[1]?.[0]).toEqual(first);
  expect(screen.queryByText("Subscribe to send messages.")).toBeNull();
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(sessionStorage.getItem(PENDING_SENDS_KEY)).toBeNull();
});

test("a new bot refused for the plan re-reads the account and shows the limit", async () => {
  const onRefreshMe = vi.fn();
  bots.create.mockRejectedValueOnce(planRefusal("bot_limit"));
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  render(() => (
    <Home {...HOME_PROPS} onRefreshMe={onRefreshMe} initialCreating onSignOut={() => {}} />
  ));
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: "One too many" },
  });
  await createNewBot();

  expect(onRefreshMe).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toBe("Your plan holds 5 bots.See plans");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Bot name" }).value).toBe(
    "One too many",
  );
  expect(chat.send).not.toHaveBeenCalled();
});

test("a computer start refused for the plan says so in the panel", async () => {
  const onRefreshMe = vi.fn();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  computer.start.mockRejectedValueOnce(planRefusal("expired"));
  render(() => <Home {...HOME_PROPS} onRefreshMe={onRefreshMe} onSignOut={() => {}} />);

  fireEvent.click(await findComputerToggle("Off"));
  expect(computer.start).toHaveBeenCalledWith({ botId: EXISTING_BOT.id });
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Subscribe to start the computer.See plans",
  );
  await waitFor(() => expect(onRefreshMe).toHaveBeenCalledOnce());
});

test("a computer startup failure reaches the panel and can be retried", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL });
  computer.start
    .mockRejectedValueOnce(new Error("Opening startup failed"))
    .mockRejectedValueOnce(new Error("Manual startup failed"));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  fireEvent.click(await findComputerToggle("Off"));
  await settle();
  expect(computer.start).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t start the computer. Try again.");
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await settle();
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t start the computer. Try again.");
  expect(computer.start).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await settle();
  expect(computer.start).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(computerToggle("Running").getAttribute("data-state")).toBe("running");
});

// Schedule and Spaces live in the sidebar; Skills opens from the composer.
const SAMPLE_SCHEDULE: Schedule = {
  id: "test-schedule",
  instruction: "Summarize the sample inbox.",
  days: ["mon"],
  time: "09:00",
  timeZone: "UTC",
  enabled: true,
  nextRunAt: "2026-01-05T09:00:00.000Z",
  lastRunAt: null,
  lastOutcome: null,
  ...SCHEDULE_OPTION_DEFAULTS,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const SAMPLE_SPACE: Space = {
  id: "test-space",
  name: "Recipes",
  pageCount: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const OTHER_SPACE: Space = { ...SAMPLE_SPACE, id: "test-other-space", name: "Trips" };

test("Schedule, Spaces and Mailbox live in the rail, Search sits above the bot list, and the list ends in New bot, with Skills absent from the chat header", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const existing = navigation.getByRole("button", { name: EXISTING_BOT.name });
  await waitFor(() => expect(existing.getAttribute("aria-current")).toBe("true"));

  expect(existing.getAttribute("aria-expanded")).toBeNull();
  expect(existing.getAttribute("aria-controls")).toBeNull();
  expect(existing.querySelector(".bot-chat-chevron")).toBeNull();
  expect(navigation.queryByRole("button", { name: "Chat" })).toBeNull();
  expect(navigation.queryByRole("button", { name: /^Schedule/ })).toBeNull();
  expect(navigation.queryByRole("button", { name: /^Spaces/ })).toBeNull();
  expect(navigation.queryByRole("button", { name: /^Skills/ })).toBeNull();
  const viewNavigation = screen.getByRole("navigation", { name: "Workspace tools" });
  expect(screen.getByRole("navigation", { name: "Bots" }).contains(viewNavigation)).toBe(false);
  const botList = screen.getByRole("navigation", { name: "Bots" });
  expect(viewNavigation.closest(".side-panel")).toBeNull();
  expect(screen.getByRole("button", { name: "Search workspace" }).nextElementSibling).toBe(
    screen.getByRole("button", { name: "Threads" }),
  );
  expect(screen.getByRole("button", { name: "Threads" }).nextElementSibling).toBe(
    screen.getByRole("button", { name: "Gather" }),
  );
  expect(screen.getByRole("button", { name: "Gather" }).nextElementSibling).toBe(
    botList.parentElement,
  );
  expect(botList.previousElementSibling).toBe(
    screen.getByRole("region", { name: "Workspace channels" }),
  );
  expect(within(botList).getByRole("heading", { name: "Bots" })).toBeTruthy();
  // New bot floats at the end of the bot list, like a messenger's compose button.
  const newBot = within(botList).getByRole("button", { name: "New bot" });
  expect(newBot.nextElementSibling).toBeNull();
  const views = within(viewNavigation);
  expect(views.queryByRole("button", { name: "Chat" })).toBeNull();
  expect(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeTruthy();
  expect(
    (await views.findByRole("button", { name: "Schedule 0" })).getAttribute("aria-current"),
  ).toBeNull();
  expect(views.getByRole("button", { name: "Spaces" }).getAttribute("aria-current")).toBeNull();
  expect(views.queryByRole("button", { name: /Skills/ })).toBeNull();
  expect(
    screen.getByRole("group", { name: "Bot actions" }).closest("header")?.contains(chatIdentity()),
  ).toBe(true);
  expect(botActions().queryByRole("button", { name: "Skills" })).toBeNull();
  expect(
    botActions()
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Computer", "Chat options"]);
  expect(views.getAllByRole("button").map((view) => view.getAttribute("aria-label"))).toEqual([
    "Hush workspace assistant",
    "Home",
    "Teams",
    "Schedule 0",
    "Spaces",
    "Mailbox",
    "Settings",
  ]);
  // Counts are muted numerals, never the accent unread badge; a zero stays unseen.
  expect(viewNavigation.querySelector(".bot-chat-unread")).toBeNull();
  expect(views.queryByText("0")).toBeNull();
  // Unselected rows are simple destinations too.
  const saved = navigation.getByRole("button", { name: SAVED_BOT.name });
  expect(saved.getAttribute("aria-expanded")).toBeNull();
  expect(saved.getAttribute("aria-controls")).toBeNull();

  // Reselecting a bot returns to its chat without reloading it.
  fireEvent.click(views.getByRole("button", { name: "Schedule 0" }));
  expect(screen.getByRole("heading", { name: "Schedule" })).toBeTruthy();
  expect(await screen.findByText("No tasks yet.")).toBeTruthy();
  fireEvent.click(existing);
  expect(screen.queryByRole("heading", { name: "Schedule" })).toBeNull();
  expect(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeTruthy();
  expect(views.getByRole("button", { name: "Schedule 0" }).getAttribute("aria-current")).toBeNull();
  expect(chat.get).toHaveBeenCalledOnce();
  expect(existing.getAttribute("aria-expanded")).toBeNull();
  expect(existing.getAttribute("aria-current")).toBe("true");
  expect(navigation.queryByRole("button", { name: "Chat" })).toBeNull();

  // Switching bots returns to Chat, with one set of sidebar views.
  fireEvent.click(saved);
  expect(saved.getAttribute("aria-current")).toBe("true");
  expect(saved.getAttribute("aria-expanded")).toBeNull();
  expect(existing.getAttribute("aria-expanded")).toBeNull();
  expect(navigation.queryByRole("button", { name: "Chat" })).toBeNull();
  expect(screen.getAllByRole("navigation", { name: "Workspace tools" })).toHaveLength(1);
  expect(screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Schedule" })).toBeNull();
  await waitFor(() => expect(chat.get).toHaveBeenCalledTimes(2));
});

test("clicking a chat that failed to load retries it without expanding the bot row", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  chat.get.mockRejectedValueOnce(new Error("Offline test failure"));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByText("Couldn’t load this chat.")).toBeTruthy();
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  const row = navigation.getByRole("button", { name: EXISTING_BOT.name });

  expect(row.getAttribute("aria-expanded")).toBeNull();
  fireEvent.click(row);
  expect(row.getAttribute("aria-expanded")).toBeNull();
  await waitFor(() => expect(chat.get).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("Couldn’t load this chat.")).toBeNull();
  expect(await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeTruthy();
});

test("sidebar views open Schedule and Spaces, and selecting a bot restores its chat draft", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  const draft = "A draft that waits for the chat.";
  fireEvent.input(await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` }), {
    target: { value: draft },
  });
  const selectedBot = navigation.getByRole("button", { name: EXISTING_BOT.name });

  fireEvent.click(await views.findByRole("button", { name: "Schedule 0" }));
  const stage = screen.getByRole("main");
  expect(within(stage).getByRole("heading", { name: "Schedule" })).toBeTruthy();
  expect(await within(stage).findByText("No tasks yet.")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeNull();
  expect(views.getByRole("button", { name: "Schedule 0" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(views.queryByRole("button", { name: "Chat" })).toBeNull();
  // The row stays the open chat while a sidebar action takes the stage.
  expect(
    navigation.getByRole("button", { name: EXISTING_BOT.name }).getAttribute("aria-current"),
  ).toBe("true");

  fireEvent.click(views.getByRole("button", { name: "Spaces" }));
  expect(await screen.findByText("No spaces yet.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Spaces" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Schedule" })).toBeNull();
  expect(screen.getByRole("region", { name: "Workspace spaces" })).toBeTruthy();
  expect(pages.all).toHaveBeenCalledWith({});

  // Selecting the bot brings the chat back, draft and all.
  fireEvent.click(selectedBot);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Message ${EXISTING_BOT.name}` })
      .value,
  ).toBe(draft);
  expect(views.getByRole("button", { name: "Schedule 0" }).getAttribute("aria-current")).toBeNull();

  // A view belongs to its bot: the next bot opens on its chat, and so does coming back.
  fireEvent.click(views.getByRole("button", { name: "Schedule 0" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Schedule" })).toBeNull();
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  const backInput = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  expect(selectedBot.getAttribute("aria-current")).toBe("true");
  await waitFor(() => expect(backInput.disabled).toBe(false));
});

test("the views count schedules once known, and drop answers for a bot no longer open", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const held: Record<string, Array<(result: { schedules: Schedule[] }) => void>> = {};
  schedules.list.mockImplementation(
    ({ botId }: { botId: string }) =>
      new Promise<{ schedules: Schedule[] }>((resolve) => {
        held[botId] = [...(held[botId] ?? []), resolve];
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  await waitFor(() => expect(held[EXISTING_BOT.id]).toHaveLength(1));

  // No count while one is loading: never a guessed zero.
  expect(views.getByRole("button", { name: "Schedule" })).toBeTruthy();

  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await waitFor(() => expect(held[SAVED_BOT.id]).toHaveLength(1));
  held[SAVED_BOT.id]?.[0]?.({
    schedules: [SAMPLE_SCHEDULE, { ...SAMPLE_SCHEDULE, id: "test-schedule-two" }],
  });
  await settle();
  expect(views.getByRole("button", { name: "Schedule 2" })).toBeTruthy();

  // The first bot's answer lands late and reaches nobody.
  held[EXISTING_BOT.id]?.[0]?.({ schedules: [] });
  await settle();
  expect(views.getByRole("button", { name: "Schedule 2" })).toBeTruthy();
  expect(views.queryByRole("button", { name: "Schedule 0" })).toBeNull();
});

test("an open view reports its own count, and an answer asked before it never overrides it", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const held: Array<(result: { schedules: Schedule[] }) => void> = [];
  schedules.list
    .mockImplementationOnce(
      () =>
        new Promise<{ schedules: Schedule[] }>((resolve) => {
          held.push(resolve);
        }),
    )
    .mockResolvedValue({ schedules: [SAMPLE_SCHEDULE] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  await waitFor(() => expect(held).toHaveLength(1));

  fireEvent.click(views.getByRole("button", { name: "Schedule" }));
  expect(await screen.findByText(SAMPLE_SCHEDULE.instruction)).toBeTruthy();
  expect(await views.findByRole("button", { name: "Schedule 1" })).toBeTruthy();

  held[0]?.({ schedules: [] });

  await settle();
  expect(views.getByRole("button", { name: "Schedule 1" })).toBeTruthy();
});

test("workspace Spaces loads lazily and refreshes when a bot changes a page", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  expect(spaces.list).not.toHaveBeenCalled();
  spaces.list.mockResolvedValue({ spaces: [SAMPLE_SPACE] });
  await emit({ type: "space.changed", seq: 1, spaceId: SAMPLE_SPACE.id });
  expect(spaces.list).not.toHaveBeenCalled();

  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Workspace tools" })).getByRole("button", {
      name: "Spaces",
    }),
  );
  const tabs = within(await screen.findByRole("combobox", { name: "Space" }));
  expect(await tabs.findByRole("option", { name: new RegExp(SAMPLE_SPACE.name) })).toBeTruthy();
  expect(spaces.list).toHaveBeenCalledWith({});
  expect(pages.all).toHaveBeenCalledWith({});
  spaces.list.mockResolvedValue({ spaces: [SAMPLE_SPACE, OTHER_SPACE] });
  await emit({ type: "space.changed", seq: 2, spaceId: OTHER_SPACE.id });
  expect(await tabs.findByRole("option", { name: new RegExp(OTHER_SPACE.name) })).toBeTruthy();
  expect(screen.queryByText(SAMPLE_SPACE.id)).toBeNull();
});

test("on a narrow screen bot and sidebar view selections close the drawer", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 760px)" || query === "(max-width: 1100px)",
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  const listOpen = () => screen.queryByRole("button", { name: "Close bot list" }) !== null;
  const openList = () => fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));

  // Choosing another chat dismisses the list, as before.
  openList();
  expect(listOpen()).toBe(true);
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(listOpen()).toBe(false);

  // The selected bot's sidebar actions dismiss the list after choosing a view.
  openList();
  expect(listOpen()).toBe(true);
  fireEvent.click(await views.findByRole("button", { name: "Schedule 0" }));
  expect(listOpen()).toBe(false);
  expect(screen.getByRole("heading", { name: "Schedule" })).toBeTruthy();
  expect(await screen.findByText("No tasks yet.")).toBeTruthy();

  // Reselecting this bot dismisses the drawer and returns to its chat.
  openList();
  const saved = navigation.getByRole("button", { name: SAVED_BOT.name });
  expect(saved.getAttribute("aria-expanded")).toBeNull();
  fireEvent.click(saved);
  expect(listOpen()).toBe(false);
  expect(screen.queryByRole("heading", { name: "Schedule" })).toBeNull();
  expect(screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBeTruthy();

  // Sidebar actions remain available when the computer fills the workspace.
  fireEvent.click(computerDp());
  expect(computerDp().getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("navigation", { name: "Workspace tools" })).toBeTruthy();
  fireEvent.click(computerDp());
  expect(listOpen()).toBe(false);
  expect(computerDp().getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBeTruthy();
  const restoredViews = within(screen.getByRole("navigation", { name: "Workspace tools" }));
  expect(restoredViews.queryByRole("button", { name: "Chat" })).toBeNull();
  openList();
  fireEvent.click(restoredViews.getByRole("button", { name: "Schedule 0" }));
  expect(listOpen()).toBe(false);
  expect(screen.getByRole("heading", { name: "Schedule" })).toBeTruthy();
  expect(await screen.findByText("No tasks yet.")).toBeTruthy();
});

test("a schedule's instruction previews as Scheduled, without the owner's receipt", async () => {
  const instruction: Message = {
    id: "preview-scheduled",
    seq: 2,
    role: "user",
    blocks: [{ kind: "text", text: "Summarize the sample inbox." }],
    runId: "run-scheduled",
    scheduleId: SAMPLE_SCHEDULE.id,
    createdAt: "2026-01-03T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      { botId: EXISTING_BOT.id, message: null, run: null },
      {
        botId: SAVED_BOT.id,
        message: instruction,
        run: { id: "run-scheduled", status: "done", createdAt: instruction.createdAt },
      },
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const saved = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(await saved.findByText("Scheduled: Summarize the sample inbox.")).toBeTruthy();
  expect(saved.queryByText(/^You:/)).toBeNull();
  expect(saved.queryByRole("img")).toBeNull();
});

test("a schedule's instruction whose run ended short says how, beside the instruction", async () => {
  const instruction: Message = {
    id: "preview-scheduled",
    seq: 2,
    role: "user",
    blocks: [{ kind: "text", text: "Summarize the sample inbox." }],
    runId: "run-scheduled",
    scheduleId: SAMPLE_SCHEDULE.id,
    createdAt: "2026-01-03T09:00:00.000Z",
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  chat.previews.mockResolvedValue({
    previews: [
      { botId: EXISTING_BOT.id, message: null, run: null },
      {
        botId: SAVED_BOT.id,
        message: instruction,
        run: {
          id: "run-scheduled",
          status: "cancelled",
          outcome: "incomplete",
          reason: "process_restart",
          createdAt: instruction.createdAt,
        },
      },
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);

  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const button = navigation.getByRole("button", { name: SAVED_BOT.name });
  const saved = within(button);
  expect(await saved.findByText("Scheduled: Summarize the sample inbox.")).toBeTruthy();
  expect(saved.getByText("Interrupted by a restart")).toBeTruthy();
  expect(button.getAttribute("title")).toContain(
    "Latest: Interrupted by a restart Scheduled: Summarize the sample inbox.",
  );
  expect(saved.queryByRole("img")).toBeNull();
});

test("without a plan, every bot's Schedule requires a subscription", async () => {
  const onPlans = vi.fn();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} me={UNPLANNED_ME} onPlans={onPlans} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));

  fireEvent.click(await views.findByRole("button", { name: "Schedule 0" }));
  expect(await screen.findByText("No tasks yet.")).toBeTruthy();
  expect(screen.getByText("Subscribe to run schedules.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "New task" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();

  // Every bot has the same schedule gate.
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  fireEvent.click(await views.findByRole("button", { name: "Schedule 0" }));
  expect(await screen.findByText("No tasks yet.")).toBeTruthy();
  expect(screen.getByText("Subscribe to run schedules.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "New task" }).disabled).toBe(true);
});

const skillOn = (skillId: BotSkill["skillId"], enabled = true): BotSkill => ({
  skillId,
  enabled,
  addedAt: "2026-01-01T00:00:00.000Z",
});

test("Skills opens from the composer without a header badge and returns to the saved draft", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const held: Record<string, Array<(result: { skills: BotSkill[] }) => void>> = {};
  skills.list.mockImplementation(
    ({ botId }: { botId: string }) =>
      new Promise<{ skills: BotSkill[] }>((resolve) => {
        held[botId] = [...(held[botId] ?? []), resolve];
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  await waitFor(() => expect(held[EXISTING_BOT.id]).toHaveLength(1));
  // The header stays minimal before and after skills load.
  expect(botActions().queryByRole("button", { name: "Skills" })).toBeNull();

  // The first bot's answer lands after the switch and reaches nobody.
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await waitFor(() => expect(held[SAVED_BOT.id]).toHaveLength(1));
  held[EXISTING_BOT.id]?.[0]?.({ skills: [skillOn("researcher"), skillOn("note_keeper")] });
  await settle();
  expect(botActions().queryByRole("button", { name: "Skills" })).toBeNull();
  // A skill turned off is not counted.
  held[SAVED_BOT.id]?.[0]?.({
    skills: [skillOn("chief_of_staff"), skillOn("researcher", false)],
  });
  await settle();
  expect(botActions().queryByRole("button", { name: "Skills" })).toBeNull();
  const draft = "Keep my draft while I choose a skill.";
  fireEvent.input(screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` }), {
    target: { value: draft },
  });
  fireEvent.click(botActions().getByRole("button", { name: "Chat options" }));
  expect(screen.getByRole("complementary", { name: "Chat options" })).toBeTruthy();

  // The composer action opens the skills view and dismisses the options panel.
  await openSkills();
  const stage = within(screen.getByRole("main"));
  expect(stage.getByRole("heading", { level: 2, name: "Skills" })).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Chat options" })).toBeNull();
  expect(views.queryByRole("button", { name: "Chat" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBeNull();
  await waitFor(() => expect(held[SAVED_BOT.id]).toHaveLength(2));
  held[SAVED_BOT.id]?.[1]?.({
    skills: [skillOn("chief_of_staff"), skillOn("researcher", false)],
  });
  await settle();
  const onBot = within(await stage.findByRole("region", { name: `On ${SAVED_BOT.name}` }));
  expect(onBot.getByRole("switch", { name: "Use Chief of staff" })).toBeTruthy();
  expect(stage.getByRole("button", { name: "Add Note keeper" })).toBeTruthy();
  expect(skills.list).toHaveBeenLastCalledWith({ botId: SAVED_BOT.id });

  // Turning a skill off keeps the same badge-free header.
  skills.update.mockResolvedValue({ skill: skillOn("chief_of_staff", false) });
  fireEvent.click(onBot.getByRole("switch", { name: "Use Chief of staff" }));
  expect(botActions().queryByRole("button", { name: "Skills" })).toBeNull();
  expect(skills.update).toHaveBeenCalledWith({
    botId: SAVED_BOT.id,
    skillId: "chief_of_staff",
    enabled: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
  expect(screen.queryByRole("heading", { level: 2, name: "Skills" })).toBeNull();
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Message ${SAVED_BOT.name}` }).value,
  ).toBe(draft);
});

test("enabling SEO autopilot refreshes the sidebar schedule count without leaving chat", async () => {
  const cmo: Bot = {
    ...SAVED_BOT,
    templateId: "cmo",
    templateSetup: "ready",
    templateSpaceId: "sample-space",
  };
  const state: SeoWorkspace = {
    binding: {
      botId: cmo.id,
      connectionId: "sample-connection",
      repoId: "42",
      fullName: "sample/product",
      baseBranch: "main",
      siteRoot: "",
      siteUrl: "https://example.com",
      autopilot: { enabled: false, weeklyPrCap: 2 },
      version: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    changes: [],
    weeklyPrsUsed: 0,
    schedule: null,
    defaultTimeZone: "UTC",
    autopilotPaused: false,
  };
  bots.list.mockResolvedValue({ bots: [cmo] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  autopilot.get.mockResolvedValue({
    ...AUTOPILOT_OFF,
    work: { enabledSchedules: 0, nextRunAt: null },
  });
  seo.get.mockResolvedValue(state);
  seo.configureAutopilot.mockImplementation(async () => {
    const binding = { ...state.binding!, version: 2, autopilot: { enabled: true, weeklyPrCap: 2 } };
    schedules.list.mockResolvedValue({ schedules: [SAMPLE_SCHEDULE] });
    autopilot.get.mockResolvedValue({
      ...AUTOPILOT_OFF,
      work: { enabledSchedules: 1, nextRunAt: SAMPLE_SCHEDULE.nextRunAt },
    });
    seo.get.mockResolvedValue({ ...state, binding, schedule: SAMPLE_SCHEDULE });
    return { binding };
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  expect(await views.findByRole("button", { name: "Schedule 0" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "SEO fixes" }));
  const dialog = within(await screen.findByRole("dialog", { name: "SEO fixes" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Set up autopilot" }));
  fireEvent.click(dialog.getByRole("button", { name: "Allow SEO pull requests" }));
  expect(await views.findByRole("button", { name: "Schedule 1" })).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Work controls: Autopilot on" })).toBeTruthy();
  expect(schedules.list).toHaveBeenLastCalledWith({ botId: cmo.id });
  expect(screen.getByRole("dialog", { name: "SEO fixes" })).toBeTruthy();
  expect(await dialog.findByRole("button", { name: "Turn off" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Schedule" })).toBeNull();
});

test("a skill's starter kit counts its task and space at once, and See tasks opens Schedule", async () => {
  bots.list.mockResolvedValue({ bots: [SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  await openSkills();
  expect(await views.findByRole("button", { name: "Schedule 0" })).toBeTruthy();
  const stage = within(screen.getByRole("main"));

  // The kit is made on the server with the skill.
  const result: AddSkillResult = {
    skill: skillOn("chief_of_staff"),
    created: { tasks: 1, pages: 2 },
    skipped: null,
  };
  skills.add.mockImplementation(async () => {
    schedules.list.mockResolvedValue({ schedules: [SAMPLE_SCHEDULE] });
    spaces.list.mockResolvedValue({ spaces: [SAMPLE_SPACE] });
    return result;
  });
  fireEvent.click(await stage.findByRole("button", { name: "Add Chief of staff" }));
  const dialog = within(screen.getByRole("dialog", { name: "Chief of staff" }));
  fireEvent.click(dialog.getByRole("button", { name: "Add skill" }));
  expect(skills.add).toHaveBeenCalledWith(
    expect.objectContaining({
      botId: SAVED_BOT.id,
      skillId: "chief_of_staff",
      starter: { tasks: [0], space: true },
    }),
  );
  expect(screen.getByRole("heading", { level: 2, name: "Skills" })).toBeTruthy();
  expect(await views.findByRole("button", { name: "Schedule 1" })).toBeTruthy();

  // See tasks lands on Schedule, with the task the kit made.
  const status = within(await stage.findByRole("status"));
  expect(status.getByText("Chief of staff added.")).toBeTruthy();
  fireEvent.click(status.getByRole("button", { name: "See tasks" }));
  expect(await screen.findByText(SAMPLE_SCHEDULE.instruction)).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "Schedule" })).toBeTruthy();
  expect(screen.queryByRole("heading", { level: 2, name: "Skills" })).toBeNull();
  expect(views.getByRole("button", { name: "Schedule 1" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(botActions().queryByRole("button", { name: "Skills" })).toBeNull();
});

test("See pages opens the shared Spaces library and refreshes task counts", async () => {
  bots.list.mockResolvedValue({ bots: [SAVED_BOT] });
  skills.list.mockResolvedValue({ skills: [] });
  teams.list.mockResolvedValue({ teams: [TEAM] });
  teams.get.mockResolvedValue({
    team: TEAM,
    members: [{ id: TEAM.id, role: "owner", joinedAt: TEAM.createdAt, isYou: true }],
    invites: [],
  });
  skills.add.mockResolvedValue({
    skill: skillOn("researcher"),
    created: { tasks: 0, pages: 2 },
    skipped: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openSkills();
  const stage = within(screen.getByRole("main"));
  fireEvent.click(await stage.findByRole("button", { name: "Add Researcher" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Researcher" })).getByRole("button", {
      name: "Add skill",
    }),
  );
  const status = within(await stage.findByRole("status"));
  await status.findByText("Researcher added.");
  expect(spaces.list).not.toHaveBeenCalled();

  spaces.list.mockResolvedValue({ spaces: [SAMPLE_SPACE] });
  fireEvent.click(status.getByRole("button", { name: "See pages" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Spaces" })).toBeTruthy();
  expect(
    within(screen.getByRole("navigation", { name: "Workspace tools" }))
      .getByRole("button", { name: "Spaces" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(spaces.list).toHaveBeenCalledWith({});
  expect(schedules.list).toHaveBeenCalledTimes(3);
  expect(schedules.list).toHaveBeenLastCalledWith({ botId: SAVED_BOT.id });
});

test("without a plan, every bot's starter tasks ask for a subscription", async () => {
  const onPlans = vi.fn();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} me={UNPLANNED_ME} onPlans={onPlans} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));

  await openSkills();
  fireEvent.click(await screen.findByRole("button", { name: "Add Chief of staff" }));
  let dialog = within(screen.getByRole("dialog", { name: "Chief of staff" }));
  const task = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: "Prepare my morning briefing.",
  });
  expect(task.checked).toBe(false);
  expect(task.disabled).toBe(true);
  expect(dialog.getByText("Tasks need a plan.")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();

  // No bot can enable starter tasks without coverage.
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  await openSkills();
  fireEvent.click(await screen.findByRole("button", { name: "Add Chief of staff" }));
  dialog = within(screen.getByRole("dialog", { name: "Chief of staff" }));
  const open = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: "Prepare my morning briefing.",
  });
  expect(open.checked).toBe(false);
  expect(open.disabled).toBe(true);
  expect(dialog.getByText("Tasks need a plan.")).toBeTruthy();
});

test("Overview returns to the same bot without losing its unsent draft", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  const draft = "Keep the questions open.\nI am still thinking.";
  fireEvent.input(input, { target: { value: draft } });

  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(screen.queryByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeNull();
  expect(screen.getByRole("region", { name: "Workspace status" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Home" }).getAttribute("aria-current")).toBe("page");
  const stage = within(screen.getByRole("main"));
  expect(stage.getByRole("button", { name: `Open ${EXISTING_BOT.name}` })).toBeTruthy();
  expect(stage.getByRole("button", { name: `Open ${SAVED_BOT.name}` })).toBeTruthy();

  fireEvent.click(stage.getByRole("button", { name: `Open ${EXISTING_BOT.name}` }));
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Message ${EXISTING_BOT.name}` })
      .value,
  ).toBe(draft);
  expect(
    within(screen.getByRole("navigation", { name: "Bots" }))
      .getByRole("button", { name: EXISTING_BOT.name })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(chat.send).not.toHaveBeenCalled();
});

test("channels open from the sidebar and returning to a bot preserves its unsent draft", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  const draft = "Keep this draft while I visit a channel.";
  fireEvent.input(input, { target: { value: draft } });
  fireEvent.click(await screen.findByRole("button", { name: "general, public channel" }));

  expect(await screen.findByRole("textbox", { name: "Message general" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeNull();
  expect(channels.get).toHaveBeenCalledWith({ channelId: GENERAL_CHANNEL.id });
  expect(screen.getByRole("button", { name: "Home" }).getAttribute("aria-current")).toBe("page");

  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: EXISTING_BOT.name,
    }),
  );
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: `Message ${EXISTING_BOT.name}`,
      })
    ).value,
  ).toBe(draft);
  expect(screen.queryByRole("textbox", { name: "Message general" })).toBeNull();
  expect(teams.list).toHaveBeenCalledTimes(1);
  expect(channels.list).toHaveBeenCalledTimes(1);
  expect(chat.send).not.toHaveBeenCalled();
});

test("workspace search filters local results and switching bots preserves the current draft", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  const draft = "Do not switch this conversation.";
  fireEvent.input(input, { target: { value: draft } });
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(screen.getByRole("button", { name: "Search workspace" }));
  const palette = within(screen.getByRole("dialog", { name: "Search workspace" }));
  const search = screen.getByRole("combobox", { name: "Search bots and actions" });

  fireEvent.input(search, { target: { value: "  FIELD  " } });
  expect(palette.getAllByRole("option")).toHaveLength(1);
  expect(palette.getByRole("option").textContent).toContain(SAVED_BOT.name);
  expect(navigation.getByRole("button", { name: EXISTING_BOT.name })).toBeTruthy();
  expect(navigation.getByRole("button", { name: SAVED_BOT.name })).toBeTruthy();
  expect(input.value).toBe(draft);

  fireEvent.input(search, { target: { value: "missing-bot" } });
  expect(palette.queryByRole("option")).toBeNull();
  expect(screen.getByText("No matches. Try a bot or a workspace tool.")).toBeTruthy();
  expect(input.value).toBe(draft);
  expect(chat.get).toHaveBeenCalledExactlyOnceWith({
    botId: EXISTING_BOT.id,
    questions: true,
    marketingCards: true,
    appRequests: true,
  });

  fireEvent.input(search, { target: { value: SAVED_BOT.name } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(await screen.findByRole("heading", { name: SAVED_BOT.name })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Search workspace" }));
  const reopenedSearch = screen.getByRole("combobox", { name: "Search bots and actions" });
  fireEvent.input(reopenedSearch, { target: { value: EXISTING_BOT.name } });
  fireEvent.keyDown(reopenedSearch, { key: "Enter" });
  const restored = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  expect(restored.value).toBe(draft);
  expect(
    navigation.getByRole("button", { name: EXISTING_BOT.name }).getAttribute("aria-current"),
  ).toBe("true");
  expect(chat.send).not.toHaveBeenCalled();
});

test("starters sit above the composer, preserve drafts and disappear once the chat has a message", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "local/test-model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  const stage = screen.getByRole("main");
  const starterRegion = screen.getByRole("region", { name: "Conversation starters" });
  const starters = within(starterRegion);
  const composer = input.closest(".message-composer");
  const dock = composer?.closest(".chat-compose-dock");
  expect(starterRegion.nextElementSibling).toBe(composer);
  expect(composer?.closest("main")).toBe(stage);
  expect(starterRegion.closest("main")).toBe(stage);
  // An empty chat holds no copy: its bot waits behind the composer, peeking over it.
  expect(stage.querySelector<HTMLElement>(".stage-main")?.textContent).toBe("");
  expect(dock?.hasAttribute("data-waiting")).toBe(true);
  expect(composer?.querySelector(".composer-mascot .pet-mascot")?.getAttribute("src")).toBe(
    "/assets/bots/lens-confidential.png",
  );
  expect(within(stage).queryByRole("heading", { name: EXISTING_BOT.name })).toBeNull();
  expect(within(chatIdentity()).getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();

  fireEvent.click(starters.getByRole("button", { name: "Make a plan" }));
  expect(input.value).toBe("Help me turn a goal into a clear, practical plan.");
  expect(document.activeElement).toBe(input);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    false,
  );
  expect(chat.send).not.toHaveBeenCalled();

  const draft = "  My own unfinished idea.\nKeep this wording.  ";
  fireEvent.input(input, { target: { value: draft } });
  fireEvent.click(starters.getByRole("button", { name: "Think it through" }));
  expect(input.value).toBe(draft);
  fireEvent.click(starters.getByRole("button", { name: "Explore a question" }));
  expect(input.value).toBe(draft);
  expect(chat.send).not.toHaveBeenCalled();

  await emit({
    type: "message.created",
    seq: 1,
    message: {
      id: "test-first-message",
      seq: 1,
      role: "bot",
      blocks: [{ kind: "text", text: "The sample notes are ready." }],
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  });
  const log = await screen.findByRole("log", { name: `Conversation with ${EXISTING_BOT.name}` });
  expect(within(log).getByText("The sample notes are ready.")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Conversation starters" })).toBeNull();
  // The bot ducks behind the field, then leaves.
  expect(dock?.hasAttribute("data-waiting")).toBe(false);
  expect(stage.querySelector(".composer-mascot")?.hasAttribute("data-away")).toBe(true);
  await waitFor(() => expect(stage.querySelector(".chat-mascot")).toBeNull());
  expect(input.value).toBe(draft);
  expect(input.closest(".message-composer")).toBe(composer);

  // The prepared or edited draft belongs to its bot, not the next empty conversation.
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: SAVED_BOT.name,
    }),
  );
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Message ${SAVED_BOT.name}` }).value,
  ).toBe("");
});

test("the dashboard distinguishes loading bots from a failed list", async () => {
  let failList: ((reason: Error) => void) | undefined;
  bots.list.mockImplementationOnce(
    () =>
      new Promise<{ bots: Bot[] }>((_resolve, reject) => {
        failList = reject;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const stage = within(screen.getByRole("main"));
  expect(stage.getByRole("status").textContent).toBe("Opening your workspace…");
  expect(stage.queryByRole("button", { name: /Create a bot/ })).toBeNull();

  failList?.(new Error("Offline test failure"));
  await settle();

  expect(stage.queryByRole("status")).toBeNull();
  expect(stage.getByRole("alert").textContent).toBe(
    "Couldn’t load your bots. Reload to try again.",
  );
  expect(stage.queryByRole("button", { name: /Create a bot/ })).toBeNull();
  expect(chat.send).not.toHaveBeenCalled();
});

test("a background bot's run changes arrive on the stream and refresh the overview", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  const emit = streamEvents();
  const message: Message = {
    id: "background-request",
    seq: 3,
    role: "user",
    blocks: [{ kind: "text", text: "Prepare the sample notes." }],
    runId: "background-run",
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  chat.previews.mockResolvedValue({
    previews: [
      {
        botId: SAVED_BOT.id,
        message,
        run: { id: "background-run", status: "queued", createdAt: message.createdAt },
        control: BOT_CONTROL,
      },
    ],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const row = within(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(await row.findByText("Queued")).toBeTruthy();
  // The open chat's own row fills from its snapshot; the overview knows every bot then.
  await within(navigation.getByRole("button", { name: EXISTING_BOT.name })).findByText("Say hello");
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(screen.getByRole("button", { name: "Working bots (1)" })).toBeTruthy();

  // The store learns the message and its run from the stream; the row follows at once.
  await emit({ type: "message.created", seq: 3, message }, SAVED_BOT.id);
  await emit({ type: "run.started", seq: 4, runId: "background-run" }, SAVED_BOT.id);
  expect(row.getByText("Working…")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Working bots (1)" })).toBeTruthy();

  await emit(
    {
      type: "run.failed",
      seq: 5,
      runId: "background-run",
      error: "Model unavailable",
      outcome: "failed",
      reason: "provider",
    },
    SAVED_BOT.id,
  );
  expect(row.queryByText("Working…")).toBeNull();
  expect(row.getByRole("img", { name: "Sent" })).toBeTruthy();
  expect(row.getByText("Something went wrong")).toBeTruthy();
  expect(row.queryByText("Model unavailable")).toBeNull();
  expect(screen.getByRole("button", { name: "Working bots (0)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Needs attention (1)" })).toBeTruthy();
  expect(row.queryByLabelText(/unread/)).toBeNull();
  expect(chat.previews).toHaveBeenCalledOnce();
});

test("a replayed frame below the cursor never rewinds a chat's run, while newer frames settle it", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  const message: Message = {
    id: "departing-request",
    seq: 3,
    role: "user",
    blocks: [{ kind: "text", text: "Prepare the sample notes." }],
    runId: "departing-run",
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  chat.get.mockResolvedValue({
    messages: [message],
    cursor: 3,
    run: { id: "departing-run", status: "failed", createdAt: message.createdAt },
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(await navigation.findByRole("img", { name: "Sent" })).toBeTruthy();
  expect(navigation.getByText("Something went wrong")).toBeTruthy();

  // Leaving the chat changes nothing about what its row trusts.
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  await emit({ type: "run.started", seq: 2, runId: "departing-run" });
  expect(navigation.queryByText("Working…")).toBeNull();
  expect(navigation.getByRole("img", { name: "Sent" })).toBeTruthy();
  expect(navigation.getByText("Something went wrong")).toBeTruthy();

  // A newer frame for the background bot still moves its row.
  await emit({ type: "run.cancelled", seq: 4, runId: "departing-run" });
  expect(navigation.getByRole("img", { name: "Sent" })).toBeTruthy();
  expect(navigation.getByText("Stopped")).toBeTruthy();
  expect(navigation.queryByText("Something went wrong")).toBeNull();
});

type StopAnswer = { ok: true; state: "idle" | "stopping" | "stopped"; runId?: string };

/** A chat.stop call the test answers by hand. */
function heldStop() {
  const held: { resolve: (answer: StopAnswer) => void; reject: (error: unknown) => void } = {
    resolve: () => {},
    reject: () => {},
  };
  chat.stop.mockImplementationOnce(
    () =>
      new Promise<StopAnswer>((resolve, reject) => {
        held.resolve = resolve;
        held.reject = reject;
      }),
  );
  return held;
}

const composerStatus = () => document.getElementById("composer-status")?.textContent;
const composerStop = () => screen.getByRole<HTMLButtonElement>("button", { name: "Stop" });

/** The owner's request to EXISTING_BOT, answered by run-1, which is now under way. */
async function openRunningChat() {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await delivered(emit.stream.push({ kind: "connected" }));
  await emit({ type: "run.started", seq: 1, runId: "run-1" });
  await emit({
    type: "message.created",
    seq: 2,
    message: {
      id: "run-1-request",
      seq: 2,
      role: "user",
      blocks: [{ kind: "text", text: "Sort the sample notes." }],
      runId: "run-1",
      createdAt: "2026-10-05T09:00:00.000Z",
    },
  });
  return emit;
}

test("Stop waits for the server: a refused stop says so and stays pressable, and the run's end clears it", async () => {
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  const emit = await openRunningChat();
  expect(composerStatus()).toBe("Waiting for reply…");

  const first = heldStop();
  fireEvent.click(composerStop());
  await settle();
  expect(composerStop().disabled).toBe(true);
  expect(composerStatus()).toBe("Stopping…");
  // A second press while the first waits sends nothing more.
  fireEvent.click(composerStop());
  expect(chat.stop).toHaveBeenCalledOnce();

  // The computer's own Stop reads the same press.
  await openComputer();
  fireEvent.click(await screen.findByRole("button", { name: "Expand computer" }));
  const panelStop = within(
    screen.getByRole("complementary", { name: "Computer" }),
  ).getByRole<HTMLButtonElement>("button", { name: "Stopping…" });
  expect(panelStop.disabled).toBe(true);
  fireEvent.keyDown(document, { key: "Escape" });
  await settle();

  first.reject(new ORPCError("INTERNAL_SERVER_ERROR", { status: 500 }));
  await settle();
  expect(composerStatus()).toBe("Couldn’t stop");
  expect(document.getElementById("composer-status")?.classList.contains("text-danger")).toBe(true);
  expect(composerStop().disabled).toBe(false);

  chat.stop.mockResolvedValueOnce({ ok: true, state: "stopped", runId: "run-1" });
  fireEvent.click(composerStop());
  await settle();
  expect(chat.stop).toHaveBeenCalledTimes(2);
  expect(chat.stop).toHaveBeenLastCalledWith(
    { botId: EXISTING_BOT.id },
    { signal: expect.any(AbortSignal) },
  );
  // Nothing left to wait for: the press is over and the chat is read again.
  await waitFor(() => expect(chat.get).toHaveBeenCalledTimes(2));
  expect(composerStatus()).not.toBe("Couldn’t stop");
  expect(composerStatus()).not.toBe("Stopping…");

  await emit({
    type: "run.cancelled",
    seq: 3,
    runId: "run-1",
    outcome: "stopped",
    reason: "owner_stop",
  });
  const thread = within(screen.getByRole("region", { name: "Agent chat" }));
  expect(await thread.findByText("Stopped")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(composerStatus()).toBe("");
});

test("a stop the server marked outranks a lost reply, keeps Stop pressable, and a reloaded chat shows it", async () => {
  const emit = await openRunningChat();

  const held = heldStop();
  fireEvent.click(composerStop());
  await settle();
  // The server marks the run while this window's reply is still on its way.
  await emit({ type: "run.stopping", seq: 3, runId: "run-1" });
  expect(composerStatus()).toBe("Stopping…");
  expect(composerStop().disabled).toBe(true);

  held.reject(new TypeError("Failed to fetch"));
  await settle();
  // The reply was lost, but the server holds the request: no failure, and Stop stays pressable.
  expect(composerStatus()).toBe("Stopping…");
  expect(screen.queryByText("Couldn’t stop")).toBeNull();
  expect(composerStop().disabled).toBe(false);
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  expect(navigation.getByText("Stopping…")).toBeTruthy();
  cleanup();

  // A reload brings the server's mark before any frame does.
  vi.clearAllMocks();
  events.subscribe.mockImplementation(async () => createTestStream());
  chat.get.mockResolvedValue({
    messages: [],
    cursor: 3,
    run: {
      id: "run-1",
      status: "running",
      stopRequestedAt: "2026-10-05T09:00:05.000Z",
      createdAt: "2026-10-05T09:00:00.000Z",
    },
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await waitFor(() => expect(composerStatus()).toBe("Stopping…"));
  expect(composerStop().disabled).toBe(false);
  expect(
    within(screen.getByRole("navigation", { name: "Bots" })).getByText("Stopping…"),
  ).toBeTruthy();

  // Pressed again, the server finds nothing left to stop: the chat is read again.
  chat.stop.mockResolvedValueOnce({ ok: true, state: "idle" });
  fireEvent.click(composerStop());
  await settle();
  expect(chat.stop).toHaveBeenCalledExactlyOnceWith(
    { botId: EXISTING_BOT.id },
    { signal: expect.any(AbortSignal) },
  );
  await waitFor(() => expect(chat.get).toHaveBeenCalledTimes(2));
});

test("a late Stop rejection is never blamed on the next run", async () => {
  const emit = await openRunningChat();

  const held = heldStop();
  fireEvent.click(composerStop());
  await settle();
  expect(composerStatus()).toBe("Stopping…");
  expect(composerStop().disabled).toBe(true);

  // The asked run ends and the next one starts before the reply comes back.
  await emit({
    type: "run.cancelled",
    seq: 3,
    runId: "run-1",
    outcome: "stopped",
    reason: "owner_stop",
  });
  await emit({ type: "run.started", seq: 4, runId: "run-2" });
  expect(composerStatus()).toBe("Waiting for reply…");
  expect(composerStop().disabled).toBe(false);

  held.reject(new TypeError("Failed to fetch"));
  await settle();
  expect(composerStatus()).toBe("Waiting for reply…");
  expect(screen.queryByText("Couldn’t stop")).toBeNull();
  expect(composerStop().disabled).toBe(false);
});

test("the asked run's own run.started keeps the press, so a refused stop still says so", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  // The run is claimed (running, its reply shell written) before its run.started streams.
  chat.get.mockResolvedValue({
    messages: [
      {
        id: "run-1-request",
        seq: 1,
        role: "user",
        blocks: [{ kind: "text", text: "Sort the sample notes." }],
        runId: "run-1",
        createdAt: "2026-10-05T09:00:00.000Z",
      },
    ],
    cursor: 2,
    run: { id: "run-1", status: "running", createdAt: "2026-10-05T09:00:00.000Z" },
    live: null,
  });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await delivered(emit.stream.push({ kind: "connected" }));
  await waitFor(() => expect(composerStatus()).toBe("Waiting for reply…"));

  const held = heldStop();
  fireEvent.click(composerStop());
  await settle();
  await emit({ type: "run.started", seq: 3, runId: "run-1" });
  // The same run getting under way is no new run: the press still waits.
  expect(composerStatus()).toBe("Stopping…");
  expect(composerStop().disabled).toBe(true);
  fireEvent.click(composerStop());
  expect(chat.stop).toHaveBeenCalledOnce();

  held.reject(new ORPCError("INTERNAL_SERVER_ERROR", { status: 500 }));
  await settle();
  expect(composerStatus()).toBe("Couldn’t stop");
  expect(composerStop().disabled).toBe(false);
});

test("with the computer expanded, a refused stop says so beside the computer's Stop", async () => {
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  await openRunningChat();
  await openComputer();
  fireEvent.click(await screen.findByRole("button", { name: "Expand computer" }));
  const panel = within(screen.getByRole("complementary", { name: "Computer" }));
  const status = () => document.getElementById("computer-stop-status");
  // The chat, composer line included, is out of sight while the computer fills the stage.
  expect(screen.queryByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeNull();

  const held = heldStop();
  fireEvent.click(panel.getByRole("button", { name: "Stop" }));
  await settle();
  expect(panel.getByRole<HTMLButtonElement>("button", { name: "Stopping…" }).disabled).toBe(true);
  // Announced here, since the composer's line is hidden; the button already shows it.
  expect(status()?.textContent).toBe("Stopping…");
  expect(status()?.getAttribute("aria-live")).toBe("polite");
  expect(status()?.classList.contains("sr-only")).toBe(true);

  held.reject(new TypeError("Failed to fetch"));
  await settle();
  const stop = panel.getByRole<HTMLButtonElement>("button", { name: "Stop" });
  expect(stop.disabled).toBe(false);
  expect(panel.getByText("Couldn’t stop")).toBe(status());
  expect(status()?.classList.contains("text-danger")).toBe(true);
  expect(status()?.classList.contains("sr-only")).toBe(false);
  expect(stop.getAttribute("aria-describedby")).toBe("computer-stop-status");

  // Pressed again from the panel, the stop goes through and the line clears.
  chat.stop.mockResolvedValueOnce({ ok: true, state: "stopping", runId: "run-1" });
  fireEvent.click(stop);
  await settle();
  expect(chat.stop).toHaveBeenCalledTimes(2);
  expect(panel.queryByText("Couldn’t stop")).toBeNull();
  expect(panel.getByRole("button", { name: "Stopping…" })).toBeTruthy();
});

test("no Resume or Continue is offered on a stopped reply", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const request: Message = {
    id: "stopped-request",
    seq: 1,
    role: "user",
    blocks: [{ kind: "text", text: "Sort the sample notes." }],
    runId: "stopped-run",
    createdAt: "2026-10-05T09:00:00.000Z",
  };
  const reply: Message = {
    id: "stopped-reply",
    seq: 2,
    role: "bot",
    blocks: [
      { kind: "text", text: "Sorting the sample notes." },
      { kind: "tool", id: "tool-1", name: "shell", callId: "call-1", status: "complete" },
      { kind: "tool", id: "tool-2", name: "shell", callId: "call-2", status: "stopped" },
    ],
    runId: "stopped-run",
    createdAt: "2026-10-05T09:00:05.000Z",
  };
  chat.get.mockResolvedValue({
    messages: [request, reply],
    cursor: 3,
    run: {
      id: "stopped-run",
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
      stopRequestedAt: "2026-10-05T09:00:06.000Z",
      createdAt: request.createdAt,
    },
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const thread = within(await screen.findByRole("region", { name: "Agent chat" }));
  expect(await thread.findByText("Stopped · 1 finished, 1 interrupted")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /resume|continue/i })).toBeNull();
  expect(thread.queryByText(/resume|continue/i)).toBeNull();
  // Settled: nothing is stopping, and Stop is gone.
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(screen.queryByText(/Stopping/)).toBeNull();
  expect(chat.stop).not.toHaveBeenCalled();
});

test("a bot frame adds a bot to the sidebar and renames it without another list call", async () => {
  // Copies: the workspace store reconciles bots in place.
  bots.list.mockResolvedValue({ bots: [{ ...EXISTING_BOT }] });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  expect(navigation.queryByRole("button", { name: SAVED_BOT.name })).toBeNull();

  await delivered(emit.stream.push({ kind: "bot", bot: { ...SAVED_BOT } }));
  expect(navigation.getByRole("button", { name: SAVED_BOT.name })).toBeTruthy();
  expect(bots.list).toHaveBeenCalledOnce();

  await delivered(emit.stream.push({ kind: "bot", bot: { ...SAVED_BOT, name: "Field journal" } }));
  expect(navigation.getByRole("button", { name: "Field journal" })).toBeTruthy();
  expect(navigation.queryByRole("button", { name: SAVED_BOT.name })).toBeNull();
  // Another bot's frame leaves the open chat alone.
  expect(screen.getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
  expect(chat.get).toHaveBeenCalledExactlyOnceWith({
    botId: EXISTING_BOT.id,
    questions: true,
    marketingCards: true,
    appRequests: true,
  });
});

test("a dropped stream resubscribes from the applied cursors and re-reads the open chat", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await waitFor(() => expect(events.subscribe).toHaveBeenCalledOnce());
  await delivered(emit.stream.push({ kind: "connected" }));
  await emit({ type: "run.started", seq: 4, runId: "run-4" });
  expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(chat.get).toHaveBeenCalledOnce();

  // The server ends the stream: the client resumes from where it got to.
  await emit.stream.end();
  await waitFor(() => expect(events.subscribe).toHaveBeenCalledTimes(2));
  expect(events.subscribe).toHaveBeenLastCalledWith(
    { cursors: { [EXISTING_BOT.id]: 4 } },
    { signal: expect.any(AbortSignal) },
  );
  // Connected again: the open chat is re-read in case the gap lost anything.
  await delivered(emit.stream.push({ kind: "connected" }));
  await waitFor(() => expect(chat.get).toHaveBeenCalledTimes(2));
  expect(chat.get).toHaveBeenLastCalledWith({
    botId: EXISTING_BOT.id,
    questions: true,
    marketingCards: true,
    appRequests: true,
  });
});

test("Overview preserves its trigger focus and returns held computer control", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: OWNER_CONTROL });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  await screen.findByRole("button", { name: "Return control" });
  const overview = screen.getByRole("button", { name: "Home" });
  overview.focus();
  fireEvent.click(overview);

  expect(document.activeElement).toBe(overview);
  expect(screen.getByRole("region", { name: "Workspace status" })).toBeTruthy();
  await waitFor(() =>
    expect(computer.returnControl).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id }),
  );
});

test("Overview moves keyboard focus to its heading when the mobile drawer closes", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
  const overview = screen.getByRole("button", { name: "Home" });
  overview.focus();
  fireEvent.click(overview);

  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: HOME_PROPS.me.team?.name }),
  );
  expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
});

test("Team and Settings navigation preserve the selected conversation and its unsent draft", async () => {
  const store = vi.spyOn(Storage.prototype, "setItem");
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  const draft = "Keep this idea for Field notes.";
  fireEvent.input(input, { target: { value: draft } });
  const rail = within(screen.getByRole("navigation", { name: "Workspace tools" }));
  await waitFor(() => expect(teams.list).toHaveBeenCalledOnce());

  fireEvent.click(rail.getByRole("button", { name: "Settings" }));
  expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
  expect(rail.getByRole("button", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBeNull();
  expect(teams.list).toHaveBeenCalledOnce();

  fireEvent.click(rail.getByRole("button", { name: "Teams" }));
  expect(await screen.findByRole("region", { name: "Teams" })).toBeTruthy();
  expect(await screen.findByRole("combobox", { name: "Select team" })).toBeTruthy();
  await waitFor(() => expect(teams.get).toHaveBeenCalledExactlyOnceWith({ teamId: TEAM.id }));
  expect(teams.list).toHaveBeenCalledTimes(2);
  expect(rail.getByRole("button", { name: "Teams" }).getAttribute("aria-current")).toBe("page");

  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBe(input);
  expect(input.value).toBe(draft);
  expect(
    navigation.getByRole("button", { name: SAVED_BOT.name }).getAttribute("aria-current"),
  ).toBe("true");
  expect(rail.getByRole("button", { name: "Home" }).getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Teams" })).toBeNull();
  expect(chat.send).not.toHaveBeenCalled();
  expect(bots.list).toHaveBeenCalledOnce();
  expect(JSON.stringify(store.mock.calls)).not.toContain(draft);
});

test.each(["Teams", "Settings", "Spaces"])(
  "opening %s hands back a held computer and stops its screen",
  async (area) => {
    bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
    computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
    render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
    await openComputer();
    await screen.findByRole("img", { name: "Computer screen" });
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    await screen.findByRole("application", { name: "Desktop" });
    const navigation = within(
      screen.getByRole("navigation", {
        name: "Workspace tools",
      }),
    );
    fireEvent.click(navigation.getByRole("button", { name: area }));
    expect(
      await screen.findByRole(area === "Teams" ? "region" : "heading", { name: area }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(computer.returnControl).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id }),
    );
    expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
    expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
    const requests = vi
      .mocked(fetch)
      .mock.calls.filter(([input]) => requestUrl(input) === `/computers/${EXISTING_BOT.id}/stream`);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every(([, init]) => init?.signal?.aborted)).toBe(true);

    fireEvent.click(computerDp());
    expect(await screen.findByRole("button", { name: "Take over" })).toBeTruthy();
    expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
    expect(computer.takeOver).toHaveBeenCalledOnce();
    expect(computer.input).not.toHaveBeenCalled();
  },
);

test("suspending Home returns computer control, pauses the screen and preserves the conversation", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
  const view = renderWithProps(Home, { ...HOME_PROPS, onSignOut: () => {}, active: true });
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  fireEvent.input(input, { target: { value: "A draft waiting behind the plan page." } });
  await openComputer();
  await screen.findByRole("img", { name: "Computer screen" });
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  await screen.findByRole("application", { name: "Desktop" });

  view.setProps({ active: false });
  await waitFor(() =>
    expect(computer.returnControl).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id }),
  );
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
  expect(screen.queryByRole("img", { name: "Computer screen" })).toBeNull();
  const requests = vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => requestUrl(url) === `/computers/${EXISTING_BOT.id}/stream`);
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(([, init]) => init?.signal?.aborted)).toBe(true);

  view.setProps({ active: true });
  expect(await screen.findByRole("button", { name: "Take over" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBe(input);
  expect(input.value).toBe("A draft waiting behind the plan page.");
  expect(computer.takeOver).toHaveBeenCalledOnce();
  expect(computer.input).not.toHaveBeenCalled();
});

test.each(["Teams", "Settings", "Spaces", "inactive"])(
  "a takeover resolving after Home becomes %s is returned immediately",
  async (destination) => {
    bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
    computer.status.mockResolvedValue({ status: { state: "running" }, control: BOT_CONTROL });
    let resolveTakeOver: ((result: { control: ComputerControl }) => void) | undefined;
    computer.takeOver.mockImplementationOnce(
      () =>
        new Promise<{ control: ComputerControl }>((resolve) => {
          resolveTakeOver = resolve;
        }),
    );
    const view = renderWithProps(Home, { ...HOME_PROPS, onSignOut: () => {}, active: true });
    await openComputer();
    await screen.findByRole("img", { name: "Computer screen" });
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));

    if (destination === "inactive") view.setProps({ active: false });
    else
      fireEvent.click(
        within(
          screen.getByRole("navigation", {
            name: "Workspace tools",
          }),
        ).getByRole("button", {
          name: destination,
        }),
      );
    expect(computer.returnControl).not.toHaveBeenCalled();
    resolveTakeOver?.({ control: OWNER_CONTROL });
    await settle();
    await waitFor(() =>
      expect(computer.returnControl).toHaveBeenCalledExactlyOnceWith({ botId: EXISTING_BOT.id }),
    );
    expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
    expect(computer.input).not.toHaveBeenCalled();

    if (destination === "inactive") view.setProps({ active: true });
    else fireEvent.click(computerDp());
    expect(await screen.findByRole("button", { name: "Take over" })).toBeTruthy();
    expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
  },
);

test("the app rail starts with Hush, followed by Home, Teams, the workspace pages and Settings", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  const rail = within(screen.getByRole("navigation", { name: "Workspace tools" }));
  expect(rail.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
    "Hush workspace assistant",
    "Home",
    "Teams",
    "Schedule",
    "Spaces",
    "Mailbox",
    "Settings",
  ]);
  expect(
    within(screen.getByRole("navigation", { name: "Workspace tools" })).getByRole("button", {
      name: /Spaces/,
    }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "New bot" })).toBeTruthy();
});

test("Spaces is available with no bots and stays mounted when chats or settings are opened", async () => {
  bots.list.mockResolvedValue({ bots: [] });
  spaces.list.mockResolvedValue({ spaces: [SAMPLE_SPACE] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("heading", { name: HOME_PROPS.me.team?.name });
  const sidebar = within(screen.getByRole("navigation", { name: "Workspace tools" }));
  expect(sidebar.getByRole<HTMLButtonElement>("button", { name: "Schedule" }).disabled).toBe(true);
  const spacesButton = sidebar.getByRole<HTMLButtonElement>("button", { name: "Spaces" });
  expect(spacesButton.disabled).toBe(false);
  fireEvent.click(spacesButton);
  const library = await screen.findByRole("combobox", { name: "Space" });
  expect(
    await within(library).findByRole("option", { name: new RegExp(SAMPLE_SPACE.name) }),
  ).toBeTruthy();
  expect(spaces.list).toHaveBeenCalledWith({});
  expect(pages.all).toHaveBeenCalledWith({});
  expect(chat.get).not.toHaveBeenCalled();
  expect(spacesButton.getAttribute("aria-current")).toBe("page");
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(screen.queryByRole("combobox", { name: "Space" })).toBeNull();
  expect(library.isConnected).toBe(true);
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Workspace tools" })).getByRole("button", {
      name: "Spaces",
    }),
  );
  expect(screen.getByRole("combobox", { name: "Space" })).toBe(library);
});

const LOCAL_STATUS = {
  status: { state: "running" as const },
  control: OWNER_CONTROL,
  grant: { connected: true, since: "2026-01-01T00:00:00.000Z" },
};

async function openLocalComputerForPolling() {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: { ...NO_COMPUTERS, host: "macos" },
  });
  const view = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await flushAsyncWork();
  fireEvent.click(computerDp());
  fireEvent.click(screen.getByRole("tab", { name: "This computer" }));
  await flushAsyncWork();
  return view;
}

test("newer local control events win over a delayed takeover reply", async () => {
  vi.useFakeTimers();
  const emit = streamEvents();
  computer.status.mockImplementation(({ surface }: { surface?: string }) =>
    Promise.resolve(
      surface === "local"
        ? { ...LOCAL_STATUS, control: BOT_CONTROL }
        : { status: { state: "unavailable" }, control: BOT_CONTROL },
    ),
  );
  let finish: ((result: { control: ComputerControl }) => void) | undefined;
  computer.takeOver.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await openLocalComputerForPolling();
  fireEvent.click(screen.getByRole("button", { name: "Take over" }));
  expect(computer.takeOver).toHaveBeenCalledExactlyOnceWith(
    { botId: EXISTING_BOT.id, surface: "local" },
    { signal: expect.any(AbortSignal) },
  );
  await emit({ type: "computer.control", surface: "local", seq: 1, control: OWNER_CONTROL });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Return control" }).disabled).toBe(
    false,
  );
  await emit({ type: "computer.control", surface: "local", seq: 2, control: BOT_CONTROL });
  finish?.({ control: OWNER_CONTROL });
  await flushAsyncWork();
  expect(screen.queryByRole("application", { name: "Desktop" })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Take over" }).disabled).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("local status polling waits for an outstanding request before scheduling the next", async () => {
  vi.useFakeTimers();
  let localReads = 0;
  let stalled = false;
  let finish: ((value: typeof LOCAL_STATUS) => void) | undefined;
  computer.status.mockImplementation(({ surface }: { surface?: string }) => {
    if (surface !== "local")
      return Promise.resolve({ status: { state: "unavailable" }, control: BOT_CONTROL });
    localReads += 1;
    if (stalled)
      return new Promise<typeof LOCAL_STATUS>((resolve) => {
        finish = resolve;
      });
    return Promise.resolve(LOCAL_STATUS);
  });
  await openLocalComputerForPolling();
  const baseline = localReads;
  stalled = true;
  await vi.advanceTimersByTimeAsync(5_000);
  await settle();
  expect(localReads).toBe(baseline + 1);
  await vi.advanceTimersByTimeAsync(20_000);
  await settle();
  expect(localReads).toBe(baseline + 1);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  expect(localReads).toBe(baseline + 1);
  stalled = false;
  finish?.(LOCAL_STATUS);
  await settle();
  await vi.advanceTimersByTimeAsync(4_999);
  await settle();
  expect(localReads).toBe(baseline + 1);
  await vi.advanceTimersByTimeAsync(1);
  await settle();
  expect(localReads).toBe(baseline + 2);
});

test("local status polling pauses while hidden or outside the visible computer pane", async () => {
  vi.useFakeTimers();
  let localReads = 0;
  computer.status.mockImplementation(({ surface }: { surface?: string }) => {
    if (surface !== "local")
      return Promise.resolve({ status: { state: "unavailable" }, control: BOT_CONTROL });
    localReads += 1;
    return Promise.resolve(LOCAL_STATUS);
  });
  await openLocalComputerForPolling();
  const baseline = localReads;
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(20_000);
  await settle();
  expect(localReads).toBe(baseline);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  await flushAsyncWork();
  expect(localReads).toBe(baseline + 1);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await vi.advanceTimersByTimeAsync(20_000);
  await settle();
  expect(localReads).toBe(baseline + 1);
});

test("a fast local grant is read after the delayed chat snapshot so its tab is available immediately", async () => {
  vi.useFakeTimers();
  let finishSnapshot: ((value: ChatGetOutput) => void) | undefined;
  chat.get.mockImplementationOnce(
    () =>
      new Promise<ChatGetOutput>((resolve) => {
        finishSnapshot = resolve;
      }),
  );
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: { ...NO_COMPUTERS, host: "macos" },
  });
  computer.status.mockImplementation(({ surface }: { surface?: string }) =>
    Promise.resolve(
      surface === "local"
        ? LOCAL_STATUS
        : { status: { state: "unavailable" }, control: BOT_CONTROL },
    ),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await flushAsyncWork();
  expect(chat.get).toHaveBeenCalledWith({
    botId: EXISTING_BOT.id,
    questions: true,
    marketingCards: true,
    appRequests: true,
  });
  expect(computer.status).not.toHaveBeenCalledWith({ botId: EXISTING_BOT.id, surface: "local" });
  finishSnapshot?.({ messages: [], cursor: 0, run: null, live: null });
  await settle();
  await flushAsyncWork();
  expect(computer.status).toHaveBeenCalledWith({ botId: EXISTING_BOT.id, surface: "local" });
  fireEvent.click(computerDp());
  expect(screen.getByRole("tab", { name: "This computer" })).toBeTruthy();
});

test("a local grant from a previous bot cannot appear after switching chats", async () => {
  vi.useFakeTimers();
  let finishGrant: ((value: typeof LOCAL_STATUS) => void) | undefined;
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: { ...NO_COMPUTERS, host: "macos" },
  });
  computer.status.mockImplementation(({ botId, surface }: { botId: string; surface?: string }) => {
    if (surface !== "local")
      return Promise.resolve({ status: { state: "unavailable" }, control: BOT_CONTROL });
    if (botId === EXISTING_BOT.id)
      return new Promise<typeof LOCAL_STATUS>((resolve) => {
        finishGrant = resolve;
      });
    return Promise.resolve({
      status: { state: "off" },
      control: OWNER_CONTROL,
      grant: { connected: false, since: null },
    });
  });
  render(() => <Home {...HOME_PROPS} initialBotId={EXISTING_BOT.id} onSignOut={() => {}} />);
  await flushAsyncWork();
  expect(computer.status).toHaveBeenCalledWith({ botId: EXISTING_BOT.id, surface: "local" });
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: SAVED_BOT.name,
    }),
  );
  await flushAsyncWork();
  expect(computer.status).toHaveBeenCalledWith({ botId: SAVED_BOT.id, surface: "local" });
  finishGrant?.(LOCAL_STATUS);
  await settle();
  fireEvent.click(computerDp());
  expect(screen.queryByRole("tab", { name: "This computer" })).toBeNull();
  expect(screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBeTruthy();
});

type FakeDesktop = HushDesktop & { calls: string[]; emit: (state: UpdateState) => void };

/** The desktop shell's bridge, as its preload would expose it. */
function installDesktop(overrides: Partial<HushDesktop> = {}): FakeDesktop {
  const calls: string[] = [];
  const listeners = new Set<(state: UpdateState) => void>();
  const fake: FakeDesktop = {
    calls,
    emit: (state) => {
      for (const listener of listeners) listener(state);
    },
    version: "0.1.0",
    platform: "darwin",
    updater: {
      subscribe: (callback) => {
        listeners.add(callback);
        callback({ status: "idle" });
        return () => listeners.delete(callback);
      },
      check: async () => {
        calls.push("check");
      },
      install: async () => {
        calls.push("install");
      },
    },
    whatsNew: async () => null,
    reportTheme: (theme) => {
      calls.push(`theme:${theme}`);
    },
    ...overrides,
  };
  (window as { hushDesktop?: unknown }).hushDesktop = fake;
  return fake;
}

test("the desktop update pill asks once per downloaded version and Later remembers the answer", async () => {
  const desktop = installDesktop();
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "Update ready" })).toBeNull();
  // The shell learns the theme for its next first paint.
  expect(desktop.calls).toContain("theme:light");

  desktop.emit({ status: "downloading", percent: 40 });
  expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  desktop.emit({ status: "ready", version: "0.2.0" });
  const pill = screen.getByRole("button", { name: "Restart to update" });
  expect(pill.getAttribute("title")).toBe("0.2.0");
  const popover = screen.getByRole("dialog", { name: "Update ready" });
  fireEvent.click(within(popover).getByRole("button", { name: "Later" }));
  expect(screen.queryByRole("dialog", { name: "Update ready" })).toBeNull();
  expect(localStorage.getItem("hush-update-seen")).toBe("0.2.0");
  expect(screen.getByRole("button", { name: "Restart to update" })).toBeTruthy();
  expect(desktop.calls).not.toContain("install");

  // The same version never asks again; the pill still restarts.
  desktop.emit({ status: "ready", version: "0.2.0" });
  expect(screen.queryByRole("dialog", { name: "Update ready" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
  expect(desktop.calls.filter((call) => call === "install")).toHaveLength(1);
  desktop.emit({ status: "installing" });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Updating…" }).disabled).toBe(true);

  // A newer version asks once more, naming itself and what is new, and Restart installs.
  const notes = ["Settings is redesigned.", "Rules for your bots."];
  desktop.emit({ status: "ready", version: "0.3.0", notes });
  const toast = screen.getByRole("dialog", { name: "Update ready" });
  expect(within(toast).getByText("Hush bot v0.3.0")).toBeTruthy();
  expect(
    within(toast)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(notes);
  fireEvent.click(within(toast).getByRole("button", { name: "Restart" }));
  expect(screen.queryByRole("dialog", { name: "Update ready" })).toBeNull();
  expect(localStorage.getItem("hush-update-seen")).toBe("0.3.0");
  expect(desktop.calls.filter((call) => call === "install")).toHaveLength(2);
});

test("switching this computer off hides its tab and takes it back from the bot that holds it", async () => {
  vi.useFakeTimers();
  // The server's view of the grant: held until this device takes it back.
  let granted = true;
  computer.status.mockImplementation(({ surface }: { surface?: string }) =>
    Promise.resolve(
      surface !== "local"
        ? { status: { state: "unavailable" }, control: BOT_CONTROL }
        : granted
          ? LOCAL_STATUS
          : {
              status: { state: "off" },
              control: OWNER_CONTROL,
              grant: { connected: false, since: null },
            },
    ),
  );
  computer.revokeLocal.mockImplementation(async () => {
    granted = false;
    return { grant: { connected: false, since: null } };
  });
  await openLocalComputerForPolling();
  expect(screen.getByRole("tab", { name: "This computer", selected: true })).toBeTruthy();

  setLocalComputerAllowed(false);
  await settle();
  expect(screen.queryByRole("tab", { name: "This computer" })).toBeNull();
  expect(computer.revokeLocal).toHaveBeenCalledTimes(1);
  expect(computer.revokeLocal).toHaveBeenCalledWith({ botId: EXISTING_BOT.id });
  expect(screen.getByRole("region", { name: "Agent chat" })).toBeTruthy();

  // Switched back on, the bot has to be allowed anew: the server no longer grants it.
  setLocalComputerAllowed(true);
  await flushAsyncWork();
  expect(computer.revokeLocal).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("tab", { name: "This computer" })).toBeNull();
});

test("What’s new shows once after an update, with Done closing it", async () => {
  const whatsNew = vi.fn(async () => ({
    version: "0.2.0",
    items: ["Faster boots", "Fewer words"],
  }));
  installDesktop({ whatsNew });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const dialog = await screen.findByRole("dialog", { name: "What’s new" });
  expect(within(dialog).getByText("v0.2.0")).toBeTruthy();
  expect(
    within(dialog)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Faster boots", "Fewer words"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog", { name: "What’s new" })).toBeNull();
  expect(whatsNew).toHaveBeenCalledOnce();
  expect(screen.getByRole("textbox", { name: `Message ${EXISTING_BOT.name}` })).toBeTruthy();
});

test("release notes turned off stay quiet but are still marked seen, and the web shows no update UI", async () => {
  localStorage.setItem("hush-release-notes", "off");
  const whatsNew = vi.fn(async () => ({ version: "0.2.0", items: ["Faster boots"] }));
  const desktop = installDesktop({ whatsNew });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const { unmount } = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await settle();
  // Asked anyway: the shell marks the notes seen when answering, so they never pile up.
  expect(whatsNew).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog", { name: "What’s new" })).toBeNull();
  desktop.emit({ status: "ready", version: "0.2.0" });
  expect(screen.getByRole("button", { name: "Restart to update" })).toBeTruthy();
  unmount();

  // A plain browser has no shell: nothing about updates is ever shown.
  delete (window as { hushDesktop?: unknown }).hushDesktop;
  localStorage.clear();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await settle();
  expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(whatsNew).toHaveBeenCalledOnce();
});

const PICKABLE_MODELS: SystemStatus["models"] = [
  { id: "test/default-model", name: "Default Model", contextWindow: 200_000 },
  { id: "test/other-model", name: "Other Model", contextWindow: 100_000 },
];

const MEASURED_REPLY: Message = {
  id: "test-measured-reply",
  seq: 1,
  role: "bot",
  blocks: [{ kind: "text", id: "test-reply-text", text: "Sample reply." }],
  contextTokens: 24_000,
  createdAt: "2026-01-01T00:00:00.000Z",
};

/** Picks one choice from a menu in the row under the composer. */
function choose(control: string, choice: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${control}:`) }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: choice }));
}

test("the row under the composer sets each send's approval, model and effort, remembered per bot", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/default-model",
    models: PICKABLE_MODELS,
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  chat.get.mockResolvedValue({ messages: [MEASURED_REPLY], cursor: 1, run: null, live: null });
  const { unmount } = render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  await screen.findByRole("button", { name: "Approval: Ask first" });
  expect(screen.getByRole("button", { name: "Model: Default Model" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Effort: Medium" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "12% of context used" })).toBeTruthy();

  choose("Approval", "Auto approve");
  choose("Model", "Other Model");
  choose("Effort", "High");
  // The same conversation fills the smaller window more.
  expect(screen.getByRole("img", { name: "24% of context used" })).toBeTruthy();

  fireEvent.input(input, { target: { value: "Plan the launch" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await waitFor(() =>
    expect(chat.send).toHaveBeenCalledExactlyOnceWith(
      {
        botId: EXISTING_BOT.id,
        text: "Plan the launch",
        clientNonce: expect.any(String),
        questions: true,
        marketingCards: true,
        appRequests: true,
        model: "test/other-model",
        effort: "high",
        autoApprove: true,
      },
      { signal: expect.any(AbortSignal) },
    ),
  );
  unmount();

  // The next visit on this device opens with the same choices.
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(await screen.findByRole("button", { name: "Approval: Auto approve" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Model: Other Model" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Effort: High" })).toBeTruthy();
});

test("a remembered model the server stopped offering leaves the model to the server", async () => {
  localStorage.setItem(
    `hush-composer:${EXISTING_BOT.id}`,
    JSON.stringify({ model: "test/retired-model", effort: "low", autoApprove: false }),
  );
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/default-model",
    models: PICKABLE_MODELS,
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  expect(await screen.findByRole("button", { name: "Model: Default Model" })).toBeTruthy();
  fireEvent.input(input, { target: { value: "Plan the launch" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await waitFor(() => expect(chat.send).toHaveBeenCalledOnce());
  expect(chat.send.mock.calls[0]?.[0]).toMatchObject({ effort: "low", autoApprove: false });
  expect(chat.send.mock.calls[0]?.[0]).not.toHaveProperty("model");
});

test("the reply choices stay out of the row while the plan or a missing model stops sending", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await settle();
  expect(document.getElementById("composer-status")?.textContent).toBe("No model connected");
  expect(screen.queryByRole("button", { name: /^Approval:/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Effort:/ })).toBeNull();
});

const EGRESS_ON = { on: true, since: "2026-10-09T00:00:00.000Z", scope: "workspace" as const };
const EGRESS_OFF = { on: false, since: null };

/**
 * A macOS shell whose bridge can carry bots' browsers. It records each sync,
 * and a re-read reports `afterSync`, when set, as the links it now holds.
 */
function installEgressDesktop(
  overrides: Partial<HushDesktop> = {},
  initial: unknown = { status: "off", bots: {} },
) {
  const syncs: string[] = [];
  const listeners = new Set<(state: unknown) => void>();
  let state = initial;
  const emit = (next: unknown) => {
    state = next;
    for (const listener of listeners) listener(next);
  };
  const shell = { syncs, emit, afterSync: undefined as unknown };
  installDesktop({
    egress: {
      deviceId: "test-device",
      subscribe: (callback) => {
        listeners.add(callback);
        callback(state);
        return () => {
          listeners.delete(callback);
        };
      },
      sync: async () => {
        syncs.push("sync");
        if (shell.afterSync !== undefined) emit(shell.afterSync);
      },
    },
    ...overrides,
  });
  return shell;
}

/** A bot whose own computer is off, on a server with a relay for its browser. */
function offerEgress(egress: { on: boolean; since: string | null } = EGRESS_OFF) {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: { ...CLOUD_COMPUTER, egress: true },
  });
  computer.status.mockResolvedValue({ status: { state: "off" }, control: BOT_CONTROL, egress });
  computer.allowEgress.mockResolvedValue({ egress: EGRESS_ON });
  computer.revokeEgress.mockResolvedValue({ egress: EGRESS_OFF });
}

const egressSwitch = () =>
  screen.queryByRole<HTMLInputElement>("switch", { name: "Through your Mac" });
const egressLine = () => {
  const toggle = egressSwitch();
  const id = toggle?.getAttribute("aria-describedby")?.split(" ").at(-1);
  return id ? document.getElementById(id)?.textContent : null;
};

const CONSENT =
  "Routes all bot browsers through this Mac’s internet connection. Sites see this Mac’s network address.";

async function findEgressSwitch(): Promise<HTMLInputElement> {
  return waitFor(() => {
    const found = egressSwitch();
    if (!found) throw new Error("No egress switch");
    return found;
  });
}

test("Through your Mac asks the server with this Mac's id, then the shell syncs and the bot's link shows", async () => {
  const shell = installEgressDesktop();
  offerEgress();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const toggle = await findEgressSwitch();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(egressLine()).toBe("Off");
  // The consent is read with the switch, before it is turned on.
  const describedBy = toggle.getAttribute("aria-describedby")?.split(" ")[0] ?? "";
  expect(document.getElementById(describedBy)?.textContent).toBe(CONSENT);
  // Sign-in and successful initialization both refresh the native link.
  await settle();
  expect(shell.syncs).toEqual(["sync", "sync"]);

  shell.afterSync = { status: "connecting", bots: { [EXISTING_BOT.id]: "connecting" } };
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  expect(computer.allowEgress).toHaveBeenCalledExactlyOnceWith(
    {
      botId: EXISTING_BOT.id,
      deviceId: "test-device",
      scope: "workspace",
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(shell.syncs).toEqual(["sync", "sync", "sync"]);
  expect(egressLine()).toBe("Connecting…");
  shell.emit({ status: "connected", bots: { [EXISTING_BOT.id]: "connected" } });
  expect(egressLine()).toBe("1 bot connected");
  shell.emit({ status: "offline", bots: { [EXISTING_BOT.id]: "offline" } });
  expect(egressLine()).toBe("Offline");

  shell.afterSync = { status: "off", bots: {} };
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(computer.revokeEgress).toHaveBeenCalledExactlyOnceWith(
    { botId: EXISTING_BOT.id, scope: "workspace" },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(shell.syncs).toEqual(["sync", "sync", "sync", "sync"]);
  expect(egressLine()).toBe("Off");
});

test("a switch from another Mac makes this Mac re-read its links, and a bot it does not carry reads as elsewhere", async () => {
  const shell = installEgressDesktop();
  offerEgress();
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const toggle = await findEgressSwitch();
  expect(shell.syncs).toEqual(["sync", "sync"]);

  // Turned on from another Mac: the switch moves, and this Mac learns it holds no link for it.
  await emit({ type: "computer.egress", seq: 1, egress: EGRESS_ON });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(shell.syncs).toEqual(["sync", "sync", "sync"]);
  await settle();
  expect(egressLine()).toBe("On another Mac");
  // Older shells name one representative bot for the shared workspace link.
  shell.emit({ status: "connected", bots: { "test-other-bot": "connected" } });
  expect(egressLine()).toBe("1 bot connected");

  // Turned off elsewhere: this Mac re-reads again, so a revoked link goes at once.
  await emit({ type: "computer.egress", seq: 2, egress: EGRESS_OFF });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(shell.syncs).toEqual(["sync", "sync", "sync", "sync"]);
  expect(egressLine()).toBe("Off");
});

test("a late answer to this Mac's switch does not undo a newer switch from another Mac", async () => {
  const shell = installEgressDesktop();
  offerEgress();
  const emit = streamEvents();
  let answer: ((result: { egress: typeof EGRESS_ON }) => void) | undefined;
  computer.allowEgress.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const toggle = await findEgressSwitch();
  fireEvent.click(toggle);
  await waitFor(() => expect(computer.allowEgress).toHaveBeenCalledOnce());
  // This switch's own event, then another Mac turning it off, both reach the stream first.
  await emit({ type: "computer.egress", seq: 1, egress: EGRESS_ON });
  await emit({ type: "computer.egress", seq: 2, egress: EGRESS_OFF });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  answer?.({ egress: EGRESS_ON });
  await waitFor(() => expect(toggle.disabled).toBe(false));
  await settle();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(egressLine()).toBe("Off");
  // The answer still has this Mac re-read its links.
  expect(shell.syncs.length).toBeGreaterThanOrEqual(4);
});

test("an older shell's one status covers the bots it carries, and none means another Mac", async () => {
  const shell = installEgressDesktop({}, { status: "off" });
  offerEgress(EGRESS_ON);
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const toggle = await findEgressSwitch();
  await settle();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(egressLine()).toBe("On another Mac");
  shell.emit({ status: "connected" });
  expect(egressLine()).toBe("Connected");
});

test("a refused Through your Mac shows failure and refreshes the saved consent", async () => {
  const shell = installEgressDesktop();
  offerEgress();
  computer.allowEgress.mockRejectedValue(new ORPCError("NOT_FOUND"));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const toggle = await waitFor(() => {
    const found = egressSwitch();
    if (!found) throw new Error("No egress switch");
    return found;
  });
  fireEvent.click(toggle);
  await waitFor(() => expect(computer.allowEgress).toHaveBeenCalledOnce());
  await settle();
  expect(toggle.disabled).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(shell.syncs).toEqual(["sync", "sync", "sync"]);
  expect(egressLine()).toBe("Couldn’t confirm the connection. Try again.");
});

test("without a plan, turning Through your Mac on opens the plans instead", async () => {
  installEgressDesktop();
  offerEgress();
  const onPlans = vi.fn();
  render(() => <Home {...HOME_PROPS} me={UNPLANNED_ME} onPlans={onPlans} onSignOut={() => {}} />);
  await openComputer();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const toggle = await waitFor(() => {
    const found = egressSwitch();
    if (!found) throw new Error("No egress switch");
    return found;
  });
  fireEvent.click(toggle);
  await settle();
  expect(onPlans).toHaveBeenCalledOnce();
  expect(computer.allowEgress).not.toHaveBeenCalled();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

test.each([
  ["a browser", () => {}, true],
  ["a shell without the link", () => void installDesktop(), true],
  ["a shell on another platform", () => void installEgressDesktop({ platform: "win32" }), true],
  ["a server without a relay", () => void installEgressDesktop(), false],
])("Through your Mac is not offered in %s", async (_name, setUp, relay) => {
  setUp();
  offerEgress(EGRESS_ON);
  if (!relay) {
    system.status.mockResolvedValue({
      modelConnected: true,
      model: "test/model",
      computers: CLOUD_COMPUTER,
    });
  }
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await openComputer();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await screen.findByRole("region", { name: "General" });
  await settle();
  expect(egressSwitch()).toBeNull();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  expect(computer.initializeEgress).not.toHaveBeenCalled();
});

test("a sub-task uses the workspace routing and can change the shared default", async () => {
  const shell = installEgressDesktop(
    {},
    { status: "offline", bots: { [EXISTING_BOT.id]: "offline" } },
  );
  offerEgress(EGRESS_ON);
  const emit = streamEvents();
  const task: Bot = {
    ...EXISTING_BOT,
    id: "test-task",
    name: "Task",
    parentBotId: EXISTING_BOT.id,
  };
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, task] });
  render(() => <Home {...HOME_PROPS} initialBotId={task.id} onSignOut={() => {}} />);
  await openComputer();
  // The parent's dp shows the shared computer without leaving the task.
  expect(screen.getByRole("heading", { name: `${EXISTING_BOT.name} / Task` })).toBeTruthy();
  expect(screen.queryByText("Through your Mac")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await screen.findByRole("region", { name: "General" });
  await settle();
  expect(egressSwitch()?.getAttribute("aria-checked")).toBe("true");
  expect(egressLine()).toBe("Offline");
  shell.emit({ status: "connected", bots: { [EXISTING_BOT.id]: "connected" } });
  expect(egressLine()).toBe("1 bot connected");
  // The workspace turned off: the shared setting remains available.
  await emit({ type: "computer.egress", seq: 1, egress: EGRESS_OFF }, task.id);
  expect(egressSwitch()?.getAttribute("aria-checked")).toBe("false");
});

test("desktop initialization precedes the first bot even when creation races setup", async () => {
  const shell = installEgressDesktop();
  offerEgress();
  bots.list.mockResolvedValue({ bots: [] });
  let finish: (result: { ok: true }) => void = () => {};
  computer.initializeEgress.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: SAVED_BOT.name },
  });
  await createNewBot();
  expect(computer.initializeEgress).toHaveBeenCalledExactlyOnceWith(
    { deviceId: "test-device" },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(bots.create).not.toHaveBeenCalled();
  expect(computer.start).not.toHaveBeenCalled();
  finish({ ok: true });
  await waitFor(() => expect(bots.create).toHaveBeenCalledOnce());
  await screen.findByRole("heading", { name: SAVED_BOT.name });
  await settle();
  // The first newly-created bot gets a native link refresh after it exists.
  expect(shell.syncs.length).toBeGreaterThanOrEqual(3);
  expect(computer.initializeEgress).toHaveBeenCalledOnce();
  expect(computer.allowEgress).not.toHaveBeenCalled();
});

test("a first send waits for initialization and never starts the computer itself", async () => {
  installEgressDesktop();
  offerEgress();
  let finish: (result: { ok: true }) => void = () => {};
  computer.initializeEgress.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "Open the project notes." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await settle();
  expect(computer.initializeEgress).toHaveBeenCalledOnce();
  expect(chat.send).not.toHaveBeenCalled();
  expect(computer.start).not.toHaveBeenCalled();
  finish({ ok: true });
  await waitFor(() => expect(chat.send).toHaveBeenCalledOnce());
  expect(chat.send).toHaveBeenCalledWith(
    expect.objectContaining({ questions: true, text: "Open the project notes." }),
    { signal: expect.any(AbortSignal) },
  );
  expect(computer.initializeEgress).toHaveBeenCalledOnce();
  expect(computer.start).not.toHaveBeenCalled();
});

test("a send kept across a reload waits for initialization before it goes again", async () => {
  installEgressDesktop();
  offerEgress();
  storePending(ENTITLED_ME.userId);
  let finish: (result: { ok: true }) => void = () => {};
  computer.initializeEgress.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const emit = streamEvents();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await waitFor(() => expect(events.subscribe).toHaveBeenCalled());
  await delivered(emit.stream.push({ kind: "connected" }));
  await settle();
  expect(computer.initializeEgress).toHaveBeenCalledOnce();
  expect(chat.send).not.toHaveBeenCalled();
  expect(composerStatus()).toBe("Sending…");
  finish({ ok: true });
  await waitFor(() => expect(chat.send).toHaveBeenCalledOnce());
  expect(chat.send).toHaveBeenCalledWith(
    expect.objectContaining({ clientNonce: "test-kept-nonce", text: "Kept across the reload" }),
    { signal: expect.any(AbortSignal) },
  );
  expect(computer.initializeEgress).toHaveBeenCalledOnce();
  expect(computer.start).not.toHaveBeenCalled();
});

test("a card's answer waits behind a composer send that is waiting for initialization", async () => {
  installEgressDesktop();
  offerEgress();
  chat.get.mockResolvedValue({
    messages: [structuredClone(ASKING)],
    cursor: 2,
    run: null,
    live: null,
  });
  let finish: (result: { ok: true }) => void = () => {};
  computer.initializeEgress.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "Neither, just the steps." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await settle();
  expect(chat.send).not.toHaveBeenCalled();
  expect(composerStatus()).toBe("Sending…");

  const log = within(screen.getByRole("log"));
  const own = log.getByRole<HTMLTextAreaElement>("textbox", { name: "Your own answer or request" });
  await waitFor(() => expect(own.disabled).toBe(false));
  fireEvent.input(own, { target: { value: "Book a table for Friday" } });
  fireEvent.keyDown(own, { key: "Enter" });
  await settle();
  expect(log.getByRole("alert").textContent).toBe("Sending…");
  expect(own.value).toBe("Book a table for Friday");

  // Only the composer's send goes, once the decision is made.
  finish({ ok: true });
  await waitFor(() => expect(chat.send).toHaveBeenCalledOnce());
  await settle();
  expect(chat.send).toHaveBeenCalledOnce();
  expect(chat.send.mock.calls[0]?.[0]).toMatchObject({ text: "Neither, just the steps." });
  expect(storedSends()).toBeNull();
});

test("workspace assistant provisioning also waits for the default connection", async () => {
  installEgressDesktop();
  offerEgress();
  bots.list.mockResolvedValue({ bots: [] });
  bots.workspaceAssistant.mockResolvedValue({ bot: { ...SAVED_BOT, isWorkspaceAssistant: true } });
  let finish: (result: { ok: true }) => void = () => {};
  computer.initializeEgress.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Open Hush workspace assistant" }));
  await settle();
  expect(bots.workspaceAssistant).not.toHaveBeenCalled();
  finish({ ok: true });
  await waitFor(() => expect(bots.workspaceAssistant).toHaveBeenCalledOnce());
  expect(computer.initializeEgress).toHaveBeenCalledOnce();
});

test("failed initialization prevents boot and sending, preserves the draft, and can be retried", async () => {
  installEgressDesktop();
  offerEgress();
  computer.initializeEgress.mockRejectedValue(new Error("Offline"));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await settle();
  await openComputer();
  expect(
    await screen.findByText("Couldn’t prepare your Mac connection. Try starting again."),
  ).toBeTruthy();
  expect(computer.start).not.toHaveBeenCalled();
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.input(input, { target: { value: "Keep this message." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await settle();
  expect(chat.send).not.toHaveBeenCalled();
  expect(input.value).toBe("Keep this message.");
  computer.initializeEgress.mockResolvedValue({ ok: true });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await waitFor(() => expect(computer.start).toHaveBeenCalledOnce());
  expect(
    screen.queryByText("Couldn’t prepare your Mac connection. Try starting again."),
  ).toBeNull();
});

test("initialization never carries a pending creation into a later account mount", async () => {
  installEgressDesktop();
  offerEgress();
  bots.list.mockResolvedValue({ bots: [] });
  let finish: (result: { ok: true }) => void = () => {};
  computer.initializeEgress.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: "Old account bot" },
  });
  await createNewBot();
  expect(computer.initializeEgress).toHaveBeenCalledOnce();
  first.unmount();
  computer.initializeEgress.mockResolvedValue({ ok: true });
  render(() => (
    <Home
      {...HOME_PROPS}
      me={{ ...HOME_PROPS.me, userId: "test-next-account" }}
      initialCreating
      onSignOut={() => {}}
    />
  ));
  finish({ ok: true });
  await settle();
  expect(computer.initializeEgress).toHaveBeenCalledTimes(2);
  expect(bots.create).not.toHaveBeenCalled();
  fireEvent.input(screen.getByRole("textbox", { name: "Bot name" }), {
    target: { value: SAVED_BOT.name },
  });
  await createNewBot();
  expect(bots.create).toHaveBeenCalledOnce();
  expect(bots.create).toHaveBeenCalledWith(expect.objectContaining({ name: SAVED_BOT.name }));
});

test("a CMO's sidebar offers Feed, which opens its ledger on the stage", async () => {
  const cmo: Bot = { ...EXISTING_BOT, templateId: "cmo" };
  bots.list.mockResolvedValue({ bots: [cmo, SAVED_BOT] });
  feed.get.mockResolvedValue({
    waiting: [],
    shipped: [],
    runsToday: 0,
    runsCap: 40,
    editFreeRate: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  await views.findByRole("button", { name: "Schedule 0" });
  expect(views.getAllByRole("button").map((view) => view.getAttribute("aria-label"))).toEqual([
    "Hush workspace assistant",
    "Home",
    "Teams",
    "Schedule 0",
    "Feed",
    "Spaces",
    "Mailbox",
    "Settings",
  ]);

  fireEvent.click(views.getByRole("button", { name: "Feed" }));
  const stage = screen.getByRole("main");
  expect(within(stage).getByRole("heading", { name: "Feed" })).toBeTruthy();
  expect(await within(stage).findByLabelText("Feed summary")).toBeTruthy();
  expect(feed.get).toHaveBeenCalledExactlyOnceWith({ botId: cmo.id });
  expect(views.getByRole("button", { name: "Feed" }).getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("textbox", { name: `Message ${cmo.name}` })).toBeNull();

  // An ordinary bot has no feed: the tab goes, and so does the view.
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  expect(views.queryByRole("button", { name: "Feed" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Feed" })).toBeNull();
  expect(screen.getByRole("textbox", { name: `Message ${SAVED_BOT.name}` })).toBeTruthy();
});

test("the Feed's Autopilot card opens Connections, and the computer where a run stopped", async () => {
  const cmo: Bot = { ...EXISTING_BOT, templateId: "cmo" };
  bots.list.mockResolvedValue({ bots: [cmo] });
  feed.get.mockResolvedValue({
    waiting: [],
    shipped: [],
    runsToday: 0,
    runsCap: 40,
    editFreeRate: null,
  });
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_OFF),
    rows: [{ ...ROW_X_OFF, destinations: [] }],
    blocked: [{ slot: "content", outcome: "human_check", at: new Date().toISOString() }],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const views = within(await screen.findByRole("navigation", { name: "Workspace tools" }));
  fireEvent.click(await views.findByRole("button", { name: "Feed" }));
  fireEvent.click(await screen.findByRole("button", { name: "Feed controls" }));
  const card = within(await screen.findByRole("region", { name: /^Autopilot/ }));
  expect(card.getByText("Connect X first")).toBeTruthy();

  fireEvent.click(card.getByRole("button", { name: "Open computer" }));
  expect(await screen.findByRole("complementary", { name: "Computer" })).toBeTruthy();

  fireEvent.click(card.getByRole("button", { name: "Connect" }));
  expect(await screen.findByRole("dialog", { name: "X" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Back to setup" }));
  expect(await screen.findByRole("heading", { name: "Feed" })).toBeTruthy();
  expect(await screen.findByRole("region", { name: /^Autopilot/ })).toBeTruthy();
});

const CMO: Bot = {
  ...SAVED_BOT,
  name: "CMO",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "test-marketing-space",
};
/** The CMO's stored introduction: its hello, then the site question with its field. */
const CMO_INTRO: Message = {
  id: "test-cmo-intro",
  seq: 1,
  role: "bot",
  blocks: introductionBlocks(CMO),
  createdAt: CMO.createdAt,
};
const SITE_URL = "https://acme.example/";

/** Loads an existing CMO whose website question is still unanswered. */
async function meetNewCmo(modelConnected = true) {
  vi.useFakeTimers();
  system.status.mockResolvedValue({
    modelConnected,
    model: modelConnected ? "test/model" : null,
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [CMO] });
  chat.get.mockResolvedValue({
    messages: [structuredClone(CMO_INTRO)],
    cursor: 1,
    run: null,
    live: null,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await flushAsyncWork();
  await flushAsyncWork();
  const log = screen.getByRole("log", { name: "Conversation with CMO" });
  await vi.advanceTimersByTimeAsync(INTRO_TYPING_MS);
  return log;
}

const siteField = (log: HTMLElement) =>
  within(log).getByRole<HTMLInputElement>("textbox", { name: "Your product's website?" });
const cmoComposer = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message CMO" });

test("an existing CMO website question sends the address as a site message under one nonce", async () => {
  const log = await meetNewCmo();
  expect(bots.create).not.toHaveBeenCalled();
  expect(cmoComposer().placeholder).toBe("Describe your product…");

  const field = siteField(log);
  fireEvent.input(field, { target: { value: "acme.example/?utm_source=x" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith({
    botId: CMO.id,
    text: SITE_URL,
    site: SITE_URL,
    clientNonce: `cmo-site:${CMO_INTRO.id}`,
    answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [] },
    questions: true,
    marketingCards: true,
    appRequests: true,
    effort: "medium",
    autoApprove: false,
  });
  expect(field.value).toBe(SITE_URL);
  // The card is answered; the conversation goes on from the composer.
  expect(document.activeElement).toBe(cmoComposer());
});

test("a lost site send says so in the card, replays under the same nonce, and settles once the message arrives", async () => {
  const emit = streamEvents();
  chat.send.mockRejectedValueOnce(new Error("Lost response"));
  const log = await meetNewCmo();
  const field = siteField(log);
  fireEvent.input(field, { target: { value: SITE_URL } });
  fireEvent.keyDown(field, { key: "Enter" });
  await flushAsyncWork();
  expect(within(log).getByRole("alert").textContent).toBe("Couldn’t send. Try again.");
  expect(field.value).toBe(SITE_URL);

  fireEvent.keyDown(field, { key: "Enter" });
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(chat.send.mock.calls[1]?.[0]).toEqual(chat.send.mock.calls[0]?.[0]);
  expect(chat.send.mock.calls[0]?.[0].clientNonce).toBe(`cmo-site:${CMO_INTRO.id}`);

  // The server had taken the first send after all: its answer and the message settle the card.
  const [hello, question] = CMO_INTRO.blocks as [Message["blocks"][number], QuestionBlock];
  await emit(
    {
      type: "message.updated",
      seq: 2,
      message: structuredClone({
        ...CMO_INTRO,
        blocks: [hello, { ...question, answer: { selected: [] } }],
      }),
    },
    CMO.id,
  );
  await emit(
    {
      type: "message.created",
      seq: 3,
      message: {
        id: "test-site",
        seq: 2,
        role: "user",
        blocks: [{ kind: "site", id: "site", url: SITE_URL }],
        runId: "test-run",
        createdAt: "2026-01-02T00:01:00.000Z",
      },
    },
    CMO.id,
  );
  expect(within(log).queryByRole("alert")).toBeNull();
  expect(within(log).queryByRole("textbox")).toBeNull();
  expect(log.querySelector(".question-own-words")?.textContent).toBe(SITE_URL);
  expect(within(log).getByRole("article", { name: "Your message" })).toBeTruthy();
});

test("“I'll describe it instead” is the owner's answer, sent as a pick", async () => {
  const log = await meetNewCmo();
  fireEvent.click(within(log).getByRole("radio", { name: "I'll describe it instead" }));
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    {
      botId: CMO.id,
      text: "I'll describe it instead",
      clientNonce: expect.any(String),
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [0] },
      questions: true,
      marketingCards: true,
      appRequests: true,
      effort: "medium",
      autoApprove: false,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(chat.send.mock.calls[0]?.[0].clientNonce).not.toMatch(/^cmo-site:/);
});

test("while the site question waits, an address typed into the composer goes out as the site and other words as the owner's own", async () => {
  await meetNewCmo();
  const composer = cmoComposer();
  expect(composer.placeholder).toBe("Describe your product…");

  fireEvent.input(composer, { target: { value: "  Acme.example " } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flushAsyncWork();
  expect(chat.send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: SITE_URL,
      site: SITE_URL,
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [] },
    }),
    { signal: expect.any(AbortSignal) },
  );
  expect(chat.send.mock.calls[0]?.[0].clientNonce).not.toMatch(/^cmo-site:/);
  expect(composer.value).toBe("");

  fireEvent.input(composer, { target: { value: "A tool for sales teams." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flushAsyncWork();
  expect(chat.send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: "A tool for sales teams.",
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [] },
    }),
    { signal: expect.any(AbortSignal) },
  );
  expect(chat.send.mock.calls[1]?.[0]).not.toHaveProperty("site");
});

/** A stored message the stream brings in, as the server would deliver it. */
function cmoMessage(
  id: string,
  seq: number,
  role: Message["role"],
  text: string,
  runId = "test-run",
): Message {
  return {
    id,
    seq,
    role,
    blocks: [{ kind: "text", text }],
    runId,
    createdAt: `2026-01-02T00:0${seq}:00.000Z`,
  };
}

test("after “I'll describe it instead”, the composer invites the description until the owner gives it", async () => {
  const emit = streamEvents();
  const log = await meetNewCmo();
  fireEvent.click(within(log).getByRole("radio", { name: "I'll describe it instead" }));
  await flushAsyncWork();
  const [hello, question] = CMO_INTRO.blocks as [Message["blocks"][number], QuestionBlock];
  await emit(
    {
      type: "message.updated",
      seq: 2,
      message: structuredClone({
        ...CMO_INTRO,
        blocks: [hello, { ...question, answer: { selected: [0] } }],
      }),
    },
    CMO.id,
  );
  await emit(
    {
      type: "message.created",
      seq: 3,
      message: cmoMessage("test-skip", 2, "user", "I'll describe it instead"),
    },
    CMO.id,
  );
  expect(cmoComposer().placeholder).toBe("Describe your product…");
  // The bot asks what the product is: the invitation stands while it waits.
  await emit(
    {
      type: "message.created",
      seq: 4,
      message: cmoMessage("test-ask-product", 3, "bot", "What is it, and who is it for?"),
    },
    CMO.id,
  );
  expect(cmoComposer().placeholder).toBe("Describe your product…");

  fireEvent.input(cmoComposer(), { target: { value: "A CRM for sales teams." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flushAsyncWork();
  expect(chat.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: "A CRM for sales teams." }),
    { signal: expect.any(AbortSignal) },
  );
  expect(chat.send.mock.calls.at(-1)?.[0]).not.toHaveProperty("site");
  await emit(
    {
      type: "message.created",
      seq: 5,
      message: cmoMessage("test-description", 4, "user", "A CRM for sales teams.", "test-run-2"),
    },
    CMO.id,
  );
  expect(cmoComposer().placeholder).toBe("Message CMO…");
});

test("words that start with an address are the owner's own, never a site the parser made of them", async () => {
  await meetNewCmo();
  fireEvent.input(cmoComposer(), { target: { value: "acme.example/ a CRM for sales teams" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      text: "acme.example/ a CRM for sales teams",
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [] },
    }),
    { signal: expect.any(AbortSignal) },
  );
  expect(chat.send.mock.calls[0]?.[0]).not.toHaveProperty("site");
});

test("an address the server will not read says so in the card, and the field keeps it", async () => {
  chat.send.mockRejectedValueOnce(
    new ORPCError("BAD_REQUEST", { message: "Use a public website address." }),
  );
  const log = await meetNewCmo();
  const field = siteField(log);
  fireEvent.input(field, { target: { value: "shop.example.com" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledOnce();
  expect(within(log).getByRole("alert").textContent).toBe("Use a public website address.");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(field.value).toBe("https://shop.example.com/");
});

test("a name the bot never fetches is refused in the card, never sent", async () => {
  const log = await meetNewCmo();
  const field = siteField(log);
  fireEvent.input(field, { target: { value: "shop.onion" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await flushAsyncWork();
  expect(chat.send).not.toHaveBeenCalled();
  expect(within(log).getByRole("alert").textContent).toBe("Use a public website address.");
  expect(field.value).toBe("shop.onion");
});

test("a site send that lands after the owner moved on leaves their focus where they put it", async () => {
  let accept!: (value: { runId: string }) => void;
  chat.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  );
  const log = await meetNewCmo();
  const field = siteField(log);
  fireEvent.input(field, { target: { value: SITE_URL } });
  fireEvent.keyDown(field, { key: "Enter" });
  await flushAsyncWork();
  const elsewhere = screen.getByRole("button", { name: "Search workspace" });
  elsewhere.focus();
  accept({ runId: "test-run" });
  await flushAsyncWork();
  expect(document.activeElement).toBe(elsewhere);
});

test("without a model, the site question waits: nothing in it answers, and nothing is sent", async () => {
  const log = await meetNewCmo(false);
  const field = siteField(log);
  const skip = within(log).getByRole("radio", { name: "I'll describe it instead" });
  expect(field.disabled).toBe(true);
  expect(skip.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(skip);
  fireEvent.keyDown(skip, { key: "1" });
  await flushAsyncWork();
  expect(chat.send).not.toHaveBeenCalled();
  expect(within(log).queryByRole("alert")).toBeNull();
});

test("without a model, an address typed into the composer is not handed over either", async () => {
  await meetNewCmo(false);
  const composer = cmoComposer();
  fireEvent.input(composer, { target: { value: "acme.example" } });
  fireEvent.keyDown(composer, { key: "Enter", code: "Enter" });
  const sendButton = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(sendButton.disabled).toBe(true);
  fireEvent.click(sendButton);
  await flushAsyncWork();
  expect(chat.send).not.toHaveBeenCalled();
  expect(composer.value).toBe("acme.example");
});

/** The owner's website as the chat stores it, with the research run it started. */
const SITE_MESSAGE: Message = {
  id: "test-site",
  seq: 2,
  role: "user",
  blocks: [{ kind: "site", id: "site", url: SITE_URL }],
  runId: "test-research",
  createdAt: "2026-01-02T00:01:00.000Z",
};
/** The reply of a research run that stopped short: its card alone. */
const STOPPED_RESEARCH: Message = {
  id: "test-research-reply",
  seq: 3,
  role: "bot",
  blocks: [
    { kind: "workflow", id: "research", title: "acme.example", status: "failed", phases: [] },
  ],
  runId: "test-research",
  createdAt: "2026-01-02T00:02:00.000Z",
};

/** A CMO whose research stopped short, as its chat loads. */
function stoppedResearchChat(rest: Message[] = [], run: ChatGetOutput["run"] = null) {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [CMO] });
  const messages = [structuredClone(CMO_INTRO), SITE_MESSAGE, STOPPED_RESEARCH, ...rest];
  chat.get.mockResolvedValue({
    messages: structuredClone(messages),
    cursor: messages.length,
    run: run ?? { id: "test-research", status: "failed", createdAt: SITE_MESSAGE.createdAt },
    live: null,
  });
}

test("Try again on a research run that stopped short hands the site over once more, under a fresh nonce", async () => {
  stoppedResearchChat();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const retry = await screen.findByRole<HTMLButtonElement>("button", { name: "Try again" });
  fireEvent.click(retry);
  await settle();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    {
      botId: CMO.id,
      text: SITE_URL,
      site: SITE_URL,
      clientNonce: expect.any(String),
      questions: true,
      marketingCards: true,
      appRequests: true,
      effort: "medium",
      autoApprove: false,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(chat.send.mock.calls[0]?.[0].clientNonce).not.toMatch(/^cmo-site:/);
});

test("Try again whose answer is lost leaves the card quiet while the site waits to go again", async () => {
  stoppedResearchChat();
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await settle();
  expect(chat.send).toHaveBeenCalledOnce();
  expect(screen.queryByText("Couldn’t send. Try again.")).toBeNull();
  expect(composerStatus()).toBe("Sending…");
  expect(retryButton()).toBeTruthy();
});

test("Try again belongs to the latest research card: once the bot has asked since, the old card offers none", async () => {
  const asking: Message = { ...ASKING, seq: 4, createdAt: "2026-01-02T00:03:00.000Z" };
  stoppedResearchChat([asking], { id: ASKING.runId!, status: "done", createdAt: asking.createdAt });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const log = within(await screen.findByRole("log"));
  // The newer question is open, and takes the next words as its answer.
  await waitFor(() =>
    expect(log.getByRole("radio", { name: "Deep dive" }).getAttribute("aria-disabled")).toBeNull(),
  );
  expect(log.getByRole("button", { name: /^Stopped before the brief, workflow/ })).toBeTruthy();
  expect(log.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(chat.send).not.toHaveBeenCalled();
});

test("Try again waits while a run is under way, and is back once it ends", async () => {
  const emit = streamEvents();
  stoppedResearchChat([], {
    id: "test-later-run",
    status: "running",
    createdAt: "2026-01-02T00:03:00.000Z",
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await screen.findByRole("log");
  await settle();
  expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

  await emit({ type: "run.completed", seq: 4, runId: "test-later-run" }, CMO.id);
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(chat.send).not.toHaveBeenCalled();
});

test("without a model, a research card that stopped short offers no Try again, and nothing is sent", async () => {
  stoppedResearchChat();
  system.status.mockResolvedValue({
    modelConnected: false,
    model: null,
    computers: NO_COMPUTERS,
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  expect(
    await screen.findByRole("button", { name: /^Stopped before the brief, workflow/ }),
  ).toBeTruthy();
  await settle();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(chat.send).not.toHaveBeenCalled();
});

test("Try again without a plan opens the plans and sends nothing", async () => {
  const onPlans = vi.fn();
  stoppedResearchChat();
  render(() => <Home {...HOME_PROPS} me={UNPLANNED_ME} onPlans={onPlans} onSignOut={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await settle();
  expect(onPlans).toHaveBeenCalledOnce();
  expect(chat.send).not.toHaveBeenCalled();
});

test("Spaces offers a ready CMO's Library, which reads again when its Space changes or its run ends", async () => {
  bots.list.mockResolvedValue({ bots: [CMO] });
  const emit = streamEvents();
  const cmoSpace: Space = {
    ...SAMPLE_SPACE,
    id: CMO.templateSpaceId ?? "",
    name: "CMO · Marketing",
  };
  spaces.list.mockResolvedValue({ spaces: [cmoSpace, OTHER_SPACE] });
  pages.all.mockResolvedValue({ pages: [] });
  feed.get.mockResolvedValue({
    waiting: [],
    shipped: [],
    runsToday: 0,
    runsCap: 40,
    editFreeRate: null,
    needsYou: [],
    goingOut: [],
  });
  marketingSpace.get.mockResolvedValue({
    spaceId: cmoSpace.id,
    drafts: [],
    articles: [],
    archived: [],
    runs: [],
  });
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  fireEvent.click(
    within(await screen.findByRole("navigation", { name: "Workspace tools" })).getByRole("button", {
      name: "Spaces",
    }),
  );
  const folder = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Space" });
  await settle();
  fireEvent.change(folder, { target: { value: cmoSpace.id } });
  await settle();
  const views = within(screen.getByRole("group", { name: "Marketing views" }));
  // The Pages view reads no ledger.
  expect(marketingSpace.get).not.toHaveBeenCalled();
  fireEvent.click(views.getByRole("button", { name: "Library" }));
  await settle();
  expect(marketingSpace.get).toHaveBeenCalledExactlyOnceWith({ botId: CMO.id });
  expect(await screen.findByText("Drafts and posts show up here.")).toBeTruthy();

  await emit({ type: "space.changed", seq: 1, spaceId: cmoSpace.id }, CMO.id);
  await settle();
  expect(marketingSpace.get).toHaveBeenCalledTimes(2);
  // Another Space's change leaves this one be.
  await emit({ type: "space.changed", seq: 2, spaceId: OTHER_SPACE.id }, CMO.id);
  await settle();
  expect(marketingSpace.get).toHaveBeenCalledTimes(2);
  const ledgerReads = feed.get.mock.calls.length;
  await emit({ type: "run.completed", seq: 3, runId: "test-run" }, CMO.id);
  await settle();
  expect(marketingSpace.get).toHaveBeenCalledTimes(3);
  expect(feed.get.mock.calls.length).toBeGreaterThan(ledgerReads);
});

test("URL-first creation durably sends setup intent even without a model", async () => {
  bots.create.mockResolvedValue({ bot: CMO });
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "Run my marketing" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
    target: { value: "example.com/?utm_source=test" },
  });
  fireEvent.click(screen.getByRole("radio", { name: /^Autopilot/ }));
  await createNewBot();
  await waitFor(() => expect(chat.send).toHaveBeenCalledOnce());
  expect(bots.create).toHaveBeenCalledWith(
    expect.objectContaining({ templateId: "cmo", introduce: false }),
  );
  expect(bots.create.mock.calls[0]?.[0]).not.toHaveProperty("cmoSetup");
  expect(chat.send.mock.calls[0]?.[0]).toEqual(
    expect.objectContaining({
      botId: CMO.id,
      text: "https://example.com/",
      site: "https://example.com/",
      setupIntent: "autopilot",
      autoApprove: false,
      clientNonce: `cmo-setup:${bots.create.mock.calls[0]?.[0].clientNonce}`,
    }),
  );
  expect(connections.begin).not.toHaveBeenCalled();
});

test("uncertain initial setup keeps its exact retry after the owner types a different draft", async () => {
  bots.create.mockResolvedValue({ bot: CMO });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  let reject: ((reason: Error) => void) | undefined;
  chat.send.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "Run my marketing" }));
  await createNewBot();
  await waitFor(() => expect(chat.send).toHaveBeenCalledOnce());
  const first = chat.send.mock.calls[0]?.[0];
  const composer = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message CMO" });
  fireEvent.input(composer, { target: { value: "Keep this separate idea." } });
  reject?.(new Error("Lost response"));
  fireEvent.click(await screen.findByRole("button", { name: "Retry setup" }));
  await waitFor(() => expect(chat.send).toHaveBeenCalledTimes(2));
  expect(chat.send.mock.calls[1]?.[0]).toEqual(first);
  expect(bots.create).toHaveBeenCalledOnce();
  expect(composer.value).toBe("Keep this separate idea.");
});

test("a slow CMO save starts setup for the new bot without taking over another chat", async () => {
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  let finish: ((value: { bot: Bot }) => void) | undefined;
  bots.create.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(() => <Home {...HOME_PROPS} initialCreating onSignOut={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "Run my marketing" }));
  await createNewBot();
  const navigation = within(await screen.findByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  finish?.({ bot: CMO });
  await waitFor(() => expect(chat.send).toHaveBeenCalledOnce());
  expect(chat.send.mock.calls[0]?.[0].botId).toBe(CMO.id);
  expect(screen.getByRole("heading", { name: EXISTING_BOT.name })).toBeTruthy();
});

test("chat publishing setup returns to the same bot with its native controls reopened", async () => {
  bots.list.mockResolvedValue({ bots: [CMO, EXISTING_BOT] });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
    connections: { providers: ["x"] },
  });
  autopilot.get.mockResolvedValue({
    ...structuredClone(AUTOPILOT_OFF),
    rows: [{ ...ROW_X_OFF, destinations: [] }],
  });
  render(() => <Home {...HOME_PROPS} initialBotId={CMO.id} onSignOut={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Work controls: Prepare for review" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Work controls" }));
  fireEvent.click(dialog.getByRole("button", { name: "Connect" }));
  expect(await screen.findByRole("dialog", { name: "X" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
  expect(connections.begin).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Back to setup" }));
  expect(await screen.findByRole("heading", { name: "CMO" })).toBeTruthy();
  expect(await screen.findByRole("dialog", { name: "Work controls" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Feed" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close work controls" }));
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: EXISTING_BOT.name }));
  fireEvent.click(navigation.getByRole("button", { name: "CMO" }));
  await settle();
  expect(screen.queryByRole("dialog", { name: "Work controls" })).toBeNull();
});

/** A chat with a model, ready to send from its composer, on a stream the test drives. */
async function openSendable(overrides: Partial<Parameters<typeof Home>[0]> = {}) {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  const subscribed = events.subscribe.mock.calls.length;
  const view = renderWithProps(Home, { ...HOME_PROPS, onSignOut: () => {}, ...overrides });
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  await waitFor(() => expect(events.subscribe.mock.calls.length).toBeGreaterThan(subscribed));
  return { emit, view, input };
}

/** Types the words and sends them from the composer. */
async function sendFromComposer(input: HTMLTextAreaElement, text: string) {
  fireEvent.input(input, { target: { value: text } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await settle();
}

const retryButton = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Retry" });

/** Stores a pending send for the open bot as an earlier visit of this tab left it. */
function storePending(userId: string, record: Partial<PendingSend> = {}) {
  sessionStorage.setItem(
    PENDING_SENDS_KEY,
    JSON.stringify({
      userId,
      sends: {
        [EXISTING_BOT.id]: {
          nonce: "test-kept-nonce",
          text: "Kept across the reload",
          options: {},
          startedAt: 1,
          afterSeq: 0,
          ...record,
        },
      },
    }),
  );
}

test("an unknown outcome keeps the send under its nonce and replays it on the next connected frame", async () => {
  const { emit, input } = await openSendable();
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await sendFromComposer(input, "Draft the launch plan");
  expect(chat.send).toHaveBeenCalledOnce();
  const first = chat.send.mock.calls[0]?.[0];
  // The words wait in the pending send, not the field, and nothing reads as a failure.
  expect(input.value).toBe("");
  expect(composerStatus()).toBe("Sending…");
  expect(screen.queryByText("Something went wrong.")).toBeNull();
  expect(retryButton()).toBeTruthy();
  expect(storedSends()).toEqual({
    [EXISTING_BOT.id]: expect.objectContaining({
      nonce: first.clientNonce,
      text: "Draft the launch plan",
    }),
  });
  // Nothing else goes out from the composer meanwhile.
  fireEvent.input(input, { target: { value: "A thought for later." } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    true,
  );
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  expect(chat.send).toHaveBeenCalledOnce();

  await delivered(emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(chat.send).toHaveBeenLastCalledWith(first, { signal: expect.any(AbortSignal) });
  expect(composerStatus()).toBe("");
  expect(retryButton()).toBeNull();
  expect(storedSends()).toBeNull();
  expect(input.value).toBe("A thought for later.");
});

test("Retry repeats the send under the same nonce", async () => {
  const { input } = await openSendable();
  chat.send.mockRejectedValueOnce(new ORPCError("INTERNAL_SERVER_ERROR", { status: 500 }));
  await sendFromComposer(input, "Draft the launch plan");
  const first = chat.send.mock.calls[0]?.[0];
  let accept!: (value: { runId: string }) => void;
  chat.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  );
  fireEvent.click(retryButton() as HTMLButtonElement);
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(chat.send.mock.calls[1]?.[0]).toEqual(first);
  // On its way again: it says so, and offers no second Retry.
  expect(composerStatus()).toBe("Sending…");
  expect(retryButton()).toBeNull();
  accept({ runId: "test-run" });
  await settle();
  expect(composerStatus()).toBe("");
  expect(storedSends()).toBeNull();
});

test("a refused send drops its nonce and gives the words back", async () => {
  const { emit, input } = await openSendable();
  chat.send.mockRejectedValueOnce(new ORPCError("BAD_REQUEST", { status: 400 }));
  await sendFromComposer(input, "Draft the launch plan");
  const first = chat.send.mock.calls[0]?.[0];
  expect(input.value).toBe("Draft the launch plan");
  expect(composerStatus()).toBe("Something went wrong.");
  expect(retryButton()).toBeNull();
  expect(storedSends()).toBeNull();
  // Nothing is kept to go again.
  await delivered(emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).toHaveBeenCalledOnce();
  // Sent again, it is a new message under a new nonce.
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(chat.send.mock.calls[1]?.[0]).toMatchObject({ text: "Draft the launch plan" });
  expect(chat.send.mock.calls[1]?.[0].clientNonce).not.toBe(first.clientNonce);
});

test("a pending send survives a reload and replays after the first connected frame with its stored model and effort", async () => {
  storePending(ENTITLED_ME.userId, {
    options: { model: "test/other-model", effort: "high", autoApprove: true },
  });
  const { emit, input } = await openSendable();
  // Back as it was left: waiting to go again, and nothing sent before the stream is up.
  expect(composerStatus()).toBe("Sending…");
  expect(retryButton()).toBeTruthy();
  expect(input.value).toBe("");
  expect(chat.send).not.toHaveBeenCalled();
  await delivered(emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    {
      botId: EXISTING_BOT.id,
      text: "Kept across the reload",
      clientNonce: "test-kept-nonce",
      questions: true,
      marketingCards: true,
      appRequests: true,
      model: "test/other-model",
      effort: "high",
      autoApprove: true,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(composerStatus()).toBe("");
  expect(storedSends()).toBeNull();
});

test("the stream's own copy of a pending send settles it without a retry, and nothing else does", async () => {
  const { emit, input } = await openSendable();
  const copy = (id: string, seq: number, patch: Partial<Message> = {}): BotEvent => ({
    type: "message.created",
    seq,
    message: {
      id,
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "Draft the launch plan" }],
      runId: "test-run",
      createdAt: "2026-10-05T09:00:00.000Z",
      ...patch,
    },
  });
  await delivered(emit.stream.push({ kind: "connected" }));
  // The same words, said before this send.
  await emit(copy("test-earlier", 2));
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await sendFromComposer(input, "Draft the launch plan");
  expect(composerStatus()).toBe("Sending…");

  // A reply in the same words, other words, or the earlier message again are not its copy.
  await emit(copy("test-bot-echo", 3, { role: "bot" }));
  await emit(copy("test-other-words", 4, { blocks: [{ kind: "text", text: "Something else" }] }));
  await emit(copy("test-earlier", 2));
  expect(composerStatus()).toBe("Sending…");
  expect(storedSends()?.[EXISTING_BOT.id]).toBeTruthy();

  // Its own copy: the server took it, though the answer was lost.
  await emit(copy("test-accepted", 5));
  expect(composerStatus()).toBe("");
  expect(retryButton()).toBeNull();
  expect(storedSends()).toBeNull();
  await delivered(emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).toHaveBeenCalledOnce();
});

test("a stream copy of a send its answer already accepted never settles the next identical send", async () => {
  const { emit, input } = await openSendable();
  chat.send.mockResolvedValueOnce({
    runId: "test-run-1",
    messageId: "test-message-1",
    replayed: false,
  });
  await sendFromComposer(input, "Same words");
  expect(composerStatus()).toBe("");
  let accept!: (value: { runId: string; messageId: string }) => void;
  chat.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  );
  await sendFromComposer(input, "Same words");
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(composerStatus()).toBe("Sending…");

  // The first send's copy arrives late: it belongs to the first send.
  await emit({
    type: "message.created",
    seq: 1,
    message: {
      id: "test-message-1",
      seq: 1,
      role: "user",
      blocks: [{ kind: "text", text: "Same words" }],
      runId: "test-run-1",
      createdAt: "2026-10-05T09:00:00.000Z",
    },
  });
  expect(composerStatus()).toBe("Sending…");
  expect(storedSends()?.[EXISTING_BOT.id]?.nonce).toBe(chat.send.mock.calls[1]?.[0].clientNonce);
  accept({ runId: "test-run-2", messageId: "test-message-2" });
  await settle();
  expect(composerStatus()).toBe("");
  expect(storedSends()).toBeNull();
});

test("a deliberate repeat after a settled send is a new message under a new nonce", async () => {
  const { input } = await openSendable();
  await sendFromComposer(input, "Check the inbox");
  await sendFromComposer(input, "Check the inbox");
  expect(chat.send).toHaveBeenCalledTimes(2);
  const [first, second] = chat.send.mock.calls.map(([sent]) => sent);
  expect(second).toEqual({ ...first, clientNonce: expect.any(String) });
  expect(second.clientNonce).not.toBe(first.clientNonce);
});

test("an attempt past its bound waits to retry, and a stale one is cut short and repeated when the stream comes back", async () => {
  vi.useFakeTimers();
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT] });
  const emit = streamEvents();
  // Every attempt hangs, as on a dead connection, until its signal ends it.
  chat.send.mockImplementation(
    (_input: unknown, options: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      }),
  );
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  await flushAsyncWork();
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  fireEvent.input(input, { target: { value: "Plan the week" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledOnce();
  const [first, { signal }] = chat.send.mock.calls[0] as [unknown, { signal: AbortSignal }];
  expect(composerStatus()).toBe("Sending…");
  expect(retryButton()).toBeNull();

  await vi.advanceTimersByTimeAsync(SEND_ATTEMPT_TIMEOUT_MS - 1);
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await flushAsyncWork();
  expect(signal.aborted).toBe(true);
  expect(composerStatus()).toBe("Sending…");
  expect(input.value).toBe("");

  // Retried, it hangs again, and the clock jumps past its bound (a machine that slept) before
  // its timer can fire: the stream's return cuts it short and sends again at once.
  fireEvent.click(retryButton() as HTMLButtonElement);
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledTimes(2);
  const retried = (chat.send.mock.calls[1] as [unknown, { signal: AbortSignal }])[1].signal;
  // The stream's return leaves an attempt within its bound alone.
  await delivered(emit.stream.push({ kind: "connected" }));
  await flushAsyncWork();
  expect(retried.aborted).toBe(false);
  expect(chat.send).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + SEND_ATTEMPT_TIMEOUT_MS);
  expect(retried.aborted).toBe(false);
  await delivered(emit.stream.push({ kind: "connected" }));
  await flushAsyncWork();
  expect(retried.aborted).toBe(true);
  expect(chat.send).toHaveBeenCalledTimes(3);
  expect(chat.send.mock.calls[1]?.[0]).toEqual(first);
  expect(chat.send.mock.calls[2]?.[0]).toEqual(first);
  expect(composerStatus()).toBe("Sending…");
  expect(retryButton()).toBeNull();
});

test("a lapsed plan keeps the send's nonce, and it goes out once the plan is back", async () => {
  storePending(ENTITLED_ME.userId, {
    text: "Kept while the plan lapsed",
    options: { effort: "low" },
  });
  const { emit, view } = await openSendable({ me: UNPLANNED_ME });
  // Locked, the lock speaks; there is no Retry, and the stream's return sends nothing.
  expect(composerStatus()).toBe("Subscribe to send messages.");
  expect(retryButton()).toBeNull();
  await delivered(emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).not.toHaveBeenCalled();
  expect(storedSends()?.[EXISTING_BOT.id]?.nonce).toBe("test-kept-nonce");

  view.setProps({ me: { ...ENTITLED_ME } });
  await settle();
  expect(chat.send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      clientNonce: "test-kept-nonce",
      text: "Kept while the plan lapsed",
      effort: "low",
    }),
    { signal: expect.any(AbortSignal) },
  );
  expect(composerStatus()).toBe("");
  expect(storedSends()).toBeNull();
});

test("a retry refused for good gives the words back ahead of a newer draft and says why", async () => {
  const { input } = await openSendable();
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await sendFromComposer(input, "Draft the launch plan");
  fireEvent.input(input, { target: { value: "A newer draft" } });

  // The bot was busy with another window's message (the API's own typed refusal): the words
  // come back first, and it waits.
  chat.send.mockRejectedValueOnce(
    new ORPCError("RUN_ACTIVE", { status: 409, message: "A run is active", defined: true }),
  );
  fireEvent.click(retryButton() as HTMLButtonElement);
  await settle();
  expect(input.value).toBe("Draft the launch plan\n\nA newer draft");
  expect(composerStatus()).toBe("Waiting for reply…");
  expect(retryButton()).toBeNull();
  expect(storedSends()).toBeNull();
  // Editing the field ends that line: the words are the owner's again.
  fireEvent.input(input, { target: { value: "Draft the launch plan" } });
  expect(composerStatus()).toBe("");

  // Any other refusal says something went wrong, with the words back in the field.
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await settle();
  expect(input.value).toBe("");
  chat.send.mockRejectedValueOnce(new ORPCError("SEND_MISMATCH", { status: 409, defined: true }));
  fireEvent.click(retryButton() as HTMLButtonElement);
  await settle();
  expect(input.value).toBe("Draft the launch plan");
  expect(composerStatus()).toBe("Something went wrong.");
  expect(document.getElementById("composer-status")?.classList.contains("text-danger")).toBe(true);
  expect(storedSends()).toBeNull();
});

test("a retry turned away by anything but the server's own refusal keeps the send under its nonce", async () => {
  const { emit, input } = await openSendable();
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await sendFromComposer(input, "Draft the launch plan");
  const first = chat.send.mock.calls[0]?.[0];
  // A proxy's 429 says nothing of the first try, which the server may have kept.
  chat.send.mockRejectedValueOnce(new ORPCError("TOO_MANY_REQUESTS", { status: 429 }));
  fireEvent.click(retryButton() as HTMLButtonElement);
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(input.value).toBe("");
  expect(composerStatus()).toBe("Sending…");
  expect(retryButton()).toBeTruthy();
  expect(storedSends()?.[EXISTING_BOT.id]?.nonce).toBe(first.clientNonce);
  // Nor does a front end's own 404 page, which oRPC reads as the common NOT_FOUND.
  chat.send.mockRejectedValueOnce(
    new ORPCError("NOT_FOUND", {
      status: 404,
      data: { status: 404, headers: {}, body: "<html>Not found</html>" },
    }),
  );
  fireEvent.click(retryButton() as HTMLButtonElement);
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(3);
  expect(input.value).toBe("");
  expect(composerStatus()).toBe("Sending…");
  expect(storedSends()?.[EXISTING_BOT.id]?.nonce).toBe(first.clientNonce);

  await delivered(emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(4);
  expect(chat.send.mock.calls[3]?.[0]).toEqual(first);
  expect(composerStatus()).toBe("");
  expect(storedSends()).toBeNull();
});

test("a send the stream showed accepted never comes back to the field when its answer is a refusal", async () => {
  const { emit, input } = await openSendable();
  await delivered(emit.stream.push({ kind: "connected" }));
  let refuse!: (error: unknown) => void;
  chat.send.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
  );
  await sendFromComposer(input, "Draft the launch plan");
  expect(composerStatus()).toBe("Sending…");
  await emit({
    type: "message.created",
    seq: 1,
    message: {
      id: "test-accepted",
      seq: 1,
      role: "user",
      blocks: [{ kind: "text", text: "Draft the launch plan" }],
      runId: "test-run",
      createdAt: "2026-10-05T09:00:00.000Z",
    },
  });
  expect(composerStatus()).toBe("");
  expect(storedSends()).toBeNull();

  // The server has the words: a late refusal of the same send hands nothing back.
  refuse(new ORPCError("RUN_ACTIVE", { status: 409, message: "A run is active" }));
  await settle();
  expect(input.value).toBe("");
  expect(composerStatus()).toBe("");
  expect(retryButton()).toBeNull();
  expect(storedSends()).toBeNull();
  expect(chat.send).toHaveBeenCalledOnce();
});

test("a send refused for good is never stored, so no later visit sends it on its own", async () => {
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  bots.list.mockResolvedValue({ bots: [EXISTING_BOT, SAVED_BOT] });
  streamEvents();
  const view = render(() => (
    <Home {...HOME_PROPS} initialBotId={EXISTING_BOT.id} onSignOut={() => {}} />
  ));
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${EXISTING_BOT.name}`,
  });
  await waitFor(() => expect(input.disabled).toBe(false));
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await sendFromComposer(input, "Draft the launch plan");
  const refused = chat.send.mock.calls[0]?.[0].clientNonce;
  chat.send.mockRejectedValueOnce(
    new ORPCError("RUN_ACTIVE", { status: 409, message: "A run is active", defined: true }),
  );
  fireEvent.click(retryButton() as HTMLButtonElement);
  await settle();
  expect(input.value).toBe("Draft the launch plan");
  expect(composerStatus()).toBe("Waiting for reply…");
  expect(storedSends()).toBeNull();

  // Another bot's send stores what is pending: the refused words stay in their own field.
  const navigation = within(screen.getByRole("navigation", { name: "Bots" }));
  fireEvent.click(navigation.getByRole("button", { name: SAVED_BOT.name }));
  const other = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${SAVED_BOT.name}`,
  });
  await waitFor(() => expect(other.disabled).toBe(false));
  chat.send.mockImplementationOnce(() => new Promise(() => {}));
  await sendFromComposer(other, "Check the inbox");
  expect(chat.send).toHaveBeenCalledTimes(3);
  expect(Object.keys(storedSends() ?? {})).toEqual([SAVED_BOT.id]);

  // After a reload, only that send goes again.
  view.unmount();
  const subscribed = events.subscribe.mock.calls.length;
  const again = streamEvents();
  render(() => <Home {...HOME_PROPS} initialBotId={EXISTING_BOT.id} onSignOut={() => {}} />);
  await screen.findByRole("textbox", { name: `Message ${EXISTING_BOT.name}` });
  await waitFor(() => expect(events.subscribe.mock.calls.length).toBeGreaterThan(subscribed));
  await delivered(again.stream.push({ kind: "connected" }));
  await settle();
  const resent = chat.send.mock.calls.slice(3).map(([sent]) => sent);
  expect(resent.map((sent) => sent.botId)).toEqual([SAVED_BOT.id]);
  expect(resent.map((sent) => sent.clientNonce)).not.toContain(refused);
});

test("a session that ended mid-retry keeps the send for the same owner, who sends it on signing in again", async () => {
  const first = await openSendable();
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await sendFromComposer(first.input, "Draft the launch plan");
  const sent = chat.send.mock.calls[0]?.[0];
  chat.send.mockRejectedValueOnce(new ORPCError("UNAUTHORIZED", { status: 401 }));
  await delivered(first.emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(2);
  expect(chat.send.mock.calls[1]?.[0]).toEqual(sent);
  expect(storedSends()?.[EXISTING_BOT.id]?.nonce).toBe(sent.clientNonce);
  const kept = sessionStorage.getItem(PENDING_SENDS_KEY);

  // Home goes with the session; the record stays in this tab for the same owner.
  first.view.unmount();
  expect(sessionStorage.getItem(PENDING_SENDS_KEY)).toBe(kept);

  const again = await openSendable();
  expect(composerStatus()).toBe("Sending…");
  await delivered(again.emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).toHaveBeenCalledTimes(3);
  expect(chat.send.mock.calls[2]?.[0]).toEqual(sent);
  expect(storedSends()).toBeNull();
});

test("another account never loads the pending sends left in this tab", async () => {
  storePending("test-previous-owner", { text: "Their unsent words" });
  const { emit, input } = await openSendable();
  expect(sessionStorage.getItem(PENDING_SENDS_KEY)).toBeNull();
  expect(composerStatus()).toBe("");
  expect(retryButton()).toBeNull();
  expect(input.value).toBe("");
  await delivered(emit.stream.push({ kind: "connected" }));
  await settle();
  expect(chat.send).not.toHaveBeenCalled();
  expect(screen.queryByText("Their unsent words")).toBeNull();
});

test("a send that settles after Home is gone writes nothing back", async () => {
  const { view, input } = await openSendable();
  let accept!: (value: { runId: string }) => void;
  chat.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  );
  await sendFromComposer(input, "Draft the launch plan");
  const kept = sessionStorage.getItem(PENDING_SENDS_KEY);
  expect(kept).not.toBeNull();
  const { signal } = (chat.send.mock.calls[0] as [unknown, { signal: AbortSignal }])[1];
  view.unmount();
  // Its attempt is let go; an answer that lands anyway changes nothing stored.
  expect(signal.aborted).toBe(true);
  accept({ runId: "test-run" });
  await settle();
  expect(sessionStorage.getItem(PENDING_SENDS_KEY)).toBe(kept);
});

test("an answer from a card waits while the composer's send is pending, and says so", async () => {
  chat.get.mockResolvedValue({
    messages: [structuredClone(ASKING)],
    cursor: 2,
    run: null,
    live: null,
  });
  const { input } = await openSendable();
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await sendFromComposer(input, "Neither, just the steps.");
  const log = within(screen.getByRole("log"));
  const own = log.getByRole<HTMLTextAreaElement>("textbox", { name: "Your own answer or request" });
  await waitFor(() => expect(own.disabled).toBe(false));
  fireEvent.input(own, { target: { value: "Book a table for Friday" } });
  fireEvent.keyDown(own, { key: "Enter" });
  await settle();
  expect(chat.send).toHaveBeenCalledOnce();
  expect(log.getByRole("alert").textContent).toBe("Sending…");
  expect(own.value).toBe("Book a table for Friday");
});

test("a website card waits while the composer's address is on its way, so one answer is one message", async () => {
  const log = await meetNewCmo();
  // The composer's address went out and its answer was lost: it waits to retry, card still open.
  chat.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  fireEvent.input(cmoComposer(), { target: { value: "acme.example" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledOnce();
  expect(chat.send.mock.calls[0]?.[0]).toMatchObject({ site: SITE_URL });

  // The card's own nonce would be a second message and a second research run.
  const field = siteField(log);
  fireEvent.input(field, { target: { value: SITE_URL } });
  fireEvent.keyDown(field, { key: "Enter" });
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledOnce();
  expect(within(log).getByRole("alert").textContent).toBe("Sending…");
});

test("a website card the server already answered with another address reads the chat again and keeps its usual words", async () => {
  chat.send.mockRejectedValueOnce(
    new ORPCError("SEND_MISMATCH", {
      status: 409,
      message: "That retry doesn't match the message it repeats",
    }),
  );
  const log = await meetNewCmo();
  const reads = chat.get.mock.calls.length;
  let reread!: (snapshot: ChatGetOutput) => void;
  chat.get.mockImplementationOnce(
    () =>
      new Promise<ChatGetOutput>((resolve) => {
        reread = resolve;
      }),
  );
  const field = siteField(log);
  fireEvent.input(field, { target: { value: SITE_URL } });
  fireEvent.keyDown(field, { key: "Enter" });
  await flushAsyncWork();
  expect(chat.send).toHaveBeenCalledOnce();
  expect(chat.send.mock.calls[0]?.[0].clientNonce).toBe(`cmo-site:${CMO_INTRO.id}`);
  expect(chat.get).toHaveBeenCalledTimes(reads + 1);
  expect(chat.get).toHaveBeenLastCalledWith({
    botId: CMO.id,
    questions: true,
    marketingCards: true,
    appRequests: true,
  });
  // No new words: the card's usual failure line, until the chat as stored arrives.
  expect(within(log).getByRole("alert").textContent).toBe("Couldn’t send. Try again.");

  const stored = "https://earlier.example/";
  const [hello, question] = CMO_INTRO.blocks as [Message["blocks"][number], QuestionBlock];
  reread({
    messages: [
      structuredClone({ ...CMO_INTRO, blocks: [hello, { ...question, answer: { selected: [] } }] }),
      {
        id: "test-earlier-site",
        seq: 2,
        role: "user",
        blocks: [{ kind: "site", id: "site", url: stored }],
        runId: "test-run",
        createdAt: "2026-01-02T00:01:00.000Z",
      },
    ],
    cursor: 2,
    run: null,
    live: null,
  });
  await flushAsyncWork();
  expect(within(log).queryByRole("alert")).toBeNull();
  expect(within(log).queryByRole("textbox")).toBeNull();
  expect(log.querySelector(".question-own-words")?.textContent).toBe(stored);
});
