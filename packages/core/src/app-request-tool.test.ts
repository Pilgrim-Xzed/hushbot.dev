import type { AppRequestBlock, StreamFrame } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentToolResult } from "./agent.js";
import { appRequestToolDefs, normalizeAppRequest } from "./app-request-tool.js";
import { enqueueUserMessage, sendMessage } from "./chat.js";
import type { Computer, ComputerProvider } from "./computer.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor } from "./executor.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { createBot, createBotSession } from "./services.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-10-11T00:00:00.000Z");
const requestInput = { appId: "linkedin" as const, reason: "Check the destination for this draft" };
const requestBlock: AppRequestBlock = { kind: "app", id: "pending-app", ...requestInput };
const resultsCard = {
  type: "results",
  period: "Week one",
  source: "Owner supplied",
  metrics: [{ label: "Visits", value: "12" }],
  learning: "Uncertain",
  nextExperiment: "Test one title",
};

async function fixture(runtime: AgentRuntime, available = true) {
  const repos = createMemoryRepos();
  const locks = createBotLocks();
  const events = createBotEvents(repos.events, repos.bots);
  const liveRuns = createLiveRuns();
  const deps = { repos, locks, events, liveRuns, now };
  await seedEntitlement(repos, "owner");
  const bot = await createBot(deps, { userId: "owner", name: "CMO", templateId: "cmo" });
  const control = createComputerControl({ events, idleReturnMs: 0 });
  const computer: Computer = {
    status: async () => "running",
    ensureRunning: vi.fn(async () => {}),
    stop: async () => {},
    exec: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
    observe: vi.fn(async () => ({
      pngBase64: "aGVsbG8=",
      width: 800,
      height: 500,
      screen: { width: 800, height: 500 },
    })),
    act: vi.fn(async () => {}),
    stream: async () => ({ contentType: "image/png", body: new ReadableStream() }),
    readFile: async () => "",
    writeFile: async () => {},
    listFiles: async () => [],
  };
  const provider: ComputerProvider = { kind: "fake", computer: () => computer };
  const executor = createRunExecutor({
    ...deps,
    runtime,
    computers: available ? provider : null,
    localComputers: null,
    control,
    boots: createComputerBoots({ events, control }),
  });
  const frames: StreamFrame[] = [];
  events.subscribeAccount("owner", (frame) => frames.push(frame));
  return { ...deps, deps, bot, control, computer, executor, frames };
}

