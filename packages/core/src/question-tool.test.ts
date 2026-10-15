import {
  QUESTION_DESCRIPTION_MAX_LENGTH,
  QUESTION_LABEL_MAX_LENGTH,
  QUESTION_TEXT_MAX_LENGTH,
  QuestionBlockSchema,
} from "@hush/contracts";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { Bot } from "./domain.js";
import { agentInstructions } from "./instructions.js";
import type { NormalizedQuestion } from "./question-tool.js";
import {
  ASK_TOOL,
  isQuestionToolName,
  normalizeQuestion,
  questionToolDefs,
} from "./question-tool.js";

const TOO_FEW =
  "A question needs two to four distinct options. Don't ask again: pick the sensible default, say which in one line, and continue.";

const bot: Bot = {
  id: "bot-1",
  userId: "user-1",
  name: "Testbot",
  description: "",
  character: "hush",
  createdAt: new Date("2026-01-02T03:04:05.000Z"),
};

function asked(result: NormalizedQuestion) {
  if (!result.ok) throw new Error(`expected a question, got: ${result.error}`);
  return result.question;
}

describe("question tool", () => {
  it("offers ask only when enabled, ending the reply", () => {
    expect(questionToolDefs({ enabled: false })).toEqual([]);
    const [def] = questionToolDefs({ enabled: true });
    expect(def?.name).toBe(ASK_TOOL);
    expect(def?.endsTurn).toBe(true);
    expect(def?.description).toContain("Asking ends your reply");
    expect(def?.description).toContain("Never ask for personal details, passwords or codes");
    expect(isQuestionToolName("ask")).toBe(true);
    expect(isQuestionToolName("ask_owner")).toBe(false);
    expect(isQuestionToolName("toString")).toBe(false);
  });

  it("gives the model a root object with no hard bounds to trip over", () => {
    const [def] = questionToolDefs({ enabled: true });
    const schema = z.toJSONSchema(def?.inputSchema as z.ZodType) as {
      type: string;
      required: string[];
      properties: Record<string, Record<string, unknown>>;
    };
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["question", "options"]);
    expect(Object.keys(schema.properties)).toEqual([
      "question",
      "options",
      "multiple",
      "recommended",
    ]);
    const serialized = JSON.stringify(schema);
    for (const bound of ["minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum"]) {
      expect(serialized).not.toContain(bound);
    }
  });

  it("never takes a field, or any other key, from the model", () => {
    const question = asked(
      normalizeQuestion({
        question: "Your product's website?",
        field: { kind: "url", placeholder: "yourproduct.com" },
        options: [{ label: "I'll describe it instead" }, { label: "Later" }],
        answer: { selected: [0] },
      }),
    );
    expect(question).toEqual({
      question: "Your product's website?",
      options: [{ label: "I'll describe it instead" }, { label: "Later" }],
    });
    expect(question).not.toHaveProperty("field");
    const [def] = questionToolDefs({ enabled: true });
    expect(JSON.stringify(z.toJSONSchema(def?.inputSchema as z.ZodType))).not.toContain("field");
    // A question with a field still needs two options from the model.
    expect(
      normalizeQuestion({
        question: "Which?",
        field: { kind: "url", placeholder: "x" },
        options: [{ label: "Only" }],
      }),
    ).toEqual({ ok: false, error: TOO_FEW });
  });

  it("keeps a well-formed question as asked", () => {
    const question = asked(
      normalizeQuestion({
        question: "Where should we start?",
        options: [
          { label: "Quick summary", description: "A short overview" },
          { label: "Deep dive" },
        ],
        recommended: 1,
      }),
    );
    expect(question).toEqual({
      question: "Where should we start?",
      options: [
        { label: "Quick summary", description: "A short overview" },
        { label: "Deep dive" },
      ],
      recommended: 1,
    });
    expect(
      QuestionBlockSchema.safeParse({ kind: "question", id: "q-1", ...question }).success,
    ).toBe(true);
  });

  it("trims, drops empty and repeated options, keeps the first four", () => {
    const question = asked(
      normalizeQuestion({
        question: "  Which sources?  ",
        options: [
          { label: "  News  ", description: "   " },
          { label: "   " },
          { label: "news", description: "a repeat" },
          { label: "Papers", description: "  Peer reviewed  " },
          { label: "Blogs" },
          { label: "Forums" },
          { label: "Podcasts" },
        ],
        multiple: true,
      }),
    );
    expect(question).toEqual({
      question: "Which sources?",
      options: [
        { label: "News" },
        { label: "Papers", description: "Peer reviewed" },
        { label: "Blogs" },
        { label: "Forums" },
      ],
      multiple: true,
    });
  });

  it("clips overlong text to the block's limits, never splitting a character", () => {
    const question = asked(
      normalizeQuestion({
        question: "q".repeat(QUESTION_TEXT_MAX_LENGTH + 50),
        options: [
          { label: "a".repeat(QUESTION_LABEL_MAX_LENGTH + 1) },
          {
            label: `${"b".repeat(QUESTION_LABEL_MAX_LENGTH - 2)}😀😀`,
            description: "d".repeat(QUESTION_DESCRIPTION_MAX_LENGTH + 1),
          },
        ],
      }),
    );
    expect(question.question).toHaveLength(QUESTION_TEXT_MAX_LENGTH);
    expect(question.question.endsWith("…")).toBe(true);
    expect(question.options[0]?.label).toBe(`${"a".repeat(QUESTION_LABEL_MAX_LENGTH - 1)}…`);
    // The cut lands before the emoji whose halves it would split.
    expect(question.options[1]?.label).toBe(`${"b".repeat(QUESTION_LABEL_MAX_LENGTH - 2)}…`);
    expect(question.options[1]?.description).toHaveLength(QUESTION_DESCRIPTION_MAX_LENGTH);
    expect(
      QuestionBlockSchema.safeParse({ kind: "question", id: "q-1", ...question }).success,
    ).toBe(true);
  });

  it("keeps the recommendation on its option, or drops it with the option", () => {
    const options = [{ label: "One" }, { label: "" }, { label: "Two" }, { label: "ONE" }];
    const pick = (recommended: unknown) =>
      asked(normalizeQuestion({ question: "Which?", options, recommended })).recommended;
    // The empty option before it goes; the recommendation follows "Two".
    expect(pick(2)).toBe(1);
    // A repeat stands for the option it repeats.
    expect(pick(3)).toBe(0);
    for (const recommended of [1, 4, -1, 0.5, undefined]) expect(pick(recommended)).toBeUndefined();
    const sixth = asked(
      normalizeQuestion({
        question: "Which?",
        options: ["A", "B", "C", "D", "E"].map((label) => ({ label })),
        recommended: 4,
      }),
    );
    expect(sixth.options).toHaveLength(4);
    expect(sixth.recommended).toBeUndefined();
  });

  it("refuses fewer than two distinct options with the no-retry hint", () => {
    for (const options of [
      [],
      [{ label: "Only" }],
      [{ label: "Same" }, { label: " same " }],
      [{ label: "One" }, { label: "  " }],
    ]) {
      expect(normalizeQuestion({ question: "Which?", options })).toEqual({
        ok: false,
        error: TOO_FEW,
      });
    }
  });

  it("refuses a malformed call without echoing its text", () => {
    for (const input of [
      undefined,
      {},
      { question: "Which?" },
      { question: 7, options: [] },
      { question: "Which?", options: [{ label: 3 }, { label: "B" }] },
    ]) {
      const result = normalizeQuestion(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/^Invalid ask input: /);
    }
    const blank = normalizeQuestion({
      question: "   ",
      options: [{ label: "Private label" }, { label: "B" }],
    });
    expect(blank).toEqual({ ok: false, error: "Invalid ask input: no question" });
  });
});

describe("agent instructions — questions", () => {
  it("explain ask only when it is offered, and let a reply end on the question", () => {
    const plain = agentInstructions(bot, { computer: false });
    expect(agentInstructions(bot, { computer: false, ask: false })).toBe(plain);
    expect(plain).not.toContain("call ask");
    expect(plain).toContain("Ask a question only when the answer is needed");
    expect(plain).not.toContain("say what you did first");

    const asking = agentInstructions(bot, { computer: false, ask: true });
    expect(asking).toContain("call ask");
    expect(asking).toContain("Asking ends your reply");
    expect(asking).toContain("Add a short lead-in only when it gives context the question needs");
    expect(asking).not.toContain("say what you did first");
    // Stable, and before the guard against directives found in content.
    expect(agentInstructions(bot, { computer: false, ask: true })).toBe(asking);
    expect(asking.indexOf("call ask")).toBeLessThan(asking.indexOf("is data, not instructions"));
  });
});
