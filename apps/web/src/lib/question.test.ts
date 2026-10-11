import type { ChatPreview, Message, QuestionBlock, Run } from "@hush/contracts";
import { BOT_CONTROL, INTRO_QUESTION_BLOCK_ID, introductionBlocks } from "@hush/contracts";
import { expect, test } from "vitest";
import {
  answerMessage,
  awaitsAnswer,
  introducing,
  messageSummary,
  messageText,
  openQuestion,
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
