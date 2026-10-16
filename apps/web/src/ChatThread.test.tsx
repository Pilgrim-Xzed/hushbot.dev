import type {
  Bot,
  MarketingAnswer,
  MarketingBlock,
  Message,
  MessageBlock,
  QuestionBlock,
  Run,
  WorkflowBlock,
} from "@hush/contracts";
import {
  botIntroduction,
  introductionBlocks,
  marketingAnswerText,
  validateMarketingAnswer,
  WORKFLOW_BRIEF_PHASE,
  WORKFLOW_SITE_PHASE,
  WORKFLOW_SITEMAP_STEP,
} from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { ChatThread, INTRO_TYPING_MS } from "./ChatThread";
import chatStyles from "./chat.css?raw";
import type { BotChat } from "./lib/workspace-store";
import { emptyBotChat } from "./lib/workspace-store";
import { MarketingReviewProvider } from "./MarketingReview";
import {
  MARKETING_BRIEF,
  MARKETING_DRAFTS,
  MARKETING_FIXES,
  MARKETING_PLAN,
  MARKETING_PUBLISH,
  MARKETING_RESULTS,
} from "./test-marketing";
import { flush, renderWithProps } from "./test-solid";

const bot: Bot = {
  id: "sample-bot",
  name: "Archive",
  description: "Organizes sample notes.",
  character: "lens",
  createdAt: "2026-10-03T12:00:00.000Z",
};

function ReviewChatThread(props: Parameters<typeof ChatThread>[0]) {
  return (
    <MarketingReviewProvider scope="test">
      <ChatThread {...props} />
    </MarketingReviewProvider>
  );
}

test("native marketing cards render in the transcript and submit only while current and settled", async () => {
  const message: Message = {
    id: "review-message",
    seq: 1,
    role: "bot",
    blocks: [MARKETING_BRIEF],
    createdAt: bot.createdAt,
  };
  const onMarketingResponse = vi.fn(async () => true);
  const view = renderWithProps(ReviewChatThread, {
    bot,
    chat: chatWith({ messages: [message] }),
    onMarketingResponse,
  });
  // One line in the transcript; the decision lives in the review pane.
  const row = screen.getByRole("button", { name: /^Product brief v1/ });
  expect(screen.queryByRole("button", { name: "Use brief" })).toBeNull();
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Use brief" }));
  await flush(3);
  expect(onMarketingResponse).toHaveBeenCalledExactlyOnceWith(
    message.id,
    { blockId: "brief-card", version: 1, action: "confirm" },
    expect.any(String),
  );
  view.setProps({ chat: chatWith({ messages: [message, { ...user, seq: 2 }] }) });
  expect(screen.queryByRole("button", { name: "Use brief" })).toBeNull();
});

test("a live marketing card waits for the run to finish before enabling a decision", () => {
  const message: Message = { ...reply, blocks: [MARKETING_BRIEF] };
  const view = renderWithProps(ReviewChatThread, {
    bot,
    chat: chatWith({
      messages: [message],
      run: { id: reply.runId!, status: "running", createdAt: reply.createdAt },
    }),
    onMarketingResponse: vi.fn(async () => true),
  });
  fireEvent.click(screen.getByRole("button", { name: /^Product brief v1/ }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use brief" }).disabled).toBe(true);
  view.setProps({
    chat: chatWith({
      messages: [message],
      run: { id: reply.runId!, status: "done", createdAt: reply.createdAt },
    }),
  });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use brief" }).disabled).toBe(false);
});

test("a saved autopilot brief keeps the working indicator while the run continues", () => {
  const automatic: MarketingBlock = {
    ...MARKETING_BRIEF,
    auto: {
      by: "autopilot",
      at: bot.createdAt,
      page: { spaceId: "sample-space", pageId: "sample-brief", revision: 1 },
    },
  };
  const message: Message = { ...reply, blocks: [automatic] };
  render(() => (
    <ReviewChatThread
      bot={bot}
      chat={chatWith({
        messages: [message],
        run: { id: reply.runId!, status: "running", createdAt: reply.createdAt },
      })}
      onMarketingResponse={vi.fn(async () => true)}
    />
  ));
  expect(
    screen.getByRole("article", { name: "Archive's message" }).querySelector(".chat-activity"),
  ).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Product brief v1/ }));
  expect(screen.getByText("Saved by autopilot")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Use brief" })).toBeNull();
});

test.each<{
  block: MarketingBlock;
  decision: Omit<MarketingAnswer, "blockId" | "version">;
  label: string;
}>([
  {
    block: MARKETING_BRIEF,
    decision: { action: "confirm" },
    label: "Confirmed product brief · v1",
  },
  {
    block: MARKETING_PLAN,
    decision: { action: "confirm", selectedIds: ["linkedin", "article"] },
    label: "Confirmed campaign plan · 2 channels · v2",
  },
  {
    block: MARKETING_DRAFTS,
    decision: {
      action: "approve",
      selectedIds: ["post"],
      edits: [{ id: "post", body: "Exact owner-edited launch copy." }],
    },
    label: "Approved 1 draft · v3",
  },
  {
    block: MARKETING_DRAFTS,
    decision: { action: "approve", selectedIds: ["post", "guide"] },
    label: "Approved 2 drafts · v3",
  },
  {
    block: MARKETING_BRIEF,
    decision: { action: "revise", note: "Make the audience more specific." },
    label: "Requested changes · v1",
  },
  {
    block: MARKETING_RESULTS,
    decision: { action: "experiment" },
    label: "Selected next experiment · v1",
  },
  {
    block: MARKETING_PUBLISH,
    decision: { action: "authorize", selectedIds: ["x-post"] },
    label: "Authorized 1 item · v4",
  },
  {
    block: MARKETING_FIXES,
    decision: { action: "apply", selectedIds: ["pricing-title", "pricing-meta"] },
    label: "Applied 2 fixes · v1",
  },
])(
  "a marketing receipt shows $label and copies its exact saved content",
  async ({ block, decision, label }) => {
    const answer = { ...decision, blockId: block.id, version: block.version };
    const response = validateMarketingAnswer(block, answer);
    if (!response) throw new Error("Test review must be valid");
    const canonical = marketingAnswerText(block, answer);
    const message: Message = {
      ...user,
      blocks: [
        { kind: "text", text: canonical, marketingReceipt: { blockId: block.id, response } },
      ],
    };
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(() => <ChatThread bot={bot} chat={chatWith({ messages: [message] })} />);
    expect(screen.getByText(label)).toBeTruthy();
    expect(
      screen.getByRole("article", { name: "Your message" }).querySelector(".msg-text")?.textContent,
    ).toBe(label);
    expect(message.blocks[0]).toMatchObject({ text: canonical });
    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await flush(2);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(canonical);
  },
);

const user: Message = {
  id: "message-user",
  seq: 1,
  role: "user",
  blocks: [{ kind: "text", text: "Sort these sample notes." }],
  runId: "sample-run",
  createdAt: "2026-10-03T12:00:00.000Z",
};
const reply: Message = {
  id: "message-reply",
  seq: 2,
  role: "bot",
  blocks: [{ kind: "text", text: "The sample notes are sorted." }],
  runId: "sample-run",
  createdAt: "2026-10-03T12:00:10.000Z",
};

const chatWith = (fields: Partial<BotChat>): BotChat => ({ ...emptyBotChat(), ...fields });
/** Past the gesture gate: scroll events now count as the reader's own. */
const settle = () => vi.advanceTimersByTime(300);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("copy is explicit, preserves source text, and confirms success without copying tool activity", async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const formatted: Message = {
    ...reply,
    blocks: [
      { kind: "text", text: "**Sample result**" },
      { kind: "steps", steps: [{ label: "Read sample notes", count: 1 }], durationMs: 1_000 },
      { kind: "text", text: "```ts\nconst sorted = true;\n```" },
    ],
  };
  render(() => <ChatThread bot={bot} chat={chatWith({ messages: [user, formatted] })} />);
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Copy response" }));
  await flush(2);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(
    "**Sample result**\n```ts\nconst sorted = true;\n```",
  );
  expect(screen.getByRole("status").textContent).toBe("Copied");
  vi.advanceTimersByTime(2_000);
  expect(screen.queryByRole("status")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
  await flush(2);
  expect(writeText).toHaveBeenLastCalledWith("Sort these sample notes.");
});

