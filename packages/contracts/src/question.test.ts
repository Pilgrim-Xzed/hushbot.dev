import { describe, expect, it } from "vitest";
import {
  LiveEventSchema,
  MessageBlockSchema,
  MessageSchema,
  QUESTION_DESCRIPTION_MAX_LENGTH,
  QUESTION_FIELD_OPTIONS_MIN,
  QUESTION_FIELD_PLACEHOLDER_MAX_LENGTH,
  QUESTION_LABEL_MAX_LENGTH,
  QUESTION_OPTIONS_MAX,
  QUESTION_OPTIONS_MIN,
  QUESTION_TEXT_MAX_LENGTH,
  QuestionBlockSchema,
  SendMessageInput,
} from "./chat.js";
import { PRODUCT_URL_MAX_LENGTH } from "./product-url.js";

const question = {
  kind: "question",
  id: "q1",
  question: "Which format?",
  options: [{ label: "Summary", description: "A short overview" }, { label: "Deep dive" }],
};

const options = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ label: `Option ${index + 1}` }));

describe("question blocks", () => {
  it("parses an open question and leaves unset choices absent", () => {
    expect(QuestionBlockSchema.parse(question)).toEqual(question);
    const full = {
      ...question,
      options: options(QUESTION_OPTIONS_MAX),
      multiple: true,
      recommended: QUESTION_OPTIONS_MAX - 1,
      answer: { selected: [0, 2] },
    };
    expect(QuestionBlockSchema.parse(full)).toEqual(full);
  });

  it("records an answer in the owner's own words as no options picked", () => {
    const answered = { ...question, answer: { selected: [] } };
    expect(QuestionBlockSchema.parse(answered)).toEqual(answered);
  });

  it("accepts text right up to each bound", () => {
    expect(
      QuestionBlockSchema.safeParse({
        ...question,
        question: "q".repeat(QUESTION_TEXT_MAX_LENGTH),
        options: [
          {
            label: "l".repeat(QUESTION_LABEL_MAX_LENGTH),
            description: "d".repeat(QUESTION_DESCRIPTION_MAX_LENGTH),
          },
          { label: "Other", description: "" },
        ],
      }).success,
    ).toBe(true);
  });

  it.each([
    ["a single option", { options: options(1) }],
    ["too many options", { options: options(QUESTION_OPTIONS_MAX + 1) }],
    ["no options", { options: [] }],
    ["missing options", { options: undefined }],
    ["a blank question", { question: "" }],
    ["an oversized question", { question: "q".repeat(QUESTION_TEXT_MAX_LENGTH + 1) }],
    ["a blank label", { options: [{ label: "" }, { label: "B" }] }],
    [
      "an oversized label",
      { options: [{ label: "l".repeat(QUESTION_LABEL_MAX_LENGTH + 1) }, { label: "B" }] },
    ],
    [
      "an oversized description",
      {
        options: [
          { label: "A", description: "d".repeat(QUESTION_DESCRIPTION_MAX_LENGTH + 1) },
          { label: "B" },
        ],
      },
    ],
    ["a blank id", { id: "" }],
    ["an oversized id", { id: "x".repeat(65) }],
    ["a missing id", { id: undefined }],
    ["a negative recommendation", { recommended: -1 }],
    ["a recommendation past the last option", { recommended: QUESTION_OPTIONS_MAX }],
    ["a fractional recommendation", { recommended: 0.5 }],
    ["a non-boolean multiple", { multiple: "yes" }],
    ["a pick past the last option", { answer: { selected: [QUESTION_OPTIONS_MAX] } }],
    ["a negative pick", { answer: { selected: [-1] } }],
    ["more picks than options", { answer: { selected: [0, 1, 2, 3, 0] } }],
    ["an answer without picks", { answer: {} }],
  ])("rejects %s", (_, change) => {
    expect(QuestionBlockSchema.safeParse({ ...question, ...change }).success).toBe(false);
  });

  it("is a message block that stores and streams like any other", () => {
    expect(MessageBlockSchema.parse(question)).toEqual(question);
    const message = {
      id: "m1",
      seq: 2,
      role: "bot",
      blocks: [{ kind: "text", id: "b1", text: "Found two ways.", status: "done" }, question],
      createdAt: "2026-01-02T03:04:05.000Z",
    };
    expect(MessageSchema.parse(message)).toEqual(message);
    const live = { type: "block.updated", runId: "r1", messageId: "m1", block: question };
    expect(LiveEventSchema.parse(live)).toEqual(live);
  });

  it("strips anything beyond the question, its options and the picked indexes", () => {
    expect(
      MessageBlockSchema.parse({
        ...question,
        status: "pending",
        allowCustom: true,
        options: [
          { label: "Summary", description: "A short overview", value: "s" },
          { label: "Deep dive" },
        ],
        answer: { selected: [1], custom: "In my own words" },
      }),
    ).toEqual({ ...question, answer: { selected: [1] } });
  });
});

