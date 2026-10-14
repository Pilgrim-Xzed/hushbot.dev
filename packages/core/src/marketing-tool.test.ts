import type { MarketingCard, StreamFrame } from "@hush/contracts";
import { MarketingBlockSchema } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentToolResult } from "./agent.js";
import { enqueueUserMessage, sendMessage } from "./chat.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor } from "./executor.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import {
  MARKETING_INTRO_MAX_LENGTH,
  marketingToolDefs,
  normalizeMarketing,
  SOCIAL_BROWSER_REFUSAL,
} from "./marketing-tool.js";
import { createMemoryRepos } from "./memory.js";
import { createBot, createBotSession } from "./services.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-10-11T00:00:00.000Z");
const INTRO = "I read the public site and drafted the brief. Two claims need your confirmation.";

const cards: MarketingCard[] = [
  {
    type: "brief",
    product: "Fictional garden planner",
    audience: "Community gardens",
    promise: "Plan weekly jobs",
    facts: [{ claim: "Shared calendar", evidence: "Owner supplied feature" }],
    voice: "Clear",
    constraints: ["No unsupported claims"],
    assumptions: ["Weekly planning matters"],
  },
  {
    type: "plan",
    objective: "Learn whether weekly planning is useful",
    channels: [
      {
        id: "article",
        label: "Article",
        rationale: "Explain one useful workflow",
        deliverable: "A draft guide",
      },
    ],
    metric: "Qualified replies",
    budget: "No spend",
  },
  {
    type: "drafts",
    objective: "Explain shared planning",
    drafts: [
      {
        id: "article",
        channel: "Article",
        title: "A week in the garden",
        body: "Draft a shared list for the week.",
        evidence: "Owner supplied feature",
      },
    ],
  },
  {
    type: "results",
    period: "First week",
    source: "Owner supplied manual count",
    metrics: [{ label: "Qualified replies", value: "3", baseline: "0" }],
    learning: "Planning questions prompted replies",
    nextExperiment: "Test a clearer example",
  },
];

async function fixture(runtime: AgentRuntime) {
  const repos = createMemoryRepos();
  const locks = createBotLocks();
  const events = createBotEvents(repos.events, repos.bots);
  const liveRuns = createLiveRuns();
  const deps = { repos, locks, events, liveRuns, now };
  await seedEntitlement(repos, "owner");
  const bot = await createBot(deps, { userId: "owner", name: "CMO", templateId: "cmo" });
  const control = createComputerControl({ events });
  const executor = createRunExecutor({
    ...deps,
    runtime,
    computers: null,
    localComputers: null,
    control,
    boots: createComputerBoots({ events, control }),
  });
  const frames: StreamFrame[] = [];
  events.subscribeAccount("owner", (frame) => frames.push(frame));
  return { ...deps, deps, bot, executor, frames };
}

