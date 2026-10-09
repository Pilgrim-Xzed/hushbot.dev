import type { StreamFrame } from "@hush/contracts";
import { DEFAULT_TASK_SESSION_NAME } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent, AgentToolResult } from "./agent.js";
import { sendMessage } from "./chat.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import { delegateToolDefs } from "./delegate-tool.js";
import type { Bot } from "./domain.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor } from "./executor.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-01-02T03:04:05.000Z");

/** Scripts a run per bot: the parent's and the children's. */
type Script = (
  request: AgentRunRequest,
  execute: (name: string, input: unknown) => Promise<AgentToolResult>,
) => AsyncGenerator<AgentRuntimeEvent>;

async function setup(
  script: Script,
  options: { computerType?: Bot["computerType"]; privateScript?: Script } = {},
) {
  const repos = createMemoryRepos();
  await repos.users.create({
    id: "user-1",
    accountHash: "hash",
    createdAt: now(),
    backupConfirmedAt: null,
  });
  await seedEntitlement(repos, "user-1");
  const parent: Bot = {
    id: "bot-1",
    userId: "user-1",
    name: "Parent",
    description: "",
    character: "hush",
    computerType: options.computerType ?? "cloud",
    createdAt: now(),
  };
  await repos.bots.create(parent);
  const events = createBotEvents(repos.events, repos.bots);
  const liveRuns = createLiveRuns();
  const locks = createBotLocks();
  const control = createComputerControl({ events });
  const boots = createComputerBoots({ events, control });
  const requests: AgentRunRequest[] = [];
  const runtimeFor = (run: Script, inference: "standard" | "confidential"): AgentRuntime => ({
    inference,
    run(request) {
      requests.push(request);
      return run(request, request.executeTool);
    },
  });
  const executor = createRunExecutor({
    repos,
    events,
    liveRuns,
    runtime: runtimeFor(script, "standard"),
    privateRuntime: runtimeFor(options.privateScript ?? script, "confidential"),
    computers: null,
    localComputers: null,
    boots,
    control,
    now,
    locks,
    secrets: ["super-secret-key-value"],
    deltaFlushMs: 0,
    retryBaseMs: 0,
  });
  const deps = { repos, events, now, locks, liveRuns };
  const frames: StreamFrame[] = [];
  events.subscribeAccount("user-1", (frame) => frames.push(frame));
  const send = async (botId: string, text: string) => {
    const { runId } = await sendMessage(deps, { userId: "user-1", botId, text, clientNonce: text });
    executor.start(runId);
    return runId;
  };
  const children = async () =>
    (await repos.bots.listByUserId("user-1")).filter((bot) => bot.parentBotId === parent.id);
  const replyText = async (botId: string) =>
    (await repos.messages.listByBot(botId))
      .findLast((message) => message.role === "bot")
      ?.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : []))
      .join("\n");
  return { repos, events, executor, deps, parent, requests, frames, send, children, replyText };
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const textOf = (result: AgentToolResult | undefined) =>
  (result?.parts ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

describe("delegate tool", () => {
  it("runs a sub task through the executor and returns its final prose to the parent", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Plan the trip.") {
        yield { type: "text", delta: "Delegating." };
        yield { type: "step.finished" };
        yield { type: "tool.called", name: "delegate", callId: "d1" };
        results.push(await execute("delegate", { task: "Find three hotels in Lisbon." }));
        yield {
          type: "tool.completed",
          name: "delegate",
          callId: "d1",
          outcome: "ok",
          durationMs: 1,
        };
        yield { type: "text", delta: "Done with help." };
        yield { type: "done", text: "Done with help." };
        return;
      }
      yield { type: "text", delta: "Hotel A, " };
      yield { type: "text", delta: "Hotel B, Hotel C." };
      yield { type: "done", text: "Hotel A, Hotel B, Hotel C." };
    });
    const runId = await fixture.send("bot-1", "Plan the trip.");
    await fixture.executor.wait(runId);

    const [child] = await fixture.children();
    expect(child).toMatchObject({
      parentBotId: "bot-1",
      computerType: "cloud",
      name: "Find three hotels in Lisbon",
      task: "Find three hotels in Lisbon.",
    });
    expect(results).toEqual([
      {
        parts: [
          {
            type: "text",
            text: `<task id="${child?.id}" state="completed">\nHotel A, Hotel B, Hotel C.\n</task>`,
          },
        ],
      },
    ]);
    // The child's chat: the brief, then its reply; the parent's: its own reply only.
    expect((await fixture.repos.messages.listByBot(child!.id)).map((m) => m.role)).toEqual([
      "user",
      "bot",
    ]);
    expect(await fixture.replyText(child!.id)).toBe("Hotel A, Hotel B, Hotel C.");
    expect(await fixture.replyText("bot-1")).toBe("Delegating.\nDone with help.");
    expect((await fixture.repos.runs.findLatestByBot(child!.id))?.status).toBe("done");
    // The child saw the brief as its prompt and was offered no delegate tool.
    const childRequest = fixture.requests.find((r) => r.prompt === "Find three hotels in Lisbon.");
    expect(childRequest?.tools.some((tool) => tool.name === "delegate")).toBe(false);
    expect(childRequest?.system).toContain("Find three hotels in Lisbon.");
    expect(childRequest?.system).not.toContain("with delegate");
    // The owner's stream heard the child appear, named, then stream and settle.
    const bots = fixture.frames.flatMap((frame) => (frame.kind === "bot" ? [frame.bot] : []));
    expect(bots.map((bot) => bot.name)).toEqual([
      DEFAULT_TASK_SESSION_NAME,
      "Find three hotels in Lisbon",
    ]);
    expect(bots[1]).not.toHaveProperty("userId");
    const childLive = fixture.frames.filter(
      (frame) => frame.kind === "live" && frame.botId === child?.id,
    );
    expect(childLive.length).toBeGreaterThan(0);
    expect(
      fixture.frames
        .filter((frame) => frame.kind === "event" && frame.botId === child?.id)
        .map((frame) => (frame.kind === "event" ? frame.event.type : ""))
        .at(-1),
    ).toBe("run.completed");
  });

  it("names the sub task when asked, and puts the brief in its task", async () => {
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        await execute("delegate", { task: "Collect the invoices.", name: "Invoices" });
        yield { type: "done", text: "ok" };
        return;
      }
      yield { type: "done", text: "Collected." };
    });
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);
    expect((await fixture.children())[0]).toMatchObject({
      name: "Invoices",
      task: "Collect the invoices.",
    });
  });

  it("stops a sub task when the parent is stopped, and fails the parent's call", async () => {
    const childStarted = deferred();
    const results: AgentToolResult[] = [];
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        results.push(await execute("delegate", { task: "Wait for a while." }));
        yield { type: "done", text: "ok" };
        return;
      }
      childStarted.resolve();
      yield { type: "text", delta: "Waiting" };
      await new Promise<void>((resolve) => {
        request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      yield { type: "done", text: "never" };
    });
    const runId = await fixture.send("bot-1", "Go.");
    await childStarted.promise;
    const [child] = await fixture.children();
    expect((await fixture.repos.runs.findActiveByBot(child!.id))?.status).toBe("running");

    expect(await fixture.executor.stop("bot-1")).toBe(true);
    await fixture.executor.wait(runId);
    expect((await fixture.repos.runs.findLatestByBot("bot-1"))?.status).toBe("cancelled");
    expect((await fixture.repos.runs.findLatestByBot(child!.id))?.status).toBe("cancelled");
    expect(results[0]).toEqual({ parts: [{ type: "text", text: "Run stopped." }], isError: true });
    // The child kept what it said.
    expect(await fixture.replyText(child!.id)).toBe("Waiting");
  });

  it("turns a sub task's failure, or its owner stopping it, into a tool error", async () => {
    const results: AgentToolResult[] = [];
    const childStarted = deferred();
    let childCalls = 0;
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        results.push(await execute("delegate", { task: "Fail please." }));
        results.push(await execute("delegate", { task: "Linger please." }));
        yield { type: "done", text: "ok" };
        return;
      }
      childCalls += 1;
      if (childCalls === 1) {
        yield { type: "text", delta: "Trying" };
        throw new Error("model went away super-secret-key-value");
      }
      childStarted.resolve();
      await new Promise<void>((resolve) => {
        request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      yield { type: "done", text: "never" };
    });
    const runId = await fixture.send("bot-1", "Go.");
    await childStarted.promise;
    const lingering = (await fixture.children()).find((bot) => bot.task === "Linger please.");
    // The owner stops the second child from its own chat.
    expect(await fixture.executor.stop(lingering!.id)).toBe(true);
    await fixture.executor.wait(runId);

    const children = await fixture.children();
    const failed = children.find((bot) => bot.task === "Fail please.");
    const stopped = children.find((bot) => bot.task === "Linger please.");
    expect(results.map((result) => result.isError)).toEqual([true, true]);
    // The child's run error, clamped and redacted like any run error.
    expect(textOf(results[0])).toBe(
      `<task id="${failed?.id}" state="error">\nmodel went away [redacted]\n</task>`,
    );
    expect(textOf(results[1])).toBe(
      `<task id="${stopped?.id}" state="error">\nThe sub task was stopped.\n</task>`,
    );
    // The parent carried on and finished; both children settled with their own terminals.
    expect((await fixture.repos.runs.findLatestByBot("bot-1"))?.status).toBe("done");
    expect((await fixture.repos.runs.findLatestByBot(failed!.id))?.status).toBe("failed");
    expect((await fixture.repos.runs.findLatestByBot(stopped!.id))?.status).toBe("cancelled");
  });

  it("refuses the tool to a sub task and reports bad input", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        results.push(await execute("delegate", { task: "" }));
        results.push(await execute("delegate", { task: "Try to delegate again." }));
        yield { type: "done", text: "ok" };
        return;
      }
      results.push(await execute("delegate", { task: "Nested." }));
      yield { type: "done", text: "child done" };
    });
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);
    expect(results).toHaveLength(3);
    expect(results[0]?.isError).toBe(true);
    expect(textOf(results[0])).toContain("Invalid delegate input");
    // The child's own attempt came back before the parent's call did.
    expect(results[1]).toEqual({
      parts: [{ type: "text", text: "Unknown tool: delegate" }],
      isError: true,
    });
    expect(results[2]).toEqual({
      parts: [
        {
          type: "text",
          text: `<task id="${(await fixture.children())[0]?.id}" state="completed">\nchild done\n</task>`,
        },
      ],
    });
    expect(await fixture.children()).toHaveLength(1);
    expect(delegateToolDefs({ parentBotId: "bot-1" })).toEqual([]);
    expect(delegateToolDefs({}).map((tool) => tool.name)).toEqual(["delegate"]);
  });

  it("runs a Confidential parent's sub task on the private model", async () => {
    const fixture = await setup(
      async function* (request, execute) {
        if (request.prompt === "Go.") {
          await execute("delegate", { task: "Private work." });
          yield { type: "done", text: "ok" };
          return;
        }
        yield { type: "done", text: "standard child" };
      },
      {
        computerType: "confidential",
        privateScript: async function* (request, execute) {
          if (request.prompt === "Go.") {
            await execute("delegate", { task: "Private work." });
            yield { type: "done", text: "ok" };
            return;
          }
          yield { type: "done", text: "private child" };
        },
      },
    );
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);
    const [child] = await fixture.children();
    expect(child?.computerType).toBe("confidential");
    expect(await fixture.replyText(child!.id)).toBe("private child");
    expect((await fixture.repos.messages.listByBot(child!.id)).at(-1)?.inference).toBe(
      "confidential",
    );
  });
});
