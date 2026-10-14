import { createFakeComputerProvider } from "@hush/adapters";
import type { appContract, Bot, MarketingCard } from "@hush/contracts";
import { CMO_PAGE_TITLES } from "@hush/contracts";
import type { AgentRunRequest, AgentRuntime, AgentToolResult } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

const brief: MarketingCard = {
  type: "brief",
  product: "Fictional Morrow",
  audience: "Small teams planning their next project",
  promise: "Keep a useful project plan in one place",
  facts: [{ claim: "A planning tool", evidence: "Owner supplied product description" }],
  voice: "Clear and practical",
  constraints: ["No external spend"],
  assumptions: ["Channel fit needs testing"],
};
const plan: MarketingCard = {
  type: "plan",
  objective: "Explain the product with useful examples",
  channels: [
    {
      id: "linkedin",
      label: "LinkedIn",
      rationale: "Team planning audience",
      deliverable: "A draft",
    },
    { id: "seo", label: "Search", rationale: "Existing product pages", deliverable: "An audit" },
  ],
  metric: "Owner supplied aggregate trial starts",
  budget: "No external spend",
};
const publish: MarketingCard = {
  type: "publish",
  objective: "Introduce the planning tool",
  items: [
    {
      id: "launch",
      kind: "post",
      channel: "linkedin",
      title: "Project planning",
      body: "Our planning tool keeps the next project in view.",
      path: "handoff",
    },
  ],
};

async function setup(
  cards: readonly MarketingCard[],
  options: {
    failWrite?: "brief" | "plan";
    extraCardInput?: Record<string, unknown>;
    site?: boolean;
    computer?: boolean;
    onlyFirstRun?: boolean;
  } = {},
) {
  const repos = createMemoryRepos();
  const requests: AgentRunRequest[] = [];
  const results: { name: string; result: AgentToolResult }[] = [];
  let bot: Bot;
  const runtime: AgentRuntime = {
    inference: "standard",
    async *run(request) {
      requests.push(request);
      if (options.onlyFirstRun && requests.length > 1) {
        yield { type: "done", text: "Ready to post the authorized copy." };
        return;
      }
      const storedBot = (await repos.bots.findById(bot.id))!;
      const team = (await repos.teams.findByOwnerId(storedBot.userId))!;
      let number = 0;
      for (const card of cards) {
        // The same successful page writes a model makes before presenting a card.
        if (card.type === "brief" || card.type === "plan") {
          const title = card.type === "brief" ? CMO_PAGE_TITLES.brief : CMO_PAGE_TITLES.campaign;
          const page = (await repos.pages.listBySpace(team.id, bot.templateSpaceId!)).find(
            (candidate) => candidate.title === title,
          )!;
          const input = {
            pageId: page.id,
            revision: page.revision + (options.failWrite === card.type ? 1 : 0),
            body: `## Summary\n\n${card.type === "brief" ? card.product : card.objective}\n\n${JSON.stringify(card)}`,
          };
          const callId = `save-${number}`;
          yield { type: "tool.called", name: "page_write", callId };
          const result = await request.executeTool("page_write", input);
          results.push({ name: "page_write", result });
          yield {
            type: "tool.completed",
            name: "page_write",
            callId,
            outcome: result.isError ? "error" : "ok",
            durationMs: 0,
          };
        }
        const name = "present_marketing";
        const callId = `card-${number++}`;
        yield { type: "tool.called", name, callId };
        const result = await request.executeTool(name, {
          intro: "The saved work is ready.",
          card: structuredClone(card),
          ...options.extraCardInput,
        });
        results.push({ name, result });
        yield {
          type: "tool.completed",
          name,
          callId,
          outcome: result.isError ? "error" : "ok",
          durationMs: 0,
        };
        // Mirror the real adapter: a successful terminal definition stops the model loop.
        if (!result.isError && request.tools.find((tool) => tool.name === name)?.endsTurn) return;
      }
      yield { type: "done", text: "The internal work is ready." };
    },
  };
  const app = createApp({
    repos,
    runtime,
    model: "scripted",
    scheduleTickMs: 0,
    computerIdleMs: 0,
    ...(options.computer ? { computers: createFakeComputerProvider() } : {}),
  });
  let cookie: string | undefined;
  const client: ContractRouterClient<typeof appContract> = createORPCClient(
    new RPCLink({
      url: "http://hush.test/rpc",
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (cookie) request.headers.set("cookie", cookie);
        const response = await app.request(request);
        const changed = response.headers.getSetCookie().at(-1);
        if (changed) cookie = changed.split(";", 1)[0];
        return response;
      },
    }),
  );
  await client.auth.onboard();
  await client.auth.confirmBackup();
  await client.teams.create({ name: "Fictional workspace" });
  await client.billing.subscribe({ planId: "top_secret", term: "month" });
  ({ bot } = await client.bots.create({ name: "CMO", templateId: "cmo", clientNonce: "cmo" }));
  const settle = async (runId: string) => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const run = await repos.runs.findById(runId);
      if (run && run.status !== "queued" && run.status !== "running") return run;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    throw new Error("Sample setup did not settle");
  };
  const send = async (setupIntent: "autopilot" | "review", clientNonce = "setup") => {
    const input = {
      botId: bot.id,
      text: options.site
        ? "https://example.com/"
        : "Fictional Morrow is a planning tool for small teams.",
      ...(options.site ? { site: "https://example.com/" } : {}),
      setupIntent,
      clientNonce,
      marketingCards: true,
      questions: true,
    };
    const sent = await client.chat.send(input);
    return { input, sent, run: await settle(sent.runId) };
  };
  const snapshot = () => client.chat.get({ botId: bot.id, marketingCards: true, questions: true });
  return { repos, client, bot, requests, results, send, snapshot, settle };
}

