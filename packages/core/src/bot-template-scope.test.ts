import { describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentToolResult } from "./agent.js";
import { botTemplateContext } from "./bot-templates.js";
import { BotNotFoundError, sendMessage } from "./chat.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import type { Bot } from "./domain.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor } from "./executor.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { marketingBodyHash } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import { createBot, createBotSession } from "./services.js";
import type { SpaceToolName, SpaceToolRun } from "./space-tools.js";
import { executeSpaceTool } from "./space-tools.js";
import { editPage } from "./spaces.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-10-11T00:00:00.000Z");
const ownerId = "fictional-owner";

function text(result: AgentToolResult): string {
  return result.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

async function fixture() {
  const repos = createMemoryRepos();
  const locks = createBotLocks();
  const events = createBotEvents(repos.events, repos.bots);
  const deps = { repos, locks, events, now };
  await repos.users.create({
    id: ownerId,
    accountHash: "fictional-hash",
    createdAt: now(),
    backupConfirmedAt: now(),
  });
  const { teamId } = await seedEntitlement(repos, ownerId);
  const first = await createBot(deps, {
    userId: ownerId,
    name: "CMO",
    templateId: "cmo",
    clientNonce: "first",
  });
  const second = await createBot(deps, {
    userId: ownerId,
    name: "CMO",
    templateId: "cmo",
    clientNonce: "second",
  });
  const firstPages = await repos.pages.listBySpace(teamId, first.templateSpaceId!);
  const secondPages = await repos.pages.listBySpace(teamId, second.templateSpaceId!);
  const firstBrief = firstPages.find((page) => page.title === "Product brief")!;
  const secondBrief = secondPages.find((page) => page.title === "Product brief")!;
  await editPage(deps, teamId, {
    pageId: firstBrief.id,
    body: "Morrow fictional product evidence",
    author: "owner",
  });
  await editPage(deps, teamId, {
    pageId: secondBrief.id,
    body: "Lantern fictional product evidence",
    author: "owner",
  });
  const run: SpaceToolRun = {
    botId: first.id,
    runId: "scope-run",
    writes: 0,
    templateSpaceId: first.templateSpaceId,
  };
  const call = (name: SpaceToolName, input: unknown, context = run) =>
    executeSpaceTool(deps, context, name, input);
  return { deps, repos, teamId, first, second, firstBrief, secondBrief, run, call };
}

describe("CMO product Space scope", () => {
  it("keeps same-name brands out of list, search, read and writes", async () => {
    const f = await fixture();
    const listed = text(await f.call("spaces_list", {}));
    expect(listed).toContain(f.first.templateSpaceId);
    expect(listed).not.toContain(f.second.templateSpaceId);
    const found = text(await f.call("pages_search", { query: "fictional product" }));
    expect(found).toContain("Morrow");
    expect(found).not.toContain("Lantern");
    expect((await f.call("page_read", { pageId: f.secondBrief.id })).isError).toBe(true);
    expect(
      (await f.call("page_write", { pageId: f.secondBrief.id, body: "Wrong brand", revision: 2 }))
        .isError,
    ).toBe(true);
    expect(
      (
        await f.call("page_write", {
          spaceId: f.second.templateSpaceId,
          title: "Draft",
          body: "Wrong brand",
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await f.call("page_write", {
          spaceId: f.first.templateSpaceId,
          parentId: f.secondBrief.id,
          title: "Draft",
          body: "Wrong parent",
        })
      ).isError,
    ).toBe(true);
    expect((await f.call("space_create", { name: "Marketing" })).isError).toBe(true);
    expect((await f.repos.pages.findById(f.teamId, f.secondBrief.id))?.body).toBe(
      "Lantern fictional product evidence",
    );
    expect(await f.repos.spaces.listByTeamId(f.teamId)).toHaveLength(2);
  });

  it("requires the observed revision and preserves owner edits made after a bot read", async () => {
    const f = await fixture();
    expect(text(await f.call("page_read", { pageId: f.firstBrief.id }))).toContain("revision 2");
    const missing = await f.call("page_write", {
      pageId: f.firstBrief.id,
      body: "Draft replacement",
    });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("revision");
    await editPage(f.deps, f.teamId, {
      pageId: f.firstBrief.id,
      body: "Owner correction",
      author: "owner",
      revision: 2,
    });
    const stale = await f.call("page_write", {
      pageId: f.firstBrief.id,
      body: "Stale draft",
      revision: 2,
    });
    expect(stale.isError).toBe(true);
    expect(text(stale)).toContain("changed");
    expect((await f.repos.pages.findById(f.teamId, f.firstBrief.id))?.body).toBe(
      "Owner correction",
    );
    const saved = await f.call("page_write", {
      pageId: f.firstBrief.id,
      body: "Owner correction with draft",
      revision: 3,
    });
    expect(saved.isError).not.toBe(true);
    expect(text(saved)).toContain("revision 4");
    const changes = (await f.repos.events.listSince(f.first.id, 0)).filter(
      (event) => event.type === "space.changed",
    );
    expect(changes).toEqual([
      { type: "space.changed", seq: expect.any(Number), spaceId: f.first.templateSpaceId },
    ]);
  });

  it("renames the article a page proposed when the bot renames the page", async () => {
    const f = await fixture();
    const body = "# Fictional tides\n\nKeepers read the water.";
    await f.call("page_write", {
      spaceId: f.first.templateSpaceId,
      under: "media",
      title: "Fictional tides",
      body,
    });
    const pages = await f.repos.pages.listBySpace(f.teamId, f.first.templateSpaceId!);
    const page = pages.find((entry) => entry.title === "Fictional tides")!;
    const proposal = {
      botId: f.first.id,
      kind: "article" as const,
      channel: "cms" as const,
      status: "proposed" as const,
      path: "api" as const,
      destinationId: "conn-1:blog",
      body,
      bodyHash: marketingBodyHash(body),
      pageId: page.id,
      revision: page.revision,
      checks: [],
      metrics: [],
      version: 1,
      createdAt: now(),
      updatedAt: now(),
    };
    await f.repos.marketingItems.create({ ...proposal, id: "named", title: "Fictional tides" });
    await f.repos.marketingItems.create({ ...proposal, id: "chosen", title: "Read the water" });
    const saved = await f.call("page_write", {
      pageId: page.id,
      title: "Fictional tides at dawn",
      body: "# Fictional tides at dawn\n\nKeepers read the water.",
      revision: page.revision,
    });
    expect(saved.isError).not.toBe(true);
    expect(await f.repos.marketingItems.findById("named")).toMatchObject({
      title: "Fictional tides at dawn",
      revision: page.revision + 1,
    });
    expect(await f.repos.marketingItems.findById("chosen")).toMatchObject({
      title: "Read the water",
      revision: page.revision + 1,
    });
  });

  it("leaves ordinary bot workspace access compatible", async () => {
    const f = await fixture();
    const ordinary: SpaceToolRun = { botId: f.first.id, runId: "ordinary-run", writes: 0 };
    expect(text(await f.call("spaces_list", {}, ordinary))).toContain(f.second.templateSpaceId);
    expect(
      (
        await f.call(
          "page_write",
          { pageId: f.secondBrief.id, body: "Ordinary bot update" },
          ordinary,
        )
      ).isError,
    ).not.toBe(true);
  });

  it("fails closed when setup is pending or its dedicated Space is gone", async () => {
    const f = await fixture();
    await f.repos.spaces.delete(f.teamId, f.first.templateSpaceId!);
    const context = await botTemplateContext(f.deps, f.first);
    expect(context).toEqual({ id: "cmo", spaceId: null });
    const unavailable = { ...f.run, templateSpaceId: context!.spaceId };
    for (const [name, input] of [
      ["spaces_list", {}],
      ["pages_search", { query: "Lantern" }],
      ["page_read", { pageId: f.secondBrief.id }],
      ["page_write", { pageId: f.secondBrief.id, body: "Wrong brand" }],
      ["space_create", { name: "Marketing" }],
    ] as const) {
      const result = await f.call(name, input, unavailable);
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("unavailable");
      expect(text(result)).not.toContain("Lantern");
    }
    expect(await f.repos.spaces.listByTeamId(f.teamId)).toHaveLength(1);
  });
});

describe("CMO runtime context", () => {
  it("uses the current parent binding in a task and refuses invalid parent ownership", async () => {
    const f = await fixture();
    const child = await createBotSession(f.deps, {
      userId: ownerId,
      botId: f.first.id,
      task: "Draft launch copy",
    });
    const forged: Bot = {
      ...child,
      templateSpaceId: f.second.templateSpaceId,
      templateSetup: "ready",
    };
    // The owner's edit moved the brief past its template text and revision: no longer fresh.
    expect(await botTemplateContext(f.deps, forged)).toEqual({
      id: "cmo",
      spaceId: f.first.templateSpaceId,
      briefPage: { id: f.firstBrief.id, revision: 2 },
      facts: [],
    });
    await expect(
      botTemplateContext(f.deps, { ...child, userId: "another-owner" }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
    await expect(
      botTemplateContext(f.deps, { ...child, parentBotId: "missing" }),
    ).rejects.toBeInstanceOf(BotNotFoundError);
  });

  it("passes the product scope into real executor tool calls for roots and tasks", async () => {
    const f = await fixture();
    const child = await createBotSession(f.deps, {
      userId: ownerId,
      botId: f.first.id,
      task: "Draft launch copy",
    });
    const seen: { request: AgentRunRequest; listed: string; other: AgentToolResult }[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        seen.push({
          request,
          listed: text(await request.executeTool("spaces_list", {})),
          other: await request.executeTool("page_read", { pageId: f.secondBrief.id }),
        });
        yield { type: "done", text: "Scope checked." };
      },
    };
    const control = createComputerControl({ events: f.deps.events });
    const executor = createRunExecutor({
      ...f.deps,
      runtime,
      computers: null,
      localComputers: null,
      control,
      boots: createComputerBoots({ events: f.deps.events, control }),
      liveRuns: createLiveRuns(),
    });
    for (const bot of [f.first, child]) {
      const { runId } = await sendMessage(f.deps, {
        userId: ownerId,
        botId: bot.id,
        text: "Draft from this product only.",
        clientNonce: `run-${bot.id}`,
      });
      executor.start(runId, { questions: true });
      await executor.wait(runId);
      expect((await f.repos.runs.findById(runId))?.status).toBe("done");
    }
    expect(seen).toHaveLength(2);
    for (const item of seen) {
      expect(item.request.system).toContain(`product Space ${f.first.templateSpaceId}`);
      expect(item.listed).toContain(f.first.templateSpaceId);
      expect(item.listed).not.toContain(f.second.templateSpaceId);
      expect(item.other.isError).toBe(true);
      expect(item.request.system).toContain("product_marketing");
    }
    expect(seen[0]?.request.tools.some((tool) => tool.name === "ask")).toBe(true);
    expect(seen[1]?.request.tools.some((tool) => tool.name === "ask")).toBe(false);
  });

  it("does not leave a run active when reading its template context fails", async () => {
    const f = await fixture();
    const touched = vi.fn();
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        touched(await request.executeTool("spaces_list", {}));
        yield { type: "done", text: "No product access." };
      },
    };
    const control = createComputerControl({ events: f.deps.events });
    const executor = createRunExecutor({
      ...f.deps,
      runtime,
      computers: null,
      localComputers: null,
      control,
      boots: createComputerBoots({ events: f.deps.events, control }),
      liveRuns: createLiveRuns(),
    });
    const { runId } = await sendMessage(f.deps, {
      userId: ownerId,
      botId: f.first.id,
      text: "Draft a campaign.",
      clientNonce: "context-failure",
    });
    vi.spyOn(f.repos.spaces, "findById").mockRejectedValueOnce(new Error("storage unavailable"));
    executor.start(runId);
    await executor.wait(runId);
    expect(["done", "failed"]).toContain((await f.repos.runs.findById(runId))?.status);
    for (const [result] of touched.mock.calls) expect(result.isError).toBe(true);
  });
});
