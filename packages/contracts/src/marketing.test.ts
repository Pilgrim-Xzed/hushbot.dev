import { describe, expect, it } from "vitest";
import type * as z from "zod";
import { LiveEventSchema, MessageBlockSchema, SendMessageInput, TextBlockSchema } from "./chat.js";
import type { MarketingAnswer, MarketingBlock, MarketingCard } from "./marketing.js";
import {
  MARKETING_ACTIONS,
  MARKETING_DRAFT_MAX_LENGTH,
  MARKETING_NOTE_MAX_LENGTH,
  MARKETING_PLAN_CHANNELS_MAX,
  MarketingAnswerSchema,
  MarketingBlockSchema,
  MarketingCardSchema,
  MarketingReceiptSchema,
  MarketingResponseSchema,
  marketingActions,
  marketingAnswerText,
  marketingSummary,
  marketingText,
  validateMarketingAnswer,
} from "./marketing.js";
import { MARKETING_ITEM_BODY_MAX_LENGTH } from "./marketing-items.js";
import { appContract } from "./rpc.js";

const brief: MarketingCard = {
  type: "brief",
  product: "Sample planner",
  audience: "Small product teams",
  promise: "A shared view of the week",
  facts: [{ claim: "Supports weekly plans", evidence: "Owner-supplied product facts" }],
  voice: "Plain and useful",
  constraints: ["No unsupported performance claims"],
  assumptions: ["The audience values fewer planning meetings"],
};
const plan: MarketingCard = {
  type: "plan",
  objective: "Test interest in a shared weekly plan",
  channels: [
    { id: "site", label: "Website", rationale: "Show the workflow", deliverable: "Hero copy" },
    {
      id: "social",
      label: "Social",
      rationale: "Start a conversation",
      deliverable: "Product post",
    },
  ],
  metric: "Owner-supplied aggregate trial starts",
  budget: "Two hours; no external spend",
};

describe("campaign browser publishing authority", () => {
  const block: MarketingBlock = {
    kind: "marketing",
    id: "growth-plan",
    version: 1,
    card: {
      ...plan,
      type: "plan",
      channels: [
        {
          id: "threads",
          label: "Threads",
          rationale: "Useful conversations",
          deliverable: "Posts and replies",
        },
        {
          id: "discord",
          label: "Discord",
          rationale: "Product support",
          deliverable: "Community care",
        },
      ],
    },
  };
  const answer: MarketingAnswer = {
    blockId: block.id,
    version: 1,
    action: "confirm",
    selectedIds: ["threads"],
    workMode: "recurring",
    executionMode: "publish_and_reply",
  };

  it("keeps explicit execution authority on the owner's selected snapshot and durable message", () => {
    const response = validateMarketingAnswer(block, answer);
    expect(response?.executionMode).toBe("publish_and_reply");
    expect(
      response?.snapshot.type === "plan" && response.snapshot.channels.map((channel) => channel.id),
    ).toEqual(["threads"]);
    expect(marketingAnswerText(block, answer)).toContain("without per-action approval");
    expect(
      validateMarketingAnswer(block, { ...answer, executionMode: undefined })?.executionMode,
    ).toBeUndefined();
  });

  it("cannot attach execution authority to a one-off plan, revision, brief, or unsupported channel", () => {
    expect(validateMarketingAnswer(block, { ...answer, workMode: "once" })).toBeNull();
    expect(validateMarketingAnswer(block, { ...answer, workMode: undefined })).toBeNull();
    expect(
      validateMarketingAnswer(block, { ...answer, action: "revise", note: "Change it" }),
    ).toBeNull();
    expect(validateMarketingAnswer({ ...block, card: brief }, answer)).toBeNull();
    expect(
      validateMarketingAnswer({ ...block, card: plan }, { ...answer, selectedIds: ["site"] }),
    ).toBeNull();
    expect(
      MarketingCardSchema.parse({ ...block.card, executionMode: "publish_and_reply" }),
    ).not.toHaveProperty("executionMode");
  });
});
const drafts: MarketingCard = {
  type: "drafts",
  objective: "Test the product promise",
  drafts: [
    { id: "hero", channel: "Website", title: "Hero", body: "Plan the week together." },
    {
      id: "post",
      channel: "Social",
      title: "Product post",
      body: "What makes your weekly plan useful?",
      evidence: "Owner-supplied product brief",
    },
  ],
};
const results: MarketingCard = {
  type: "results",
  period: "Campaign week",
  source: "Aggregate totals supplied by owner",
  metrics: [{ label: "Trial starts", value: "30", baseline: "24" }],
  learning: "Interest increased; this comparison does not establish causation.",
  nextExperiment: "Compare a workflow-focused call to action with the current copy.",
};
const publish: MarketingCard = {
  type: "publish",
  objective: "Say what shipped this week",
  items: [
    {
      id: "x1",
      kind: "post",
      channel: "x",
      title: "Shipped",
      body: "A shared weekly plan, now with comments.",
      path: "handoff",
    },
    {
      id: "r1",
      kind: "comment",
      channel: "reddit",
      title: "Reply in r/startups",
      body: "Here is how we plan the week without a meeting.",
      rule: "No self-promotion; disclose affiliation",
      path: "browser",
      pageId: "page-1",
      revision: 2,
      estimateCents: 0,
    },
  ],
};
const fixes: MarketingCard = {
  type: "fixes",
  objective: "Fix the pricing page's search basics",
  fixes: [
    {
      id: "f1",
      url: "https://example.test/pricing",
      kind: "title",
      before: "Pricing",
      after: "Pricing · Sample planner",
      why: "The title says nothing about the product.",
      path: "manual",
    },
    {
      id: "f2",
      url: "https://example.test/pricing",
      kind: "meta",
      before: "(none)",
      after: "Plans for small product teams, from free.",
      why: "No meta description.",
      path: "cms",
    },
  ],
};
const block = (card: MarketingCard): MarketingBlock => ({
  kind: "marketing",
  id: "card-1",
  version: 2,
  card,
});
const answer = (
  action: MarketingAnswer["action"],
  extra: Partial<MarketingAnswer> = {},
): MarketingAnswer => ({
  blockId: "card-1",
  version: 2,
  action,
  ...extra,
});

