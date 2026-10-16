import { createFakeRepoProvider } from "@hush/adapters";
import type { appContract } from "@hush/contracts";
import type { AgentRunRequest, AgentRuntime } from "@hush/core";
import {
  createBotLocks,
  createMemoryRepos,
  createMemoryVault,
  createProviderRegistry,
  encodeConnectionToken,
} from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

const before =
  '<html><head><title>Product</title><meta name="description" content="Plan work."></head><body>Plan work.</body></html>';
const after = before.replace("<title>Product</title>", "<title>Product for teams</title>");

async function fixture(run?: (request: AgentRunRequest) => Promise<void>, configured = true) {
  const repos = createMemoryRepos();
  const locks = createBotLocks();
  const now = () => new Date("2026-10-13T12:00:00.000Z");
  const vault = createMemoryVault();
  const repo = createFakeRepoProvider({ vault, now });
  repo.inspect().branches.set("main", [{ path: "index.html", content: before }]);
  const providers = createProviderRegistry({ repo: { github: repo } });
  const runtime: AgentRuntime = {
    inference: "standard",
    async *run(request) {
      if (run) await run(request);
      yield { type: "done", text: "Prepared." };
    },
  };
  const app = createApp({
    repos,
    now,
    locks,
    runtime,
    model: "scripted",
    scheduleTickMs: 0,
    computerIdleMs: 0,
    ...(configured
      ? { connections: { vault, providers, stateKey: new Uint8Array(32).fill(1) } }
      : {}),
    fetch: {
      fetchText: async () => ({
        status: 200,
        finalUrl: "https://product.example/",
        contentType: "text/html",
        text: before,
      }),
    },
  });
  function client() {
    let cookie = "";
    return createORPCClient<ContractRouterClient<typeof appContract>>(
      new RPCLink({
        url: "http://hush.test/rpc",
        fetch: async (input, init) => {
          const request = new Request(input, init);
          if (cookie) request.headers.set("cookie", cookie);
          const response = await app.request(request);
          const changed = response.headers.getSetCookie().at(-1);
          if (changed) cookie = changed.split(";", 1)[0] ?? "";
          return response;
        },
      }),
    );
  }
  const owner = client();
  await owner.auth.onboard();
  await owner.teams.create({ name: "Fictional workspace" });
  await owner.billing.subscribe({ planId: "top_secret", term: "month" });
  const { userId } = await owner.auth.me();
  const { bot } = await owner.bots.create({ name: "Product CMO", templateId: "cmo" });
  const secret = await vault.put(
    encodeConnectionToken({ accessToken: "fictional-local-only-token" }),
    "connection",
  );
  await repos.connections.create({
    id: "connection",
    botId: bot.id,
    userId,
    provider: "github",
    kind: "app_install",
    status: "connected",
    scopes: [],
    secretId: secret.id,
    destinations: [],
    lastVerifiedAt: now(),
    revokedAt: null,
    version: 1,
    createdAt: now(),
    updatedAt: now(),
  });
  const bind = () =>
    owner.seo.bindRepository({
      botId: bot.id,
      connectionId: "connection",
      repoId: "1",
      baseBranch: "main",
      siteRoot: "",
      siteUrl: "https://product.example/",
      expectedVersion: null,
    });
  const source = await repo.seo?.readSource({
    connection: secret,
    repoId: "1",
    ref: "main",
    paths: [],
  });
  const patch = {
    botId: bot.id,
    sourceSha: source?.sourceSha ?? "",
    title: "Clarify the product title",
    summary: "Describe the existing team use case.",
    files: [{ path: "index.html", content: after }],
    expectations: [{ path: "/", kind: "title" as const, value: "Product for teams" }],
  };
  const settle = async () => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const active = await repos.runs.findActiveByBot(bot.id);
      if (!active) return;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    throw new Error("Fictional run did not settle");
  };
  return { repos, repo, owner, client, bot, bind, patch, settle };
}