test("clipboard denial shows safe feedback and allows a retry", async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error("Sample browser denial"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(() => <ChatThread bot={bot} chat={chatWith({ messages: [reply] })} />);
  const copy = screen.getByRole("button", { name: "Copy response" });
  fireEvent.click(copy);
  await flush(2);
  expect(screen.getByRole("status").textContent).toBe("Couldn’t copy. Select the text to copy it.");
  expect(screen.queryByText("Sample browser denial")).toBeNull();
  writeText.mockResolvedValueOnce(undefined);
  fireEvent.click(copy);
  await flush(2);
  expect(screen.getByRole("status").textContent).toBe("Copied");
  expect(writeText).toHaveBeenCalledTimes(2);
});

test("an unavailable clipboard gives selectable-text guidance", async () => {
  vi.stubGlobal("navigator", {});
  render(() => <ChatThread bot={bot} chat={chatWith({ messages: [reply] })} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy response" }));
  await flush(2);
  expect(screen.getByRole("status").textContent).toBe("Couldn’t copy. Select the text to copy it.");
});

test("message headers identify the author and server time without delivery receipts", () => {
  const nextDay: Message = {
    ...user,
    id: "message-next",
    seq: 3,
    runId: "another-run",
    createdAt: "2026-10-05T12:00:00.000Z",
  };
  const messages = [user, reply, nextDay];
  render(() => <ChatThread bot={bot} chat={chatWith({ messages })} />);
  const thread = screen.getByRole("log", { name: "Conversation with Archive" });

  expect(thread.querySelectorAll(".thread-day")).toHaveLength(2);
  expect(
    [...thread.querySelectorAll(".msg-author > strong")].map((author) => author.textContent),
  ).toEqual(["You", "Archive", "You"]);
  expect(
    [...thread.querySelectorAll(".msg-author .msg-time")].map((time) =>
      time.getAttribute("datetime"),
    ),
  ).toEqual(messages.map((message) => message.createdAt));
  expect(within(thread).queryByText("Read")).toBeNull();
  expect(within(thread).queryByText("Sent")).toBeNull();
  expect(within(thread).getAllByRole("button", { name: "Copy message" })).toHaveLength(2);
  expect(
    screen.getByRole("article", { name: "Archive's message" }).querySelector(".msg-bubble")
      ?.textContent,
  ).toBe("The sample notes are sorted.");
});

test("only bot replies recorded as privately inferred carry the shield", () => {
  const confidential: Message = { ...reply, inference: "confidential" };
  const standard: Message = { ...reply, id: "message-standard", seq: 3, inference: "standard" };
  const unrecorded: Message = { ...reply, id: "message-unrecorded", seq: 4 };
  // A user message never claims it, whatever it carries.
  const userFlagged: Message = {
    ...user,
    id: "message-user-flagged",
    seq: 5,
    inference: "confidential",
  };
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [user, confidential, standard, unrecorded, userFlagged],
        run: { id: "another-run", status: "running", createdAt: user.createdAt },
      })}
    />
  ));

  expect(screen.getAllByRole("img", { name: "Private inference" })).toHaveLength(1);
  const [marked, ...plain] = screen.getAllByRole("article", { name: "Archive's message" });
  const mark = within(marked!).getByRole("img", { name: "Private inference" });
  expect(mark.getAttribute("title")).toBe("Private inference");
  expect(mark.closest(".msg-meta")).toBeTruthy();
  // The reply's text is untouched.
  expect(marked!.querySelector(".msg-bubble")?.textContent).toBe("The sample notes are sorted.");
  expect(plain).toHaveLength(2);
  for (const article of plain) expect(within(article).queryByRole("img")).toBeNull();
  for (const article of screen.getAllByRole("article", { name: "Your message" })) {
    expect(within(article).queryByRole("img")).toBeNull();
  }
  // A reply still being written has no recorded runtime yet.
  expect(
    within(screen.getByRole("article", { name: "Archive's response" })).queryByRole("img"),
  ).toBeNull();
});

test("assistant replies render safe markdown while user text stays literal", () => {
  const instruction: Message = {
    ...user,
    blocks: [{ kind: "text", text: "Keep **this** exactly as written." }],
  };
  const formatted: Message = {
    ...reply,
    blocks: [
      {
        kind: "text",
        text: "## The plan\n\n- Read the notes\n- Keep them local\n\n```ts\nconst result = 1;\n```\n\n![A diagram](https://example.com/remote.png)",
      },
    ],
  };
  const { setProps } = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({ messages: [instruction, formatted] }),
  });
  const assistant = screen.getByRole("article", { name: "Archive's message" });
  expect(within(assistant).getByRole("heading", { name: "The plan" })).toBeTruthy();
  expect(within(assistant).getAllByRole("listitem")).toHaveLength(2);
  expect(assistant.querySelector("pre code")?.textContent).toBe("const result = 1;");
  expect(assistant.querySelector(".msg-bubble img")).toBeNull();
  expect(within(assistant).getByText("A diagram")).toBeTruthy();
  expect(screen.getByText("Keep **this** exactly as written.")).toBeTruthy();

  // A reply still being written shows nothing of its open block, only that it types.
  const shell: Message = { ...reply, blocks: [] };
  const writing = (status: "streaming" | "done"): BotChat =>
    chatWith({
      messages: [instruction, shell],
      run: { id: "sample-run", status: "running", createdAt: user.createdAt },
      live: {
        runId: "sample-run",
        message: {
          ...shell,
          blocks: [
            {
              kind: "text",
              id: "t1",
              text: "A **clear** reply.\n\n```ts\nconst pending = 2;\n```",
              status,
            },
          ],
        },
      },
    });
  setProps({ chat: writing("streaming") });
  const live = screen.getByRole("article", { name: "Archive's message" });
  expect(screen.queryByRole("article", { name: "Archive's response" })).toBeNull();
  expect(within(live).getByRole("status").textContent).toBe("Typing");
  expect(live.querySelector(".msg-bubble")).toBeNull();
  expect(screen.queryByText("clear")).toBeNull();
  // Closed, the block renders the same safe markdown, while the run goes on.
  setProps({ chat: writing("done") });
  expect(live.querySelector(".msg-bubble .markdown strong")?.textContent).toBe("clear");
  expect(live.querySelector("pre code")?.textContent).toBe("const pending = 2;");
  expect(live.querySelector(".msg-bubble img")).toBeNull();
});

test("queued and active work use only a compact accessible indicator until a reply arrives", () => {
  const queued = chatWith({
    messages: [user],
    run: { id: "sample-run", status: "queued", createdAt: user.createdAt },
  });
  const { setProps } = renderWithProps(ChatThread, { bot, chat: queued });
  expect(screen.getByRole("status").textContent).toBe("Queued");
  expect(screen.getAllByText("Queued")).toHaveLength(1);
  expect(screen.queryByText("Read")).toBeNull();
  expect(screen.queryByText("Sent")).toBeNull();

  const shell: Message = { ...reply, blocks: [] };
  const active: BotChat = {
    ...queued,
    run: { ...queued.run!, status: "running" },
    live: {
      runId: "sample-run",
      message: {
        ...shell,
        blocks: Array.from({ length: 8 }, (_, index) => ({
          kind: "tool" as const,
          id: `tool-${index}`,
          name: `sample_step_${index}`,
          callId: `call-${index}`,
          status: "complete" as const,
        })),
      },
    },
  };
  // Before `message.created` delivers the reply, only the indicator shows.
  setProps({ chat: active });

  expect(screen.getByRole("status").textContent).toBe("Thinking");
  expect(screen.queryByText(/sample step 7/)).toBeNull();
  expect(screen.queryByText("8 steps")).toBeNull();
  expect(screen.queryByRole("listitem")).toBeNull();
  expect(screen.getByRole("article", { name: "Archive's response" })).toBeTruthy();

  setProps({
    chat: {
      ...active,
      live: {
        runId: "sample-run",
        message: {
          ...shell,
          blocks: [
            { kind: "tool", id: "tool-1", name: "shell", callId: "call-1", status: "running" },
          ],
        },
      },
    },
  });
  expect(screen.getByRole("status").textContent).toBe("Running a command");
  expect(screen.queryByText("shell")).toBeNull();
  expect(screen.queryByText("Read")).toBeNull();
});