describe("marketing card contracts", () => {
  it.each([brief, plan, drafts, results, publish, fixes])(
    "stores and streams the $type snapshot",
    (card) => {
      const value = block(card);
      expect(MarketingBlockSchema.parse(value)).toEqual(value);
      expect(MessageBlockSchema.parse(value)).toEqual(value);
      const event = { type: "block.updated", runId: "r1", messageId: "m1", block: value };
      expect(LiveEventSchema.parse(event)).toEqual(event);
    },
  );

  it("trims fields and strips unknown markup, identity and execution fields", () => {
    expect(
      MarketingCardSchema.parse({
        ...brief,
        product: "  Sample planner  ",
        rawHtml: "<script>not executable</script>",
        response: { action: "approve" },
      }),
    ).toEqual(brief);
    expect(
      MarketingAnswerSchema.parse({
        ...answer("confirm"),
        note: "  Keep it direct.  ",
        response: { action: "approve" },
        publish: true,
        ownerId: "ignored",
      }),
    ).toEqual(answer("confirm", { note: "Keep it direct." }));
  });

  it("bounds draft content and the number of items", () => {
    if (drafts.type !== "drafts") throw new Error("Wrong fixture");
    const draft = drafts.drafts[0];
    expect(
      MarketingCardSchema.safeParse({
        ...drafts,
        drafts: [{ ...draft, body: "x".repeat(MARKETING_DRAFT_MAX_LENGTH) }],
      }).success,
    ).toBe(true);
    for (const body of [" ", "x".repeat(MARKETING_DRAFT_MAX_LENGTH + 1)]) {
      expect(
        MarketingCardSchema.safeParse({ ...drafts, drafts: [{ ...draft, body }] }).success,
      ).toBe(false);
    }
    for (const items of [[], Array.from({ length: 4 }, (_, i) => ({ ...draft, id: `d${i}` }))]) {
      expect(MarketingCardSchema.safeParse({ ...drafts, drafts: items }).success).toBe(false);
    }
  });

  it("rejects duplicate normalized ids and malformed versions", () => {
    if (plan.type !== "plan" || drafts.type !== "drafts") throw new Error("Wrong fixture");
    expect(
      MarketingCardSchema.safeParse({ ...plan, channels: [plan.channels[0], plan.channels[0]] })
        .success,
    ).toBe(false);
    expect(
      MarketingCardSchema.safeParse({
        ...drafts,
        drafts: [drafts.drafts[0], { ...drafts.drafts[0], id: " hero " }],
      }).success,
    ).toBe(false);
    for (const version of [0, -1, 1.5, 1_000_001, "1"]) {
      expect(MarketingBlockSchema.safeParse({ ...block(brief), version }).success).toBe(false);
    }
    expect(
      MarketingAnswerSchema.safeParse(
        answer("revise", { note: "x".repeat(MARKETING_NOTE_MAX_LENGTH + 1) }),
      ).success,
    ).toBe(false);
  });

  it("retains compatibility with ordinary sends and gates the new capability explicitly", () => {
    const send = { botId: "bot-1", text: "Confirm brief", clientNonce: "nonce-1" };
    expect(SendMessageInput.parse(send)).toEqual(send);
    expect(
      SendMessageInput.parse({ ...send, marketingCards: true, marketingAnswer: answer("confirm") }),
    ).toEqual({
      ...send,
      marketingCards: true,
      marketingAnswer: answer("confirm"),
    });
    expect(SendMessageInput.safeParse({ ...send, marketingCards: "yes" }).success).toBe(false);
  });

  it("carries a server receipt durably without accepting one from a client send", () => {
    const response = validateMarketingAnswer(block(brief), answer("confirm"));
    const receipt = { blockId: "card-1", response };
    expect(MarketingReceiptSchema.parse(receipt)).toEqual(receipt);
    const durable = { kind: "text", text: "Confirmed product brief", marketingReceipt: receipt };
    expect(TextBlockSchema.parse(durable)).toEqual(durable);
    const send = { botId: "bot-1", text: "Confirm brief", clientNonce: "nonce-1" };
    expect(SendMessageInput.parse({ ...send, marketingReceipt: receipt })).toEqual(send);
  });

  it("accepts optional display capabilities on chat recovery without changing older requests", () => {
    const input = (appContract.chat.get as { "~orpc": { inputSchema: z.ZodType } })["~orpc"]
      .inputSchema;
    expect(input.parse({ botId: "bot-1" })).toEqual({ botId: "bot-1" });
    const capable = { botId: "bot-1", questions: true, marketingCards: true };
    expect(input.parse(capable)).toEqual(capable);
    expect(input.safeParse({ ...capable, marketingCards: "yes" }).success).toBe(false);
  });
});

