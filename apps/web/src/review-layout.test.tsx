import type {
  Bot,
  LiveEvent,
  Message,
  SystemStatus,
  TeamSummary,
  WorkflowBlock,
} from "@hush/contracts";
import {
  BOT_CONTROL,
  WORKFLOW_BRIEF_PHASE,
  WORKFLOW_SITE_PHASE,
  WORKFLOW_SITEMAP_STEP,
} from "@hush/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import styles from "./marketing-review.css?raw";
import { Home } from "./screens/Home";
import { MARKETING_DRAFTS } from "./test-marketing";
import { flush } from "./test-solid";
import { createTestStream, delivered } from "./test-stream";
import { ENTITLED_ME, HOME_PROPS } from "./test-support";
import workspaceStyles from "./workspace.css?raw";

const bots = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  createSession: vi.fn(),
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
const computer = vi.hoisted(() => ({ status: vi.fn(), start: vi.fn() }));
const teams = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
const system = vi.hoisted(() => ({ status: vi.fn() }));
const schedules = vi.hoisted(() => ({ list: vi.fn() }));
const spaces = vi.hoisted(() => ({ list: vi.fn() }));
const pages = vi.hoisted(() => ({ list: vi.fn(), all: vi.fn(), search: vi.fn() }));
const skills = vi.hoisted(() => ({ list: vi.fn() }));
const connections = vi.hoisted(() => ({
  list: vi.fn(async () => ({ connections: [], destinations: [] })),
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
    teams,
    connections,
  },
}));

const TEAM: TeamSummary = { ...ENTITLED_ME.team!, role: "owner", memberCount: 1 };
const NO_COMPUTERS: SystemStatus["computers"] = { cloud: "none", host: "none", egress: false };

const BOT: Bot = {
  id: "test-review-bot",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const OTHER: Bot = {
  id: "test-review-other",
  name: "Ledger",
  description: "Keeps the books.",
  character: "scout",
  createdAt: "2025-12-01T00:00:00.000Z",
};

/** A reply holding a document for the owner, offered on the composer's tray. */
const DOCUMENT: Message = {
  id: "test-document",
  seq: 2,
  role: "bot",
  blocks: [MARKETING_DRAFTS],
  runId: "test-document-run",
  createdAt: "2026-10-05T09:00:00.000Z",
};
const READ_SITE: WorkflowBlock = {
  kind: "workflow",
  id: "research",
  title: "acme.example",
  status: "done",
  durationMs: 72_000,
  phases: [
    {
      ...WORKFLOW_SITE_PHASE,
      status: "done",
      durationMs: 4_200,
      steps: [
        { ...WORKFLOW_SITEMAP_STEP, status: "done", durationMs: 500 },
        { id: "home", label: "/", status: "done", durationMs: 900 },
      ],
    },
    { ...WORKFLOW_BRIEF_PHASE, status: "done", durationMs: 60_000, steps: [] },
  ],
};
const RESEARCH: Message = {
  id: "test-research",
  seq: 1,
  role: "bot",
  blocks: [READ_SITE],
  runId: "test-research-run",
  createdAt: "2026-10-05T08:00:00.000Z",
};
/** The owner's site, sent: the run that reads it is under way. */
const SITE: Message = {
  id: "test-site",
  seq: 1,
  role: "user",
  blocks: [{ kind: "site", id: "site", url: "https://acme.example/" }],
  runId: "test-reading-run",
  createdAt: "2026-10-05T10:00:00.000Z",
};
/** The reply that carries the reading as it starts; stored, it is still an empty shell. */
const READING: Message = {
  id: "test-reading",
  seq: 2,
  role: "bot",
  blocks: [
    {
      ...READ_SITE,
      status: "running",
      durationMs: undefined,
      phases: [
        {
          ...WORKFLOW_SITE_PHASE,
          status: "running",
          steps: [{ ...WORKFLOW_SITEMAP_STEP, status: "running" }],
        },
        { ...WORKFLOW_BRIEF_PHASE, status: "pending", steps: [] },
      ],
    },
  ],
  runId: "test-reading-run",
  createdAt: "2026-10-05T10:00:01.000Z",
};

/**
 * The review layout reports its own width; every other observer in the screen
 * watches nothing. Returns a resize for the mounted layout.
 */
function observeLayout() {
  const layouts = new Map<Element, ResizeObserverCallback>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.classList.contains("marketing-review-layout"))
          layouts.set(target, this.callback);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  return (width: number) => {
    for (const [target, callback] of layouts) {
      if (!target.isConnected) continue;
      callback(
        [{ target, contentRect: { width } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    }
  };
}

/** The account stream, fed by hand: `live` resolves once the store applied the frame. */
function streamLive() {
  const stream = createTestStream();
  events.subscribe.mockImplementation(async () => stream);
  return (event: LiveEvent) => delivered(stream.push({ kind: "live", botId: BOT.id, event }));
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  // Nothing leaves the test: a fetch stays pending until it is aborted.
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    ),
  );
  bots.list.mockResolvedValue({ bots: [BOT] });
  bots.createSession.mockRejectedValue(new Error("offline"));
  chat.get.mockResolvedValue({
    messages: [structuredClone(DOCUMENT)],
    cursor: 2,
    run: null,
    live: null,
  });
  chat.previews.mockResolvedValue({ previews: [] });
  events.subscribe.mockImplementation(async () => createTestStream());
  computer.status.mockResolvedValue({ status: { state: "unavailable" }, control: BOT_CONTROL });
  system.status.mockResolvedValue({
    modelConnected: true,
    model: "test/model",
    computers: NO_COMPUTERS,
  });
  schedules.list.mockResolvedValue({ schedules: [] });
  spaces.list.mockResolvedValue({ spaces: [] });
  pages.list.mockResolvedValue({ pages: [] });
  pages.all.mockResolvedValue({ pages: [] });
  pages.search.mockResolvedValue({ pages: [] });
  skills.list.mockResolvedValue({ skills: [] });
  connections.list.mockResolvedValue({ connections: [], destinations: [] });
  teams.list.mockResolvedValue({ teams: [TEAM] });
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
});