test("settled runs say how they ended from their outcome", () => {
  const settled = (fields: Partial<Run>): Run => ({
    id: "sample-run",
    status: "done",
    createdAt: user.createdAt,
    ...fields,
  });
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({
      messages: [user],
      run: settled({ status: "cancelled", outcome: "stopped", reason: "owner_stop" }),
    }),
  });
  const status = () => screen.getByRole("status");
  // One line for the run, never a delivery label on the owner's message.
  expect(status().textContent).toBe("Stopped");
  expect(status().getAttribute("data-outcome")).toBe("stopped");
  expect(screen.queryByText("Sent")).toBeNull();
  expect(screen.queryByText("Read")).toBeNull();
  expect(screen.queryByRole("article", { name: "Archive's response" })).toBeNull();

  view.setProps({
    chat: chatWith({
      messages: [user],
      run: settled({ status: "failed", error: "Sample", outcome: "failed", reason: "provider" }),
    }),
  });
  expect(status().textContent).toBe("Something went wrong");
  expect(status().classList.contains("thread-failed")).toBe(true);
  expect(screen.queryByText("Sample")).toBeNull();
  expect(screen.queryByText("Reply failed")).toBeNull();

  view.setProps({
    chat: chatWith({
      messages: [user, reply],
      run: settled({ outcome: "incomplete", reason: "budget_exhausted" }),
    }),
  });
  expect(status().textContent).toBe("Step limit reached");
  expect(screen.getByText("The sample notes are sorted.")).toBeTruthy();

  // A reply that said nothing leaves no bubble: the run's line says how it ended.
  view.setProps({
    chat: chatWith({
      messages: [user, { ...reply, blocks: [] }],
      run: settled({ outcome: "incomplete", reason: "empty_answer" }),
    }),
  });
  expect(status().textContent).toBe("Ended without a reply");
  expect(screen.queryByRole("article", { name: "Archive's message" })).toBeNull();
  expect(screen.queryByText(/Checked/)).toBeNull();

  // Nor does one that holds only the bot's tool calls: no empty bubble above the run's line.
  view.setProps({
    chat: chatWith({
      messages: [
        user,
        {
          ...reply,
          blocks: [
            { kind: "tool", id: "tool-read", name: "page_read", callId: "c1", status: "stopped" },
          ],
        },
      ],
      run: settled({ status: "failed", outcome: "failed", reason: "provider" }),
    }),
  });
  expect(status().textContent).toBe("Something went wrong");
  expect(screen.queryByRole("article", { name: "Archive's message" })).toBeNull();

  // A result that speaks for itself, or a run from before outcomes, adds nothing.
  view.setProps({
    chat: chatWith({
      messages: [user, reply],
      run: settled({ outcome: "achieved", reason: "reply" }),
    }),
  });
  expect(screen.queryByRole("status")).toBeNull();
  view.setProps({ chat: chatWith({ messages: [user, reply], run: settled({}) }) });
  expect(screen.queryByRole("status")).toBeNull();

  // A question on screen is the state: only readers who cannot see it hear the wait.
  const asks: Message = {
    ...reply,
    blocks: [
      {
        kind: "question",
        id: "question-sample",
        question: "Which notes first?",
        options: [{ label: "Oldest" }, { label: "Newest" }],
      },
    ],
  };
  view.setProps({
    chat: chatWith({
      messages: [user, asks],
      run: settled({ outcome: "awaiting_input", reason: "question" }),
    }),
  });
  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(status().textContent).toBe("Waiting for you");
  expect(status().classList.contains("sr-only")).toBe(true);

  // A human check leaves no card: the wait is the run's own visible line.
  view.setProps({
    chat: chatWith({
      messages: [user, reply],
      run: settled({ outcome: "awaiting_input", reason: "human_check" }),
    }),
  });
  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(status().textContent).toBe("Waiting for you");
  expect(status().classList.contains("sr-only")).toBe(false);

  // A workflow card says how its run ended on its own line.
  view.setProps({
    chat: chatWith({
      messages: [
        user,
        {
          ...reply,
          blocks: [
            {
              kind: "workflow",
              id: "research",
              title: "acme.example",
              status: "stopped",
              phases: [],
            },
          ],
        },
      ],
      run: settled({ outcome: "incomplete", reason: "unverified" }),
    }),
  });
  expect(screen.queryByText("Not verified")).toBeNull();
  expect(document.querySelector(".thread-stopped, .thread-failed")).toBeNull();

  // A reply after a failed call is not a success: its line says so where everyone sees it.
  view.setProps({
    chat: chatWith({
      messages: [
        user,
        {
          ...reply,
          blocks: [
            { kind: "tool", id: "tool-shell", name: "shell", callId: "c1", status: "error" },
            { kind: "text", id: "t-after", text: "The sample notes are sorted." },
          ],
        },
      ],
      run: settled({ outcome: "incomplete", reason: "unverified" }),
    }),
  });
  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(status().textContent).toBe("Not verified");
  expect(status().classList.contains("sr-only")).toBe(false);
  expect(screen.queryByText("Done")).toBeNull();

  // A card whose phases ran to their end says nothing of a run that ended short (no brief
  // presented, or the step limit): the run's line does, and the card never says done.
  const ranThrough = (outcome: Pick<Run, "outcome" | "reason">) =>
    chatWith({
      messages: [
        user,
        {
          ...reply,
          blocks: [
            {
              kind: "workflow",
              id: "research",
              title: "acme.example",
              status: "done",
              phases: [],
            },
            { kind: "text", id: "t-after", text: "I read the site." },
          ],
        },
      ],
      run: settled(outcome),
    });
  view.setProps({ chat: ranThrough({ outcome: "incomplete", reason: "unverified" }) });
  expect(status().textContent).toBe("Not verified");
  expect(screen.getByRole("button", { name: /, workflow, incomplete/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /, workflow, done/ })).toBeNull();
  view.setProps({ chat: ranThrough({ outcome: "incomplete", reason: "budget_exhausted" }) });
  expect(status().textContent).toBe("Step limit reached");
  // An achieved run's card speaks for it.
  view.setProps({ chat: ranThrough({ outcome: "achieved", reason: "check" }) });
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: /, workflow, done/ })).toBeTruthy();
});

test("a stopped reply counts the actions that finished and were interrupted", () => {
  const stopped: Run = {
    id: "sample-run",
    status: "cancelled",
    outcome: "stopped",
    reason: "owner_stop",
    stopRequestedAt: user.createdAt,
    createdAt: user.createdAt,
  };
  const tool = (id: string, status: "complete" | "error" | "stopped"): MessageBlock => ({
    kind: "tool",
    id,
    name: "shell",
    callId: `call-${id}`,
    status,
  });
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({
      messages: [
        user,
        {
          ...reply,
          blocks: [
            ...reply.blocks,
            tool("t1", "complete"),
            tool("t2", "error"),
            tool("t3", "stopped"),
          ],
        },
      ],
      run: stopped,
    }),
  });
  const status = () => screen.getByRole("status");
  expect(status().textContent).toBe("Stopped · 2 finished, 1 interrupted");
  expect(status().getAttribute("data-outcome")).toBe("stopped");
  // A stopped run is over: nothing offers to pick it up again.
  expect(screen.queryByRole("button", { name: /Resume|Continue/ })).toBeNull();
  expect(screen.queryByText(/Resume|Continue/)).toBeNull();

  view.setProps({
    chat: chatWith({
      messages: [user, { ...reply, blocks: [...reply.blocks, tool("t3", "stopped")] }],
      run: stopped,
    }),
  });
  expect(status().textContent).toBe("Stopped · 1 interrupted");

  view.setProps({
    chat: chatWith({
      messages: [user, { ...reply, blocks: [...reply.blocks, tool("t1", "complete")] }],
      run: stopped,
    }),
  });
  expect(status().textContent).toBe("Stopped · 1 finished");

  // Counts come only from this run's own reply; with no tool calls the line is the bare word.
  view.setProps({
    chat: chatWith({
      messages: [
        user,
        { ...reply, runId: "older-run", blocks: [...reply.blocks, tool("t1", "complete")] },
      ],
      run: stopped,
    }),
  });
  expect(status().textContent).toBe("Stopped");
  expect(screen.queryByRole("button", { name: /Resume|Continue/ })).toBeNull();
});