describe("marketing owner decisions", () => {
  it("binds a decision to one unanswered id and version", () => {
    const card = block(brief);
    const response = validateMarketingAnswer(card, answer("confirm"));
    expect(response).toEqual({ version: 2, action: "confirm", snapshot: brief });
    expect(card.response).toBeUndefined();
    expect(response?.snapshot).not.toBe(card.card);
    expect(validateMarketingAnswer(card, answer("confirm", { version: 1 }))).toBeNull();
    expect(validateMarketingAnswer(card, answer("confirm", { blockId: "old-card" }))).toBeNull();
    expect(
      validateMarketingAnswer({ ...card, response: response ?? undefined }, answer("confirm")),
    ).toBeNull();
    expect(
      validateMarketingAnswer(
        { ...card, id: "new-card" },
        answer("confirm", { blockId: "new-card" }),
      ),
    ).not.toBeNull();
  });

  it("offers only actions that make sense for the card", () => {
    expect(marketingActions(brief)).toEqual(["confirm", "revise"]);
    expect(marketingActions(plan)).toEqual(["confirm", "revise"]);
    expect(marketingActions(drafts)).toEqual(["approve", "revise"]);
    expect(marketingActions(results)).toEqual(["experiment", "revise"]);
    for (const action of ["approve", "experiment"] as const) {
      expect(validateMarketingAnswer(block(brief), answer(action))).toBeNull();
    }
    expect(validateMarketingAnswer(block(drafts), answer("confirm"))).toBeNull();
    expect(validateMarketingAnswer(block(results), answer("approve"))).toBeNull();
  });

  it("confirms an explicit channel subset in source order", () => {
    const response = validateMarketingAnswer(
      block(plan),
      answer("confirm", { selectedIds: ["social", "site"] }),
    );
    expect(response?.selectedIds).toEqual(["site", "social"]);
    expect(response?.snapshot).toEqual(plan);
    const subset = validateMarketingAnswer(
      block(plan),
      answer("confirm", { selectedIds: ["social"] }),
    );
    expect(subset?.snapshot.type).toBe("plan");
    if (subset?.snapshot.type === "plan")
      expect(subset.snapshot.channels.map((item) => item.id)).toEqual(["social"]);
    for (const selectedIds of [undefined, [], ["missing"], ["site", "site"]]) {
      expect(validateMarketingAnswer(block(plan), answer("confirm", { selectedIds }))).toBeNull();
    }
  });

  it("records explicit plan cadence and refuses that choice on other decisions", () => {
    for (const workMode of ["once", "recurring"] as const) {
      const choice = answer("confirm", { selectedIds: ["social"], workMode });
      expect(validateMarketingAnswer(block(plan), choice)?.workMode).toBe(workMode);
      expect(marketingAnswerText(block(plan), choice)).toContain(
        workMode === "once"
          ? "Existing recurring work stays unchanged"
          : "sets the bot's daily slots",
      );
      expect(validateMarketingAnswer(block(brief), answer("confirm", { workMode }))).toBeNull();
      expect(
        validateMarketingAnswer(
          block(plan),
          answer("revise", { workMode, note: "Change the plan" }),
        ),
      ).toBeNull();
    }
    // An existing receipt without this field keeps its canonical text and behavior.
    expect(
      validateMarketingAnswer(block(plan), answer("confirm", { selectedIds: ["social"] })),
    ).not.toHaveProperty("workMode");
  });

  it("records exact submitted draft bodies without mutating the source snapshot", () => {
    const original = structuredClone(drafts);
    const change = answer("approve", {
      selectedIds: ["post"],
      edits: [{ id: "post", body: "  A new opening.\n\nThe exact second paragraph.  " }],
      note: "Use this wording.",
    });
    const response = validateMarketingAnswer(block(drafts), change);
    expect(response?.snapshot.type).toBe("drafts");
    if (response?.snapshot.type === "drafts") {
      expect(response.snapshot.drafts).toEqual([
        {
          id: "post",
          channel: "Social",
          title: "Product post",
          body: "A new opening.\n\nThe exact second paragraph.",
          evidence: "Owner-supplied product brief",
        },
      ]);
    }
    expect(drafts).toEqual(original);
    expect(MarketingResponseSchema.parse(response)).toEqual(response);
    const canonical = marketingAnswerText(block(drafts), change);
    expect(canonical).toContain("A new opening.\n\nThe exact second paragraph.");
    expect(canonical).not.toContain("What makes your weekly plan useful?");
    expect(canonical).not.toContain("Plan the week together.");
    expect(canonical).toContain("does not authorize sending, publishing, scheduling or spending");
    if (response) expect(marketingText({ ...block(drafts), response })).toBe(canonical);
  });

  it("refuses unknown, repeated, oversized and unselected draft edits", () => {
    for (const edits of [
      [{ id: "missing", body: "New copy" }],
      [{ id: "hero", body: "Unselected copy" }],
      [
        { id: "post", body: "One" },
        { id: "post", body: "Two" },
      ],
      [{ id: "post", body: "x".repeat(MARKETING_DRAFT_MAX_LENGTH + 1) }],
    ]) {
      expect(
        validateMarketingAnswer(block(drafts), answer("approve", { selectedIds: ["post"], edits })),
      ).toBeNull();
    }
    expect(validateMarketingAnswer(block(drafts), answer("approve"))).toBeNull();
    expect(
      validateMarketingAnswer(block(brief), answer("confirm", { selectedIds: ["post"] })),
    ).toBeNull();
    expect(
      validateMarketingAnswer(
        block(plan),
        answer("confirm", { selectedIds: ["site"], edits: [{ id: "site", body: "Copy" }] }),
      ),
    ).toBeNull();
  });

  it("requires useful revision feedback and accepts edits as feedback", () => {
    expect(validateMarketingAnswer(block(brief), answer("revise"))).toBeNull();
    expect(
      validateMarketingAnswer(block(brief), answer("revise", { note: "Narrow the audience." }))
        ?.note,
    ).toBe("Narrow the audience.");
    expect(
      validateMarketingAnswer(
        block(drafts),
        answer("revise", { edits: [{ id: "hero", body: "A clearer promise." }] }),
      )?.action,
    ).toBe("revise");
    expect(validateMarketingAnswer(block(results), answer("experiment"))?.snapshot).toEqual(
      results,
    );
    expect(marketingAnswerText(block(brief), answer("approve"))).toBe("");
  });

  it("preserves long exact reviews beyond the ordinary composer limit", () => {
    const card = block({
      type: "drafts",
      objective: "Review a campaign",
      drafts: Array.from({ length: 3 }, (_, index) => ({
        id: `d${index}`,
        channel: "Website",
        title: `Draft ${index + 1}`,
        body: String(index).repeat(MARKETING_DRAFT_MAX_LENGTH),
      })),
    });
    const review = answer("approve", { selectedIds: ["d0", "d1", "d2"] });
    const canonical = marketingAnswerText(card, review);
    expect(canonical.length).toBeGreaterThan(6000);
    for (const index of [0, 1, 2])
      expect(canonical).toContain(String(index).repeat(MARKETING_DRAFT_MAX_LENGTH));
    expect(
      SendMessageInput.safeParse({
        botId: "b1",
        text: "Approve selected drafts",
        clientNonce: "n1",
        marketingAnswer: review,
      }).success,
    ).toBe(true);
  });

  it("provides useful plain-text history and summaries for every stage", () => {
    expect(marketingSummary(block(brief))).toBe("Product brief to review");
    expect(marketingSummary(block(plan))).toBe("Campaign plan to review");
    expect(marketingSummary(block(drafts))).toBe("2 drafts to review");
    expect(marketingSummary(block(results))).toBe("Results and next experiment");
    expect(marketingText(block(brief))).toContain("Evidence: Owner-supplied product facts");
    expect(marketingText(block(plan))).toContain("Budget: Two hours; no external spend");
    expect(marketingText(block(results))).toContain("Trial starts: 30 (baseline: 24)");
  });
});

