import type { ChatPreview, Message, QuestionBlock } from "@hush/contracts";
import { answerText, INTRO_QUESTION_BLOCK_ID, questionText } from "@hush/contracts";
import type { RunActivity } from "./chat-state";
import { isRunActive } from "./chat-state";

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
 * The question a chat waits on: its latest message asks it and no run is
 * under way, so the owner's next message answers it.
 */
export function openQuestion(
  chat: RunActivity & { messages: readonly Message[] },
): QuestionBlock | undefined {
  return isRunActive(chat) ? undefined : unansweredQuestion(chat.messages.at(-1));
}

/**
 * A bot's preview shows it waiting on its owner's answer. A new bot's opening
 * question is an invitation, not a request: it never needs anyone.
 */
export function awaitsAnswer(preview: ChatPreview | undefined): boolean {
  if (!preview || isRunActive({ run: preview.run, live: null })) return false;
  const question = unansweredQuestion(preview.message);
  return question !== undefined && question.id !== INTRO_QUESTION_BLOCK_ID;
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

/**
 * A message as plain text: its prose, and any question it asks with the
 * options. What copying takes and what read-aloud says, so a reply that only
 * asks still has words.
 */
export function messageText(message: Pick<Message, "blocks">): string {
  return message.blocks
    .flatMap((block) =>
      block.kind === "text" ? [block.text] : block.kind === "question" ? [questionText(block)] : [],
    )
    .join("\n");
}

/**
 * The words a preview shows for a message: its prose, or the question it asks
 * when it says nothing else. A new bot's introduction shows its question, not
 * its hello.
 */
export function messageSummary(message: Message): string {
  const question = message.blocks.find(isQuestion);
  if (question?.id === INTRO_QUESTION_BLOCK_ID) return question.question;
  const text = message.blocks
    .flatMap((block) => (block.kind === "text" ? [block.text] : []))
    .join("\n")
    .trim();
  return text || (question?.question ?? "");
}