test("a schedule's instruction reads Scheduled with its time, never as sent or read by the owner", () => {
  const scheduled: Message = { ...user, scheduleId: "sample-schedule" };
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [scheduled, reply],
        run: { id: "sample-run", status: "cancelled", createdAt: user.createdAt },
      })}
    />
  ));

  expect(screen.queryByRole("article", { name: "Your message" })).toBeNull();
  const instruction = screen.getByRole("article", { name: "Scheduled message" });
  expect(instruction.querySelector(".msg-author > strong")?.textContent).toBe("Schedule");
  expect(instruction.querySelector(".msg-bubble")?.textContent).toBe("Sort these sample notes.");
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    new Date(scheduled.createdAt),
  );
  expect(instruction.querySelector(".msg-meta")?.textContent).toBe(`Scheduled · ${time}`);
  expect(instruction.querySelector(".msg-time")?.getAttribute("datetime")).toBe(
    scheduled.createdAt,
  );
  // The reply follows as usual; the instruction claims neither delivery nor the run's state.
  expect(screen.getByRole("article", { name: "Archive's message" })).toBeTruthy();
  expect(screen.queryByText("Read")).toBeNull();
  expect(screen.queryByText("Sent")).toBeNull();
  expect(within(instruction).queryByText("Stopped")).toBeNull();
});

test("a scheduled check with nothing to say leaves one muted line, no bubbles, and the last word where it was", () => {
  const asking: Message = {
    ...reply,
    blocks: [
      {
        kind: "question",
        id: "q-1",
        question: "Which notes first?",
        options: [{ label: "Oldest" }, { label: "Newest" }],
      },
    ],
  };
  const instruction: Message = {
    ...user,
    id: "quiet-instruction",
    seq: 3,
    runId: "quiet-run",
    scheduleId: "sample-schedule",
    outcome: "nothing_due",
    createdAt: "2026-10-04T09:00:00.000Z",
  };
  const quiet: Message = {
    ...reply,
    id: "quiet-reply",
    seq: 4,
    runId: "quiet-run",
    // The sentence an older client shows stays out of sight here.
    blocks: [{ kind: "text", text: "Nothing due. No model or computer used." }],
    outcome: "nothing_due",
    createdAt: "2026-10-04T09:00:01.000Z",
  };
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [user, asking, instruction, quiet],
        run: { id: "quiet-run", status: "done", createdAt: quiet.createdAt },
      })}
      onAnswer={vi.fn(async () => true)}
    />
  ));
  expect(screen.queryByRole("article", { name: "Scheduled message" })).toBeNull();
  expect(screen.queryByText("Nothing due. No model or computer used.")).toBeNull();
  expect(screen.getAllByRole("article")).toHaveLength(2);
  const line = document.querySelector(".thread-quiet");
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    new Date(quiet.createdAt),
  );
  expect(line?.textContent).toBe(`Checked · ${time}`);
  expect(line?.querySelector("time")?.getAttribute("datetime")).toBe(quiet.createdAt);
  expect(line?.getAttribute("data-outcome")).toBe("nothing_due");
  // The occurrence began a new day: its label still shows, once.
  expect(document.querySelectorAll(".thread-day")).toHaveLength(2);
  // The question before it is still the conversation's last word, so it is still open.
  expect(document.querySelector<HTMLElement>(".question-card")?.dataset.state).toBe("open");
  expect(screen.getByRole("radio", { name: "Oldest" }).getAttribute("aria-disabled")).not.toBe(
    "true",
  );
});

test("new messages follow the bottom, respect scrolling up, and resume when the reader returns", () => {
  vi.useFakeTimers();
  const chat = chatWith({ messages: [user] });
  const { setProps } = renderWithProps(ChatThread, { bot, chat });
  const scroller = screen.getByRole("log");
  let height = 1_000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });

  settle();
  scroller.scrollTop = 600;
  fireEvent.scroll(scroller);
  height = 1_200;
  setProps({ chat: { ...chat, messages: [...chat.messages, reply] } });
  expect(scroller.scrollTop).toBe(1_200);

  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  height = 1_400;
  setProps({
    chat: { ...chat, messages: [...chat.messages, reply, { ...reply, id: "second-reply" }] },
  });
  expect(scroller.scrollTop).toBe(200);

  scroller.scrollTop = 1_000;
  fireEvent.scroll(scroller);
  height = 1_600;
  setProps({
    chat: { ...chat, messages: [...chat.messages, reply, { ...reply, id: "third-reply" }] },
  });
  expect(scroller.scrollTop).toBe(1_600);

  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  setProps({ bot: { ...bot, id: "another-bot" }, chat });
  expect(scroller.scrollTop).toBe(1_600);
});

test("a scroll right after the transcript moved itself is not the reader leaving", () => {
  vi.useFakeTimers();
  const chat = chatWith({ messages: [user] });
  const { setProps } = renderWithProps(ChatThread, { bot, chat });
  const scroller = screen.getByRole("log");
  let height = 1_000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });

  // The browser settles a programmatic scroll with events of its own, within the gate.
  vi.advanceTimersByTime(100);
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
  height = 1_200;
  setProps({ chat: { ...chat, messages: [...chat.messages, reply] } });
  expect(scroller.scrollTop).toBe(1_200);

  // Past the gate the same gesture is the reader's.
  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(screen.getByRole("button", { name: "Return to latest message" })).toBeTruthy();
  height = 1_400;
  setProps({
    chat: { ...chat, messages: [...chat.messages, reply, { ...reply, id: "second-reply" }] },
  });
  expect(scroller.scrollTop).toBe(200);

  // Reaching the end again counts at once, gate or not.
  scroller.scrollTop = 1_000;
  fireEvent.scroll(scroller);
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
});

test("Latest returns focus to the transcript and resumes following without jumping while reading", () => {
  vi.useFakeTimers();
  const chat = chatWith({
    messages: [user],
    run: { id: "sample-run", status: "running", createdAt: user.createdAt },
  });
  const { setProps } = renderWithProps(ChatThread, { bot, chat });
  const scroller = screen.getByRole("log");
  let height = 1_000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  const latest = screen.getByRole("button", { name: "Return to latest message" });
  expect(latest.getAttribute("aria-controls")).toBe(scroller.id);

  height = 1_200;
  setProps({
    chat: {
      ...chat,
      messages: [...chat.messages, reply],
      run: { ...chat.run!, status: "done" },
    },
  });
  expect(scroller.scrollTop).toBe(200);
  latest.focus();
  fireEvent.click(latest);
  expect(scroller.scrollTop).toBe(1_200);
  expect(document.activeElement).toBe(scroller);
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();

  height = 1_400;
  setProps({
    chat: {
      ...chat,
      messages: [...chat.messages, reply, { ...reply, id: "next-reply" }],
      run: { ...chat.run!, status: "done" },
    },
  });
  expect(scroller.scrollTop).toBe(1_400);
  settle();
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(screen.getByRole("button", { name: "Return to latest message" })).toBeTruthy();
  setProps({ bot: { ...bot, id: "another-bot" }, chat });
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
});