describe("CMO autopilot setup", () => {
  it("does not start a campaign before the product brief has been saved", async () => {
    const f = await setup([plan]);
    await f.send("autopilot");
    expect(f.results.at(-1)?.result.isError).toBe(true);
    expect(await f.repos.schedules.listByBot(f.bot.id)).toHaveLength(0);
    expect(
      (await f.snapshot()).messages
        .flatMap((message) => message.blocks)
        .some((block) => block.kind === "marketing"),
    ).toBe(false);
  });

  it("continues from a saved brief to the plan and schedules internal work without another owner message", async () => {
    const f = await setup([brief, plan], { site: true });
    const { input, sent, run } = await f.send("autopilot");
    expect(run.status).toBe("done");
    expect(f.results.filter(({ name }) => name === "present_marketing")).toHaveLength(2);
    expect(f.results.every(({ result }) => !result.isError)).toBe(true);
    const chat = await f.snapshot();
    const cards = chat.messages.flatMap((message) =>
      message.blocks.filter((block) => block.kind === "marketing"),
    );
    expect(cards.map((block) => block.card)).toEqual([brief, plan]);
    expect(cards.map((block) => block.response)).toEqual([undefined, undefined]);
    for (const block of cards) {
      expect(block.auto).toMatchObject({
        by: "autopilot",
        at: expect.any(String),
        page: {
          spaceId: f.bot.templateSpaceId,
          pageId: expect.any(String),
          revision: expect.any(Number),
        },
      });
      const bot = (await f.repos.bots.findById(f.bot.id))!;
      const team = (await f.repos.teams.findByOwnerId(bot.userId))!;
      const page = await f.repos.pages.findById(team.id, block.auto!.page.pageId);
      expect(page?.revision).toBe(block.auto!.page.revision);
      expect(page?.body).toContain(block.card.type === "brief" ? brief.product : plan.objective);
    }
    expect(cards[1]?.auto?.workMode).toBe("recurring");
    expect(chat.messages.filter((message) => message.role === "user")).toHaveLength(1);
    const schedules = await f.repos.schedules.listByBot(f.bot.id);
    expect(
      schedules
        .filter((schedule) => schedule.slot && schedule.enabled)
        .map((schedule) => schedule.slot)
        .sort(),
    ).toEqual(["measure", "search", "social"]);
    expect(await f.repos.marketingItems.listByBot(f.bot.id)).toHaveLength(0);
    expect(await f.repos.standingGrants.listByBot(f.bot.id)).toHaveLength(0);
    const autopilot = await f.client.autopilot.get({ botId: f.bot.id });
    expect(autopilot.work?.enabledSchedules).toBe(3);
    expect(autopilot.work?.nextRunAt).toEqual(expect.any(String));
    expect(autopilot.rows.every((row) => row.state === "off" && !row.mandate)).toBe(true);
    expect(await f.client.chat.send(input)).toEqual(sent);
    expect(f.requests).toHaveLength(1);
    expect(await f.repos.schedules.listByBot(f.bot.id)).toEqual(schedules);
  });

  it("keeps review mode at the brief with no recurring work", async () => {
    const f = await setup([brief, plan]);
    const { run } = await f.send("review");
    expect(run.status).toBe("done");
    expect(f.results.filter(({ name }) => name === "present_marketing")).toHaveLength(1);
    const cards = (await f.snapshot()).messages.flatMap((message) =>
      message.blocks.filter((block) => block.kind === "marketing"),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]?.response).toBeUndefined();
    expect(cards[0]?.auto).toBeUndefined();
    expect(await f.repos.schedules.listByBot(f.bot.id)).toHaveLength(0);
  });

  it("never turns setup intent into publishing authorization", async () => {
    const f = await setup([publish, plan]);
    const { run } = await f.send("autopilot");
    expect(run.status).toBe("done");
    const cards = (await f.snapshot()).messages.flatMap((message) =>
      message.blocks.filter((block) => block.kind === "marketing"),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]?.card).toEqual(publish);
    expect(cards[0]?.response).toBeUndefined();
    expect(cards[0]?.auto).toBeUndefined();
    expect(await f.repos.marketingItems.listByBot(f.bot.id)).toHaveLength(0);
    expect(await f.repos.standingGrants.listByBot(f.bot.id)).toHaveLength(0);
    expect(await f.repos.schedules.listByBot(f.bot.id)).toHaveLength(0);
  });

  it("never activates recurring work after the campaign save failed", async () => {
    const f = await setup([plan], { failWrite: "plan" });
    const { run } = await f.send("autopilot");
    expect(run.status).toBe("done");
    expect(f.results.find(({ name }) => name === "page_write")?.result.isError).toBe(true);
    expect(f.results.find(({ name }) => name === "present_marketing")?.result.isError).toBe(true);
    const cards = (await f.snapshot()).messages.flatMap((message) =>
      message.blocks.filter((block) => block.kind === "marketing"),
    );
    expect(cards.some((block) => block.auto)).toBe(false);
    expect(await f.repos.schedules.listByBot(f.bot.id)).toHaveLength(0);
    expect(await f.repos.standingGrants.listByBot(f.bot.id)).toHaveLength(0);
  });

  it("rejects a model-supplied automatic receipt", async () => {
    const f = await setup([brief], {
      extraCardInput: {
        auto: {
          by: "autopilot",
          at: "2026-10-13T00:00:00.000Z",
          page: { spaceId: "forged-space", pageId: "forged-page", revision: 1 },
        },
      },
    });
    const { run } = await f.send("autopilot");
    expect(run.status).toBe("done");
    expect(f.results.find(({ name }) => name === "present_marketing")?.result.isError).toBe(true);
    const cards = (await f.snapshot()).messages.flatMap((message) =>
      message.blocks.filter((block) => block.kind === "marketing"),
    );
    expect(cards).toHaveLength(0);
    expect(await f.repos.schedules.listByBot(f.bot.id)).toHaveLength(0);
  });

  it("does not reuse initial setup authority for later strategy reviews", async () => {
    const f = await setup([brief, plan, brief]);
    const { run } = await f.send("autopilot");
    expect(run.status).toBe("done");
    const cards = (await f.snapshot()).messages.flatMap((message) =>
      message.blocks.filter((block) => block.kind === "marketing"),
    );
    expect(cards.map((block) => block.card.type)).toEqual(["brief", "plan", "brief"]);
    expect(cards.map((block) => block.auto?.by)).toEqual(["autopilot", "autopilot", undefined]);
    expect(cards[2]?.response).toBeUndefined();
    expect(
      (await f.repos.schedules.listByBot(f.bot.id)).filter((schedule) => schedule.slot),
    ).toHaveLength(5);
  });

  it("keeps later chats in review mode and preserves owner-disabled schedules", async () => {
    const f = await setup([brief, plan]);
    await f.send("autopilot");
    const social = (await f.repos.schedules.listByBot(f.bot.id)).find(
      (schedule) => schedule.slot === "social",
    )!;
    await f.client.schedules.update({ botId: f.bot.id, scheduleId: social.id, enabled: false });
    const schedules = await f.repos.schedules.listByBot(f.bot.id);
    const { runId } = await f.client.chat.send({
      botId: f.bot.id,
      text: "Revisit the brief.",
      clientNonce: "later-review",
      marketingCards: true,
    });
    expect((await f.settle(runId)).status).toBe("done");
    const cards = (await f.snapshot()).messages.flatMap((message) =>
      message.blocks.filter((block) => block.kind === "marketing"),
    );
    expect(cards.map((block) => block.auto?.by)).toEqual(["autopilot", "autopilot", undefined]);
    expect(cards[2]?.response).toBeUndefined();
    expect(await f.repos.schedules.listByBot(f.bot.id)).toEqual(schedules);
    expect(f.requests).toHaveLength(2);
  });

  it("refuses converting the automatic setup receipt into an owner confirmation", async () => {
    const f = await setup([brief]);
    await f.send("autopilot");
    const before = await f.snapshot();
    const card = before.messages.flatMap((message) =>
      message.blocks.filter((block) => block.kind === "marketing"),
    )[0]!;
    expect(card.auto?.by).toBe("autopilot");
    await expect(
      f.client.chat.send({
        botId: f.bot.id,
        text: "Accept everything",
        clientNonce: "forged-owner-confirmation",
        marketingAnswer: { blockId: card.id, version: card.version, action: "confirm" },
        marketingCards: true,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await f.snapshot()).messages).toEqual(before.messages);
    expect(f.requests).toHaveLength(1);
    expect(await f.repos.schedules.listByBot(f.bot.id)).toHaveLength(0);
  });
});

