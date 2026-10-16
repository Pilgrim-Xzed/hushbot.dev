import type { Bot, ChatPreview } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { fireEvent, screen, within } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { BotThreads } from "./BotThreads";
import { renderWithProps } from "./test-solid";
import { WorkspaceSidebar } from "./WorkspaceSidebar";

const BOT: Bot = {
  id: "test-bot",
  name: "Scout",
  description: "A helpful bot.",
  character: "scout",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const THREAD: Bot = {
  ...BOT,
  id: "test-thread",
  name: "A plan for next week",
  parentBotId: BOT.id,
  threadSourceBotId: BOT.id,
  threadSourceMessageId: "test-source-message",
};
const OTHER: Bot = {
  ...THREAD,
  id: "test-other-thread",
  name: "What to do next",
  threadSourceMessageId: "test-other-message",
};

function preview(botId: string, seq = 1, createdAt = "2026-01-02T00:00:00.000Z"): ChatPreview {
  return {
    botId,
    message: {
      id: `message-${botId}`,
      seq,
      role: "bot",
      blocks: [{ kind: "text", text: `Follow-up for ${botId}` }],
      createdAt,
    },
    run: null,
    control: BOT_CONTROL,
  };
}

function mount(overrides: Partial<Parameters<typeof BotThreads>[0]> = {}) {
  const onOpen = vi.fn();
  const onBack = vi.fn();
  const onRetry = vi.fn();
  const view = renderWithProps(BotThreads, {
    bots: [BOT, THREAD, OTHER],
    threads: [THREAD, OTHER],
    previews: {
      [THREAD.id]: preview(THREAD.id),
      [OTHER.id]: preview(OTHER.id),
    },
    seen: {},
    loading: false,
    failed: false,
    onOpen,
    onBack,
    onRetry,
    ...overrides,
  });
  return { ...view, onOpen, onBack, onRetry };
}

test("threads keep their source bot identity and open the isolated follow-up", () => {
  const source: Bot = { ...BOT, id: "test-task", name: "Campaign", parentBotId: BOT.id };
  const thread = { ...THREAD, threadSourceBotId: source.id };
  const { onOpen, onBack } = mount({ bots: [BOT, source, thread], threads: [thread] });
  const row = screen.getByRole("button", { name: `Open thread: ${THREAD.name}` });
  expect(within(row).getByText(source.name)).toBeTruthy();
  expect(within(row).getByText(`Follow-up for ${THREAD.id}`)).toBeTruthy();
  fireEvent.click(row);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(THREAD.id);
  fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
  expect(onBack).toHaveBeenCalledOnce();
});

test("a thread moves to the top when new activity arrives and its unread count clears on read", () => {
  const { setProps } = mount({
    previews: {
      [THREAD.id]: preview(THREAD.id, 4),
      [OTHER.id]: preview(OTHER.id, 8, "2026-01-03T00:00:00.000Z"),
    },
    seen: { [THREAD.id]: 4, [OTHER.id]: 5 },
  });
  const rows = () =>
    within(screen.getByRole("list", { name: "Bot threads" })).getAllByRole("button");
  expect(rows()[0]?.getAttribute("aria-label")).toBe(`Open thread: ${OTHER.name}`);
  expect(rows()[0]?.getAttribute("aria-description")).toContain("3 unread");
  setProps({
    previews: {
      [THREAD.id]: preview(THREAD.id, 6, "2026-01-04T00:00:00.000Z"),
      [OTHER.id]: preview(OTHER.id, 8, "2026-01-03T00:00:00.000Z"),
    },
    seen: { [THREAD.id]: 4, [OTHER.id]: 8 },
  });
  expect(rows()[0]?.getAttribute("aria-label")).toBe(`Open thread: ${THREAD.name}`);
  expect(rows()[0]?.getAttribute("aria-description")).toContain("2 unread");
  expect(rows()[1]?.hasAttribute("data-unread")).toBe(false);
});

test("the list shows ongoing work without revealing empty reply shells", () => {
  const running = preview(THREAD.id);
  running.run = { id: "test-run", status: "running", createdAt: "2026-01-04T00:00:00.000Z" };
  const { setProps } = mount({ threads: [THREAD], previews: { [THREAD.id]: running } });
  expect(screen.getByText("Working…")).toBeTruthy();
  expect(screen.queryByText(`Follow-up for ${THREAD.id}`)).toBeNull();
  setProps({
    previews: {
      [THREAD.id]: {
        ...running,
        run: { ...running.run, status: "failed" },
      },
    },
  });
  expect(screen.getByText("Something went wrong")).toBeTruthy();
});

test("a thread row says how its run ended when it fell short, from the run's outcome", () => {
  const settled = (fields: Partial<NonNullable<ChatPreview["run"]>>): ChatPreview => ({
    ...preview(THREAD.id),
    run: {
      id: "test-run",
      status: "done",
      createdAt: "2026-01-04T00:00:00.000Z",
      ...fields,
    },
  });
  const { setProps } = mount({
    threads: [THREAD],
    previews: { [THREAD.id]: settled({ outcome: "incomplete", reason: "empty_answer" }) },
  });
  expect(screen.getByText("Ended without a reply")).toBeTruthy();
  setProps({
    previews: {
      [THREAD.id]: settled({ status: "cancelled", outcome: "stopped", reason: "owner_stop" }),
    },
  });
  expect(screen.getByText("Stopped")).toBeTruthy();
  expect(screen.queryByText("Response stopped")).toBeNull();
  // A run that achieved its task, or one from before outcomes, lets its message speak.
  setProps({ previews: { [THREAD.id]: settled({ outcome: "achieved", reason: "reply" }) } });
  expect(screen.getByText(`Follow-up for ${THREAD.id}`)).toBeTruthy();
  setProps({ previews: { [THREAD.id]: settled({}) } });
  expect(screen.getByText(`Follow-up for ${THREAD.id}`)).toBeTruthy();
});

test("a thread whose reply is being stopped reads Stopping…", () => {
  const run = { id: "test-run", status: "running" as const, createdAt: "2026-01-04T00:00:00.000Z" };
  const { setProps } = mount({
    threads: [THREAD],
    previews: {
      [THREAD.id]: {
        ...preview(THREAD.id),
        run: { ...run, stopRequestedAt: "2026-01-04T00:00:05.000Z" },
      },
    },
  });
  expect(screen.getByText("Stopping…")).toBeTruthy();
  expect(screen.queryByText("Working…")).toBeNull();
  // Without the mark it is simply working; once settled, the run's own line.
  setProps({ previews: { [THREAD.id]: { ...preview(THREAD.id), run } } });
  expect(screen.getByText("Working…")).toBeTruthy();
  expect(screen.queryByText("Stopping…")).toBeNull();
  setProps({
    previews: {
      [THREAD.id]: {
        ...preview(THREAD.id),
        run: {
          ...run,
          status: "cancelled",
          outcome: "stopped",
          reason: "owner_stop",
          stopRequestedAt: "2026-01-04T00:00:05.000Z",
        },
      },
    },
  });
  expect(screen.getByText("Stopped")).toBeTruthy();
  expect(screen.queryByText("Stopping…")).toBeNull();
});

test("loading, retry and empty guidance stay distinct while cached rows remain usable", () => {
  const { setProps, onRetry } = mount({ threads: [], loading: true });
  expect(screen.getByRole("status").textContent).toBe("Loading threads…");
  expect(screen.queryByText("Keep a thought going")).toBeNull();
  setProps({ loading: false, failed: true });
  expect(screen.getByRole("alert").textContent).toContain("Couldn’t load threads.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
  setProps({ threads: [THREAD] });
  expect(screen.getByRole("button", { name: `Open thread: ${THREAD.name}` })).toBeTruthy();
  setProps({ threads: [], failed: false });
  expect(screen.getByText("Reply to a bot’s message to start a thread.")).toBeTruthy();
});

test("the sidebar opens Threads and counts unread threads rather than unread messages", () => {
  const onArea = vi.fn();
  const { setProps } = renderWithProps(WorkspaceSidebar, {
    area: "bots",
    selectedId: BOT.id,
    selected: BOT,
    feed: false,
    assistantSelected: false,
    assistant: undefined,
    orderedBots: [],
    pins: new Set<string>(),
    sessionsByParent: {},
    archivedByParent: {},
    onArchiveTask: vi.fn(),
    onRestoreTask: vi.fn(),
    threads: [THREAD, OTHER],
    previews: { [THREAD.id]: preview(THREAD.id, 10), [OTHER.id]: preview(OTHER.id, 12) },
    liveOf: () => null,
    draftOf: () => undefined,
    seen: { [THREAD.id]: 1, [OTHER.id]: 1 },
    stageView: "chat",
    counts: null,
    assistantOpening: false,
    assistantFailed: false,
    navigationOpen: false,
    listFailed: false,
    appBusy: false,
    resizable: false,
    sidebarWidth: 268,
    onAssistant: vi.fn(),
    onHome: vi.fn(),
    onArea,
    onNewBot: vi.fn(),
    onSearch: vi.fn(),
    onOpenConversation: vi.fn(),
    onSelectBot: vi.fn(),
    onOpenComputer: vi.fn(),
    computer: null,
    onTogglePin: vi.fn(),
    onOpenStatus: vi.fn(),
    dpRef: vi.fn(),
    onView: vi.fn(),
    onConnectApps: vi.fn(),
    onWidth: vi.fn(),
    onWidthCommit: vi.fn(),
  });
  const entry = screen.getByRole("button", { name: "Threads" });
  expect(entry.getAttribute("aria-description")).toBe("2 unread threads");
  expect(entry.querySelector(".side-threads-count")?.textContent).toBe("2");
  fireEvent.click(entry);
  expect(onArea).toHaveBeenCalledExactlyOnceWith("threads");
  setProps({ area: "threads" });
  expect(entry.getAttribute("aria-current")).toBe("page");
  setProps({ seen: { [THREAD.id]: 10, [OTHER.id]: 12 } });
  expect(entry.querySelector(".side-threads-count")).toBeNull();
});
