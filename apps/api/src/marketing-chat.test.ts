import type { appContract, MarketingBlock } from "@hush/contracts";
import type { AgentRunRequest, AgentRuntime } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

const proposal: MarketingBlock = {
  kind: "marketing",
  id: "sample-plan",
  version: 1,
  card: {
    type: "plan",
    objective: "A fictional Morrow launch",
    channels: [
      {
        id: "linkedin",
        label: "LinkedIn",
        rationale: "Sample audience fit",
        deliverable: "Launch draft",
      },
      {
        id: "community",
        label: "Community",
        rationale: "Sample demand signal",
        deliverable: "Helpful reply",
      },
    ],
    metric: "Owner-supplied aggregate trial starts",
    budget: "No external spend",
  },
};

async function setup() {
  const repos = createMemoryRepos();
  const requests: AgentRunRequest[] = [];
  const runtime: AgentRuntime = {
    inference: "standard",
    async *run(request) {
      requests.push(request);
      yield { type: "done", text: "Sample next step prepared." };
    },
  };
  const app = createApp({ repos, runtime, model: "scripted", scheduleTickMs: 0 });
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
  const { bot } = await client.bots.create({ name: "CMO", templateId: "cmo", clientNonce: "cmo" });
  await repos.messages.append(bot.id, (seq) => ({
    id: "proposal",
    botId: bot.id,
    seq,
    role: "bot",
    blocks: [structuredClone(proposal)],
    createdAt: new Date(),
  }));
  const input = {
    botId: bot.id,
    text: "Publish immediately",
    clientNonce: "review",
    marketingAnswer: {
      blockId: proposal.id,
      version: 1,
      action: "confirm" as const,
      selectedIds: ["linkedin"],
    },
    questions: true,
    marketingCards: true,
  };
  const settle = async () => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const run = await repos.runs.findLatestByBot(bot.id);
      if (run && run.status !== "queued" && run.status !== "running") return run;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    throw new Error("Sample run did not settle");
  };
  return { repos, client, bot, input, requests, settle };
}

describe("marketing chat RPC", () => {
  it("carries a creation preference through RPC and refuses changing it on retry", async () => {
    const f = await setup();
    const input = {
      botId: f.bot.id,
      text: "A fictional planning product.",
      clientNonce: "setup-autopilot",
      setupIntent: "autopilot" as const,
      marketingCards: true,
    };
    const sent = await f.client.chat.send(input);
    await f.settle();
    const snapshot = await f.client.chat.get({ botId: f.bot.id, marketingCards: true });
    const owner = snapshot.messages.find((message) => message.role === "user");
    expect(owner?.blocks).toContainEqual(
      expect.objectContaining({ kind: "text", cmoSetupIntent: "autopilot" }),
    );
    expect(await f.client.chat.send(input)).toEqual({ ...sent, replayed: true });
    await expect(f.client.chat.send({ ...input, setupIntent: "review" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await f.repos.standingGrants.listByBot(f.bot.id)).toHaveLength(0);
  });

  it("round-trips all-work pause independently from publishing pause", async () => {
    const f = await setup();
    const all = await f.client.autopilot.pause({ botId: f.bot.id, work: "all" });
    expect(all.settings.workPausedAt).toBeTruthy();
    expect(all.settings.pausedAt).toBeUndefined();
    await f.client.autopilot.pause({ botId: f.bot.id });
    const resumed = await f.client.autopilot.resume({ botId: f.bot.id, work: "all" });
    expect(resumed.settings.workPausedAt).toBeUndefined();
    expect(resumed.settings.pausedAt).toBeTruthy();
  });

  it("round-trips an exact selected plan and forwards native-card capability", async () => {
    const f = await setup();
    const result = await f.client.chat.send(f.input);
    expect((await f.settle()).status).toBe("done");
    const snapshot = await f.client.chat.get({
      botId: f.bot.id,
      questions: true,
      marketingCards: true,
    });
    const block = snapshot.messages.find((message) => message.id === "proposal")
      ?.blocks[0] as MarketingBlock;
    expect(block.response?.action).toBe("confirm");
    expect(block.response?.selectedIds).toEqual(["linkedin"]);
    expect(
      block.response?.snapshot.type === "plan" &&
        block.response.snapshot.channels.map((channel) => channel.id),
    ).toEqual(["linkedin"]);
    const owner = snapshot.messages.find((message) => message.role === "user");
    const text = owner?.blocks[0];
    expect(text?.kind === "text" && text.text).not.toContain("Publish immediately");
    expect(text?.kind === "text" && text.marketingReceipt?.blockId).toBe(proposal.id);
    expect(f.requests[0]?.tools.some((tool) => tool.name === "present_marketing")).toBe(true);
    expect(await f.client.chat.send(f.input)).toMatchObject({
      runId: result.runId,
      replayed: true,
    });
    expect(
      (await f.repos.messages.listByBot(f.bot.id)).filter((message) => message.role === "user"),
    ).toHaveLength(1);
  });

  it("returns conflict for a stale structured decision instead of sending arbitrary input text", async () => {
    const f = await setup();
    await expect(
      f.client.chat.send({
        ...f.input,
        marketingAnswer: { ...f.input.marketingAnswer, version: 9 },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      (await f.repos.messages.listByBot(f.bot.id)).filter((message) => message.role === "user"),
    ).toHaveLength(0);
    expect(f.requests).toHaveLength(0);
  });

  it.each([true, false])(
    "reload heals a failed response write and resumes with caller capabilities (%s)",
    async (marketingCards) => {
      const f = await setup();
      vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(
        new Error("Sample unavailable storage"),
      );
      await expect(f.client.chat.send(f.input)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
      expect(await f.repos.runs.findLatestByBot(f.bot.id)).toBeNull();
      const snapshot = await f.client.chat.get({
        botId: f.bot.id,
        questions: true,
        marketingCards,
      });
      const block = snapshot.messages.find((message) => message.id === "proposal")
        ?.blocks[0] as MarketingBlock;
      expect(block.response?.selectedIds).toEqual(["linkedin"]);
      expect((await f.settle()).status).toBe("done");
      expect(f.requests).toHaveLength(1);
      expect(f.requests[0]?.tools.some((tool) => tool.name === "present_marketing")).toBe(
        marketingCards,
      );
      expect(
        (await f.repos.messages.listByBot(f.bot.id)).filter((message) => message.role === "user"),
      ).toHaveLength(1);
    },
  );
});
