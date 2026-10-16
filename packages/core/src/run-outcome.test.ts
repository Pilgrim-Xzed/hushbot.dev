import type { MarketingBlock, MessageBlock, RunOutcome, RunReason } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { RunConclusionEvidence } from "./run-outcome.js";
import { deriveOutcome } from "./run-outcome.js";

const NOW = "2026-01-02T00:00:00.000Z";
const words: MessageBlock = { kind: "text", id: "t1", text: "Here is what I found." };
const blank: MessageBlock = { kind: "text", id: "t2", text: "  \n " };
const tool = (status: "complete" | "error" | "stopped"): MessageBlock => ({
  kind: "tool",
  id: `tool-${status}`,
  name: "shell",
  callId: `call-${status}`,
  status,
});
const image: MessageBlock = {
  kind: "image",
  id: "i1",
  imageId: "6f1d1f8e-8f4a-4d0f-9d43-2b0a0c8f6f11",
  width: 1280,
  height: 800,
  mediaType: "image/png",
  alt: "Computer screenshot",
};
const brief: MarketingBlock = {
  kind: "marketing",
  id: "brief",
  version: 1,
  card: {
    type: "brief",
    product: "Fictional planner",
    audience: "Garden clubs",
    promise: "Plan weekly tasks",
    facts: [],
    voice: "Clear",
    constraints: [],
    assumptions: ["Weekly planning is useful"],
  },
};
const autoBrief: MarketingBlock = {
  ...brief,
  auto: {
    by: "autopilot",
    at: NOW,
    page: { spaceId: "space-1", pageId: "page-1", revision: 1 },
  },
};
const workflow: MessageBlock = {
  kind: "workflow",
  id: "w1",
  title: "acme.example",
  status: "done",
  phases: [],
};

/** A reply that ended its own turn with words and nothing short: achieved unless a row says otherwise. */
const evidence = (over: Partial<RunConclusionEvidence> = {}): RunConclusionEvidence => ({
  status: "done",
  silent: false,
  interaction: null,
  verdict: null,
  ownerBlocked: false,
  subTask: false,
  delegateShort: false,
  doneReason: "end_turn",
  blocks: [tool("complete"), words],
  cancel: "owner_stop",
  failure: "internal",
  ...over,
});

const rows: {
  name: string;
  over: Partial<RunConclusionEvidence>;
  outcome: RunOutcome;
  reason: RunReason;
}[] = [
  {
    name: "a failed run carries its error class",
    over: { status: "failed", failure: "entitlement" },
    outcome: "failed",
    reason: "entitlement",
  },
  {
    name: "a run the owner stopped",
    over: { status: "cancelled", cancel: "owner_stop" },
    outcome: "stopped",
    reason: "owner_stop",
  },
  {
    name: "a sub task its parent stopped",
    over: { status: "cancelled", cancel: "parent_stop" },
    outcome: "stopped",
    reason: "parent_stop",
  },
  {
    name: "recurring work paused mid run",
    over: { status: "cancelled", cancel: "paused" },
    outcome: "stopped",
    reason: "paused",
  },
  {
    name: "a scheduled occurrence with nothing to say",
    over: { silent: true, blocks: [] },
    outcome: "achieved",
    reason: "silent",
  },
  {
    name: "a sub task that went silent before it ran (recurring work paused) vouches for nothing",
    over: { silent: true, subTask: true, blocks: [] },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "a question, even at the budget",
    over: { interaction: "ask", doneReason: "budget" },
    outcome: "awaiting_input",
    reason: "question",
  },
  {
    name: "an app request",
    over: { interaction: "request_app" },
    outcome: "awaiting_input",
    reason: "app_request",
  },
  {
    name: "a marketing review",
    over: { interaction: "present_marketing", blocks: [words, brief] },
    outcome: "awaiting_input",
    reason: "review",
  },
  {
    name: "a coding card is not verified",
    over: { interaction: "code_task" },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "an SEO card whose change passed its structural checks",
    over: { interaction: "present_seo", verdict: "check" },
    outcome: "achieved",
    reason: "check",
  },
  {
    name: "an SEO card without a passing verdict",
    over: { interaction: "present_seo", verdict: null },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "a scheduled run that met an owner blocker, even with a failed step",
    over: { ownerBlocked: true, blocks: [words, tool("error")] },
    outcome: "awaiting_input",
    reason: "human_check",
  },
  {
    name: "a scheduled sub task that met an owner blocker leaves it to its parent",
    over: { ownerBlocked: true, subTask: true },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "the step budget cut it off, words and all",
    over: { doneReason: "budget" },
    outcome: "incomplete",
    reason: "budget_exhausted",
  },
  {
    name: "no blocks at all",
    over: { blocks: [] },
    outcome: "incomplete",
    reason: "empty_answer",
  },
  {
    name: "whitespace only",
    over: { blocks: [blank] },
    outcome: "incomplete",
    reason: "empty_answer",
  },
  {
    name: "tool calls with no words",
    over: { blocks: [tool("complete")] },
    outcome: "incomplete",
    reason: "empty_answer",
  },
  {
    // Shown in the thread, so not "without a reply"; maybe only a lead-in, so never achieved.
    name: "words only before the last working tool call",
    over: { blocks: [words, tool("complete")] },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "words before a card's own call still answer",
    over: {
      blocks: [
        tool("complete"),
        words,
        {
          kind: "tool",
          id: "present",
          name: "present_marketing",
          callId: "p1",
          status: "complete",
        },
        autoBrief,
      ],
    },
    outcome: "achieved",
    reason: "check",
  },
  {
    name: "a picture is something shown",
    over: { blocks: [image] },
    outcome: "achieved",
    reason: "reply",
  },
  {
    name: "words after a failed tool call",
    over: { blocks: [tool("error"), words] },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "words after a stopped tool call",
    over: { blocks: [tool("stopped"), words] },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "words cut short by the provider",
    over: { doneReason: "length" },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "words after another finish",
    over: { doneReason: "other" },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "words from a runtime that never said it was done",
    over: { doneReason: null },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "words over a delegated sub task that fell short",
    over: { delegateShort: true },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "a setup page the server saved",
    over: { blocks: [words, autoBrief] },
    outcome: "achieved",
    reason: "check",
  },
  {
    name: "a saved setup page after a failed tool call",
    over: { blocks: [tool("error"), words, autoBrief] },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "a research run that presented no brief",
    over: { blocks: [workflow, words] },
    outcome: "incomplete",
    reason: "unverified",
  },
  {
    name: "words, complete tools and the runtime's own end of turn",
    over: {},
    outcome: "achieved",
    reason: "reply",
  },
];

describe("deriveOutcome decision table", () => {
  it.each(rows)("$name -> $outcome/$reason", ({ over, outcome, reason }) => {
    expect(deriveOutcome(evidence(over))).toEqual({ outcome, reason });
  });
});