/** Opens the bot's chat with its document loaded, the layout `width` wide. */
async function openChat(width: number) {
  const resize = observeLayout();
  render(() => <Home {...HOME_PROPS} onSignOut={() => {}} />);
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: `Message ${BOT.name}`,
  });
  await waitFor(() => expect(composer.disabled).toBe(false));
  resize(width);
  return { composer, resize };
}

const chatArea = () => screen.getByRole("region", { name: "Agent chat" });
const layout = () => chatArea().querySelector(".marketing-review-layout") as HTMLElement;
const chatColumn = () => layout().querySelector(":scope > .marketing-chat-column") as HTMLElement;
const header = () => chatArea().querySelector("header.topbar") as HTMLElement;
const stage = () => chatArea().querySelector("main.workspace-stage") as HTMLElement;

function trayBar() {
  return within(screen.getByRole("region", { name: "Waiting for you" })).getByRole("button", {
    name: /^Draft review v3, Waiting for you, Review$/,
  });
}

/** Opens the drafts from the tray and returns the pane beside the chat. */
function openDocument() {
  const trigger = trayBar();
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, pane: screen.getByRole("complementary", { name: "Draft review" }) };
}

test("beside a document the header and its error row end at the chat's edge, and the pane runs from the top", async () => {
  await openChat(1100);
  const { trigger, pane } = openDocument();
  expect(layout().hasAttribute("data-split")).toBe(true);

  // The pane stands beside the whole chat column, from the chat area's top edge.
  expect(layout().parentElement).toBe(chatArea());
  expect(layout().previousElementSibling).toBeNull();
  expect(pane.parentElement).toBe(layout());
  expect(chatColumn().nextElementSibling).toBe(pane);

  // The header is the chat column's first row, its actions with it.
  expect(chatColumn().firstElementChild).toBe(header());
  expect(header().nextElementSibling).toBe(stage());
  expect(pane.contains(header())).toBe(false);
  const actions = within(header()).getByRole("group", { name: "Bot actions" });
  expect(chatColumn().contains(actions)).toBe(true);
  expect(within(header()).queryByRole("button", { name: "Sub task" })).toBeNull();

  // A failed sub task says so under the header, in the chat column too.
  fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Sub task" }));
  await flush(6);
  const error = await screen.findByRole("alert");
  expect(error.classList.contains("sub-task-error")).toBe(true);
  expect(header().nextElementSibling).toBe(error);
  expect(error.nextElementSibling).toBe(stage());
  expect(screen.getByRole("complementary", { name: "Draft review" })).toBe(pane);

  // Closing hands focus back to the tray bar that opened it.
  fireEvent.click(within(pane).getByRole("button", { name: "Close review" }));
  expect(screen.queryByRole("complementary", { name: "Draft review" })).toBeNull();
  await flush();
  expect(document.activeElement).toBe(trigger);
});

