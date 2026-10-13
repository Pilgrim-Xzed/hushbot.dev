import { describe, expect, it } from "vitest";
import { MessageBlockSchema, QuestionBlockSchema } from "./chat.js";
import { BOT_CHARACTERS, BOT_NAME_MAX_LENGTH } from "./domain.js";
import {
  answerText,
  botIntroduction,
  INTRO_QUESTION_BLOCK_ID,
  INTRO_TEXT_BLOCK_ID,
  introductionBlocks,
  questionText,
} from "./intro.js";

const introQuestion = {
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
    { label: "Documents and notes", description: "Draft, edit and organize pages in your spaces" },
    {
      label: "Reminders and monitoring",
      description: "Check on things on a schedule and report back",
    },
  ],
};
const capabilities =
  "I work on my own private computer, so I can take real work off your plate, whether that's research, documents, your inbox and calendar, or keeping an eye on things for you.";

describe("bot introduction", () => {
  it.each([
    ["hush", "Hush", "Hi, I'm Hush. Glad to be here."],
    ["lens", "Lens", "Hi, I'm Lens. Happy to dig in."],
    ["scout", "Scout", "Hi, I'm Scout! Ready to explore."],
    ["patch", "Patch", "Hi, I'm Patch. Let's get things done."],
  ] as const)(
    "greets in the %s look's tone, then says what it can do",
    (character, name, opener) => {
      expect(botIntroduction({ name, character })).toEqual({
        text: `${opener} ${capabilities}`,
        question: introQuestion,
      });
    },
  );

  it("uses the bot's own name and covers every look", () => {
    for (const character of BOT_CHARACTERS) {
      const { text, question } = botIntroduction({ name: "Ada", character });
      expect(text).toMatch(/^Hi, I'm Ada[.!] \S/);
      expect(text.endsWith(`. ${capabilities}`) || text.endsWith(`! ${capabilities}`)).toBe(true);
      expect(question).toEqual(introQuestion);
    }
  });

  it("asks one single-choice question, suggesting nothing, that fits the block bounds", () => {
    for (const character of BOT_CHARACTERS) {
      const { question } = botIntroduction({ name: "a".repeat(BOT_NAME_MAX_LENGTH), character });
      const block = { kind: "question", id: INTRO_QUESTION_BLOCK_ID, ...question };
      expect(QuestionBlockSchema.parse(block)).toEqual(block);
      expect(question.multiple).toBeUndefined();
      expect(question.recommended).toBeUndefined();
    }
  });

  it("is the bot's first message: the greeting, then the open question", () => {
    const blocks = introductionBlocks({ name: "Scout", character: "scout" });
    expect(blocks).toEqual([
      {
        kind: "text",
        id: INTRO_TEXT_BLOCK_ID,
        text: `Hi, I'm Scout! Ready to explore. ${capabilities}`,
        status: "done",
      },
      { kind: "question", id: INTRO_QUESTION_BLOCK_ID, ...introQuestion },
    ]);
    expect(MessageBlockSchema.array().parse(blocks)).toEqual(blocks);
    expect(blocks[1].answer).toBeUndefined();
  });

  it("builds fresh blocks each time, so answering one never changes the template", () => {
    const first = introductionBlocks({ name: "Scout", character: "scout" });
    first[1].answer = { selected: [0] };
    first[1].options[0] = { label: "Changed" };
    expect(introductionBlocks({ name: "Scout", character: "scout" })[1]).toEqual({
      kind: "question",
      id: INTRO_QUESTION_BLOCK_ID,
      ...introQuestion,
    });
  });

  it("asks a CMO's owner for the product's website, with one way to skip", () => {
    const cmo = botIntroduction({ name: "Ada", character: "lens", templateId: "cmo" });
    expect(cmo).toEqual({
      text: "Hi, I'm Ada. Show me the product and I'll read the site, write our brief, and bring it to you for review.",
      question: {
        question: "Your product's website?",
        field: { kind: "url", placeholder: "yourproduct.com" },
        options: [{ label: "I'll describe it instead", description: "No site, or it's private" }],
      },
    });
    const blocks = introductionBlocks({ name: "Ada", character: "lens", templateId: "cmo" });
    expect(blocks[1].id).toBe(INTRO_QUESTION_BLOCK_ID);
    expect(MessageBlockSchema.array().parse(blocks)).toEqual(blocks);
    expect(cmo.question.multiple).toBeUndefined();
    expect(cmo.question.recommended).toBeUndefined();
  });
});

describe("answerText", () => {
  const { question } = botIntroduction({ name: "Scout", character: "scout" });

  it("sends the picked option's label as the owner's message", () => {
    expect(answerText(question, [2])).toBe("Documents and notes");
  });

  it("joins several picks in option order", () => {
    expect(answerText(question, [3, 0])).toBe("Research and summaries, Reminders and monitoring");
  });

  it("ignores repeated picks and indexes that name no option", () => {
    expect(answerText(question, [1, 1, 9, -1])).toBe("Email, calendar and messages");
    expect(answerText(question, [])).toBe("");
  });
});

describe("questionText", () => {
  it("lists the numbered options under the question", () => {
    expect(questionText(botIntroduction({ name: "Scout", character: "scout" }).question)).toBe(
      [
        "What would you most like help with?",
        "1. Research and summaries — Search the web and bring back the key points",
        "2. Email, calendar and messages — Sort your inbox, plan your day and draft replies",
        "3. Documents and notes — Draft, edit and organize pages in your spaces",
        "4. Reminders and monitoring — Check on things on a schedule and report back",
      ].join("\n"),
    );
  });

  it("marks the recommended option", () => {
    expect(
      questionText({
        question: "Which format?",
        options: [{ label: "Summary", description: "Short" }, { label: "Deep dive" }],
        recommended: 1,
      }),
    ).toBe("Which format?\n1. Summary — Short\n2. Deep dive (recommended)");
  });

  it("leaves out descriptions and the mark when there are none", () => {
    expect(
      questionText({
        question: "Which format?",
        options: [{ label: "Summary" }, { label: "Deep dive", description: "" }],
      }),
    ).toBe("Which format?\n1. Summary\n2. Deep dive");
  });

  it("puts a field where its row sits: under the question, before the options", () => {
    expect(
      questionText(botIntroduction({ name: "Ada", character: "hush", templateId: "cmo" }).question),
    ).toBe(
      [
        "Your product's website?",
        "(a website address)",
        "1. I'll describe it instead — No site, or it's private",
      ].join("\n"),
    );
  });
});