describe("CMO attended browser publishing", () => {
  const browserPost: MarketingCard = {
    ...publish,
    items: publish.items.map((item) => ({ ...item, path: "browser" as const })),
  };

  it("uses the bot's browser after exact post authorization, without handing the post back", async () => {
    const f = await setup([brief, plan, browserPost], { computer: true, onlyFirstRun: true });
    await f.send("autopilot");
    const chat = await f.snapshot();
    const card = chat.messages
      .flatMap((message) => message.blocks)
      .find((block) => block.kind === "marketing" && block.card.type === "publish");
    expect(card?.kind).toBe("marketing");
    if (card?.kind !== "marketing") throw new Error("Missing publish card");
    expect(card.auto).toBeUndefined();
    expect(await f.repos.marketingItems.listByBot(f.bot.id)).toHaveLength(0);
    const authorized = await f.client.chat.send({
      botId: f.bot.id,
      text: "Post this copy",
      clientNonce: "authorize-browser-post",
      marketingCards: true,
      appRequests: true,
      marketingAnswer: {
        blockId: card.id,
        version: card.version,
        action: "authorize",
        selectedIds: ["launch"],
      },
    });
    expect((await f.settle(authorized.runId)).status).toBe("done");
    const [item] = await f.repos.marketingItems.listByBot(f.bot.id);
    expect(item).toMatchObject({
      path: "browser",
      status: "authorized",
      channel: "linkedin",
      body: publish.items[0]!.body,
    });
    expect(item?.remoteId).toBeUndefined();
    expect(await f.repos.standingGrants.listByBot(f.bot.id)).toHaveLength(0);
    expect(f.requests.at(-1)?.tools.some((tool) => tool.name === "item_get")).toBe(true);
  });

  it("does not offer browser posting when the bot has no computer", async () => {
    const f = await setup([browserPost]);
    await f.send("review");
    expect(f.results.at(-1)?.result.isError).toBe(true);
    expect(
      (await f.snapshot()).messages
        .flatMap((message) => message.blocks)
        .some((block) => block.kind === "marketing"),
    ).toBe(false);
    expect(await f.repos.marketingItems.listByBot(f.bot.id)).toHaveLength(0);
  });
});