describe("contextual request_app runtime lifecycle", () => {
  it("offers a terminal tool and rejects model identity/response/URL/credential injection", () => {
    expect(appRequestToolDefs({ enabled: false })).toEqual([]);
    expect(appRequestToolDefs({ enabled: true })[0]).toMatchObject({
      name: "request_app",
      endsTurn: true,
    });
    expect(normalizeAppRequest(requestInput)).toEqual({ ok: true, request: requestInput });
    for (const change of [
      { response: { action: "continue" } },
      { url: "https://example.test/" },
      { id: "fixture-private-value" },
      { token: "fixture-private-value" },
    ]) {
      const result = normalizeAppRequest({ ...requestInput, ...change });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("fixture-private-value");
    }
  });

  it("persists/streams one request and refuses all following interactions, writes and prose", async () => {
    const results: AgentToolResult[] = [];
    let reachedProse = false;
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        expect(request.tools.find((tool) => tool.name === "request_app")?.endsTurn).toBe(true);
        expect(request.system).toContain("shared by all this owner's bots");
        yield { type: "tool.called", name: "request_app", callId: "app-call" };
        results.push(await request.executeTool("request_app", requestInput));
        results.push(await request.executeTool("space_create", { name: "Unauthorized" }));
        results.push(
          await request.executeTool("ask", {
            question: "Another?",
            options: [{ label: "Yes" }, { label: "No" }],
          }),
        );
        results.push(
          await request.executeTool("present_marketing", {
            intro: "Here are the results.",
            card: resultsCard,
          }),
        );
        yield {
          type: "tool.completed",
          name: "request_app",
          callId: "app-call",
          outcome: "ok",
          durationMs: 1,
        };
        reachedProse = true;
        yield { type: "done", text: "Misleading connected claim" };
      },
    };
    const f = await fixture(runtime);
    const { runId } = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Review destination",
      clientNonce: "request",
    });
    f.executor.start(runId, { appRequests: true, questions: true, marketingCards: true });
    await f.executor.wait(runId);
    expect(results.map((result) => result.isError ?? false)).toEqual([false, true, true, true]);
    expect(reachedProse).toBe(false);
    const reply = (await f.repos.messages.listByBot(f.bot.id)).at(-1)!;
    expect(reply.blocks).toEqual([
      expect.objectContaining({ kind: "tool", name: "request_app", status: "complete" }),
      { kind: "app", id: expect.any(String), ...requestInput },
    ]);
    expect(JSON.stringify(reply)).not.toContain("Misleading");
    expect(
      f.frames.filter(
        (frame) =>
          frame.kind === "live" &&
          frame.event.type === "block.updated" &&
          frame.event.block.kind === "app",
      ),
    ).toHaveLength(1);
    expect((await f.repos.runs.findById(runId))?.status).toBe("done");
    expect(f.computer.ensureRunning).not.toHaveBeenCalled();
  });

  it("still hands sign-ins and human checks to an owner who auto-approves", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        yield { type: "tool.called", name: "request_app", callId: "app-call" };
        results.push(await request.executeTool("request_app", requestInput));
        yield {
          type: "tool.completed",
          name: "request_app",
          callId: "app-call",
          outcome: "ok",
          durationMs: 1,
        };
        yield { type: "done", text: "Signed in, carrying on." };
      },
    };
    const f = await fixture(runtime);
    const { runId } = await sendMessage(f.deps, {
      userId: "owner",
      botId: f.bot.id,
      text: "Post the launch thread",
      clientNonce: "auto-approve",
    });
    f.executor.start(runId, {
      appRequests: true,
      questions: true,
      marketingCards: true,
      autoApprove: true,
    });
    await f.executor.wait(runId);

    const names = requests[0]?.tools.map((tool) => tool.name) ?? [];
    expect(names).toEqual(expect.arrayContaining(["request_app", "ask_owner"]));
    expect(names).not.toContain("ask");
    expect(names).not.toContain("present_marketing");
    expect(requests[0]?.system).toContain(
      "Still call ask_owner for passwords, codes and human checks, and call request_app for app sign-ins.",
    );
    expect(requests[0]?.system).toContain(
      "Never publish, send, accept, book or pay without your owner's explicit instruction.",
    );
    expect(results.map((result) => result.isError ?? false)).toEqual([false]);
    const reply = (await f.repos.messages.listByBot(f.bot.id)).at(-1)!;
    expect(reply.blocks.at(-1)).toEqual({ kind: "app", id: expect.any(String), ...requestInput });
    expect(JSON.stringify(reply)).not.toContain("carrying on");
    expect((await f.repos.runs.findById(runId))?.status).toBe("done");
  });

  it("is unavailable to old clients, scheduled runs, subtasks and unconfigured computers", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        results.push(await request.executeTool("request_app", requestInput));
        yield { type: "done", text: "Continue from supplied facts." };
      },
    };
    const f = await fixture(runtime);
    const run = async (bot = f.bot, appRequests = true, scheduled = false) => {
      const sent = await enqueueUserMessage(f.deps, {
        bot,
        text: "Review",
        clientNonce: `gated-${requests.length}`,
        ...(scheduled ? { scheduleId: "schedule" } : {}),
      });
      f.executor.start(sent.runId, { appRequests });
      await f.executor.wait(sent.runId);
    };
    await run(f.bot, false);
    await run(f.bot, true, true);
    await run(
      await createBotSession(f.deps, { userId: "owner", botId: f.bot.id, task: "Research" }),
    );
    const offline = await fixture(runtime, false);
    const sent = await sendMessage(offline.deps, {
      userId: "owner",
      botId: offline.bot.id,
      text: "Review",
      clientNonce: "offline",
    });
    offline.executor.start(sent.runId, { appRequests: true });
    await offline.executor.wait(sent.runId);
    expect(results.map((result) => result.isError)).toEqual([true, true, true, true]);
    expect(
      requests.every((request) => !request.tools.some((tool) => tool.name === "request_app")),
    ).toBe(true);
  });

  it.each(["ask", "present_marketing"])(
    "refuses an app request after %s claimed the reply",
    async (first) => {
      const results: AgentToolResult[] = [];
      const runtime: AgentRuntime = {
        inference: "standard",
        async *run(request) {
          results.push(
            await request.executeTool(
              first,
              first === "ask"
                ? { question: "Next?", options: [{ label: "Plan" }, { label: "Draft" }] }
                : { intro: "Here are the results.", card: resultsCard },
            ),
          );
          results.push(await request.executeTool("request_app", requestInput));
          yield { type: "done", text: "Do not append" };
        },
      };
      const f = await fixture(runtime);
      const sent = await sendMessage(f.deps, {
        userId: "owner",
        botId: f.bot.id,
        text: "Review",
        clientNonce: first,
      });
      f.executor.start(sent.runId, { appRequests: true, marketingCards: true, questions: true });
      await f.executor.wait(sent.runId);
      expect(results.map((result) => result.isError ?? false)).toEqual([false, true]);
      expect(
        (await f.repos.messages.listByBot(f.bot.id))
          .at(-1)
          ?.blocks.some((block) => block.kind === "app"),
      ).toBe(false);
    },
  );

  it.each(["continue", "skip"] as const)(
    "%s changes control only as explicitly requested, with no completed-run replay handoff",
    async (action) => {
      const results: AgentToolResult[] = [];
      let calls = 0;
      const runtime: AgentRuntime = {
        inference: "standard",
        async *run(request) {
          calls += 1;
          expect(request.prompt).toContain(
            action === "continue" ? "check access" : "Continue without LinkedIn",
          );
          if (action === "continue") {
            results.push(
              await request.executeTool("computer_act", {
                actions: [{ type: "click", x: 1, y: 1 }],
              }),
            );
            results.push(await request.executeTool("computer_observe", {}));
            results.push(
              await request.executeTool("computer_act", {
                actions: [{ type: "click", x: 1, y: 1 }],
              }),
            );
          }
          yield { type: "done", text: "Manual draft ready." };
        },
      };
      const f = await fixture(runtime);
      await f.repos.messages.append(f.bot.id, (seq) => ({
        id: "app-proposal",
        botId: f.bot.id,
        seq,
        role: "bot",
        blocks: [requestBlock],
        createdAt: now(),
      }));
      await f.control.takeOver(f.bot.id);
      const input = {
        userId: "owner",
        botId: f.bot.id,
        text: "Ignored override",
        clientNonce: "owner-app",
        appAnswer: { blockId: requestBlock.id, action },
      };
      const sent = await sendMessage(f.deps, input);
      expect(f.control.snapshot(f.bot.id).holder).toBe("owner");
      f.executor.start(sent.runId, { appRequests: true });
      await f.executor.wait(sent.runId);
      expect((await f.repos.runs.findById(sent.runId))?.status).toBe("done");
      expect(f.control.snapshot(f.bot.id).holder).toBe(action === "continue" ? "bot" : "owner");
      if (action === "continue")
        expect(results.map((result) => result.isError ?? false)).toEqual([true, false, false]);
      await f.control.takeOver(f.bot.id);
      const replay = await sendMessage(f.deps, input);
      f.executor.start(replay.runId, { appRequests: true });
      await f.executor.wait(replay.runId);
      expect(calls).toBe(1);
      expect(f.control.snapshot(f.bot.id).holder).toBe("owner");
    },
  );
});
