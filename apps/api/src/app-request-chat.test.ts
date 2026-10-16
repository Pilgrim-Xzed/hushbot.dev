import { createFakeComputerProvider } from "@hush/adapters";
import type { AppRequestBlock, appContract } from "@hush/contracts";
import type { AgentRunRequest, AgentRuntime } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

const proposal: AppRequestBlock = {
  kind: "app",
  id: "sample-app",
  appId: "linkedin",
  reason: "Check a launch destination",
};

async function setup() {
  const repos = createMemoryRepos();
  const requests: AgentRunRequest[] = [];
  const runtime: AgentRuntime = {
    inference: "standard",
    async *run(request) {
      requests.push(request);
      yield { type: "done", text: "Manual draft ready." };
    },
  };
  const app = createApp({
    repos,
    runtime,
    computers: createFakeComputerProvider(),
    model: "scripted",
    scheduleTickMs: 0,
    computerIdleMs: 0,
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
  await client.teams.create({ name: "Fictional workspace" });
  await client.billing.subscribe({ planId: "top_secret", term: "month" });
  const { userId } = await client.auth.me();
  const bot = {
    id: "app-bot",
    userId,
    name: "Example bot",
    description: "",
    character: "hush" as const,
    createdAt: new Date(),
  };
  await repos.bots.create(bot);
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
    text: "Publish everything now",
    clientNonce: "ready",
    appAnswer: { blockId: proposal.id, action: "continue" as const },
    appRequests: true,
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

describe("app request chat RPC", () => {
  it("forwards native capability and records owner-ready without trusting caller text", async () => {
    const f = await setup();
    const opened = await f.client.computer.openRequestedApp({
      botId: f.bot.id,
      blockId: proposal.id,
    });
    const result = await f.client.chat.send(f.input);
    expect((await f.settle()).status).toBe("done");
    const snapshot = await f.client.chat.get({ botId: f.bot.id, appRequests: true });
    const block = snapshot.messages.find((message) => message.id === "proposal")
      ?.blocks[0] as AppRequestBlock;
    expect(block.response).toEqual({ action: "continue" });
    const owner = snapshot.messages.find((message) => message.role === "user")?.blocks[0];
    expect(owner?.kind === "text" && owner.appReceipt).toEqual({
      blockId: proposal.id,
      appId: proposal.appId,
      signInId: opened.control.signIn?.id,
      response: { action: "continue" },
    });
    expect(f.requests[0]?.prompt).not.toContain("Publish everything now");
    expect(f.requests[0]?.tools.some((tool) => tool.name === "request_app")).toBe(true);
    expect((await f.client.computer.status({ botId: f.bot.id })).control.holder).toBe("bot");
    await f.client.computer.takeOver({ botId: f.bot.id });
    expect(await f.client.chat.send(f.input)).toMatchObject({
      runId: result.runId,
      replayed: true,
    });
    expect((await f.client.computer.status({ botId: f.bot.id })).control.holder).toBe("owner");
    expect(f.requests).toHaveLength(1);
  });

  it("refuses stale or mixed decisions rather than sending arbitrary input text", async () => {
    const f = await setup();
    for (const change of [
      { appAnswer: { ...f.input.appAnswer, blockId: "stale" } },
      { answering: { blockId: "question", selected: [0] } },
      { marketingAnswer: { blockId: "marketing", version: 1, action: "confirm" as const } },
    ])
      await expect(f.client.chat.send({ ...f.input, ...change })).rejects.toMatchObject({
        code: "CONFLICT",
      });
    expect(
      (await f.repos.messages.listByBot(f.bot.id)).filter((message) => message.role === "user"),
    ).toHaveLength(0);
    expect(f.requests).toHaveLength(0);
  });

  it.each([true, false])(
    "reload heals an interrupted app decision and preserves caller capability %s",
    async (appRequests) => {
      const f = await setup();
      await f.client.computer.openRequestedApp({ botId: f.bot.id, blockId: proposal.id });
      vi.spyOn(f.repos.messages, "update").mockRejectedValueOnce(
        new Error("Sample unavailable storage"),
      );
      await expect(f.client.chat.send(f.input)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
      expect(await f.repos.runs.findLatestByBot(f.bot.id)).toBeNull();
      const snapshot = await f.client.chat.get({ botId: f.bot.id, appRequests });
      expect(
        (
          snapshot.messages.find((message) => message.id === "proposal")
            ?.blocks[0] as AppRequestBlock
        )?.response,
      ).toEqual({ action: "continue" });
      expect((await f.settle()).status).toBe("done");
      expect(f.requests).toHaveLength(1);
      expect(f.requests[0]?.tools.some((tool) => tool.name === "request_app")).toBe(appRequests);
      expect((await f.client.computer.status({ botId: f.bot.id })).control.holder).toBe("bot");
      expect(
        (await f.repos.messages.listByBot(f.bot.id)).filter((message) => message.role === "user"),
      ).toHaveLength(1);
    },
  );
});