test("the pane's top bar is the other half of the header row: the same 56px and fill over the same hairline", async () => {
  // The header's row, as the workspace draws it.
  const headerRule = workspaceStyles.match(/\.hush-workspace \.topbar \{[^}]*\}/)?.[0] ?? "";
  expect(headerRule).toMatch(/block-size: 56px;/);
  const hairline = /border-block-end-color: (color-mix\([^;]+\));/.exec(headerRule)?.[1];
  expect(hairline).toBe("color-mix(in srgb, var(--line) 50%, transparent)");
  const fill = /background: ([^;]+);/.exec(headerRule)?.[1];
  expect(fill).toBe("var(--surface)");

  // A document's bar and a panel's header take that row beside the chat, never in a dialog.
  const bar =
    styles.match(
      /\.marketing-review-layout\[data-split\] > \.marketing-review-pane \.marketing-review-bar \{[^}]*\}/,
    )?.[0] ?? "";
  expect(bar).toMatch(/block-size: 56px;/);
  expect(bar).toMatch(/padding-block: 0;/);
  expect(bar).toContain(`border-block-end: 1px solid ${hairline};`);
  // Paper is darker than the header in dark: the row would part at the divider, and its line.
  expect(bar).toContain(`background: ${fill};`);
  const panelHeader =
    styles.match(
      /\.marketing-review-layout\[data-split\] > \.marketing-review-pane \.marketing-review-header \{[^}]*\}/,
    )?.[0] ?? "";
  expect(panelHeader).toMatch(/block-size: 56px;/);
  expect(panelHeader).toMatch(/padding-block: 0;/);
  expect(panelHeader).toContain(`border-block-end-color: ${hairline};`);
  // The layout fills the chat area itself, header row included.
  expect(styles).toMatch(/\.marketing-review-layout \{[^}]*flex: 1;/);
  expect(styles).not.toMatch(/\.marketing-review-layout \{[^}]*grid-row/);
  expect(styles).toMatch(/\.marketing-chat-column \{[^}]*flex-direction: column;/);

  // A workflow panel opens the same way: its header beside the chat's.
  chat.get.mockResolvedValue({
    messages: [structuredClone(RESEARCH)],
    cursor: 1,
    run: null,
    live: null,
  });
  await openChat(1100);
  fireEvent.click(screen.getByRole("button", { name: /^Read acme\.example, workflow/ }));
  const panel = screen.getByRole("complementary", { name: "Read acme.example" });
  expect(layout().dataset.size).toBe("panel");
  expect(panel.parentElement).toBe(layout());
  expect(panel.querySelector(".marketing-review-header")).toBeTruthy();
  expect(chatColumn().firstElementChild).toBe(header());
});