test("pane resizing and transcript reflow keep the latest message visible unless the reader scrolls up", () => {
  vi.useFakeTimers();
  const observe = vi.fn();
  const disconnect = vi.fn();
  let resize: (target: Element) => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observe;
      disconnect = disconnect;
      unobserve = vi.fn();

      constructor(callback: ResizeObserverCallback) {
        resize = (target) => callback([{ target } as ResizeObserverEntry], this);
      }
    },
  );
  const chat = chatWith({ messages: [user, reply] });
  const { unmount } = render(() => <ChatThread bot={bot} chat={chat} />);
  const scroller = screen.getByRole("log");
  const content = scroller.querySelector(".thread-content");
  if (!content) throw new Error("The conversation must have a transcript.");

  // Model real scroll clamping: the full-width conversation initially fits.
  let scrollHeight = 500;
  let clientHeight = 563;
  let scrollTop = 0;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => scrollHeight },
    clientHeight: { get: () => clientHeight },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight));
      },
    },
  });
  expect(observe).toHaveBeenCalledTimes(2);
  expect(observe).toHaveBeenCalledWith(scroller);
  expect(observe).toHaveBeenCalledWith(content);
  resize(scroller);
  expect(scroller.scrollTop).toBe(0);

  // A computer pane narrows the chat; the same messages now wrap below the fold.
  scrollHeight = 734;
  resize(scroller);
  expect(scroller.scrollTop).toBe(171);

  // Further content reflow also follows the bottom without a new chat snapshot.
  scrollHeight = 1_100;
  resize(content);
  expect(scroller.scrollTop).toBe(537);

  settle();
  scroller.scrollTop = 100;
  fireEvent.scroll(scroller);
  scrollHeight = 1_300;
  clientHeight = 480;
  resize(scroller);
  resize(content);
  expect(scroller.scrollTop).toBe(100);

  // Returning to the end opts back into following future layout changes.
  scroller.scrollTop = 820;
  fireEvent.scroll(scroller);
  scrollHeight = 1_400;
  resize(content);
  expect(scroller.scrollTop).toBe(920);
  clientHeight = 600;
  resize(scroller);
  expect(scroller.scrollTop).toBe(800);

  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

test("the reader's own scroll counts even while streaming re-pins faster than the gate", () => {
  vi.useFakeTimers();
  let resize: () => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();

      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this);
      }
    },
  );
  const chat = chatWith({
    messages: [user, reply],
    run: { id: "sample-run", status: "running", createdAt: user.createdAt },
  });
  render(() => <ChatThread bot={bot} chat={chat} />);
  const scroller = screen.getByRole("log");
  let height = 1_000;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });

  // Streamed text grows the transcript every frame; each growth re-pins.
  height = 1_016;
  resize();
  vi.advanceTimersByTime(16);
  height = 1_032;
  resize();
  expect(scroller.scrollTop).toBe(1_032);

  // 16 ms later the reader wheels up: theirs, however fresh the last pin.
  vi.advanceTimersByTime(16);
  fireEvent.wheel(scroller, { deltaY: -120 });
  scroller.scrollTop = 200;
  fireEvent.scroll(scroller);
  expect(screen.getByRole("button", { name: "Return to latest message" })).toBeTruthy();

  // The next growth frame leaves them where they are.
  vi.advanceTimersByTime(16);
  height = 1_048;
  resize();
  expect(scroller.scrollTop).toBe(200);

  // Without a gesture, a scroll inside the gate is still the browser settling.
  fireEvent.click(screen.getByRole("button", { name: "Return to latest message" }));
  expect(scroller.scrollTop).toBe(1_048);
  vi.advanceTimersByTime(16);
  scroller.scrollTop = 900;
  fireEvent.scroll(scroller);
  expect(screen.queryByRole("button", { name: "Return to latest message" })).toBeNull();
  height = 1_064;
  resize();
  expect(scroller.scrollTop).toBe(1_064);
});

const asked: QuestionBlock = {
  kind: "question",
  id: "question-start",
  question: "Where should we start?",
  options: [
    { label: "Quick summary", description: "A short overview" },
    { label: "Deep dive", description: "Every detail, with sources" },
    { label: "Just the steps" },
  ],
  recommended: 0,
};
const asking: Message = {
  ...reply,
  blocks: [
    { kind: "text", id: "text-happy", text: "Happy to help.", status: "done" },
    { kind: "tool", id: "tool-ask", name: "ask", callId: "call-ask", status: "complete" },
    asked,
  ],
};
const askingRun = { id: "sample-run", status: "done" as const, createdAt: user.createdAt };

test("a question shows after the bot's words, in block order, and answers through the thread", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const onAnswer = vi.fn(async () => true);
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({ messages: [user, asking], run: askingRun })}
      onAnswer={onAnswer}
    />
  ));
  const message = screen.getByRole("article", { name: "Archive's message" });
  const body = message.querySelector(".msg-body") as HTMLElement;
  expect([...body.children].map((child) => child.className)).toEqual([
    "msg-author",
    "msg-bubble",
    "question-card",
    "msg-footer",
  ]);
  // The question ends the reply without a working line or a delivery label on the owner's message.
  expect(message.querySelector(".chat-activity")).toBeNull();
  expect(
    within(screen.getByRole("article", { name: "Your message" })).queryByText(/^(Read|Sent)$/),
  ).toBeNull();

  const group = within(message).getByRole("radiogroup", { name: "Where should we start?" });
  fireEvent.click(within(group).getByRole("radio", { name: "Deep dive" }));
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith(asking.id, asked.id, { selected: [1] });

  fireEvent.click(within(message).getByRole("button", { name: "Copy response" }));
  await flush(2);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(
    "Happy to help.\nWhere should we start?\n1. Quick summary (recommended) — A short overview\n2. Deep dive — Every detail, with sources\n3. Just the steps",
  );
});

test("the owner's own answer or request in the card answers through the thread too", () => {
  const onAnswer = vi.fn(async () => true);
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({ messages: [user, asking], run: askingRun })}
      onAnswer={onAnswer}
    />
  ));
  const own = screen.getByRole("textbox", { name: "Your own answer or request" });
  fireEvent.input(own, { target: { value: " Only the risks " } });
  fireEvent.keyDown(own, { key: "Enter" });
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith(asking.id, asked.id, {
    selected: [],
    text: "Only the risks",
  });
});

test("while the reply that asks is still settling, its question shows open but waits", () => {
  const onAnswer = vi.fn(async () => true);
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({
      messages: [user, asking],
      run: { ...askingRun, status: "running" },
    }),
    onAnswer,
  });
  const message = screen.getByRole("article", { name: "Archive's message" });
  expect(message.querySelector(".chat-activity")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  const option = () => screen.getByRole("radio", { name: "Deep dive" });
  expect(option().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(option());
  expect(onAnswer).not.toHaveBeenCalled();

  view.setProps({ chat: chatWith({ messages: [user, asking], run: askingRun }) });
  expect(option().getAttribute("aria-disabled")).toBeNull();
});

test("a question passes once the conversation moves on, and shows its pick once answered", () => {
  const next: Message = {
    ...user,
    id: "message-next",
    seq: 3,
    runId: "next-run",
    blocks: [{ kind: "text", text: "Actually, never mind." }],
  };
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({ messages: [user, asking, next] }),
    onAnswer: vi.fn(async () => true),
  });
  const card = () => document.querySelector<HTMLElement>(".question-card");
  expect(card()?.dataset.state).toBe("passed");
  expect(screen.queryByRole("radio")).toBeNull();

  const answered: Message = {
    ...asking,
    blocks: [asking.blocks[0]!, asking.blocks[1]!, { ...asked, answer: { selected: [0] } }],
  };
  view.setProps({ chat: chatWith({ messages: [user, answered, next] }) });
  expect(card()?.dataset.state).toBe("answered");
  expect(screen.getByRole("radio", { name: "Quick summary" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(screen.getAllByRole("radio")).toHaveLength(1);

  // Answered in the owner's own words, the card keeps the words of the message that answered it.
  const ownWords: Message = { ...asking, blocks: [{ ...asked, answer: { selected: [] } }] };
  view.setProps({ chat: chatWith({ messages: [user, ownWords, next] }) });
  expect(screen.queryByRole("radio")).toBeNull();
  expect(card()?.querySelector(".question-own-words")?.textContent).toBe("Actually, never mind.");

  // A reply that only asks still shows its question, open while it is the last word.
  const bare: Message = { ...asking, blocks: [asked] };
  view.setProps({ chat: chatWith({ messages: [user, bare], run: askingRun }) });
  expect(card()?.dataset.state).toBe("open");
  expect(screen.getAllByRole("radio")).toHaveLength(3);
});

test("without an answer handler a question shows, but only the composer can answer it", () => {
  render(() => (
    <ChatThread bot={bot} chat={chatWith({ messages: [user, asking], run: askingRun })} />
  ));
  expect(screen.getByRole("radio", { name: "Deep dive" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});

const intro: Message = {
  id: "message-intro",
  seq: 1,
  role: "bot",
  blocks: introductionBlocks(bot),
  createdAt: "2026-10-03T12:00:00.000Z",
};
const greeting = botIntroduction(bot).text;

test("a bot created moments ago types first, then its introduction arrives, its question after", () => {
  vi.useFakeTimers();
  const onIntroRevealed = vi.fn();
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({ messages: [intro] })}
      onAnswer={vi.fn(async () => true)}
      revealIntro
      onIntroRevealed={onIntroRevealed}
    />
  ));
  const message = screen.getByRole("article", { name: "Archive's message" });
  // Only the live line, from the first paint: no words, question or time yet.
  expect(within(message).getByRole("status").textContent).toBe("Typing");
  expect(message.querySelector(".msg-bubble, .question-card, .msg-footer")).toBeNull();
  vi.advanceTimersByTime(INTRO_TYPING_MS - 1);
  expect(message.querySelector(".msg-bubble")).toBeNull();
  expect(onIntroRevealed).not.toHaveBeenCalled();

  vi.advanceTimersByTime(1);
  expect(within(message).queryByRole("status")).toBeNull();
  expect(message.querySelector(".msg-bubble")?.textContent).toBe(greeting);
  expect(
    within(message).getByRole("radiogroup", { name: "What would you most like help with?" }),
  ).toBeTruthy();
  // It enters as it arrives; the styles stagger the question a beat behind the words.
  expect(message.hasAttribute("data-arriving")).toBe(true);
  expect(onIntroRevealed).toHaveBeenCalledOnce();
});

test("without the marker, or under reduced motion, the introduction is simply there", () => {
  const onIntroRevealed = vi.fn();
  const view = render(() => <ChatThread bot={bot} chat={chatWith({ messages: [intro] })} />);
  expect(screen.getByRole("article").querySelector(".msg-bubble")?.textContent).toBe(greeting);
  expect(screen.getByRole("article").hasAttribute("data-arriving")).toBe(false);
  expect(screen.queryByRole("status")).toBeNull();
  view.unmount();

  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
  }));
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({ messages: [intro] })}
      revealIntro
      onIntroRevealed={onIntroRevealed}
    />
  ));
  expect(screen.getByRole("article").querySelector(".msg-bubble")?.textContent).toBe(greeting);
  expect(screen.queryByRole("status")).toBeNull();
  // Nothing to play: the reveal is spent at once.
  expect(onIntroRevealed).toHaveBeenCalledOnce();
});