describe("native marketing tool", () => {
  it("keeps the model loop open only for delegated setup, without accepting model-owned receipts", () => {
    expect(marketingToolDefs({ enabled: true, autopilotSetup: true })[0]?.endsTurn).toBe(false);
    for (const input of [
      { intro: INTRO, card: cards[0], auto: { by: "autopilot" } },
      { intro: INTRO, card: { ...cards[0], auto: { by: "autopilot" } } },
    ])
      expect(normalizeMarketing(input).ok).toBe(false);
  });

  it("offers a bounded terminal tool only when enabled and omits model-owned identity", () => {
    expect(marketingToolDefs({ enabled: false })).toEqual([]);
    expect(marketingToolDefs({ enabled: true })[0]).toMatchObject({
      name: "present_marketing",
      endsTurn: true,
    });
    expect(normalizeMarketing({ intro: INTRO, card: cards[0], id: "model-chosen-id" })).toEqual({
      ok: true,
      intro: INTRO,
      card: cards[0],
      version: 1,
    });
    for (const input of [
      null,
      { intro: INTRO, card: {} },
      { intro: INTRO, card: cards[0], version: -1 },
      { intro: INTRO, card: { ...cards[0], product: "x".repeat(10_000) } },
    ]) {
      expect(normalizeMarketing(input)).toEqual({ ok: false, error: expect.any(String) });
    }
  });

  it("asks for an intro the owner reads before the card, and only for that when it's all that's missing", () => {
    for (const intro of [undefined, "   ", "x".repeat(MARKETING_INTRO_MAX_LENGTH + 1)]) {
      const result = normalizeMarketing({ intro, card: cards[0] });
      expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Add an intro/) });
    }
    expect(normalizeMarketing({ card: {} })).toEqual({
      ok: false,
      error: expect.stringMatching(/^Invalid marketing card/),
    });
  });

  it.each(cards)(
    "persists and streams an immutable $type snapshot, then closes the runtime",
    async (card) => {
      let passedTerminal = false;
      const results: AgentToolResult[] = [];
      let request: AgentRunRequest | undefined;
      const runtime: AgentRuntime = {
        inference: "standard",
        async *run(seen) {
          request = seen;
          yield { type: "tool.called", name: "present_marketing", callId: "present" };
          results.push(
            await seen.executeTool("present_marketing", {
              intro: INTRO,
              card,
              version: 2,
              id: "forged-id",
            }),
          );
          // A runtime trying to issue another tool in the same step cannot mutate anything.
          results.push(await seen.executeTool("space_create", { name: "Unapproved work" }));
          results.push(
            await seen.executeTool("ask", {
              question: "One more?",
              options: [{ label: "Yes" }, { label: "No" }],
            }),
          );
          yield {
            type: "tool.completed",
            name: "present_marketing",
            callId: "present",
            outcome: "ok",
            durationMs: 1,
          };
          passedTerminal = true;
          yield { type: "text", delta: "Misleading text after review" };
          yield { type: "done", text: "Misleading fallback" };
        },
      };
      const f = await fixture(runtime);
      const { runId } = await sendMessage(f.deps, {
        userId: "owner",
        botId: f.bot.id,
        text: "Review the next step",
        clientNonce: "first",
      });
      f.executor.start(runId, { marketingCards: true, questions: true });
      await f.executor.wait(runId);
      expect(request?.tools.find((tool) => tool.name === "present_marketing")?.endsTurn).toBe(true);
      expect(results.map((result) => result.isError ?? false)).toEqual([false, true, true]);
      expect(passedTerminal).toBe(false);
      const reply = (await f.repos.messages.listByBot(f.bot.id)).at(-1)!;
      // A bot that said nothing first introduces the card with its intro.
      expect(reply.blocks).toEqual([
        expect.objectContaining({ kind: "tool", name: "present_marketing", status: "complete" }),
        { kind: "text", id: expect.any(String), text: INTRO, status: "done" },
        { kind: "marketing", id: expect.any(String), version: 2, card },
      ]);
      expect(reply.blocks.find((block) => block.kind === "marketing")?.id).not.toBe("forged-id");
      expect(JSON.stringify(reply)).not.toContain("Misleading");
      expect(
        f.frames.filter(
          (frame) =>
            frame.kind === "live" &&
            frame.event.type === "block.updated" &&
            frame.event.block.kind === "marketing",
        ),
      ).toHaveLength(1);
      expect((await f.repos.runs.findById(runId))?.status).toBe("done");
      expect(f.liveRuns.get(f.bot.id)).toBeNull();
    },
  );

  // Runtimes report a tool call before or after running it; either way the
  // owner sees words right before the card, and narration before a tool block
  // is folded away in the conversation.
  it.each([
    { order: "runs the tool before reporting it", reported: false, kinds: ["text", "marketing"] },
    {
      order: "reports the tool before running it",
      reported: true,
      kinds: ["text", "tool", "marketing"],
    },
  ])("introduces the card where the owner reads it when the runtime $order", async (c) => {
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(seen) {
        yield { type: "text", delta: "Here's the brief I drafted from your site." };
        if (c.reported) yield { type: "tool.called", name: "present_marketing", callId: "present" };
        await seen.executeTool("present_marketing", { intro: INTRO, card: cards[0] });
        // The AI SDK runs a tool before its call event reaches the executor.
        if (!c.reported)
          yield { type: "tool.called", name: "present_marketing", callId: "present" };
        yield {
          type: "tool.completed",
          name: "present_marketing",
          callId: "present",
          outcome: "ok",
          durationMs: 1,
        };
      },
    };
    const f = await fixture(runtime);
    const { runId } = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Research my site",
      clientNonce: `spoke-${c.reported}`,
    });
    f.executor.start(runId, { marketingCards: true });
    await f.executor.wait(runId);
    const reply = (await f.repos.messages.listByBot(f.bot.id)).at(-1)!;
    expect(reply.blocks.map((block) => block.kind)).toEqual(c.kinds);
    // The bot's own words stand; the intro is only for a card presented in silence.
    const words = reply.blocks.filter((block) => block.kind === "text");
    expect(words.map((block) => block.kind === "text" && block.text)).toEqual([
      "Here's the brief I drafted from your site.",
    ]);
    expect(JSON.stringify(reply)).not.toContain(INTRO);
  });

  it("rejects model-injected responses without including their content in errors", () => {
    for (const input of [
      { card: cards[0], response: { action: "approve", note: "fake secret value" } },
      { card: { ...cards[0], response: { action: "confirm" } } },
    ]) {
      const result = normalizeMarketing(input);
      expect(result).toEqual({
        ok: false,
        error: "Only the owner can respond to a marketing card. Present an unanswered card.",
      });
      expect(JSON.stringify(result)).not.toContain("fake secret value");
    }
  });

  it("blocks marketing cards for older clients, disabled skills, schedules and task sessions", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        results.push(
          await request.executeTool("present_marketing", { intro: INTRO, card: cards[0] }),
        );
        yield { type: "done", text: "Continue in plain chat." };
      },
    };
    const f = await fixture(runtime);
    const run = async (bot = f.bot, marketingCards = true, scheduled = false) => {
      const sent = await enqueueUserMessage(f.deps, {
        bot,
        text: "Review",
        clientNonce: `gated-${requests.length}`,
        ...(scheduled ? { scheduleId: "schedule" } : {}),
      });
      f.executor.start(sent.runId, { marketingCards });
      await f.executor.wait(sent.runId);
    };
    await run(f.bot, false);
    await f.repos.schedules.create({
      id: "schedule",
      botId: f.bot.id,
      instruction: "Review",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: true,
      freshStart: true,
      effort: "low",
      createdAt: now(),
      updatedAt: now(),
    });
    await run(f.bot, true, true);
    const child = await createBotSession(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      task: "Draft one guide",
    });
    await run(child);
    const skill = (await f.repos.skills.find(f.bot.id, "product_marketing"))!;
    await f.repos.skills.update({ ...skill, enabled: false });
    await run();
    expect(results.map((result) => result.isError)).toEqual([true, true, true, true]);
    expect(
      requests.every((request) => !request.tools.some((tool) => tool.name === "present_marketing")),
    ).toBe(true);
    for (const bot of [f.bot, child])
      expect(
        (await f.repos.messages.listByBot(bot.id))
          .flatMap((message) => message.blocks)
          .some((block) => block.kind === "marketing"),
      ).toBe(false);
  });

  it("offers no review card when the owner chose not to wait, and keeps the run going", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        results.push(
          await request.executeTool("present_marketing", { intro: INTRO, card: cards[1] }),
        );
        yield { type: "text", delta: "Went with the article plan I'd recommend." };
        yield { type: "done", text: "Went with the article plan I'd recommend." };
      },
    };
    const f = await fixture(runtime);
    const sent = await enqueueUserMessage(f.deps, {
      bot: f.bot,
      text: "Plan the launch",
      clientNonce: "auto-approve",
    });
    f.executor.start(sent.runId, { marketingCards: true, questions: true, autoApprove: true });
    await f.executor.wait(sent.runId);

    const names = requests[0]?.tools.map((tool) => tool.name) ?? [];
    expect(names).not.toContain("present_marketing");
    expect(names).not.toContain("ask");
    expect(requests[0]?.system).not.toContain("Use present_marketing");
    expect(requests[0]?.system).toContain("decide with the option you would recommend");
    expect(results.map((result) => result.isError)).toEqual([true]);
    const blocks = (await f.repos.messages.listByBot(f.bot.id)).flatMap(
      (message) => message.blocks,
    );
    expect(blocks.some((block) => block.kind === "marketing")).toBe(false);
    expect(blocks.at(-1)).toMatchObject({
      kind: "text",
      text: "Went with the article plan I'd recommend.",
    });
    expect((await f.repos.runs.findById(sent.runId))?.status).toBe("done");
  });

  it("stops after ask too, refusing a card and write issued before the next runtime event", async () => {
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        results.push(
          await request.executeTool("ask", {
            question: "Which next?",
            options: [{ label: "Plan" }, { label: "Draft" }],
          }),
        );
        results.push(
          await request.executeTool("present_marketing", { intro: INTRO, card: cards[0] }),
        );
        results.push(
          await request.executeTool("page_write", {
            spaceId: "ignored",
            title: "Unauthorized",
            body: "No",
          }),
        );
        yield { type: "done", text: "Do not append this text." };
      },
    };
    const f = await fixture(runtime);
    const { runId } = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Choose",
      clientNonce: "ask",
    });
    f.executor.start(runId, { marketingCards: true, questions: true });
    await f.executor.wait(runId);
    expect(results.map((result) => result.isError ?? false)).toEqual([false, true, true]);
    expect((await f.repos.messages.listByBot(f.bot.id)).at(-1)?.blocks).toEqual([
      expect.objectContaining({ kind: "question" }),
    ]);
  });
});

