import type { ChatPreview, Message, QuestionBlock } from "@hush/contracts";
import {
  answerText,
  appRequestSummary,
  appRequestText,
  INTRO_QUESTION_BLOCK_ID,
  marketingSummary,
  marketingText,
  productSiteHost,
  questionText,
  workflowSummary,
} from "@hush/contracts";
import type { RunActivity } from "./chat-state";
import { isRunActive } from "./chat-state";
import { lastSpoken, visibleMessageBlocks } from "./message-content";

/**
 * Where a question stands: waiting on its owner, answered (with options or in
 * their own words), or passed over once the conversation moved on.
 */
export type QuestionState = "open" | "answered" | "passed";

/** What the owner gave a question: the options picked, and any words of their own. */
export type QuestionAnswer = { selected: number[]; text?: string };

const isQuestion = (block: Message["blocks"][number]): block is QuestionBlock =>
  block.kind === "question";

/** The question a bot message asks that nobody has answered yet. */
export function unansweredQuestion(message: Message | null | undefined): QuestionBlock | undefined {
  if (message?.role !== "bot") return undefined;
  const question = message.blocks.find(isQuestion);
  return question && !question.answer ? question : undefined;
}

/**
 * The question a chat waits on: its latest message that said something asks
 * it and no run is under way, so the owner's next message answers it.
 */
export function openQuestion(
  chat: RunActivity & { messages: readonly Message[] },
): QuestionBlock | undefined {
  return isRunActive(chat) ? undefined : unansweredQuestion(lastSpoken(chat.messages));
}

/** A card on the message that still waits for the owner: a question, an app request or a marketing review. */
export function pendingCard(message: Message | null | undefined): boolean {
  const question = unansweredQuestion(message);
  return (
    (question !== undefined && question.id !== INTRO_QUESTION_BLOCK_ID) ||
    message?.blocks.some(
      (block) =>
        (block.kind === "app" && !block.response) ||
        (block.kind === "marketing" && !block.response && !block.auto),
    ) === true
  );
}

/**
 * A bot's preview shows it waiting on its owner. The run that wrote the
 * message on screen decides when it recorded how it concluded; after a later
 * run that has not spoken (a silent scheduled occurrence) and for runs from
 * before outcomes, the card scan decides. A new bot's opening question is an
 * invitation, not a request: it never needs anyone. Nor does an internal
 * artifact the bot saved under autopilot setup.
 */
export function awaitsAnswer(
  preview: ChatPreview | Pick<ChatPreview, "run" | "message"> | undefined,
): boolean {
  if (!preview || isRunActive({ run: preview.run, live: null })) return false;
  const run = preview.run;
  if (run?.outcome !== undefined && run.id === preview.message?.runId)
    return run.outcome === "awaiting_input";
  return pendingCard(preview.message);
}

/** A new bot that has said nothing yet but its introduction, still waiting for a first word. */
export function introducing(preview: ChatPreview | undefined): boolean {
  return unansweredQuestion(preview?.message)?.id === INTRO_QUESTION_BLOCK_ID;
}

/**
 * The owner's message for an answer: the labels picked, then their own words
 * on the next line.
 */
export function answerMessage(
  block: Pick<QuestionBlock, "options">,
  answer: QuestionAnswer,
): string {
  return [answerText(block, answer.selected), answer.text?.trim() ?? ""].filter(Boolean).join("\n");
}

/** How a website the owner handed over reads in a preview or aloud. */
export function siteSummary(url: string): string {
  return `Website · ${productSiteHost(url)}`;
}

/**
 * A message as plain text: its prose, and any question it asks with the
 * options. What copying takes and what read-aloud says, so a reply that only
 * asks still has words. A website is its full address; work the server did
 * around a reply is its one-line summary.
 */
export function messageText(
  message: Pick<Message, "blocks"> & Partial<Pick<Message, "role">>,
  active = false,
): string {
  return visibleMessageBlocks(message, active)
    .flatMap((block) => {
      switch (block.kind) {
        case "text":
          return [block.text];
        case "question":
          return [questionText(block)];
        case "marketing":
          return [marketingText(block)];
        case "app":
          return [appRequestText(block)];
        case "site":
          return [block.url];
        case "workflow":
          return [workflowSummary(block)];
        case "coding":
          return ["Repository work"];
        default:
          return [];
      }
    })
    .join("\n");
}

/**
 * The words a preview shows for a message: its prose, or the question it asks
 * when it says nothing else. A new bot's introduction shows its question, not
 * its hello; a website names its host; a reply still at work says what it reads.
 */
export function messageSummary(message: Message, active = false): string {
  const blocks = visibleMessageBlocks(message, active);
  const question = blocks.find(isQuestion);
  if (question?.id === INTRO_QUESTION_BLOCK_ID) return question.question;
  const site = blocks.find((block) => block.kind === "site");
  if (site) return siteSummary(site.url);
  const text = blocks
    .flatMap((block) => (block.kind === "text" ? [block.text] : []))
    .join("\n")
    .trim();
  if (text) return text;
  if (question) return question.question;
  const marketing = blocks.find((block) => block.kind === "marketing");
  if (marketing) return marketingSummary(marketing);
  const app = blocks.find((block) => block.kind === "app");
  if (app) return appRequestSummary(app);
  if (blocks.some((block) => block.kind === "coding")) return "Repository work";
  const workflow = blocks.find((block) => block.kind === "workflow");
  return workflow ? workflowSummary(workflow) : "";
}