test("a chat that already moved on reveals nothing, and a reveal left midway is spent", () => {
  vi.useFakeTimers();
  const onIntroRevealed = vi.fn();
  const answer: Message = { ...user, seq: 2 };
  const moved = render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({ messages: [intro, answer] })}
      revealIntro
      onIntroRevealed={onIntroRevealed}
    />
  ));
  expect(screen.getByRole("article", { name: "Archive's message" }).textContent).toContain(
    greeting,
  );
  expect(onIntroRevealed).toHaveBeenCalledOnce();
  moved.unmount();

  const left = render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({ messages: [intro] })}
      revealIntro
      onIntroRevealed={onIntroRevealed}
    />
  ));
  expect(screen.getByRole("status").textContent).toBe("Typing");
  left.unmount();
  expect(onIntroRevealed).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(INTRO_TYPING_MS);
  expect(onIntroRevealed).toHaveBeenCalledTimes(2);
});

test("the owner's own answer while it types brings the introduction in at once", () => {
  vi.useFakeTimers();
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({ messages: [intro] }),
    revealIntro: true,
  });
  expect(screen.getByRole("status").textContent).toBe("Typing");
  view.setProps({ chat: chatWith({ messages: [intro, { ...user, seq: 2 }] }) });
  const message = screen.getByRole("article", { name: "Archive's message" });
  expect(message.querySelector(".msg-bubble")?.textContent).toBe(greeting);
  expect(within(message).queryByRole("status")).toBeNull();
});

test("the introduction's reveal belongs to its bot: back from another bot, it is simply there", () => {
  vi.useFakeTimers();
  const other: Bot = { ...bot, id: "other-bot", name: "Field" };
  const introChat = chatWith({ messages: [intro] });
  const otherChat = chatWith({ messages: [user, reply] });
  const view = renderWithProps(ChatThread, {
    bot,
    chat: introChat,
    revealIntro: true,
    onIntroRevealed: vi.fn(),
  });
  const introduction = () => screen.getByRole("article", { name: "Archive's message" });
  vi.advanceTimersByTime(INTRO_TYPING_MS);
  expect(introduction().hasAttribute("data-arriving")).toBe(true);
  // Arriving, its question rises in with it.
  expect(introduction().querySelector(".question-card")?.hasAttribute("data-entering")).toBe(true);

  // The same thread shows the other bot, then this one again: no second entrance.
  view.setProps({ bot: other, chat: otherChat, revealIntro: false });
  view.setProps({ bot, chat: introChat });
  expect(introduction().hasAttribute("data-arriving")).toBe(false);
  expect(introduction().querySelector(".question-card")?.hasAttribute("data-entering")).toBe(false);
  expect(within(introduction()).queryByRole("status")).toBeNull();
});

test("left while it types, the introduction never types again when its bot comes back", () => {
  vi.useFakeTimers();
  const other: Bot = { ...bot, id: "other-bot", name: "Field" };
  const introChat = chatWith({ messages: [intro] });
  const onIntroRevealed = vi.fn();
  const view = renderWithProps(ChatThread, {
    bot,
    chat: introChat,
    revealIntro: true,
    onIntroRevealed,
  });
  expect(screen.getByRole("status").textContent).toBe("Typing");
  view.setProps({ bot: other, chat: chatWith({ messages: [user, reply] }), revealIntro: false });
  expect(onIntroRevealed).toHaveBeenCalledOnce();
  view.setProps({ bot, chat: introChat });
  const introduction = screen.getByRole("article", { name: "Archive's message" });
  expect(introduction.querySelector(".msg-bubble")?.textContent).toBe(greeting);
  expect(introduction.hasAttribute("data-arriving")).toBe(false);
  expect(screen.queryByRole("status")).toBeNull();
  vi.advanceTimersByTime(INTRO_TYPING_MS);
  expect(onIntroRevealed).toHaveBeenCalledOnce();
});

const siteMessage: Message = {
  id: "message-site",
  seq: 3,
  role: "user",
  blocks: [{ kind: "site", id: "site", url: "https://acme.example/" }],
  runId: "research-run",
  createdAt: "2026-10-03T12:05:00.000Z",
};
const readingSite: WorkflowBlock = {
  kind: "workflow",
  id: "research",
  title: "acme.example",
  status: "running",
  phases: [
    {
      ...WORKFLOW_SITE_PHASE,
      status: "running",
      steps: [
        { ...WORKFLOW_SITEMAP_STEP, status: "done", durationMs: 500 },
        { id: "home", label: "/", status: "running" },
      ],
    },
    { ...WORKFLOW_BRIEF_PHASE, status: "pending", steps: [] },
  ],
};
const readSite: WorkflowBlock = {
  ...readingSite,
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
        { id: "pricing", label: "/pricing", status: "done", durationMs: 1_100 },
      ],
    },
    {
      ...WORKFLOW_BRIEF_PHASE,
      status: "done",
      durationMs: 60_000,
      steps: [{ id: "write", label: "Writing the brief", status: "done", durationMs: 30_000 }],
    },
  ],
};
const research = (blocks: MessageBlock[]): Message => ({
  id: "message-research",
  seq: 4,
  role: "bot",
  runId: "research-run",
  blocks,
  createdAt: "2026-10-03T12:05:01.000Z",
});
const researchRun = (status: Run["status"]): Run => ({
  id: "research-run",
  status,
  createdAt: siteMessage.createdAt,
});