test("an expanded document folds the whole chat column, header included, and gives it back as it was", async () => {
  await openChat(1100);
  const { pane } = openDocument();
  const topbar = header();
  const toggle = within(pane).getByRole("button", { name: "Expand document" });
  toggle.focus();
  fireEvent.click(toggle);

  expect(layout().hasAttribute("data-expanded")).toBe(true);
  // Out of reach, not gone: the column keeps its header and transcript laid out.
  expect(chatColumn().hasAttribute("inert")).toBe(true);
  expect(topbar.closest("[inert]")).toBe(chatColumn());
  expect(chatColumn().querySelector(".thread")).toBeTruthy();
  expect(pane.closest("[inert]")).toBeNull();
  expect(document.activeElement).toBe(toggle);

  fireEvent.click(toggle);
  expect(layout().hasAttribute("data-expanded")).toBe(false);
  expect(chatColumn().hasAttribute("inert")).toBe(false);
  expect(header()).toBe(topbar);
  expect(chatColumn().firstElementChild).toBe(topbar);
});

test("with no pane open the chat reads as today: the header, then the stage", async () => {
  await openChat(1100);
  expect(chatArea().querySelector(".marketing-review-pane")).toBeNull();
  expect(layout().hasAttribute("data-split")).toBe(false);
  expect(layout().hasAttribute("data-size")).toBe(false);
  expect(layout().children).toHaveLength(1);
  expect([...chatColumn().children]).toEqual([header(), stage()]);
  // The stage holds what it always has: the conversation over the composer.
  const main = stage().querySelector(":scope > .stage-main");
  const dock = stage().querySelector(":scope > .chat-compose-dock");
  expect(main && dock && main.compareDocumentPosition(dock)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(stage().contains(screen.getByRole("log"))).toBe(true);
});

test("a narrow layout keeps today's dialog over the chat, the header where it was", async () => {
  await openChat(600);
  const trigger = trayBar();
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Draft review" });
  expect(screen.queryByRole("complementary", { name: "Draft review" })).toBeNull();
  expect(layout().hasAttribute("data-split")).toBe(false);
  expect(chatColumn().firstElementChild).toBe(header());
  expect(chatColumn().hasAttribute("inert")).toBe(false);
  expect(within(dialog).queryByRole("button", { name: "Expand document" })).toBeNull();

  fireEvent.keyDown(within(dialog).getByRole("button", { name: "Close review" }), {
    key: "Escape",
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  await flush();
  expect(document.activeElement).toBe(trigger);
});

test("other views keep the header in place and never show a pane; leaving the chat closes it", async () => {
  await openChat(1100);
  openDocument();
  const topbar = header();
  const views = within(screen.getByRole("navigation", { name: "Workspace tools" }));

  fireEvent.click(views.getByRole("button", { name: /^Schedule/ }));
  await flush(4);
  expect(screen.queryByRole("complementary", { name: "Draft review" })).toBeNull();
  expect(layout().hasAttribute("data-split")).toBe(false);
  expect(header()).toBe(topbar);
  expect([...chatColumn().children]).toEqual([topbar, stage()]);
  expect(stage().querySelector(".stage-main")).toBeNull();

  // Back in the chat, the document waits on the tray until the owner opens it again.
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
      name: BOT.name,
    }),
  );
  await flush(4);
  expect(stage().querySelector(".stage-main")).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Draft review" })).toBeNull();
  expect(trayBar().getAttribute("aria-expanded")).toBe("false");
  expect(header()).toBe(topbar);

  // The overview has no header and no pane at all.
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(chatArea().querySelector("header.topbar")).toBeNull();
  expect(chatArea().querySelector(".marketing-review-layout")).toBeNull();
  expect(chatArea().firstElementChild?.matches("main.dashboard-stage")).toBe(true);
});

test("Chat options opens from the header beside an open document, and its Escape leaves the document open", async () => {
  await openChat(1100);
  const { pane } = openDocument();
  const options = within(header()).getByRole("button", { name: "Chat options" });
  options.focus();
  fireEvent.click(options);
  const menu = screen.getByRole("complementary", { name: "Chat options" });
  expect(options.getAttribute("aria-expanded")).toBe("true");
  // Anchored in the header, so it drops into the chat column, not over the pane.
  expect(header().contains(menu)).toBe(true);
  expect(chatColumn().contains(menu)).toBe(true);

  fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "Chat options" })).toBeNull();
  expect(screen.getByRole("complementary", { name: "Draft review" })).toBe(pane);
  expect(document.activeElement).toBe(options);
});