describe("publish and fixes cards", () => {
  if (publish.type !== "publish" || fixes.type !== "fixes") throw new Error("Wrong fixture");
  const item = publish.items[0]!;
  const fix = fixes.fixes[0]!;

  it("offers authorize and apply, and only for their cards", () => {
    expect(MARKETING_ACTIONS).toEqual([
      "confirm",
      "revise",
      "approve",
      "experiment",
      "authorize",
      "apply",
    ]);
    expect(marketingActions(publish)).toEqual(["authorize", "revise"]);
    expect(marketingActions(fixes)).toEqual(["apply", "revise"]);
    for (const action of ["confirm", "approve", "experiment", "apply"] as const) {
      expect(
        validateMarketingAnswer(block(publish), answer(action, { selectedIds: ["x1"] })),
      ).toBeNull();
    }
    for (const action of ["confirm", "approve", "experiment", "authorize"] as const) {
      expect(
        validateMarketingAnswer(block(fixes), answer(action, { selectedIds: ["f1"] })),
      ).toBeNull();
    }
    for (const card of [brief, plan, drafts, results]) {
      expect(
        validateMarketingAnswer(block(card), answer("authorize", { selectedIds: ["site"] })),
      ).toBeNull();
      expect(
        validateMarketingAnswer(block(card), answer("apply", { selectedIds: ["site"] })),
      ).toBeNull();
    }
  });

  it("bounds publish items: kinds, channels, paths, body and count", () => {
    expect(
      MarketingCardSchema.safeParse({
        ...publish,
        items: [{ ...item, body: "x".repeat(MARKETING_ITEM_BODY_MAX_LENGTH) }],
      }).success,
    ).toBe(true);
    for (const bad of [
      { body: "x".repeat(MARKETING_ITEM_BODY_MAX_LENGTH + 1) },
      { kind: "fix" },
      { kind: "pr" },
      { channel: "threads" },
      { path: "email" },
      { revision: 0 },
      { estimateCents: -1 },
      { scheduledFor: "tomorrow" },
      { rule: "" },
    ]) {
      expect(
        MarketingCardSchema.safeParse({ ...publish, items: [{ ...item, ...bad }] }).success,
      ).toBe(false);
    }
    for (const items of [
      [],
      Array.from({ length: 6 }, (_, i) => ({ ...item, id: `p${i}` })),
      [item, { ...item, id: " x1 " }],
    ]) {
      expect(MarketingCardSchema.safeParse({ ...publish, items }).success).toBe(false);
    }
    expect(
      MarketingCardSchema.safeParse({
        ...publish,
        items: Array.from({ length: 5 }, (_, i) => ({ ...item, id: `p${i}` })),
      }).success,
    ).toBe(true);
  });

  it("bounds fixes: a real URL, a known kind and path, before and after", () => {
    for (const bad of [
      { url: "not a url" },
      { url: `https://example.test/${"x".repeat(500)}` },
      { kind: "copy" },
      { path: "api" },
      { before: "" },
      { after: "x".repeat(1001) },
      { why: "x".repeat(301) },
    ]) {
      expect(MarketingCardSchema.safeParse({ ...fixes, fixes: [{ ...fix, ...bad }] }).success).toBe(
        false,
      );
    }
    for (const list of [[], Array.from({ length: 9 }, (_, i) => ({ ...fix, id: `f${i}` }))]) {
      expect(MarketingCardSchema.safeParse({ ...fixes, fixes: list }).success).toBe(false);
    }
    expect(
      MarketingCardSchema.safeParse({
        ...fixes,
        fixes: Array.from({ length: 8 }, (_, i) => ({ ...fix, id: `f${i}` })),
      }).success,
    ).toBe(true);
  });

  it("authorizes a selection with edits applied, in card order, and labels the receipt", () => {
    const original = structuredClone(publish);
    const change = answer("authorize", {
      selectedIds: ["r1", "x1"],
      edits: [{ id: "x1", body: "  A shared weekly plan. Comments landed today.  " }],
    });
    const response = validateMarketingAnswer(block(publish), change);
    expect(response?.selectedIds).toEqual(["x1", "r1"]);
    expect(response?.snapshot.type).toBe("publish");
    if (response?.snapshot.type === "publish") {
      expect(response.snapshot.items.map((entry) => entry.body)).toEqual([
        "A shared weekly plan. Comments landed today.",
        "Here is how we plan the week without a meeting.",
      ]);
      expect(response.snapshot.items[1]).toMatchObject({
        rule: item.rule ?? publish.items[1]!.rule,
        path: "browser",
      });
    }
    expect(publish).toEqual(original);
    expect(MarketingResponseSchema.parse(response)).toEqual(response);
    const text = marketingAnswerText(block(publish), change);
    expect(text.startsWith("Authorized 2 items · v2")).toBe(true);
    expect(text).toContain("Comments landed today.");
    expect(text).toContain("Rule: No self-promotion; disclose affiliation");
    expect(text).toContain("x / Shipped [x1] · post · handoff");
    expect(text).toContain("Nothing counts as published until a receipt confirms it");
    expect(text).not.toContain("does not authorize sending");
    if (response) {
      expect(marketingSummary({ ...block(publish), response })).toBe("Authorized 2 items");
      expect(marketingText({ ...block(publish), response })).toBe(text);
    }
    const one = validateMarketingAnswer(
      block(publish),
      answer("authorize", { selectedIds: ["r1"] }),
    );
    expect(one?.snapshot.type === "publish" && one.snapshot.items.map((entry) => entry.id)).toEqual(
      ["r1"],
    );
    if (one)
      expect(marketingSummary({ ...block(publish), response: one })).toBe("Authorized 1 item");
  });

  it("refuses authorizations with no selection, unknown ids, unselected or oversized edits", () => {
    expect(validateMarketingAnswer(block(publish), answer("authorize"))).toBeNull();
    for (const selectedIds of [[], ["missing"], ["x1", "x1"]]) {
      expect(
        validateMarketingAnswer(block(publish), answer("authorize", { selectedIds })),
      ).toBeNull();
    }
    for (const edits of [
      [{ id: "missing", body: "New copy" }],
      [{ id: "r1", body: "Unselected copy" }],
      [{ id: "x1", body: "x".repeat(MARKETING_ITEM_BODY_MAX_LENGTH + 1) }],
    ]) {
      expect(
        validateMarketingAnswer(
          block(publish),
          answer("authorize", { selectedIds: ["x1"], edits }),
        ),
      ).toBeNull();
    }
    expect(
      validateMarketingAnswer(
        block(drafts),
        answer("approve", {
          selectedIds: ["post"],
          edits: [{ id: "post", body: "x".repeat(MARKETING_DRAFT_MAX_LENGTH + 1) }],
        }),
      ),
    ).toBeNull();
    expect(
      validateMarketingAnswer(
        block(publish),
        answer("revise", { edits: [{ id: "x1", body: "Shorter." }] }),
      )?.action,
    ).toBe("revise");
  });

  it("applies selected fixes only, never edits them, and labels the receipt", () => {
    const response = validateMarketingAnswer(
      block(fixes),
      answer("apply", { selectedIds: ["f2"] }),
    );
    expect(response?.selectedIds).toEqual(["f2"]);
    expect(response?.snapshot.type === "fixes" && response.snapshot.fixes.map((f) => f.id)).toEqual(
      ["f2"],
    );
    const text = marketingAnswerText(block(fixes), answer("apply", { selectedIds: ["f2"] }));
    expect(text.startsWith("Applied 1 fix · v2")).toBe(true);
    expect(text).toContain("meta on https://example.test/pricing [f2] · cms");
    expect(text).toContain("Before: (none)");
    expect(text).toContain("After: Plans for small product teams, from free.");
    expect(text).toContain("Nothing counts as changed until a receipt confirms it");
    const both = validateMarketingAnswer(
      block(fixes),
      answer("apply", { selectedIds: ["f2", "f1"] }),
    );
    expect(both?.selectedIds).toEqual(["f1", "f2"]);
    if (both) expect(marketingSummary({ ...block(fixes), response: both })).toBe("Applied 2 fixes");
    expect(validateMarketingAnswer(block(fixes), answer("apply"))).toBeNull();
    expect(
      validateMarketingAnswer(
        block(fixes),
        answer("apply", { selectedIds: ["f1"], edits: [{ id: "f1", body: "Copy" }] }),
      ),
    ).toBeNull();
    expect(
      validateMarketingAnswer(block(fixes), answer("apply", { selectedIds: ["nope"] })),
    ).toBeNull();
    expect(marketingSummary(block(fixes))).toBe("2 fixes to apply");
    expect(marketingSummary(block(publish))).toBe("2 items to authorize");
    expect(marketingSummary(block({ ...publish, items: [item] }))).toBe("1 item to authorize");
  });

  it("lets a plan name up to eight channels and select them all, while drafts stay at three", () => {
    if (plan.type !== "plan") throw new Error("Wrong fixture");
    expect(MARKETING_PLAN_CHANNELS_MAX).toBe(8);
    const channels = Array.from({ length: 8 }, (_, i) => ({ ...plan.channels[0]!, id: `c${i}` }));
    const wide = { ...plan, channels };
    expect(MarketingCardSchema.safeParse(wide).success).toBe(true);
    expect(
      MarketingCardSchema.safeParse({
        ...plan,
        channels: [...channels, { ...channels[0]!, id: "c8" }],
      }).success,
    ).toBe(false);
    const ids = channels.map((channel) => channel.id);
    const response = validateMarketingAnswer(
      block(wide),
      answer("confirm", { selectedIds: [...ids].reverse() }),
    );
    expect(response?.selectedIds).toEqual(ids);
    expect(
      MarketingAnswerSchema.safeParse(answer("confirm", { selectedIds: [...ids, "c8"] })).success,
    ).toBe(false);
    if (drafts.type !== "drafts") throw new Error("Wrong fixture");
    expect(
      MarketingCardSchema.safeParse({
        ...drafts,
        drafts: Array.from({ length: 4 }, (_, i) => ({ ...drafts.drafts[0]!, id: `d${i}` })),
      }).success,
    ).toBe(false);
    const text = marketingAnswerText(block(plan), answer("confirm", { selectedIds: ["site"] }));
    expect(text).toContain("sets the bot's daily slots");
    expect(text).toContain("does not authorize sending, publishing or spending");
  });

  it("accepts the owner's time zone on an answer and never keeps it on the response", () => {
    const zoned = answer("confirm", { selectedIds: ["site"], timeZone: "Europe/London" });
    expect(MarketingAnswerSchema.parse(zoned)).toEqual(zoned);
    expect(
      MarketingAnswerSchema.safeParse({ ...zoned, timeZone: "Mars/Olympus_Mons" }).success,
    ).toBe(false);
    expect(MarketingAnswerSchema.safeParse({ ...zoned, timeZone: "" }).success).toBe(false);
    const response = validateMarketingAnswer(block(plan), zoned);
    expect(response).not.toBeNull();
    expect(response).not.toHaveProperty("timeZone");
    expect(MarketingResponseSchema.parse(response)).toEqual(response);
  });
});

