import type { Bot, ChatPreview, QuestionBlock } from "@hush/contracts";
import { BOT_CONTROL, introductionBlocks } from "@hush/contracts";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { Dashboard } from "./Dashboard";

const BOT: Bot = {
  id: "bot-one",
  name: "Notebook",
  description: "Keeps the sample notes in order.",
  character: "hush",
  createdAt: "2026-10-01T08:00:00.000Z",
};
const OTHER: Bot = { ...BOT, id: "bot-two", name: "Scout", character: "scout" };
const THIRD: Bot = { ...BOT, id: "bot-three", name: "Lens", character: "lens" };

function preview(bot: Bot, overrides: Partial<ChatPreview> = {}): ChatPreview {
  return {
    botId: bot.id,
    message: {
      id: `message-${bot.id}`,
      role: "bot",
      seq: 1,
      createdAt: "2026-10-07T08:00:00.000Z",
      blocks: [{ kind: "text", text: "Here are the sample notes." }],
    },
    run: null,
    control: BOT_CONTROL,
    ...overrides,
  };
}

function renderDashboard(overrides: Partial<Parameters<typeof Dashboard>[0]> = {}) {
  const props = {
    bots: [BOT],
    previews: { [BOT.id]: preview(BOT) },
    loading: false,
    failed: false,
    modelConnected: true,
    onOpenBot: vi.fn(),
    onCreateBot: vi.fn(),
    ...overrides,
  };
  render(() => <Dashboard {...props} />);
  return props;
}

test("the workspace name is the focusable page heading and keeps model status in context", () => {
  let heading: HTMLHeadingElement | undefined;
  renderDashboard({
    workspaceName: "Quiet Harbor",
    headingRef: (element) => {
      heading = element;
    },
    modelConnected: false,
  });
  expect(heading).toBe(screen.getByRole("heading", { level: 1, name: "Quiet Harbor" }));
  heading?.focus();
  expect(document.activeElement).toBe(heading);
  expect(
    within(screen.getByRole("region", { name: "Workspace status" })).getByText(
      "No model connected",
    ),
  ).toBeTruthy();
});

test("the overview shows real conversation previews and invokes only the chosen action", () => {
  const props = renderDashboard();
  expect(screen.getByRole("heading", { name: "Your workspace." })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Workspace status" })).toBeTruthy();
  const bot = screen.getByRole("button", { name: "Open Notebook" });
  expect(within(bot).getByText("Here are the sample notes.")).toBeTruthy();
  expect(within(bot).getByText("Continue conversation")).toBeTruthy();
  const status = document.getElementById(bot.getAttribute("aria-describedby") ?? "");
  expect(status?.textContent).toBe("Idle");
  expect(bot.querySelector("time")?.dateTime).toBe("2026-10-07T08:00:00.000Z");
  expect(props.onOpenBot).not.toHaveBeenCalled();
  fireEvent.click(bot);
  expect(props.onOpenBot).toHaveBeenCalledExactlyOnceWith(BOT.id);
  expect(props.onCreateBot).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Create a bot" }));
  expect(props.onCreateBot).toHaveBeenCalledOnce();
});

test("overview holds the active reply's prose while keeping an earlier completed reply readable", () => {
  const first = preview(BOT).message!;
  renderDashboard({
    bots: [BOT, OTHER],
    previews: {
      [BOT.id]: preview(BOT, {
        message: {
          ...first,
          runId: "active-run",
          blocks: [{ kind: "text", text: "I will inspect the product." }],
        },
        run: { id: "active-run", status: "running", createdAt: BOT.createdAt },
      }),
      [OTHER.id]: preview(OTHER, {
        message: { ...first, id: "prior-reply", runId: "old-run" },
        run: { id: "new-run", status: "running", createdAt: BOT.createdAt },
      }),
    },
  });
  expect(screen.queryByText("I will inspect the product.")).toBeNull();
  expect(
    within(screen.getByRole("button", { name: "Open Scout" })).getByText(
      "Here are the sample notes.",
    ),
  ).toBeTruthy();
});

test("attention comes before active work, with each actual run state preserved", () => {
  renderDashboard({
    bots: [BOT, OTHER, THIRD],
    previews: {
      [BOT.id]: preview(BOT, {
        run: { id: "queued-run", status: "queued", createdAt: BOT.createdAt },
      }),
      [OTHER.id]: preview(OTHER, {
        run: { id: "failed-run", status: "failed", createdAt: BOT.createdAt },
      }),
      [THIRD.id]: preview(THIRD, {
        control: { holder: "bot", request: { reason: "Please review the sample confirmation." } },
      }),
    },
  });
  const rows = within(screen.getByRole("list")).getAllByRole("button");
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
    "Open Lens",
    "Open Scout",
    "Open Notebook",
  ]);
  expect(within(rows[0] as HTMLElement).getByText("Needs you")).toBeTruthy();
  expect(
    within(rows[0] as HTMLElement).getByText("Please review the sample confirmation."),
  ).toBeTruthy();
  expect(within(rows[1] as HTMLElement).getByText("Reply failed")).toBeTruthy();
  expect(within(rows[2] as HTMLElement).getByText("Queued")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Working bots (1)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Needs attention (2)" })).toBeTruthy();
});