describe("question fields", () => {
  const field = { kind: "url", placeholder: "yourproduct.com" };
  const asked = { ...question, question: "Your product's website?", field, options: options(1) };

  it("lets a question with a field offer a single option, where two are needed otherwise", () => {
    expect(QUESTION_FIELD_OPTIONS_MIN).toBe(1);
    expect(QUESTION_OPTIONS_MIN).toBe(2);
    expect(QuestionBlockSchema.parse(asked)).toEqual(asked);
    expect(MessageBlockSchema.parse(asked)).toEqual(asked);
    expect(QuestionBlockSchema.safeParse({ ...asked, field: undefined }).success).toBe(false);
    expect(QuestionBlockSchema.safeParse({ ...asked, options: [] }).success).toBe(false);
    expect(
      QuestionBlockSchema.safeParse({ ...asked, options: options(QUESTION_OPTIONS_MAX + 1) })
        .success,
    ).toBe(false);
    const full = { ...asked, options: options(QUESTION_OPTIONS_MAX) };
    expect(QuestionBlockSchema.parse(full)).toEqual(full);
  });

  it("names the reason a short question is refused without echoing it", () => {
    const result = QuestionBlockSchema.safeParse({ ...question, options: options(1) });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
      [["options"], "A question needs at least two options"],
    ]);
  });

  it("records a field answer like the owner's own words, and a skip as its option", () => {
    for (const selected of [[], [0]]) {
      const answered = { ...asked, answer: { selected } };
      expect(QuestionBlockSchema.parse(answered)).toEqual(answered);
    }
  });

  it("bounds the placeholder and knows only the url kind", () => {
    const placeholder = "p".repeat(QUESTION_FIELD_PLACEHOLDER_MAX_LENGTH);
    expect(QuestionBlockSchema.parse({ ...asked, field: { ...field, placeholder } }).field).toEqual(
      {
        ...field,
        placeholder,
      },
    );
    for (const bad of [
      { kind: "url", placeholder: `${placeholder}p` },
      { kind: "url" },
      { kind: "text", placeholder: "Anything" },
      { kind: "email", placeholder: "you@example.com" },
      "url",
    ]) {
      expect(QuestionBlockSchema.safeParse({ ...asked, field: bad }).success).toBe(false);
    }
  });

  it("keeps the field's kind and placeholder only", () => {
    expect(
      QuestionBlockSchema.parse({ ...asked, field: { ...field, value: "https://x.example" } })
        .field,
    ).toEqual(field);
  });
});