describe("destinations and standing grants", () => {
  const api: MarketingCard = {
    type: "publish",
    objective: "Publish the launch article",
    items: [
      {
        id: "a1",
        kind: "article",
        channel: "cms",
        title: "Launch",
        body: "The launch article.",
        path: "api",
        destinationId: "c1:blog",
      },
      {
        id: "x1",
        kind: "post",
        channel: "x",
        title: "Launch post",
        body: "We launched.",
        path: "handoff",
      },
    ],
  };
  const grant = { scope: "cms_drafts", destinationId: "c1:blog", days: 30, cap: 5 } as const;
  const items = (response: ReturnType<typeof validateMarketingAnswer>) =>
    response?.snapshot.type === "publish" ? response.snapshot.items : [];

  it("keeps the model's destination unless the owner picks one", () => {
    const response = validateMarketingAnswer(
      block(api),
      answer("authorize", { selectedIds: ["a1", "x1"] }),
    );
    expect(items(response).map((item) => [item.destinationId, item.path])).toEqual([
      ["c1:blog", "api"],
      [undefined, "handoff"],
    ]);
    expect(response).not.toHaveProperty("destinations");
    expect(response).not.toHaveProperty("standingGrant");
  });

  it("lets the owner's pick win and sets the path to match", () => {
    const original = structuredClone(api);
    const picks = [
      { id: "a1", destinationId: "c1:news" },
      { id: "x1", destinationId: "c2:me" },
    ];
    const change = answer("authorize", { selectedIds: ["x1", "a1"], destinations: picks });
    const response = validateMarketingAnswer(block(api), change);
    expect(items(response).map((item) => [item.id, item.destinationId, item.path])).toEqual([
      ["a1", "c1:news", "api"],
      ["x1", "c2:me", "api"],
    ]);
    expect(response?.destinations).toEqual(picks);
    expect(MarketingResponseSchema.parse(response)).toEqual(response);
    expect(api).toEqual(original);
    const byHand = validateMarketingAnswer(
      block(api),
      answer("authorize", {
        selectedIds: ["a1"],
        destinations: [{ id: "a1", destinationId: null }],
      }),
    );
    expect(items(byHand)).toEqual([{ ...api.items[0], path: "handoff", destinationId: undefined }]);
    expect(items(byHand)[0]).not.toHaveProperty("destinationId");
    expect(marketingText({ ...block(api), response: byHand ?? undefined })).toContain(
      "cms / Launch [a1] · article · handoff",
    );
  });

  it("refuses picks for unknown or unselected items, and outside an authorization", () => {
    for (const destinations of [
      [{ id: "missing", destinationId: "c1:blog" }],
      [{ id: "x1", destinationId: "c2:me" }],
    ]) {
      expect(
        validateMarketingAnswer(
          block(api),
          answer("authorize", { selectedIds: ["a1"], destinations }),
        ),
      ).toBeNull();
    }
    const picks = [{ id: "a1", destinationId: "c1:news" }];
    expect(
      validateMarketingAnswer(block(api), answer("revise", { note: "Later", destinations: picks })),
    ).toBeNull();
    expect(
      validateMarketingAnswer(
        block(drafts),
        answer("approve", {
          selectedIds: ["hero"],
          destinations: [{ id: "hero", destinationId: null }],
        }),
      ),
    ).toBeNull();
    expect(
      MarketingAnswerSchema.safeParse(
        answer("authorize", { selectedIds: ["a1"], destinations: [...picks, ...picks] }),
      ).success,
    ).toBe(false);
    expect(
      MarketingAnswerSchema.safeParse(
        answer("authorize", { selectedIds: ["a1"], destinations: [] }),
      ).success,
    ).toBe(false);
  });

  it("records a standing grant for a selected cms destination and says so in the receipt", () => {
    const change = answer("authorize", { selectedIds: ["a1"], standingGrant: grant });
    const response = validateMarketingAnswer(block(api), change);
    expect(response?.standingGrant).toEqual(grant);
    expect(MarketingResponseSchema.parse(response)).toEqual(response);
    const text = marketingAnswerText(block(api), change);
    expect(text).toContain(
      "Standing grant: drafts at the chosen destination for 30 days, up to 5 items a day.",
    );
    expect(text).toContain("Nothing counts as published until a receipt confirms it");
    if (response) expect(marketingText({ ...block(api), response })).toBe(text);
    const moved = validateMarketingAnswer(
      block(api),
      answer("authorize", {
        selectedIds: ["a1"],
        destinations: [{ id: "a1", destinationId: "c1:news" }],
        standingGrant: { ...grant, destinationId: "c1:news", days: 1, cap: 1 },
      }),
    );
    expect(moved?.standingGrant?.destinationId).toBe("c1:news");
    expect(marketingText({ ...block(api), response: moved ?? undefined })).toContain(
      "for 1 day, up to 1 item a day",
    );
  });

  it("refuses a grant no selected item of the scope's channel covers", () => {
    const refused: Partial<MarketingAnswer>[] = [
      { selectedIds: ["x1"], standingGrant: grant },
      {
        selectedIds: ["x1"],
        destinations: [{ id: "x1", destinationId: "c2:me" }],
        standingGrant: { ...grant, destinationId: "c2:me" },
      },
      { selectedIds: ["a1"], standingGrant: { ...grant, scope: "repo_prs" } },
      { selectedIds: ["a1"], standingGrant: { ...grant, destinationId: "c1:news" } },
      {
        selectedIds: ["a1"],
        destinations: [{ id: "a1", destinationId: "c1:news" }],
        standingGrant: grant,
      },
      {
        selectedIds: ["a1"],
        destinations: [{ id: "a1", destinationId: null }],
        standingGrant: grant,
      },
    ];
    for (const extra of refused) {
      expect(validateMarketingAnswer(block(api), answer("authorize", extra))).toBeNull();
    }
    expect(
      validateMarketingAnswer(
        block(api),
        answer("revise", { note: "Later", standingGrant: grant }),
      ),
    ).toBeNull();
    const authorized = answer("authorize", { selectedIds: ["a1"] });
    for (const bad of [{ days: 31 }, { days: 0 }, { cap: 51 }, { scope: "social_posts" }]) {
      expect(
        MarketingAnswerSchema.safeParse({ ...authorized, standingGrant: { ...grant, ...bad } })
          .success,
      ).toBe(false);
    }
  });

  it("bounds a model-proposed destination id", () => {
    const [article] = api.items;
    expect(
      MarketingCardSchema.safeParse({
        ...api,
        items: [{ ...article, destinationId: "x".repeat(120) }],
      }).success,
    ).toBe(true);
    for (const destinationId of ["", "x".repeat(121)]) {
      expect(
        MarketingCardSchema.safeParse({ ...api, items: [{ ...article, destinationId }] }).success,
      ).toBe(false);
    }
  });
});

