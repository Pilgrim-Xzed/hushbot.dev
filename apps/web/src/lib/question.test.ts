import type {
  AppRequestBlock,
  ChatPreview,
  MarketingBlock,
  Message,
  QuestionBlock,
  Run,
  WorkflowBlock,
} from "@hush/contracts";
import {
  BOT_CONTROL,
  INTRO_QUESTION_BLOCK_ID,
  introductionBlocks,
  WORKFLOW_SITE_PHASE,
  WORKFLOW_SITEMAP_STEP,
} from "@hush/contracts";
import { expect, test } from "vitest";
import { MARKETING_BRIEF, MARKETING_DRAFTS } from "../test-marketing";
import {
  answerMessage,
  awaitsAnswer,
  introducing,
  messageSummary,
  messageText,
  openQuestion,
  pendingCard,
  unansweredQuestion,
} from "./question";

const QUESTION: QuestionBlock = {
  kind: "question",
  id: "question-start",
  question: "Where should we start?",
  options: [{ label: "Quick summary" }, { label: "Deep dive" }],
};
const asking: Message = {
  id: "message-asking",
  seq: 2,
  role: "bot",
  blocks: [{ kind: "text", text: "Happy to help." }, QUESTION],
  runId: "run-asking",
  createdAt: "2026-10-05T08:00:00.000Z",
};
const answer: Message = {
  id: "message-answer",
  seq: 3,
  role: "user",
  blocks: [{ kind: "text", text: "Deep dive" }],
  runId: "run-next",
  createdAt: "2026-10-05T08:01:00.000Z",
};
const done: Run = { id: "run-asking", status: "done", createdAt: asking.createdAt };
const running: Run = { ...done, status: "running" };

test("coding cards retain a readable preview without exposing task identifiers", () => {
  const message: Message = {
    ...asking,
    blocks: [{ kind: "coding", id: "coding-card", taskId: "sample-task" }],
  };
  expect(messageSummary(message)).toBe("Repository work");
  expect(messageText(message)).toBe("Repository work");
  // A saved task reference alone does not imply the task needs an answer.
  expect(awaitsAnswer({ botId: "sample-bot", message, run: done, control: BOT_CONTROL })).toBe(
    false,
  );
});

test("marketing cards survive copy, voice, preview and waiting-state fallbacks", () => {
  const message: Message = { ...asking, blocks: [MARKETING_DRAFTS] };
  expect(messageText(message)).toContain("Launch from one shared brief.");
  expect(messageSummary(message)).toBe("2 drafts to review");
  expect(awaitsAnswer({ botId: "test-cmo", message, run: done, control: BOT_CONTROL })).toBe(true);
  expect(awaitsAnswer({ botId: "test-cmo", message, run: running, control: BOT_CONTROL })).toBe(
    false,
  );
  expect(messageSummary({ ...asking, blocks: [MARKETING_BRIEF] })).toBe("Product brief to review");
});

test("a card the bot decided as it showed it never waits on its owner", () => {
  const decided: MarketingBlock = {
    ...MARKETING_BRIEF,
    auto: {
      by: "autopilot",
      at: "2026-10-12T08:00:00.000Z",
      page: { spaceId: "sample-space", pageId: "sample-brief", revision: 1 },
    },
  };
  const message: Message = { ...asking, blocks: [decided] };
  expect(awaitsAnswer({ botId: "test-cmo", message, run: done, control: BOT_CONTROL })).toBe(false);
  // Beside a card that does wait, the preview still waits.
  const both: Message = { ...asking, blocks: [decided, MARKETING_DRAFTS] };
  expect(awaitsAnswer({ botId: "test-cmo", message: both, run: done, control: BOT_CONTROL })).toBe(
    true,
  );
});

test("a bot message's question waits until it carries an answer, picked or not", () => {
  expect(unansweredQuestion(asking)).toBe(QUESTION);
  expect(
    unansweredQuestion({ ...asking, blocks: [{ ...QUESTION, answer: { selected: [] } }] }),
  ).toBeUndefined();
  expect(unansweredQuestion({ ...asking, role: "user" })).toBeUndefined();
  expect(
    unansweredQuestion({ ...asking, blocks: [{ kind: "text", text: "Done." }] }),
  ).toBeUndefined();
  expect(unansweredQuestion(null)).toBeUndefined();
});