test("Escape in an expanded document closes it, unfolds the chat with its header and hands focus back to the tray", async () => {
  await openChat(1100);
  const { trigger, pane } = openDocument();
  const topbar = header();
  const toggle = within(pane).getByRole("button", { name: "Expand document" });
  toggle.focus();
  fireEvent.click(toggle);
  expect(chatColumn().hasAttribute("inert")).toBe(true);

  fireEvent.keyDown(toggle, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "Draft review" })).toBeNull();
  expect(layout().hasAttribute("data-expanded")).toBe(false);
  expect(chatColumn().hasAttribute("inert")).toBe(false);
  expect(header()).toBe(topbar);
  expect(chatColumn().firstElementChild).toBe(topbar);
  await flush();
  expect(document.activeElement).toBe(trigger);
});

test("switching bots with a document open closes it: the header stays, and focus stays where the owner went", async () => {
  bots.list.mockResolvedValue({ bots: [BOT, OTHER] });
  await openChat(1100);
  openDocument();
  const topbar = header();
  const other = within(screen.getByRole("navigation", { name: "Bots" })).getByRole("button", {
    name: OTHER.name,
  });
  other.focus();
  fireEvent.click(other);
  await screen.findByRole("textbox", { name: `Message ${OTHER.name}` });
  await flush(4);

  expect(screen.queryByRole("complementary", { name: "Draft review" })).toBeNull();
  expect(layout().hasAttribute("data-split")).toBe(false);
  expect(header()).toBe(topbar);
  expect(topbar.querySelector("h2")?.getAttribute("aria-label")).toBe(OTHER.name);
  expect(chatColumn().firstElementChild).toBe(topbar);
  expect(document.activeElement).toBe(other);
});

test("the computer and a document take turns beside the chat, the header in the chat column throughout", async () => {
  await openChat(1100);
  openDocument();
  const topbar = header();
  const show = await waitFor(() => {
    const button = screen
      .getAllByRole<HTMLButtonElement>("button", { name: /’s computer$/ })
      .find((dp) => dp.hasAttribute("aria-description"));
    expect(button?.getAttribute("aria-pressed")).toBe("false");
    return button as HTMLButtonElement;
  });
  fireEvent.click(show);
  await flush(4);
  expect(screen.queryByRole("complementary", { name: "Draft review" })).toBeNull();
  expect(screen.getByRole("complementary", { name: "Computer" })).toBeTruthy();
  expect(layout().hasAttribute("data-split")).toBe(false);
  expect(header()).toBe(topbar);
  expect(chatColumn().firstElementChild).toBe(topbar);

  // The tray opens the document again, and the computer gives way to it.
  fireEvent.click(trayBar());
  await flush(4);
  const pane = screen.getByRole("complementary", { name: "Draft review" });
  expect(screen.queryByRole("complementary", { name: "Computer" })).toBeNull();
  expect(layout().hasAttribute("data-split")).toBe(true);
  expect(chatColumn().nextElementSibling).toBe(pane);
  expect(chatColumn().firstElementChild).toBe(topbar);
});

test("work that starts while the owner watches opens beside the chat from the top, and focus stays in the composer", async () => {
  const live = streamLive();
  chat.get.mockResolvedValue({
    messages: [structuredClone(SITE), { ...structuredClone(READING), blocks: [] }],
    cursor: 2,
    run: { id: "test-reading-run", status: "running", createdAt: SITE.createdAt },
    live: null,
  });
  const { composer } = await openChat(1100);
  composer.focus();
  expect(chatArea().querySelector(".marketing-review-pane")).toBeNull();

  await live({ type: "run.live", runId: "test-reading-run", message: structuredClone(READING) });
  const panel = await screen.findByRole("complementary", { name: "Reading acme.example" });
  expect(layout().dataset.size).toBe("panel");
  expect(layout().hasAttribute("data-split")).toBe(true);
  expect(chatColumn().nextElementSibling).toBe(panel);
  expect(chatColumn().firstElementChild).toBe(header());
  expect(document.activeElement).toBe(composer);
});