describe("Autopilot setup receipts", () => {
  const auto = {
    by: "autopilot" as const,
    at: "2026-10-13T12:00:00.000Z",
    page: { spaceId: "space", pageId: "brief-page", revision: 2 },
  };

  it("preserves saved provenance over message and live transport without fabricating approval", () => {
    const saved: MarketingBlock = { kind: "marketing", id: "saved", version: 1, card: brief, auto };
    expect(MessageBlockSchema.parse(saved)).toEqual(saved);
    expect(marketingSummary(saved)).toBe("Product brief saved");
    expect(marketingText(saved)).not.toContain("to review");
    expect(
      validateMarketingAnswer(saved, { blockId: "saved", version: 1, action: "confirm" }),
    ).toBeNull();
    expect(
      MarketingBlockSchema.parse({ ...saved, card: plan, auto: { ...auto, workMode: "recurring" } })
        .auto?.workMode,
    ).toBe("recurring");
  });

  it("refuses automatic external-action receipts, owner responses and ambiguous plan effects", () => {
    const saved: MarketingBlock = { kind: "marketing", id: "saved", version: 1, card: brief, auto };
    for (const card of [drafts, results, { type: "publish", objective: "Share", items: [] }]) {
      expect(MarketingBlockSchema.safeParse({ ...saved, card }).success).toBe(false);
    }
    expect(MarketingBlockSchema.safeParse({ ...saved, card: plan }).success).toBe(false);
    expect(
      MarketingBlockSchema.safeParse({ ...saved, auto: { ...auto, workMode: "recurring" } })
        .success,
    ).toBe(false);
    const response = validateMarketingAnswer(
      { ...saved, auto: undefined },
      { blockId: "saved", version: 1, action: "confirm" },
    );
    expect(MarketingBlockSchema.safeParse({ ...saved, response }).success).toBe(false);
  });
});