test("a chat's question is open only while it is the last word and nothing runs", () => {
  expect(openQuestion({ messages: [asking], run: done, live: null })).toBe(QUESTION);
  expect(openQuestion({ messages: [asking], run: null, live: null })).toBe(QUESTION);
  expect(openQuestion({ messages: [asking], run: running, live: null })).toBeUndefined();
  expect(
    openQuestion({ messages: [asking], run: null, live: { runId: "run-asking", message: asking } }),
  ).toBeUndefined();
  expect(openQuestion({ messages: [asking, answer], run: done, live: null })).toBeUndefined();
  expect(openQuestion({ messages: [], run: null, live: null })).toBeUndefined();
  // A silent scheduled occurrence since said nothing: the question is still the last word.
  const quiet: Message[] = [
    { ...answer, id: "quiet-instruction", seq: 8, scheduleId: "daily", outcome: "nothing_due" },
    { ...asking, id: "quiet-reply", seq: 9, blocks: [], outcome: "nothing_due" },
  ];
  expect(openQuestion({ messages: [asking, ...quiet], run: done, live: null })).toBe(QUESTION);
});

test("a chat's run and latest message wait on the owner the same way a preview does", () => {
  expect(awaitsAnswer({ run: done, message: asking })).toBe(true);
  expect(awaitsAnswer({ run: running, message: asking })).toBe(false);
  expect(awaitsAnswer({ run: null, message: null })).toBe(false);
  expect(awaitsAnswer(undefined)).toBe(false);
});

test("a preview waits on its owner the same way", () => {
  const preview = (overrides: Partial<ChatPreview>): ChatPreview => ({
    botId: "bot-asking",
    message: asking,
    run: done,
    control: BOT_CONTROL,
    ...overrides,
  });
  expect(awaitsAnswer(preview({}))).toBe(true);
  expect(awaitsAnswer(preview({ run: running }))).toBe(false);
  expect(awaitsAnswer(preview({ run: { ...done, status: "queued" } }))).toBe(false);
  expect(awaitsAnswer(preview({ message: answer }))).toBe(false);
  expect(awaitsAnswer(preview({ message: null }))).toBe(false);
  expect(awaitsAnswer(undefined)).toBe(false);
});

test("a message sums up as its prose, or the question it asks when it says nothing else", () => {
  expect(messageSummary(asking)).toBe("Happy to help.");
  expect(messageSummary({ ...asking, blocks: [{ kind: "text", text: "  " }, QUESTION] })).toBe(
    "Where should we start?",
  );
  expect(messageSummary({ ...asking, blocks: [] })).toBe("");
});

test("a message as plain text keeps its question, so a reply that only asks still has words", () => {
  expect(messageText(asking)).toBe(
    "Happy to help.\nWhere should we start?\n1. Quick summary\n2. Deep dive",
  );
  expect(messageText({ blocks: [QUESTION] })).toBe(
    "Where should we start?\n1. Quick summary\n2. Deep dive",
  );
  expect(messageText(answer)).toBe("Deep dive");
});

const intro: Message = {
  id: "message-intro",
  seq: 1,
  role: "bot",
  blocks: introductionBlocks({ name: "Scout", character: "scout" }),
  createdAt: "2026-10-05T07:00:00.000Z",
};

test("a new bot's opening question is an invitation: it never needs its owner", () => {
  const preview = (message: Message | null): ChatPreview => ({
    botId: "bot-new",
    message,
    run: null,
    control: BOT_CONTROL,
  });
  expect(unansweredQuestion(intro)?.id).toBe(INTRO_QUESTION_BLOCK_ID);
  expect(awaitsAnswer(preview(intro))).toBe(false);
  expect(introducing(preview(intro))).toBe(true);
  // Any other question still does.
  expect(awaitsAnswer(preview(asking))).toBe(true);
  expect(introducing(preview(asking))).toBe(false);
  expect(introducing(preview(null))).toBe(false);
  expect(introducing(undefined)).toBe(false);
});

const APP_REQUEST: AppRequestBlock = {
  kind: "app",
  id: "request-sample",
  appId: "linkedin",
  reason: "Read the sample campaign.",
};

test("a card still waits for its owner: a question, an app request or a review they decide", () => {
  expect(pendingCard(asking)).toBe(true);
  expect(pendingCard({ ...asking, blocks: [APP_REQUEST] })).toBe(true);
  expect(
    pendingCard({ ...asking, blocks: [{ ...APP_REQUEST, response: { action: "skip" } }] }),
  ).toBe(false);
  expect(pendingCard({ ...asking, blocks: [MARKETING_DRAFTS] })).toBe(true);
  expect(
    pendingCard({
      ...asking,
      blocks: [
        {
          ...MARKETING_BRIEF,
          auto: {
            by: "autopilot",
            at: asking.createdAt,
            page: { spaceId: "sample-space", pageId: "sample-brief", revision: 1 },
          },
        },
      ],
    }),
  ).toBe(false);
  // A new bot's opening question is an invitation.
  expect(pendingCard(intro)).toBe(false);
  expect(pendingCard({ ...asking, blocks: [{ kind: "text", text: "Read it all." }] })).toBe(false);
  expect(pendingCard(answer)).toBe(false);
  expect(pendingCard(null)).toBe(false);
  expect(pendingCard(undefined)).toBe(false);
});

