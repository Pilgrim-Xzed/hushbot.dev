import type { QuestionBlock, QuestionField, TextBlock } from "./chat.js";
import type { Bot, BotCharacter } from "./domain.js";

/** Fixed ids, so a client can tell a bot's introduction from the replies after it. */
export const INTRO_TEXT_BLOCK_ID = "intro";
export const INTRO_QUESTION_BLOCK_ID = "intro-question";

/** How each look says hello, in its own tone. */
const INTRO_OPENERS: Record<BotCharacter, (name: string) => string> = {
  hush: (name) => `Hi, I'm ${name}. Glad to be here.`,
  lens: (name) => `Hi, I'm ${name}. Happy to dig in.`,
  scout: (name) => `Hi, I'm ${name}! Ready to explore.`,
  patch: (name) => `Hi, I'm ${name}. Let's get things done.`,
};

/** What every bot can do, whatever its look. It never knows its owner's name. */
const INTRO_CAPABILITIES =
  "I work on my own private computer, so I can take real work off your plate, whether that's research, documents, your inbox and calendar, or keeping an eye on things for you.";

/**
 * How a new bot introduces itself. Built from this template, never from
 * client text: the server stores it as the bot's first message when the bot
 * is created, and its new chat opens on it.
 */
export function botIntroduction(bot: Pick<Bot, "name" | "character" | "templateId">): {
  text: string;
  question: Omit<QuestionBlock, "kind" | "id" | "answer">;
} {
  if (bot.templateId === "cmo") {
    return {
      text: `Hi, I'm ${bot.name}. Show me the product and I'll read the site, write our brief, and bring it to you for review.`,
      question: {
        question: "Your product's website?",
        field: { kind: "url", placeholder: "yourproduct.com" },
        options: [{ label: "I'll describe it instead", description: "No site, or it's private" }],
      },
    };
  }
  return {
    text: `${INTRO_OPENERS[bot.character](bot.name)} ${INTRO_CAPABILITIES}`,
    question: {
      question: "What would you most like help with?",
      options: [
        {
          label: "Research and summaries",
          description: "Search the web and bring back the key points",
        },
        {
          label: "Email, calendar and messages",
          description: "Sort your inbox, plan your day and draft replies",
        },
        {
          label: "Documents and notes",
          description: "Draft, edit and organize pages in your spaces",
        },
        {
          label: "Reminders and monitoring",
          description: "Check on things on a schedule and report back",
        },
      ],
    },
  };
}

/** The introduction as the bot's first message: its greeting, then the open question. */
export function introductionBlocks(
  bot: Pick<Bot, "name" | "character" | "templateId">,
): [TextBlock, QuestionBlock] {
  const { text, question } = botIntroduction(bot);
  return [
    { kind: "text", id: INTRO_TEXT_BLOCK_ID, text, status: "done" },
    { kind: "question", id: INTRO_QUESTION_BLOCK_ID, ...question },
  ];
}

/**
 * An option pick as the owner's message text: the chosen labels, in option
 * order. Indexes that name no option are ignored.
 */
export function answerText(
  block: Pick<QuestionBlock, "options">,
  selected: readonly number[],
): string {
  return block.options
    .filter((_, index) => selected.includes(index))
    .map((option) => option.label)
    .join(", ");
}

/** How a question's field reads as text, where the input would be. */
const FIELD_TEXT: Record<QuestionField["kind"], string> = { url: "(a website address)" };

/** A question as plain text, for the model's history and for copying. */
export function questionText(
  block: Pick<QuestionBlock, "question" | "options" | "recommended" | "field">,
): string {
  const field = block.field ? [FIELD_TEXT[block.field.kind]] : [];
  const options = block.options.map((option, index) => {
    const recommended = index === block.recommended ? " (recommended)" : "";
    const description = option.description ? ` — ${option.description}` : "";
    return `${index + 1}. ${option.label}${recommended}${description}`;
  });
  return [block.question, ...field, ...options].join("\n");
}