test("the owner's website is a chip: a secure address links out, a plain one shows on hover, and copy takes the whole address", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({ messages: [siteMessage], run: researchRun("running") }),
  });
  const bubble = () => screen.getByRole("article", { name: "Your message" });
  const link = within(bubble()).getByRole("link", { name: "acme.example" });
  expect(link.getAttribute("href")).toBe("https://acme.example/");
  expect(link.getAttribute("title")).toBe("https://acme.example/");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  expect(link.classList.contains("msg-bubble")).toBe(true);
  expect(bubble().querySelector(".msg-text")).toBeNull();
  // The URL remains copyable without delivery or run labels attached to the owner's message.
  expect(within(bubble()).queryByText(/^(Sent|Read|Replying)$/)).toBeNull();
  fireEvent.click(within(bubble()).getByRole("button", { name: "Copy message" }));
  await flush(2);
  expect(writeText).toHaveBeenCalledExactlyOnceWith("https://acme.example/");

  view.setProps({
    chat: chatWith({
      messages: [
        {
          ...siteMessage,
          blocks: [{ kind: "site", id: "site", url: "http://example.com/pricing" }],
        },
      ],
    }),
  });
  expect(within(bubble()).queryByRole("link")).toBeNull();
  const chip = bubble().querySelector(".msg-site");
  expect(chip?.tagName).toBe("SPAN");
  expect(chip?.getAttribute("title")).toBe("http://example.com/pricing");
  expect(chip?.textContent).toBe("example.com/pricing");
});

test("a long site address ends in an ellipsis inside its chip, while the link and its title keep it whole", () => {
  const url = `https://acme.example/${"pricing/".repeat(40)}`;
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [{ ...siteMessage, blocks: [{ kind: "site", id: "site", url }] }],
      })}
    />
  ));
  const link = screen.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.getAttribute("title")).toBe(url);
  // The host and path sit in their own span, the one that clips.
  expect(link.querySelector(".msg-site-host")?.textContent).toBe(url.slice("https://".length));
  expect(chatStyles).toMatch(/\.msg-site \{[^}]*max-inline-size: 100%;[^}]*overflow: hidden;/);
  expect(chatStyles).toMatch(
    /\.msg-site-host \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/,
  );
});

test("a research reply shows its work as a card: no separate status line, and no narration while the run is active", () => {
  const liveReply = research([
    readingSite,
    { kind: "text", id: "t1", text: "Let me look at the site.", status: "done" },
    { kind: "tool", id: "k1", name: "page_read", callId: "c1", status: "running" },
  ]);
  // The run claims its reply first; the card arrives with the first live block.
  const claimed = chatWith({ messages: [siteMessage, research([])], run: researchRun("running") });
  const view = renderWithProps(ChatThread, { bot, chat: claimed });
  const reply = screen.getByRole("article", { name: "Archive's message" });
  expect(within(reply).getByRole("status").textContent).toBe("Thinking");
  expect(reply.querySelector(".workflow-card")).toBeNull();
  view.setProps({
    chat: { ...claimed, live: { runId: "research-run", message: liveReply } },
  });
  const card = reply.querySelector<HTMLElement>(".workflow-card");
  expect(card).toBeTruthy();
  expect(card?.dataset.status).toBe("running");
  expect(card?.hasAttribute("data-entering")).toBe(true);
  // The card is the status: no separate line, and its activity is the one live word.
  expect(reply.querySelector(".chat-activity")).toBeNull();
  expect(within(reply).getAllByRole("status")).toHaveLength(1);
  expect(within(reply).getByRole("status").closest(".workflow-card")).toBe(card);
  expect(within(reply).getByRole("status").textContent).toBe("Reading pages");
  expect(
    within(reply).getByRole("button", { name: /^Reading acme\.example, workflow, running/ }),
  ).toBeTruthy();
  expect(reply.querySelector(".msg-bubble")).toBeNull();
  expect(screen.queryByText("Let me look at the site.")).toBeNull();
  expect(screen.queryByRole("article", { name: "Archive's response" })).toBeNull();
});

test("settled, a research reply's card sums up in one line and shows only the words after its last working tool", () => {
  const settledReply = research([
    readSite,
    { kind: "text", id: "t1", text: "Let me look at the site." },
    { kind: "tool", id: "k1", name: "page_read", callId: "c1", status: "complete" },
    { kind: "text", id: "t2", text: "Here is the brief." },
  ]);
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({ messages: [siteMessage, settledReply], run: researchRun("done") })}
    />
  ));
  const reply = screen.getByRole("article", { name: "Archive's message" });
  const card = reply.querySelector<HTMLElement>(".workflow-card");
  expect(card?.hasAttribute("data-entering")).toBe(false);
  expect(
    within(reply).getByRole("button", {
      name: "Read acme.example, workflow, done, 1 minute 12 seconds",
    }),
  ).toBeTruthy();
  expect(card?.querySelector(".workflow-caption")?.textContent).toBe("Research · 1m 12s");
  expect(card?.querySelector(".workflow-outcome")?.textContent).toBe("2 pages read");
  expect([...reply.querySelectorAll(".msg-bubble")].map((bubble) => bubble.textContent)).toEqual([
    "Here is the brief.",
  ]);
  expect(reply.querySelector(".chat-activity")).toBeNull();
  expect(within(reply).queryByRole("status")).toBeNull();
  const body = reply.querySelector(".msg-body") as HTMLElement;
  expect([...body.children].map((child) => child.className)).toEqual([
    "msg-author",
    "workflow-card",
    "msg-bubble",
    "msg-footer",
  ]);
  expect(
    within(screen.getByRole("article", { name: "Your message" })).queryByText(/^(Read|Sent)$/),
  ).toBeNull();
});

test("the card opens its workflow in the side pane, with the tokens of the reply's own run once it settles", () => {
  const settledReply = research([readSite, { kind: "text", id: "t2", text: "Here is the brief." }]);
  const view = renderWithProps(ReviewChatThread, {
    bot,
    chat: chatWith({ messages: [siteMessage, settledReply], run: researchRun("running") }),
  });
  const card = screen.getByRole("button", { name: /^Read acme\.example, workflow, done/ });
  fireEvent.click(card);
  const pane = screen.getByRole("dialog", { name: "Read acme.example" });
  expect(card.getAttribute("aria-expanded")).toBe("true");
  expect(within(pane).getByRole("button", { name: "Close workflow" })).toBeTruthy();
  const tiles = () =>
    [...pane.querySelectorAll(".workflow-stat")].map((tile) => tile.textContent).join(" · ");
  expect(tiles()).toBe("StatusDone · Time1m 12s · Pages2 · Steps1");
  view.setProps({
    chat: chatWith({
      messages: [siteMessage, settledReply],
      run: { ...researchRun("done"), tokens: 12_400 },
    }),
  });
  expect(tiles()).toBe("StatusDone · Time1m 12s · Pages2 · Steps1 · Tokens12.4k");
  // Another run's tokens are not this reply's.
  view.setProps({
    chat: chatWith({
      messages: [siteMessage, settledReply],
      run: { ...researchRun("done"), id: "later-run", tokens: 99_000 },
    }),
  });
  expect(tiles()).toBe("StatusDone · Time1m 12s · Pages2 · Steps1");
});

test("a research reply that carries the brief offers it on its card while the brief waits, opening the brief's own document", () => {
  const withBrief = research([
    readSite,
    { kind: "text", id: "t2", text: "Here is the brief." },
    MARKETING_BRIEF,
  ]);
  const view = renderWithProps(ReviewChatThread, {
    bot,
    chat: chatWith({ messages: [siteMessage, withBrief], run: researchRun("done") }),
    onMarketingResponse: async () => true,
  });
  const card = () => document.querySelector<HTMLElement>(".workflow-card") as HTMLElement;
  expect(card().querySelector(".workflow-outcome")?.textContent).toBe(
    "2 pages readProduct brief v1",
  );
  fireEvent.click(within(card()).getByRole("button", { name: "Product brief v1" }));
  // The brief's own document, not the workflow.
  expect(screen.getByRole("dialog", { name: "Product brief" })).toBeTruthy();
  expect(
    within(card())
      .getByRole("button", { name: /^Read acme\.example, workflow/ })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));

  // The owner moved on: the brief has passed, and the card still opens it.
  view.setProps({
    chat: chatWith({
      messages: [siteMessage, withBrief, { ...user, id: "message-later", seq: 5 }],
      run: researchRun("done"),
    }),
  });
  expect(card().querySelector(".workflow-outcome")?.textContent).toBe(
    "2 pages readProduct brief v1",
  );
});

