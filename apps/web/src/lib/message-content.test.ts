import type { Message, MessageBlock, ToolBlock } from "@hush/contracts";
import { expect, test } from "vitest";
import { MARKETING_BRIEF } from "../test-marketing";
import { isSilent, lastSpoken, narrationBoundary, visibleMessageBlocks } from "./message-content";

const text = (value: string): MessageBlock => ({ kind: "text", text: value });
const tool = (name: string, status: ToolBlock["status"] = "complete"): ToolBlock => ({
  kind: "tool",
  id: `tool-${name}`,
  callId: `call-${name}`,
  name,
  status,
});
const question: MessageBlock = {
  kind: "question",
  id: "next-step",
  question: "Which next step?",
  options: [{ label: "Review" }, { label: "Revise" }],
};
const app: MessageBlock = {
  kind: "app",
  id: "open-app",
  appId: "linkedin",
  reason: "Review the approved draft.",
};
const image: MessageBlock = {
  kind: "image",
  imageId: "00000000-0000-4000-8000-000000000001",
  width: 100,
  height: 100,
  mediaType: "image/png",
  alt: "Computer screenshot",
};

test("only final bot prose after the last tool is visible, with activity retained", () => {
  const firstTool = tool("computer_observe");
  const lastTool = tool("spaces_read");
  const final = text("The product brief is ready.");
  const blocks = [
    text("I will inspect the website."),
    firstTool,
    text("Now I will read the brief."),
    lastTool,
    final,
  ];
  expect(visibleMessageBlocks({ role: "bot", blocks })).toEqual([firstTool, lastTool, final]);
  expect(blocks).toHaveLength(5);
  expect(visibleMessageBlocks({ blocks }).at(-1)).toBe(final);
});

test.each(["ask", "present_marketing", "request_app", "present_seo", "present_coding"])(
  "%s hands the reply over: the bot's words before it stay, and cards and images keep their exact objects",
  (name) => {
    const call = tool(name);
    const leadIn = text("I will present the next step.");
    const blocks = [
      text("Reading the site."),
      tool("computer_observe"),
      image,
      leadIn,
      call,
      question,
      MARKETING_BRIEF,
      app,
    ];
    const shown = visibleMessageBlocks({ role: "bot", blocks });
    expect(shown).toEqual([
      tool("computer_observe"),
      image,
      leadIn,
      call,
      question,
      MARKETING_BRIEF,
      app,
    ]);
    for (const block of shown.filter((block) => block.kind !== "tool"))
      expect(blocks.includes(block)).toBe(true);
  },
);

test("active bot prose stays hidden before any tool and after its last tool", () => {
  expect(visibleMessageBlocks({ blocks: [text("Let me check.")] }, true)).toEqual([]);
  const call = tool("computer_observe", "running");
  const blocks = [
    text("Before"),
    call,
    text("Possibly final"),
    question,
    MARKETING_BRIEF,
    app,
    image,
  ];
  expect(visibleMessageBlocks({ role: "bot", blocks }, true)).toEqual([
    call,
    question,
    MARKETING_BRIEF,
    app,
    image,
  ]);
});

test("all user blocks survive unchanged even with tools and an active flag", () => {
  const blocks = [
    text("My exact instructions."),
    tool("sample"),
    text("And one more thing."),
    image,
  ];
  expect(visibleMessageBlocks({ role: "user", blocks }, true)).toBe(blocks);
  expect(visibleMessageBlocks({ role: "user", blocks })).toBe(blocks);
});

test("legacy aggregate steps are never interpreted as an ordered work boundary", () => {
  const steps: MessageBlock = { kind: "steps", steps: [{ label: "Read pages", count: 2 }] };
  const blocks = [text("A useful answer."), steps];
  expect(visibleMessageBlocks({ blocks })).toEqual(blocks);
  expect(visibleMessageBlocks({ blocks }, true)).toEqual([steps]);
});

test.each(["error", "stopped"] as const)(
  "a %s tool still establishes the boundary without inventing final text",
  (status) => {
    const call = tool("computer_observe", status);
    expect(visibleMessageBlocks({ blocks: [text("I will check."), call] })).toEqual([call]);
    expect(visibleMessageBlocks({ blocks: [call, text("The page could not be read.")] })).toEqual([
      call,
      text("The page could not be read."),
    ]);
  },
);

test("the narration boundary is the last working tool; interaction tools and no tools leave none", () => {
  expect(narrationBoundary([text("Only words.")])).toBe(-1);
  expect(narrationBoundary([text("Lead-in."), tool("ask"), question])).toBe(-1);
  expect(
    narrationBoundary([
      text("Reading."),
      tool("page_read"),
      text("Lead-in."),
      tool("ask"),
      question,
    ]),
  ).toBe(1);
  expect(narrationBoundary([tool("shell", "error"), tool("present_marketing")])).toBe(0);
});

test("a silent occurrence's messages are told apart, and the last that spoke found past them", () => {
  const spoke: Message = {
    id: "spoke",
    seq: 1,
    role: "bot",
    blocks: [text("Hello.")],
    createdAt: "2026-10-01T00:00:00.000Z",
  };
  const instruction: Message = {
    ...spoke,
    id: "quiet-instruction",
    seq: 2,
    role: "user",
    scheduleId: "daily",
    outcome: "nothing_due",
  };
  const reply: Message = {
    ...spoke,
    id: "quiet-reply",
    seq: 3,
    blocks: [],
    outcome: "nothing_due",
  };
  expect(isSilent(spoke)).toBe(false);
  expect(isSilent(instruction)).toBe(true);
  expect(isSilent(reply)).toBe(true);
  expect(lastSpoken([spoke, instruction, reply])).toBe(spoke);
  expect(lastSpoken([instruction, reply])).toBeUndefined();
  expect(lastSpoken([])).toBeUndefined();
});