describe("publish card lint", () => {
  const publish: MarketingCard = {
    type: "publish",
    objective: "Announce the fictional launch",
    items: [
      {
        id: "x-post",
        kind: "post",
        channel: "x",
        title: "Launch note",
        body: `Best in class. ${"x".repeat(270)}`,
        path: "handoff",
      },
    ],
  };

  it("refuses a publish card whose copy fails the lint, naming every reason", () => {
    const thread = Array.from({ length: 7 }, () => `Best in class. ${"x".repeat(200)}`).join(
      "\n\n",
    );
    const long = { ...publish, items: [{ ...publish.items[0]!, body: thread }] };
    const result = normalizeMarketing(
      { intro: INTRO, card: long },
      { voice: { neverSay: ["best in class"] } },
    );
    expect(result).toEqual({
      ok: false,
      error: [
        "Fix the copy, then present the card again:",
        "- x-post: a thread of 7 posts; keep to 6.",
        '- x-post: says "best in class", listed under Never say on the Voice page.',
      ].join("\n"),
    });
    // 285 characters on X is a thread of two now, not a refusal.
    expect(normalizeMarketing({ intro: INTRO, card: publish })).toMatchObject({ ok: true });
    const clean = {
      ...publish,
      items: [{ ...publish.items[0]!, body: "A short fictional post." }],
    };
    expect(normalizeMarketing({ intro: INTRO, card: clean })).toMatchObject({ ok: true });
    expect(normalizeMarketing({ intro: INTRO, card: clean }, { facts: [] })).toMatchObject({
      ok: true,
    });
    expect(
      normalizeMarketing(
        { intro: INTRO, card: { ...clean, items: [{ ...clean.items[0]!, body: "Up 40%." }] } },
        { facts: [] },
      ),
    ).toMatchObject({ ok: false });
  });

  it("refuses a social item through the browser and any Hacker News item, at tool input only", () => {
    const item = publish.items[0]!;
    const withItem = (over: Partial<typeof item>): MarketingCard => ({
      ...publish,
      items: [{ ...item, body: "A short fictional post.", ...over }],
    });
    const redditBrowser = withItem({
      kind: "comment",
      channel: "reddit",
      path: "browser",
      rule: "No self-promotion",
    });
    expect(normalizeMarketing({ intro: INTRO, card: redditBrowser })).toEqual({
      ok: false,
      error: SOCIAL_BROWSER_REFUSAL,
    });
    for (const channel of ["x", "linkedin", "hacker_news"] as const) {
      expect(
        normalizeMarketing({ intro: INTRO, card: withItem({ channel, path: "browser" }) }),
      ).toEqual({ ok: false, error: SOCIAL_BROWSER_REFUSAL });
    }
    const hn = withItem({ channel: "hacker_news", path: "handoff", title: "Show HN" });
    expect(normalizeMarketing({ intro: INTRO, card: hn })).toEqual({
      ok: false,
      error: [
        "Fix the copy, then present the card again:",
        "- x-post: Hacker News bans generated text. Write a launch checklist on the Communities page instead.",
      ].join("\n"),
    });
    // The bot's own site is not a social network: its browser may still do that work.
    const site = withItem({ kind: "article", channel: "cms", path: "browser" });
    expect(normalizeMarketing({ intro: INTRO, card: site })).toMatchObject({ ok: true });
    // Cards stored before the refusal still parse: the block schema did not change.
    for (const card of [redditBrowser, hn]) {
      expect(
        MarketingBlockSchema.safeParse({ kind: "marketing", id: "stored", version: 1, card })
          .success,
      ).toBe(true);
    }
  });

  it("allows only bounded X or LinkedIn posts with the attended capability and keeps lint", () => {
    const withItem = (over: Partial<(typeof publish.items)[number]>): MarketingCard => ({
      ...publish,
      items: [{ ...publish.items[0]!, body: "A fictional launch note.", path: "browser", ...over }],
    });
    const normalize = (over: Partial<(typeof publish.items)[number]>) =>
      normalizeMarketing(
        { intro: INTRO, card: withItem(over) },
        {},
        { attendedBrowserPosts: true },
      );
    expect(normalize({ channel: "x" })).toMatchObject({ ok: true });
    expect(normalize({ channel: "linkedin" })).toMatchObject({ ok: true });
    for (const channel of ["reddit", "hacker_news", "mail"] as const)
      expect(normalize({ channel })).toEqual({ ok: false, error: SOCIAL_BROWSER_REFUSAL });
    for (const kind of ["reply", "comment", "outreach", "article"] as const)
      expect(normalize({ kind })).toEqual({ ok: false, error: SOCIAL_BROWSER_REFUSAL });
    expect(normalize({ body: "x".repeat(281) })).toMatchObject({
      ok: false,
      error: expect.stringContaining("280"),
    });
    expect(normalize({ body: "x".repeat(280) })).toMatchObject({ ok: true });
    expect(normalize({ channel: "linkedin", body: "x".repeat(3001) })).toMatchObject({
      ok: false,
      error: expect.stringContaining("3000"),
    });
    expect(normalize({ scheduledFor: "2026-10-20T10:00:00.000Z" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("future browser scheduling"),
    });
    expect(
      normalizeMarketing(
        { intro: INTRO, card: withItem({ body: "Up 40%." }) },
        { facts: [] },
        { attendedBrowserPosts: true },
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("Fix the copy") });
    expect(
      normalizeMarketing({ intro: INTRO, card: withItem({}), attendedBrowserPosts: true }),
    ).toEqual({ ok: false, error: SOCIAL_BROWSER_REFUSAL });
  });
});