test("a research run that failed or stopped says so on its card alone, and Try again hands the site back", () => {
  const onRetryResearch = vi.fn();
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({
      messages: [siteMessage, research([{ ...readingSite, status: "failed" }])],
      run: { ...researchRun("failed"), error: "Sample" },
    }),
    onRetryResearch,
  });
  expect(screen.queryByText("Something went wrong")).toBeNull();
  expect(screen.queryByText("Sample")).toBeNull();
  // The workflow card carries its failure; the owner's chip has no delivery or run labels.
  const chip = within(screen.getByRole("article", { name: "Your message" }));
  expect(chip.queryByText(/^(Read|Sent|Reply failed)$/)).toBeNull();
  expect(
    screen.getByRole("button", { name: "Stopped before the brief, workflow, failed" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetryResearch).toHaveBeenCalledExactlyOnceWith("https://acme.example/");

  view.setProps({
    chat: chatWith({
      messages: [siteMessage, research([{ ...readingSite, status: "stopped" }])],
      run: researchRun("cancelled"),
    }),
  });
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: "Stopped, workflow, stopped" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

  // Without a handler the card stands alone; an ordinary failed run still gets its line.
  view.setProps({ onRetryResearch: undefined });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  view.setProps({
    chat: chatWith({
      messages: [user],
      run: { id: "sample-run", status: "failed", createdAt: user.createdAt },
    }),
  });
  expect(screen.getByText("Something went wrong")).toBeTruthy();
});

test("a card still running after its run ended renders as stopped", () => {
  render(() => (
    <ChatThread
      bot={bot}
      chat={chatWith({
        messages: [siteMessage, research([readingSite])],
        run: { ...researchRun("failed"), error: "Sample" },
      })}
    />
  ));
  const card = document.querySelector<HTMLElement>(".workflow-card");
  expect(card?.dataset.status).toBe("stopped");
  expect(screen.getByRole("button", { name: "Stopped, workflow, stopped" })).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText("Something went wrong")).toBeNull();
});

test("Try again belongs to the latest reply while nothing runs, and says when its send failed", async () => {
  const failed = research([{ ...readingSite, status: "failed" }]);
  const later: Message = {
    ...user,
    id: "message-later",
    seq: 5,
    runId: "later-run",
    createdAt: "2026-10-03T12:06:00.000Z",
  };
  const onRetryResearch = vi.fn().mockRejectedValue(new Error("Chat is not ready."));
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({
      messages: [siteMessage, failed, later],
      run: { id: "later-run", status: "running", createdAt: later.createdAt },
    }),
    onRetryResearch,
  });
  // The owner moved on: the old card is history, with nothing to try.
  expect(screen.getByRole("button", { name: /^Stopped before the brief/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

  view.setProps({
    chat: chatWith({
      messages: [siteMessage, failed],
      run: { ...researchRun("failed"), error: "Sample" },
    }),
  });
  const retry = screen.getByRole("button", { name: "Try again" });
  fireEvent.click(retry);
  expect(onRetryResearch).toHaveBeenCalledExactlyOnceWith("https://acme.example/");
  // One send at a time; a second click while it is in flight sends nothing.
  expect(retry.hasAttribute("disabled")).toBe(true);
  fireEvent.click(retry);
  expect(onRetryResearch).toHaveBeenCalledOnce();
  await flush(2);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t send. Try again.");
  expect(retry.hasAttribute("disabled")).toBe(false);
  expect(screen.queryByText("Chat is not ready.")).toBeNull();
});

test("a research run that starts in the open chat opens its workflow beside it without taking focus; history does not", () => {
  // The review layout's own observer reports its width; the thread's observers watch other nodes.
  let resize: (width: number) => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (!target.classList.contains("marketing-review-layout")) return;
        resize = (width) =>
          this.callback(
            [{ target, contentRect: { width } } as unknown as ResizeObserverEntry],
            {} as ResizeObserver,
          );
      }
      disconnect() {}
    },
  );
  const claimed = chatWith({ messages: [siteMessage, research([])], run: researchRun("running") });
  const view = renderWithProps(ReviewChatThread, { bot, chat: claimed });
  resize(1100);
  const log = screen.getByRole("log");
  log.focus();
  expect(screen.queryByRole("complementary")).toBeNull();

  view.setProps({
    chat: { ...claimed, live: { runId: "research-run", message: research([readingSite]) } },
  });
  const pane = screen.getByRole("complementary", { name: "Reading acme.example" });
  expect(within(pane).getByRole("button", { name: "Close workflow" })).toBeTruthy();
  expect(document.activeElement).toBe(log);
  expect(
    screen
      .getByRole("button", { name: /^Reading acme\.example, workflow/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  // The work settles: the same pane follows it.
  view.setProps({
    chat: {
      ...claimed,
      live: {
        runId: "research-run",
        message: research([readSite]),
      },
    },
  });
  expect(screen.getByRole("complementary", { name: "Read acme.example" })).toBe(pane);
  view.unmount();

  // The same reply loaded with the conversation sits still.
  render(() => (
    <ReviewChatThread
      bot={bot}
      chat={chatWith({
        messages: [siteMessage, research([readingSite])],
        run: researchRun("running"),
      })}
    />
  ));
  resize(1100);
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("a card leaving with its live copy, mid-run, closes its pane without reading a block that is gone", () => {
  // Mid-run the stored reply is still the empty shell; the card lives in the live copy.
  const claimed = chatWith({ messages: [siteMessage, research([])], run: researchRun("running") });
  const working: BotChat = {
    ...claimed,
    live: { runId: "research-run", message: research([readingSite]) },
  };
  const view = renderWithProps(ReviewChatThread, { bot, chat: working });
  fireEvent.click(screen.getByRole("button", { name: /^Reading acme\.example, workflow/ }));
  expect(screen.getByRole("dialog", { name: "Reading acme.example" })).toBeTruthy();
  // Another conversation takes the thread: the reply's row goes, and its card with it.
  expect(() => view.setProps({ chat: chatWith({ messages: [user] }) })).not.toThrow();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector(".workflow-card")).toBeNull();
});

test("a scheduled app request stays actionable across later work, while an ordinary request is passed", async () => {
  const request: Message = {
    ...reply,
    id: "scheduled-request",
    seq: 2,
    runId: "scheduled-run",
    blocks: [
      {
        kind: "app",
        id: "signin-card",
        appId: "linkedin",
        reason: "Read campaign results.",
        task: {
          scheduleId: "scheduled-slot",
          runId: "scheduled-run",
          fingerprint: "slot-fingerprint",
        },
      },
    ],
  };
  const source: Message = {
    ...user,
    id: "schedule-owner",
    seq: 1,
    runId: "scheduled-run",
    scheduleId: "scheduled-slot",
  };
  const onOpenApp = vi.fn(async () => true);
  const view = renderWithProps(ReviewChatThread, {
    bot,
    chat: chatWith({ messages: [source, request, { ...user, seq: 3 }] }),
    onOpenApp,
    onAppResponse: vi.fn(async () => true),
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await flush(3);
  expect(onOpenApp).toHaveBeenCalledExactlyOnceWith(request.id, "signin-card");
  view.setProps({
    chat: chatWith({
      messages: [
        source,
        {
          ...request,
          blocks: [
            {
              kind: "app",
              id: "ordinary-card",
              appId: "linkedin",
              reason: "Read campaign results.",
            },
          ],
        },
        { ...user, seq: 3 },
      ],
    }),
  });
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(screen.getByText("Earlier request")).toBeTruthy();
});

test("a reply that stopped to ask says Waiting for you once, out of sight, for readers who cannot see the card", () => {
  const view = renderWithProps(ChatThread, {
    bot,
    chat: chatWith({ messages: [user, asking], run: { ...askingRun, status: "running" } }),
  });
  // Still settling: nothing is said yet.
  expect(screen.queryByRole("status")).toBeNull();
  view.setProps({ chat: chatWith({ messages: [user, asking], run: askingRun }) });
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("Waiting for you");
  expect(status.classList.contains("sr-only")).toBe(true);
  // The card itself is unchanged: its question is the state on screen.
  expect(screen.getByRole("radio", { name: "Deep dive" })).toBeTruthy();

  // Answered, the wait is over.
  const answered: Message = {
    ...asking,
    blocks: asking.blocks.map((block) =>
      block.kind === "question" ? { ...block, answer: { selected: [1] } } : block,
    ),
  };
  view.setProps({ chat: chatWith({ messages: [user, answered], run: askingRun }) });
  expect(screen.queryByRole("status")).toBeNull();
});