test("the run that wrote the message decides from its outcome; otherwise the card scan does", () => {
  const said: Message = { ...asking, blocks: [{ kind: "text", text: "Solve the check for me." }] };
  // A scheduled human check: the reply has no card, its run's outcome says it waits.
  expect(
    awaitsAnswer({
      run: { ...done, outcome: "awaiting_input", reason: "human_check" },
      message: said,
    }),
  ).toBe(true);
  // A stopped run's open question no longer waits: the run says how it ended.
  expect(
    awaitsAnswer({ run: { ...done, outcome: "stopped", reason: "owner_stop" }, message: asking }),
  ).toBe(false);
  // A later run that has not spoken (a silent occurrence) leaves the card on screen to decide.
  const later: Run = {
    id: "run-later",
    status: "done",
    outcome: "achieved",
    reason: "silent",
    createdAt: answer.createdAt,
  };
  expect(awaitsAnswer({ run: later, message: asking })).toBe(true);
  expect(awaitsAnswer({ run: later, message: { ...asking, blocks: [APP_REQUEST] } })).toBe(true);
  // A run from before outcomes: the card scan decides.
  expect(awaitsAnswer({ run: done, message: asking })).toBe(true);
  // A coding card is judged by its own verdict, never as waiting.
  expect(
    awaitsAnswer({
      run: { ...done, outcome: "incomplete", reason: "unverified" },
      message: { ...asking, blocks: [{ kind: "coding", id: "coding-card", taskId: "sample" }] },
    }),
  ).toBe(false);
  // Nothing waits while a run is under way, whatever the last one recorded.
  expect(
    awaitsAnswer({
      run: { ...running, outcome: "awaiting_input", reason: "human_check" },
      message: said,
    }),
  ).toBe(false);
  expect(awaitsAnswer({ run: running, message: asking })).toBe(false);
});

test("a new bot's introduction sums up as its question, not its hello", () => {
  expect(messageSummary(intro)).toBe("What would you most like help with?");
});

test("an answer is the labels picked, then the owner's own words on the next line", () => {
  const several: QuestionBlock = {
    ...QUESTION,
    options: [...QUESTION.options, { label: "Just the steps" }],
  };
  expect(answerMessage(several, { selected: [2, 0] })).toBe("Quick summary, Just the steps");
  expect(answerMessage(several, { selected: [1], text: "  With sources  " })).toBe(
    "Deep dive\nWith sources",
  );
  expect(answerMessage(several, { selected: [], text: " Only the risks " })).toBe("Only the risks");
  expect(answerMessage(several, { selected: [], text: "   " })).toBe("");
});

const site: Message = {
  id: "message-site",
  seq: 4,
  role: "user",
  blocks: [{ kind: "site", id: "site", url: "https://acme.example/" }],
  runId: "run-research",
  createdAt: "2026-10-05T09:00:00.000Z",
};
const workflow: WorkflowBlock = {
  kind: "workflow",
  id: "research",
  title: "acme.example",
  status: "done",
  durationMs: 72_000,
  phases: [
    {
      ...WORKFLOW_SITE_PHASE,
      status: "done",
      steps: [
        { ...WORKFLOW_SITEMAP_STEP, status: "done" },
        { id: "home", label: "/", status: "done" },
        { id: "pricing", label: "/pricing", status: "done" },
      ],
    },
  ],
};
const research: Message = {
  id: "message-research",
  seq: 5,
  role: "bot",
  blocks: [workflow],
  runId: "run-research",
  createdAt: "2026-10-05T09:00:01.000Z",
};

test("a website is its full address for copy, and its host in a preview or aloud", () => {
  expect(messageText(site)).toBe("https://acme.example/");
  expect(messageSummary(site)).toBe("Website · acme.example");
  expect(
    messageSummary({
      ...site,
      blocks: [{ kind: "site", url: "https://example.com/pricing" }],
    }),
  ).toBe("Website · example.com/pricing");
});

test("work around a reply reads as its one-line summary where the reply has no words of its own", () => {
  expect(messageText(research)).toBe("Read acme.example · 2 pages · 1m 12s");
  expect(messageSummary(research)).toBe("Read acme.example · 2 pages · 1m 12s");
  const running: Message = {
    ...research,
    blocks: [
      { ...workflow, status: "running", durationMs: undefined },
      { kind: "text", text: "Reading…" },
    ],
  };
  expect(messageSummary(running, true)).toBe("Reading acme.example…");
  // Words after the work win, with the summary still in the copied text.
  const briefed: Message = {
    ...research,
    blocks: [workflow, { kind: "text", text: "Here is the brief." }],
  };
  expect(messageSummary(briefed)).toBe("Here is the brief.");
  expect(messageText(briefed)).toBe("Read acme.example · 2 pages · 1m 12s\nHere is the brief.");
});