describe("SendMessageInput", () => {
  const send = { botId: "bot-1", text: "  Deep dive  ", clientNonce: "n1" };

  it("leaves answering absent on an ordinary message", () => {
    expect(SendMessageInput.parse(send)).toEqual({ ...send, text: "Deep dive" });
  });

  it("names the question it answers and the options picked, none for the owner's own words", () => {
    for (const selected of [[1], [0, 3], []]) {
      expect(SendMessageInput.parse({ ...send, answering: { blockId: "q1", selected } })).toEqual({
        ...send,
        text: "Deep dive",
        answering: { blockId: "q1", selected },
      });
    }
  });

  it("says whether the client shows questions, absent from clients that came before them", () => {
    expect(SendMessageInput.parse(send)).not.toHaveProperty("questions");
    expect(SendMessageInput.parse({ ...send, questions: true }).questions).toBe(true);
    expect(SendMessageInput.safeParse({ ...send, questions: "yes" }).success).toBe(false);
  });

  it("carries indexes only, never answer text", () => {
    expect(
      SendMessageInput.parse({
        ...send,
        answering: { blockId: "q1", selected: [1], custom: "In my own words" },
      }).answering,
    ).toEqual({ blockId: "q1", selected: [1] });
  });

  it.each([
    ["a blank block id", { blockId: "", selected: [0] }],
    ["an oversized block id", { blockId: "x".repeat(65), selected: [0] }],
    ["missing picks", { blockId: "q1" }],
    ["a pick past the last option", { blockId: "q1", selected: [QUESTION_OPTIONS_MAX] }],
    ["a negative pick", { blockId: "q1", selected: [-1] }],
    ["a fractional pick", { blockId: "q1", selected: [0.5] }],
    ["more picks than options", { blockId: "q1", selected: [0, 1, 2, 3, 0] }],
  ])("rejects answering with %s", (_, answering) => {
    expect(SendMessageInput.safeParse({ ...send, answering }).success).toBe(false);
  });

  describe("site", () => {
    const url = "https://acme.example/";
    const site = { ...send, text: url, site: url, answering: { blockId: "q1", selected: [] } };

    it("hands over a website whose text is the same canonical address", () => {
      expect(SendMessageInput.parse(site)).toEqual(site);
      expect(SendMessageInput.parse({ ...site, text: `  ${url}  ` })).toEqual(site);
      expect("site" in SendMessageInput.parse(send)).toBe(false);
    });

    it("accepts a tracking link whose text is the cleaned address", () => {
      const parsed = SendMessageInput.parse({
        ...site,
        site: "https://acme.example/?utm_source=x",
      });
      expect(parsed.site).toBe("https://acme.example/?utm_source=x");
      expect(parsed.text).toBe(url);
    });

    it("refuses a site whose text differs, in fixed words that never carry the address", () => {
      const result = SendMessageInput.safeParse({ ...site, text: "Research my product website" });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
        [["site"], "Use a public website address."],
      ]);
      expect(JSON.stringify(result.error?.issues)).not.toContain("acme");
    });

    it.each([
      ["a private address", "http://localhost"],
      ["an address with credentials", "https://user:secret@acme.example/"],
      ["a port", "https://acme.example:8443/"],
      ["an address that is not one", "not a website"],
      ["a blank address", ""],
      ["an oversized address", `https://acme.example/${"a".repeat(PRODUCT_URL_MAX_LENGTH)}`],
    ])("refuses %s", (_, bad) => {
      expect(SendMessageInput.safeParse({ ...site, site: bad, text: bad || "x" }).success).toBe(
        false,
      );
    });

    it("answers a question in its field only, never with an option picked", () => {
      expect(SendMessageInput.parse({ ...site, answering: undefined })).toEqual({
        ...send,
        text: url,
        site: url,
      });
      for (const selected of [[0], [1, 2]]) {
        const result = SendMessageInput.safeParse({
          ...site,
          answering: { blockId: "q1", selected },
        });
        expect(result.success).toBe(false);
        expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
          [["site"], "A site message picks no option"],
        ]);
        expect(JSON.stringify(result.error?.issues)).not.toContain("acme");
      }
    });

    it("never answers a review card or an app request", () => {
      const marketingAnswer = { blockId: "m1", version: 1, action: "approve" };
      const appAnswer = { blockId: "a1", action: "continue" };
      expect(SendMessageInput.safeParse({ ...send, marketingAnswer }).success).toBe(true);
      expect(SendMessageInput.safeParse({ ...send, appAnswer }).success).toBe(true);
      for (const answer of [{ marketingAnswer }, { appAnswer }]) {
        const result = SendMessageInput.safeParse({ ...site, ...answer });
        expect(result.success).toBe(false);
        expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
          [["site"], "A site message answers no card"],
        ]);
      }
    });
  });
});