test("a running bot held by the user is paused rather than counted as working", () => {
  renderDashboard({
    previews: {
      [BOT.id]: preview(BOT, {
        run: { id: "paused-run", status: "running", createdAt: BOT.createdAt },
        control: { holder: "owner", request: null },
      }),
    },
  });
  expect(screen.getByText("Paused for you")).toBeTruthy();
  expect(screen.getByText("Open workspace")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Working bots (0)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Needs attention (1)" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Working bots (1)" })).toBeNull();
});

test("missing previews stay unknown and never invent an empty or idle conversation", () => {
  renderDashboard({ previews: {}, modelConnected: false });
  expect(screen.getByText("No preview yet")).toBeTruthy();
  expect(screen.getByText("Activity not available yet")).toBeTruthy();
  expect(screen.getByText("No model connected")).toBeTruthy();
  expect(screen.getByText(BOT.description)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Working bots (0)" })).toBeNull();
  expect(screen.queryByText("Start a conversation")).toBeNull();
});

test("loading and failure hide actions and activity totals rather than pretending the workspace is empty", () => {
  renderDashboard({ loading: true, bots: [], previews: {} });
  expect(screen.getByRole("status").textContent).toBe("Opening your workspace…");
  expect(screen.queryByRole("button", { name: "Create a bot" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Working bots (0)" })).toBeNull();
  expect(screen.queryByText("Create your first bot.")).toBeNull();
  cleanup();
  renderDashboard({ failed: true, bots: [], previews: {} });
  expect(screen.getByRole("alert").textContent).toBe(
    "Couldn’t load your bots. Reload to try again.",
  );
  expect(screen.queryByRole("button", { name: "Create a bot" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Working bots (0)" })).toBeNull();
});

test("a known empty workspace has one clear create action", () => {
  const props = renderDashboard({ bots: [], previews: {}, modelConnected: false });
  expect(screen.getByRole("heading", { name: "Create your first bot." })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Create a bot" })).toHaveLength(1);
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create a bot" }));
  expect(props.onCreateBot).toHaveBeenCalledOnce();
  expect(props.onOpenBot).not.toHaveBeenCalled();
});

test("quiet conversations sort by real activity time without mutating the bot list", () => {
  const bots = [BOT, OTHER];
  renderDashboard({
    bots,
    previews: {
      [BOT.id]: preview(BOT),
      [OTHER.id]: preview(OTHER, {
        run: { id: "later-run", status: "done", createdAt: "2026-10-08T08:00:00.000Z" },
      }),
    },
  });
  expect(
    within(screen.getByRole("list"))
      .getAllByRole("button")
      .map((row) => row.getAttribute("aria-label")),
  ).toEqual(["Open Scout", "Open Notebook"]);
  expect(bots.map((bot) => bot.id)).toEqual([BOT.id, OTHER.id]);
});

test("conversation previews remove common Markdown syntax without creating links or rich content", () => {
  const message = preview(BOT).message;
  if (!message) throw new Error("Expected a sample message");
  renderDashboard({
    previews: {
      [BOT.id]: preview(BOT, {
        message: {
          ...message,
          blocks: [
            {
              kind: "text",
              text: "### Project update\n\n**Finished** the _draft_. [Read it](https://example.com/report).\n- `summary.md` is ready.",
            },
          ],
        },
      }),
    },
  });
  const row = within(screen.getByRole("button", { name: "Open Notebook" }));
  expect(
    row.getByText("Project update Finished the draft. Read it. summary.md is ready."),
  ).toBeTruthy();
  expect(row.queryByRole("link")).toBeNull();
});

test("activity controls filter real work and attention without changing the selected bot", () => {
  const props = renderDashboard({
    bots: [BOT, OTHER, THIRD],
    previews: {
      [BOT.id]: preview(BOT, {
        run: { id: "running-run", status: "running", createdAt: BOT.createdAt },
      }),
      [OTHER.id]: preview(OTHER, {
        run: { id: "failed-run", status: "failed", createdAt: OTHER.createdAt },
      }),
      [THIRD.id]: preview(THIRD, {
        run: { id: "held-run", status: "running", createdAt: THIRD.createdAt },
        control: { holder: "owner", request: null },
      }),
    },
  });
  const workingFilter = screen.getByRole("button", { name: /^Working / });
  fireEvent.click(workingFilter);
  expect(workingFilter.getAttribute("aria-pressed")).toBe("true");
  expect(within(screen.getByRole("list")).getAllByRole("button")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Open Notebook" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open Scout" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open Lens" })).toBeNull();
  expect(props.onOpenBot).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: /^Needs attention / }));
  expect(within(screen.getByRole("list")).getAllByRole("button")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Open Notebook" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open Lens" }));
  expect(props.onOpenBot).toHaveBeenCalledExactlyOnceWith(THIRD.id);

  fireEvent.click(screen.getByRole("button", { name: /^All bots / }));
  expect(within(screen.getByRole("list")).getAllByRole("button")).toHaveLength(3);
});

test("an empty activity filter offers a return to all bots", () => {
  renderDashboard();
  fireEvent.click(screen.getByRole("button", { name: /^Needs attention / }));
  expect(screen.getByRole("status").textContent).toContain("You’re all caught up.");
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "View all bots" }));
  expect(screen.getByRole("button", { name: "Open Notebook" })).toBeTruthy();
});

test("an unknown activity filter never claims everything is caught up", () => {
  renderDashboard({ previews: {} });
  fireEvent.click(screen.getByRole("button", { name: /^Needs attention / }));
  expect(screen.getByRole("status").textContent).toContain("Still catching up.");
  expect(screen.queryByText("You’re all caught up.")).toBeNull();
});

test("a bot waiting on its question needs its owner, previewed by the question", () => {
  const question: QuestionBlock = {
    kind: "question",
    id: "question-start",
    question: "Where should we **start**?",
    options: [{ label: "Quick summary" }, { label: "Deep dive" }],
  };
  const asking = (block: QuestionBlock) =>
    preview(BOT, {
      message: {
        id: "message-asking",
        role: "bot",
        seq: 2,
        createdAt: "2026-10-07T09:00:00.000Z",
        blocks: [block],
      },
      run: { id: "run-asking", status: "done", createdAt: "2026-10-07T09:00:00.000Z" },
    });
  const status = (bot: HTMLElement) =>
    document.getElementById(bot.getAttribute("aria-describedby") ?? "")?.textContent;
  renderDashboard({
    bots: [BOT, OTHER],
    previews: { [BOT.id]: asking(question), [OTHER.id]: preview(OTHER) },
  });
  const bot = screen.getByRole("button", { name: "Open Notebook" });
  expect(within(bot).getByText("Where should we start?")).toBeTruthy();
  expect(status(bot)).toBe("Needs you");
  expect(within(bot).getByText("Answer question")).toBeTruthy();
  // It leads the list, ahead of quiet conversations.
  expect(
    screen.getAllByRole("button", { name: /^Open / }).map((row) => row.getAttribute("aria-label")),
  ).toEqual(["Open Notebook", "Open Scout"]);
  cleanup();

  // Answered, it no longer waits on anyone.
  renderDashboard({ previews: { [BOT.id]: asking({ ...question, answer: { selected: [0] } }) } });
  expect(status(screen.getByRole("button", { name: "Open Notebook" }))).toBe("Idle");
});

test("a new bot that has only introduced itself is new, previewed by its question", () => {
  const intro = introductionBlocks({ name: BOT.name, character: BOT.character });
  renderDashboard({
    previews: {
      [BOT.id]: preview(BOT, {
        message: {
          id: "message-intro",
          role: "bot",
          seq: 1,
          createdAt: "2026-10-07T09:00:00.000Z",
          blocks: intro,
        },
      }),
    },
  });
  const bot = screen.getByRole("button", { name: "Open Notebook" });
  expect(within(bot).getByText("What would you most like help with?")).toBeTruthy();
  expect(document.getElementById(bot.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "New",
  );
  expect(screen.queryByText("Needs you")).toBeNull();
});