describe("repository SEO in chat", () => {
  it("binds, prepares and opens the exact reviewed patch as one durable PR", async () => {
    const f = await fixture();
    expect(
      (await f.owner.seo.repositories({ botId: f.bot.id, connectionId: "connection" }))
        .repositories,
    ).toEqual([{ id: "1", fullName: "fake/site", defaultBranch: "main" }]);
    await f.bind();
    const { change } = await f.owner.seo.prepare(f.patch);
    expect(change.status).toBe("prepared");
    expect(change.liveBaseline).toBe("different");
    const workspace = await f.owner.seo.get({ botId: f.bot.id });
    expect(workspace.changes[0]?.files).toEqual([{ path: "index.html" }]);
    expect(JSON.stringify(workspace)).not.toContain("<html>");
    expect(
      (await f.owner.seo.change({ botId: f.bot.id, changeId: change.id })).change.files,
    ).toEqual([{ path: "index.html", before, after }]);
    expect(f.repo.inspect().pullRequests).toHaveLength(0);
    await expect(
      f.owner.seo.openPr({
        botId: f.bot.id,
        changeId: change.id,
        expectedVersion: change.version + 1,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const opened = await f.owner.seo.openPr({
      botId: f.bot.id,
      changeId: change.id,
      expectedVersion: change.version,
    });
    expect(opened.change.status).toBe("pr_open");
    expect(opened.change.approval?.authority).toBe("owner");
    expect(f.repo.inspect().branches.get("main")?.[0]?.content).toBe(before);
    await f.owner.seo.openPr({
      botId: f.bot.id,
      changeId: change.id,
      expectedVersion: change.version,
    });
    expect(f.repo.inspect().pullRequests).toHaveLength(1);
    f.repo.setPullRequestState(1, "merged");
    expect(
      (await f.owner.seo.refresh({ botId: f.bot.id, changeId: change.id })).change.status,
    ).toBe("merged");
  });
  it("scopes all reads and approval to the authenticated owner", async () => {
    const f = await fixture();
    await f.bind();
    const { change } = await f.owner.seo.prepare(f.patch);
    const stranger = f.client();
    await stranger.auth.onboard();
    await expect(stranger.seo.get({ botId: f.bot.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      stranger.seo.change({ botId: f.bot.id, changeId: change.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      stranger.seo.openPr({
        botId: f.bot.id,
        changeId: change.id,
        expectedVersion: change.version,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(f.repo.inspect().pullRequests).toHaveLength(0);
  });
  it("allows empty-state reads without a configured provider and never implies connected", async () => {
    const f = await fixture(undefined, false);
    expect(await f.owner.seo.get({ botId: f.bot.id })).toEqual({
      binding: null,
      changes: [],
      weeklyPrsUsed: 0,
      schedule: null,
      defaultTimeZone: "UTC",
      autopilotPaused: false,
    });
    await expect(f.bind()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });
  it("persists a native card without a computer and ends the turn before later writes", async () => {
    let reached = false;
    const f = await fixture(async (request) => {
      expect(request.tools.some((tool) => tool.name === "present_seo" && tool.endsTurn)).toBe(true);
      expect(request.tools.some((tool) => tool.name === "seo_prepare")).toBe(true);
      expect(request.tools.some((tool) => /seo_(bind|merge|configure|open)/.test(tool.name))).toBe(
        false,
      );
      const response = await request.executeTool("present_seo", { purpose: "connect" });
      expect(response.isError).not.toBe(true);
      expect(
        (await request.executeTool("space_create", { name: "Forbidden later write" })).isError,
      ).toBe(true);
      reached = true;
    });
    await f.owner.chat.send({
      botId: f.bot.id,
      text: "Prepare SEO fixes",
      clientNonce: "seo-request",
      marketingCards: true,
    });
    await f.settle();
    expect(reached).toBe(true);
    const messages = await f.repos.messages.listByBot(f.bot.id);
    expect(
      messages.flatMap((message) => message.blocks).filter((block) => block.kind === "seo"),
    ).toHaveLength(1);
    expect(JSON.stringify(messages)).not.toContain("fictional-local-only-token");
    // A connect card vouches for no change, and is not the owner's to answer in chat.
    expect(await f.repos.runs.findLatestByBot(f.bot.id)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
  });
  it("a model cannot supply owner approval or enable autopilot", async () => {
    const errors: boolean[] = [];
    const f = await fixture(async (request) => {
      errors.push(
        (await request.executeTool("seo_prepare", { ...f.patch, approval: "owner" })).isError ===
          true,
      );
      errors.push(
        (
          await request.executeTool("present_seo", {
            purpose: "review",
            changeId: "another-products-change",
            approval: true,
          })
        ).isError === true,
      );
    });
    await f.bind();
    await f.owner.chat.send({
      botId: f.bot.id,
      text: "Prepare a review",
      clientNonce: "no-authority",
      marketingCards: true,
    });
    await f.settle();
    expect(errors).toEqual([true, true]);
    expect(f.repo.inspect().pullRequests).toHaveLength(0);
  });
  it("enabling SEO autopilot creates recurring work and turning it off stops that schedule", async () => {
    const f = await fixture();
    const { binding } = await f.bind();
    const enabled = await f.owner.seo.configureAutopilot({
      botId: f.bot.id,
      expectedVersion: binding.version,
      enabled: true,
      weeklyPrCap: 1,
    });
    const workspace = await f.owner.seo.get({ botId: f.bot.id });
    expect(workspace.schedule).toMatchObject({
      enabled: true,
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
    });
    expect(workspace.schedule?.nextRunAt).not.toBeNull();
    expect(await f.repos.schedules.listByBot(f.bot.id)).toHaveLength(1);
    await f.owner.seo.configureAutopilot({
      botId: f.bot.id,
      expectedVersion: enabled.binding.version,
      enabled: false,
      weeklyPrCap: 1,
    });
    expect((await f.owner.seo.get({ botId: f.bot.id })).schedule).toMatchObject({
      enabled: false,
      nextRunAt: null,
    });
  });
  it("the bot can open a routine draft only under saved SEO autopilot consent", async () => {
    let storedStatus: string | undefined;
    const f = await fixture(async (request) => {
      const { botId: _botId, ...input } = f.patch;
      const answer = await request.executeTool("seo_prepare", input);
      expect(answer.isError).not.toBe(true);
      const text = answer.parts.find((part) => part.type === "text");
      storedStatus = text?.type === "text" ? JSON.parse(text.text).status : undefined;
    });
    const { binding } = await f.bind();
    await f.owner.seo.configureAutopilot({
      botId: f.bot.id,
      expectedVersion: binding.version,
      enabled: true,
      weeklyPrCap: 1,
    });
    await f.owner.chat.send({
      botId: f.bot.id,
      text: "Prepare a focused SEO fix",
      clientNonce: "saved-authority",
      marketingCards: true,
    });
    await f.settle();
    expect(storedStatus).toBe("pr_open");
    expect(f.repo.inspect().pullRequests).toHaveLength(1);
    const workspace = await f.owner.seo.get({ botId: f.bot.id });
    expect(workspace.weeklyPrsUsed).toBe(1);
    expect(workspace.changes[0]?.approval?.authority).toBe("autopilot");
  });
  it("runs the recurring task through the real executor and refuses it after SEO is turned off", async () => {
    let runs = 0;
    const f = await fixture(async (request) => {
      runs += 1;
      for (const name of [
        "propose_post",
        "propose_article",
        "publish_draft",
        "item_update",
        "delegate",
        "shell",
        "mailbox_info",
      ]) {
        expect(request.tools.some((tool) => tool.name === name)).toBe(false);
        expect((await request.executeTool(name, {})).isError).toBe(true);
      }
      const { botId: _botId, ...input } = f.patch;
      const prepared = await request.executeTool("seo_prepare", input);
      expect(prepared.isError).not.toBe(true);
      const part = prepared.parts.find((candidate) => candidate.type === "text");
      const receipt = part?.type === "text" ? JSON.parse(part.text) : undefined;
      expect(receipt.status).toBe("pr_open");
      expect(
        (await request.executeTool("present_seo", { purpose: "status", changeId: receipt.id }))
          .isError,
      ).not.toBe(true);
    });
    const { binding } = await f.bind();
    const enabled = await f.owner.seo.configureAutopilot({
      botId: f.bot.id,
      expectedVersion: binding.version,
      enabled: true,
      weeklyPrCap: 1,
    });
    const workspace = await f.owner.seo.get({ botId: f.bot.id });
    const target = { botId: f.bot.id, scheduleId: workspace.schedule?.id ?? "missing" };
    expect((await f.owner.schedules.runNow(target)).runId).not.toBeNull();
    await f.settle();
    expect(runs).toBe(1);
    expect(f.repo.inspect().pullRequests).toHaveLength(1);
    // The occurrence presented a real prepared change whose structural checks passed, while its
    // build had not run and CI was pending: the server's check, not the model's word.
    const change = (await f.repos.seo.changes(f.bot.id, 1))[0]?.data;
    expect(change?.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "scope", status: "passed" }),
        expect.objectContaining({ id: "size", status: "passed" }),
        expect.objectContaining({ id: "html", status: "passed" }),
        expect.objectContaining({ id: "build", status: "not_run" }),
        expect.objectContaining({ id: "ci", status: "pending" }),
      ]),
    );
    expect(await f.repos.runs.findLatestByBot(f.bot.id)).toMatchObject({
      status: "done",
      outcome: "achieved",
      reason: "check",
    });
    expect(
      (await f.repos.messages.listByBot(f.bot.id))
        .flatMap((message) => message.blocks)
        .filter((block) => block.kind === "seo"),
    ).toHaveLength(1);
    await f.owner.seo.configureAutopilot({
      botId: f.bot.id,
      expectedVersion: enabled.binding.version,
      enabled: false,
      weeklyPrCap: 1,
    });
    expect(await f.owner.schedules.runNow(target)).toEqual({ runId: null });
    expect(runs).toBe(1);
  });
  it("records an occurrence whose SEO autopilot was turned off mid run as paused", async () => {
    const refused: boolean[] = [];
    const between: { turnOff?: () => Promise<unknown> } = {};
    const f = await fixture(async (request) => {
      refused.push((await request.executeTool("seo_get", {})).isError === true);
      await between.turnOff?.();
      refused.push((await request.executeTool("seo_get", {})).isError === true);
    });
    const { binding } = await f.bind();
    const enabled = await f.owner.seo.configureAutopilot({
      botId: f.bot.id,
      expectedVersion: binding.version,
      enabled: true,
      weeklyPrCap: 1,
    });
    between.turnOff = () =>
      f.owner.seo.configureAutopilot({
        botId: f.bot.id,
        expectedVersion: enabled.binding.version,
        enabled: false,
        weeklyPrCap: 1,
      });
    const workspace = await f.owner.seo.get({ botId: f.bot.id });
    const target = { botId: f.bot.id, scheduleId: workspace.schedule?.id ?? "missing" };
    expect((await f.owner.schedules.runNow(target)).runId).not.toBeNull();
    await f.settle();
    expect(refused).toEqual([false, true]);
    // The owner switched the work off; nobody pressed Stop.
    const run = await f.repos.runs.findLatestByBot(f.bot.id);
    expect(run).toMatchObject({ status: "cancelled", outcome: "stopped", reason: "paused" });
    const events = await f.repos.events.listSince(f.bot.id, 0);
    expect(events.filter((event) => event.type === "run.cancelled")).toEqual([
      expect.objectContaining({ runId: run?.id, outcome: "stopped", reason: "paused" }),
    ]);
  });
});
