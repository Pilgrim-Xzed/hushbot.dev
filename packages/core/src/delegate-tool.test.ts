import type { StreamFrame } from "@hush/contracts";
import { BOT_SESSION_LIMIT, DEFAULT_TASK_SESSION_NAME } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent, AgentToolResult } from "./agent.js";
import { getChat, RunActiveError, sendMessage } from "./chat.js";
import { createComputerBoots } from "./computer-boot.js";
import { createComputerControl } from "./computer-control.js";
import {
  delegateToolDefs,
  executeDelegateTool,
  SCHEDULED_DELEGATES_MAX,
  scheduledChildBudget,
} from "./delegate-tool.js";
import type { Bot, Run } from "./domain.js";
import { createBotEvents } from "./events.js";
import type { RunStartOptions } from "./executor.js";
import { createRunExecutor } from "./executor.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { archiveBotSession, createBotSession } from "./services.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-01-02T03:04:05.000Z");

/** Scripts a run per bot: the parent's and the children's. */
type Script = (
  request: AgentRunRequest,
  execute: (name: string, input: unknown) => Promise<AgentToolResult>,
) => AsyncGenerator<AgentRuntimeEvent>;

async function setup(script: Script) {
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
    createdAt: now(),
  };
  await repos.bots.create(parent);
  const events = createBotEvents(repos.events, repos.bots);
  const liveRuns = createLiveRuns();
  const locks = createBotLocks();
  const control = createComputerControl({ events });
  const boots = createComputerBoots({ events, control });
  const requests: AgentRunRequest[] = [];
  const runtime: AgentRuntime = {
    inference: "confidential",
    run(request) {
      requests.push(request);
      return script(request, request.executeTool);
    },
  };
  const executor = createRunExecutor({
    repos,
    events,
    liveRuns,
    runtime,
    computers: null,
    localComputers: null,
    boots,
    control,
    now,
    locks,
    secrets: ["super-secret-key-value"],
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
      name: "Find three hotels in Lisbon",
      task: "Find three hotels in Lisbon.",
    });
    expect(results).toEqual([
      {
        parts: [
          {
            type: "text",
            text: `<task id="${child?.id}" state="achieved" reason="reply">\nHotel A, Hotel B, Hotel C.\n</task>`,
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

    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "stopped", runId });
    await fixture.executor.wait(runId);
    expect(await fixture.repos.runs.findLatestByBot("bot-1")).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    // The child records who stopped it: its parent, not its owner.
    expect(await fixture.repos.runs.findLatestByBot(child!.id)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "parent_stop",
    });
    expect(results[0]).toEqual({ parts: [{ type: "text", text: "Run stopped." }], isError: true });
    // The child kept what it said.
    expect(await fixture.replyText(child!.id)).toBe("Waiting");
  });

  it("a parent whose sub task is still settling reads stopping and stays marked until the sub task settles", async () => {
    const childEntered = deferred();
    const release = deferred();
    const results: AgentToolResult[] = [];
    let holdNext = false;
    let toolRuns = 0;
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        yield { type: "tool.called", name: "delegate", callId: "d1" };
        const result = await execute("delegate", { task: "Hold the line." });
        results.push(result);
        yield {
          type: "tool.completed",
          name: "delegate",
          callId: "d1",
          outcome: result.isError ? "error" : "ok",
          durationMs: 1,
        };
        yield { type: "done", text: "never" };
        return;
      }
      yield { type: "tool.called", name: "spaces_list", callId: "s1" };
      holdNext = true;
      // The call ignores the abort and returns on its own.
      const result = await execute("spaces_list", {});
      yield {
        type: "tool.completed",
        name: "spaces_list",
        callId: "s1",
        outcome: result.isError ? "error" : "ok",
        durationMs: 3,
      };
    });
    const listByTeamId = fixture.repos.spaces.listByTeamId.bind(fixture.repos.spaces);
    fixture.repos.spaces.listByTeamId = async (teamId) => {
      if (holdNext) {
        holdNext = false;
        toolRuns += 1;
        childEntered.resolve();
        await release.promise;
      }
      return listByTeamId(teamId);
    };
    const runId = await fixture.send("bot-1", "Go.");
    await childEntered.promise;
    const [child] = await fixture.children();
    const childRunId = (await fixture.repos.runs.findLatestByBot(child!.id))!.id;

    vi.useFakeTimers();
    try {
      const stopping = fixture.executor.stop("bot-1");
      // The sub task's bounded wait, then the parent's own.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await stopping).toEqual({ state: "stopping", runId });
    } finally {
      vi.useRealTimers();
    }
    // Both read Stopping…: their marks are durable while the sub task's call settles.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "running",
      stopRequestedAt: now(),
    });
    expect(
      (await fixture.repos.messages.listByBot("bot-1")).findLast((m) => m.role === "bot")?.blocks,
    ).toMatchObject([{ kind: "tool", name: "delegate", status: "running" }]);
    expect(await fixture.repos.runs.findById(childRunId)).toMatchObject({
      status: "running",
      stopRequestedAt: now(),
    });
    for (const botId of ["bot-1", child!.id]) {
      const marks = (await fixture.repos.events.listSince(botId, 0)).filter(
        (event) => event.type === "run.stopping",
      );
      expect(marks).toHaveLength(1);
    }

    release.resolve();
    await fixture.executor.wait(runId);
    // The sub task kept its call's result and records its parent ended it.
    expect(toolRuns).toBe(1);
    expect(await fixture.repos.runs.findById(childRunId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "parent_stop",
    });
    expect(
      (await fixture.repos.messages.listByBot(child!.id)).findLast((m) => m.role === "bot")?.blocks,
    ).toMatchObject([{ kind: "tool", name: "spaces_list", status: "complete", durationMs: 3 }]);
    // The parent settled after it: its delegate call reads interrupted.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    expect(
      (await fixture.repos.messages.listByBot("bot-1")).findLast((m) => m.role === "bot")?.blocks,
    ).toMatchObject([{ kind: "tool", name: "delegate", status: "stopped" }]);
    expect(results[0]).toEqual({ parts: [{ type: "text", text: "Run stopped." }], isError: true });
    const cancelled = fixture.frames.flatMap((frame) =>
      frame.kind === "event" && frame.event.type === "run.cancelled" ? [frame.botId] : [],
    );
    expect(cancelled).toEqual([child!.id, "bot-1"]);
  });

  it("a parent whose sub task settles during the parent's own wait reads stopped", async () => {
    const childEntered = deferred();
    const release = deferred();
    let holdNext = false;
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        yield { type: "tool.called", name: "delegate", callId: "d1" };
        const result = await execute("delegate", { task: "Hold the line." });
        yield {
          type: "tool.completed",
          name: "delegate",
          callId: "d1",
          outcome: result.isError ? "error" : "ok",
          durationMs: 1,
        };
        return;
      }
      yield { type: "tool.called", name: "spaces_list", callId: "s1" };
      holdNext = true;
      // The call ignores the abort past the sub task's wait, and returns within the parent's.
      const result = await execute("spaces_list", {});
      yield {
        type: "tool.completed",
        name: "spaces_list",
        callId: "s1",
        outcome: result.isError ? "error" : "ok",
        durationMs: 3,
      };
    });
    const listByTeamId = fixture.repos.spaces.listByTeamId.bind(fixture.repos.spaces);
    fixture.repos.spaces.listByTeamId = async (teamId) => {
      if (holdNext) {
        holdNext = false;
        childEntered.resolve();
        await release.promise;
      }
      return listByTeamId(teamId);
    };
    const runId = await fixture.send("bot-1", "Go.");
    await childEntered.promise;
    const [child] = await fixture.children();
    const childRunId = (await fixture.repos.runs.findLatestByBot(child!.id))!.id;

    vi.useFakeTimers();
    try {
      const stopping = fixture.executor.stop("bot-1");
      // The sub task's bounded wait runs out while its call still settles...
      await vi.advanceTimersByTimeAsync(5_000);
      // ...then the call returns, and both runs end inside the parent's own wait.
      release.resolve();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await stopping).toEqual({ state: "stopped", runId });
    } finally {
      vi.useRealTimers();
    }
    for (const id of [runId, childRunId])
      expect(await fixture.repos.runs.findById(id)).toMatchObject({
        status: "cancelled",
        outcome: "stopped",
      });
  });

  it("a parent's stop of its sub task that fails is tried again, so the sub task never runs unattended", async () => {
    const claimHeld = deferred();
    const claimRelease = deferred();
    const results: AgentToolResult[] = [];
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        results.push(await execute("delegate", { task: "Never claimed." }));
        yield { type: "done", text: "ok" };
        return;
      }
      yield { type: "done", text: "The child ran." };
    });
    // Hold the child's claim at its first read, so the parent's stop finds it still queued.
    const findById = fixture.repos.runs.findById.bind(fixture.repos.runs);
    let held = false;
    fixture.repos.runs.findById = async (id) => {
      const found = await findById(id);
      if (!held && found && found.botId !== "bot-1") {
        held = true;
        claimHeld.resolve();
        await claimRelease.promise;
        return findById(id);
      }
      return found;
    };
    // Once the child exists, the first look for its active run fails, as a database blip would.
    const findActiveByBot = fixture.repos.runs.findActiveByBot.bind(fixture.repos.runs);
    let armed = false;
    let failures = 0;
    fixture.repos.runs.findActiveByBot = async (botId) => {
      if (armed && botId !== "bot-1") {
        armed = false;
        failures += 1;
        throw new Error("database unavailable");
      }
      return findActiveByBot(botId);
    };
    const runId = await fixture.send("bot-1", "Go.");
    await claimHeld.promise;
    const [child] = await fixture.children();
    const childRunId = (await fixture.repos.runs.findLatestByBot(child!.id))!.id;
    const childCancelled = deferred();
    fixture.events.subscribeAccount("user-1", (frame) => {
      if (
        frame.kind === "event" &&
        frame.botId === child!.id &&
        frame.event.type === "run.cancelled"
      )
        childCancelled.resolve();
    });
    armed = true;

    const stopped = fixture.executor.stop("bot-1");
    await childCancelled.promise;
    claimRelease.resolve();
    await stopped;
    await fixture.executor.wait(runId);
    await fixture.executor.wait(childRunId);

    expect(failures).toBe(1);
    // The parent's call waited for its sub task and says it stopped; the child never ran.
    expect(results[0]).toEqual({ parts: [{ type: "text", text: "Run stopped." }], isError: true });
    expect(await fixture.repos.runs.findById(childRunId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "parent_stop",
    });
    expect(fixture.requests.some((request) => request.prompt === "Never claimed.")).toBe(false);
  });

  it("a parent whose own run ended before its sub task still reads stopping while the sub task settles", async () => {
    const childEntered = deferred();
    const release = deferred();
    let holdNext = false;
    let delegated: Promise<AgentToolResult> | undefined;
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        yield { type: "tool.called", name: "delegate", callId: "d1" };
        // A runtime that ends at the stop without waiting for its delegate call.
        delegated = execute("delegate", { task: "Hold the line." });
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) return resolve();
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        yield { type: "text", delta: "Trailing words." };
        return;
      }
      yield { type: "tool.called", name: "spaces_list", callId: "s1" };
      holdNext = true;
      // The call ignores the abort and returns on its own.
      const result = await execute("spaces_list", {});
      yield {
        type: "tool.completed",
        name: "spaces_list",
        callId: "s1",
        outcome: result.isError ? "error" : "ok",
        durationMs: 3,
      };
    });
    const listByTeamId = fixture.repos.spaces.listByTeamId.bind(fixture.repos.spaces);
    fixture.repos.spaces.listByTeamId = async (teamId) => {
      if (holdNext) {
        holdNext = false;
        childEntered.resolve();
        await release.promise;
      }
      return listByTeamId(teamId);
    };
    const runId = await fixture.send("bot-1", "Go.");
    await childEntered.promise;
    const [child] = await fixture.children();
    const childRunId = (await fixture.repos.runs.findLatestByBot(child!.id))!.id;

    vi.useFakeTimers();
    try {
      const stopping = fixture.executor.stop("bot-1");
      await vi.advanceTimersByTimeAsync(10_000);
      // The parent's run is over, but its sub task still works: not stopped yet.
      expect(await stopping).toEqual({ state: "stopping", runId });
    } finally {
      vi.useRealTimers();
    }
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    expect(await fixture.repos.runs.findById(childRunId)).toMatchObject({
      status: "running",
      stopRequestedAt: now(),
    });

    release.resolve();
    await fixture.executor.wait(childRunId);
    expect(await delegated).toEqual({
      parts: [{ type: "text", text: "Run stopped." }],
      isError: true,
    });
    expect(await fixture.repos.runs.findById(childRunId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "parent_stop",
    });
    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "idle" });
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
    expect(await fixture.executor.stop(lingering!.id)).toMatchObject({ state: "stopped" });
    await fixture.executor.wait(runId);

    const children = await fixture.children();
    const failed = children.find((bot) => bot.task === "Fail please.");
    const stopped = children.find((bot) => bot.task === "Linger please.");
    expect(results.map((result) => result.isError)).toEqual([true, true]);
    // The child's run error, clamped and redacted like any run error.
    expect(textOf(results[0])).toBe(
      `<task id="${failed?.id}" state="failed" reason="provider">\nmodel went away [redacted]\n</task>`,
    );
    expect(textOf(results[1])).toBe(
      `<task id="${stopped?.id}" state="stopped" reason="owner_stop">\nThe sub task was stopped.\n</task>`,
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
          text: `<task id="${(await fixture.children())[0]?.id}" state="achieved" reason="reply">\nchild done\n</task>`,
        },
      ],
    });
    expect(await fixture.children()).toHaveLength(1);
    expect(delegateToolDefs({ parentBotId: "bot-1" })).toEqual([]);
    expect(delegateToolDefs({}).map((tool) => tool.name)).toEqual(["delegate"]);
  });

  it("an empty sub task hands back incomplete, never Done", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        results.push(await execute("delegate", { task: "Say nothing." }));
        results.push(await execute("delegate", { task: "Run out of steps." }));
        yield { type: "done", text: "ok" };
        return;
      }
      if (request.prompt === "Say nothing.") {
        yield { type: "done", text: "" };
        return;
      }
      yield { type: "text", delta: "Two hotels so far." };
      yield { type: "step.finished" };
      yield { type: "done", text: "Two hotels so far.", reason: "budget" };
    });
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);

    const children = await fixture.children();
    const empty = children.find((bot) => bot.task === "Say nothing.");
    const cut = children.find((bot) => bot.task === "Run out of steps.");
    // Short of achieved, but not an error: the parent reads what came back as it is.
    expect(results.map((result) => result.isError)).toEqual([undefined, undefined]);
    expect(textOf(results[0])).toBe(
      `<task id="${empty?.id}" state="incomplete" reason="empty_answer">\n\n</task>`,
    );
    expect(textOf(results[1])).toBe(
      `<task id="${cut?.id}" state="incomplete" reason="budget_exhausted">\nTwo hotels so far.\n</task>`,
    );
    // The empty child's reply says nothing: no word is put in its mouth.
    const emptyReply = (await fixture.repos.messages.listByBot(empty!.id)).at(-1);
    expect(emptyReply).toMatchObject({ role: "bot", blocks: [] });
    expect(await fixture.repos.runs.findLatestByBot(empty!.id)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "empty_answer",
    });
    expect(await fixture.repos.runs.findLatestByBot(cut!.id)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "budget_exhausted",
    });
  });

  it("a parent whose sub task fell short is not achieved; one whose sub task achieved is", async () => {
    const parentAfter = async (childSays: string) => {
      const fixture = await setup(async function* (request, execute) {
        if (request.prompt === "Plan the trip.") {
          yield { type: "text", delta: "Delegating." };
          yield { type: "step.finished" };
          yield { type: "tool.called", name: "delegate", callId: "d1" };
          const result = await execute("delegate", { task: "Find hotels." });
          yield {
            type: "tool.completed",
            name: "delegate",
            callId: "d1",
            outcome: result.isError ? "error" : "ok",
            durationMs: 1,
          };
          yield { type: "text", delta: "All booked." };
          yield { type: "step.finished" };
          yield { type: "done", text: "Delegating. All booked.", reason: "end_turn" };
          return;
        }
        yield { type: "done", text: childSays };
      });
      const runId = await fixture.send("bot-1", "Plan the trip.");
      await fixture.executor.wait(runId);
      return fixture.repos.runs.findById(runId);
    };

    // Its own words and a clean end of turn cannot vouch for a sub task that came back empty.
    expect(await parentAfter("")).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
    expect(await parentAfter("Hotel A.")).toMatchObject({
      status: "done",
      outcome: "achieved",
      reason: "reply",
    });
  });

  it("a parent stopped before its child was claimed leaves the child stopped, not restarted", async () => {
    const claimHeld = deferred();
    const claimRelease = deferred();
    const results: AgentToolResult[] = [];
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        results.push(await execute("delegate", { task: "Never claimed." }));
        yield { type: "done", text: "ok" };
        return;
      }
      yield { type: "done", text: "The child ran." };
    });
    // Hold the child's claim at its first read, so the parent's stop finds it still queued.
    const findById = fixture.repos.runs.findById.bind(fixture.repos.runs);
    let held = false;
    fixture.repos.runs.findById = async (id) => {
      const found = await findById(id);
      if (!held && found && found.botId !== "bot-1") {
        held = true;
        claimHeld.resolve();
        await claimRelease.promise;
        return findById(id);
      }
      return found;
    };
    const runId = await fixture.send("bot-1", "Go.");
    await claimHeld.promise;
    const [child] = await fixture.children();
    const childRunId = (await fixture.repos.runs.findLatestByBot(child!.id))?.id;
    expect((await fixture.repos.runs.findLatestByBot(child!.id))?.status).toBe("queued");
    const childCancelled = deferred();
    fixture.events.subscribeAccount("user-1", (frame) => {
      if (
        frame.kind === "event" &&
        frame.botId === child!.id &&
        frame.event.type === "run.cancelled"
      )
        childCancelled.resolve();
    });

    const stopped = fixture.executor.stop("bot-1");
    // The parent settles only once its sub task's driver has: release the held claim after
    // the stop closed the child's run, so it finds the run settled.
    await childCancelled.promise;
    claimRelease.resolve();
    expect(await stopped).toEqual({ state: "stopped", runId });
    await fixture.executor.wait(runId);
    await fixture.executor.wait(childRunId!);

    expect(results[0]).toEqual({ parts: [{ type: "text", text: "Run stopped." }], isError: true });
    expect(await fixture.repos.runs.findLatestByBot(child!.id)).toMatchObject({
      id: childRunId,
      status: "cancelled",
      outcome: "stopped",
      reason: "parent_stop",
    });
    // The released claim found the run settled: the child never ran.
    expect(fixture.requests.some((request) => request.prompt === "Never claimed.")).toBe(false);
    const events = await fixture.repos.events.listSince(child!.id, 0);
    expect(events.filter((event) => event.type === "run.cancelled")).toEqual([
      expect.objectContaining({ runId: childRunId, outcome: "stopped", reason: "parent_stop" }),
    ]);
  });

  it("a parent that fails while its sub task works stops the sub task as its parent", async () => {
    const childStarted = deferred();
    const calls: Promise<AgentToolResult>[] = [];
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        // The delegate call is still waiting on its sub task when the runtime gives out.
        calls.push(execute("delegate", { task: "Linger please." }));
        await childStarted.promise;
        yield { type: "text", delta: "Waiting on help." };
        throw new Error("gateway went away");
      }
      childStarted.resolve();
      yield { type: "text", delta: "Lingering" };
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) return resolve();
        request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      yield { type: "done", text: "never" };
    });
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);
    const [child] = await fixture.children();

    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "failed",
      outcome: "failed",
      reason: "provider",
    });
    // The owner never pressed Stop: the sub task's own record says its parent ended it.
    expect(await fixture.repos.runs.findLatestByBot(child!.id)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "parent_stop",
    });
    const events = await fixture.repos.events.listSince(child!.id, 0);
    expect(events.filter((event) => event.type === "run.cancelled")).toEqual([
      expect.objectContaining({ outcome: "stopped", reason: "parent_stop" }),
    ]);
    expect(textOf(await calls[0])).toBe(
      `<task id="${child!.id}" state="stopped" reason="parent_stop">\nThe sub task was stopped.\n</task>`,
    );
  });

  it("reads a sub task run that recorded no outcome by its status, never as achieved", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        for (const task of ["First.", "Second.", "Third."]) {
          results.push(await execute("delegate", { task }));
        }
        yield { type: "text", delta: "All handled." };
        yield { type: "done", text: "All handled." };
        return;
      }
      yield { type: "text", delta: "Child words." };
      yield { type: "done", text: "Child words." };
    });
    // Each child's settled row as an older server wrote it: a status, and no outcome or reason.
    const legacy: Run["status"][] = ["done", "cancelled", "running"];
    const seen = new Map<string, Run["status"]>();
    const findById = fixture.repos.runs.findById.bind(fixture.repos.runs);
    fixture.repos.runs.findById = async (id) => {
      const found = await findById(id);
      if (!found || found.botId === "bot-1" || found.status !== "done") return found;
      const status = seen.get(id) ?? legacy[seen.size] ?? "done";
      seen.set(id, status);
      const { outcome: _outcome, reason: _reason, ...row } = found;
      return { ...row, status };
    };
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);

    const children = await fixture.children();
    const id = (task: string) => children.find((bot) => bot.task === task)?.id;
    expect(results).toEqual([
      {
        parts: [
          {
            type: "text",
            text: `<task id="${id("First.")}" state="incomplete" reason="unverified">\nChild words.\n</task>`,
          },
        ],
      },
      {
        parts: [
          {
            type: "text",
            text: `<task id="${id("Second.")}" state="stopped" reason="owner_stop">\nThe sub task was stopped.\n</task>`,
          },
        ],
        isError: true,
      },
      {
        parts: [
          {
            type: "text",
            text: `<task id="${id("Third.")}" state="failed" reason="internal">\nThe sub task failed.\n</task>`,
          },
        ],
        isError: true,
      },
    ]);
    // None of them vouched for its work, so the parent's own words cannot either.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
  });

  it("runs a sub task on the private model", async () => {
    const fixture = await setup(async function* (request, execute) {
      if (request.prompt === "Go.") {
        await execute("delegate", { task: "Private work." });
        yield { type: "done", text: "ok" };
        return;
      }
      yield { type: "done", text: "private child" };
    });
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);
    const [child] = await fixture.children();
    expect(await fixture.replyText(child!.id)).toBe("private child");
    expect((await fixture.repos.messages.listByBot(child!.id)).at(-1)?.inference).toBe(
      "confidential",
    );
  });
});

describe("delegate tool — archived sub tasks", () => {
  /** A parent that delegates one brief and a child that answers it. */
  function delegating(results: AgentToolResult[], child?: () => Promise<void>): Script {
    return async function* (request, execute) {
      if (request.prompt === "Go.") {
        results.push(await execute("delegate", { task: "Find three fictional hotels." }));
        yield { type: "done", text: "ok" };
        return;
      }
      await child?.();
      yield { type: "done", text: "Hotel A, Hotel B, Hotel C." };
    };
  }

  /** The sub task id a delegate result names. */
  const taskId = (result: AgentToolResult | undefined) =>
    /<task id="([^"]+)"/.exec(textOf(result))?.[1];

  it("a delegate child cannot be archived while its parent waits on it", async () => {
    const entered = deferred();
    const release = deferred();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      delegating(results, async () => {
        entered.resolve();
        await release.promise;
      }),
    );
    const runId = await fixture.send("bot-1", "Go.");
    await entered.promise;
    const [child] = await fixture.children();
    await expect(
      archiveBotSession(fixture.deps, { userId: "user-1", botId: child!.id }),
    ).rejects.toBeInstanceOf(RunActiveError);
    // Refused, nothing stopped: both runs work on.
    expect(await fixture.repos.runs.findActiveByBot(child!.id)).toMatchObject({
      status: "running",
    });
    expect(await fixture.repos.runs.findActiveByBot("bot-1")).toMatchObject({ status: "running" });
    expect(await fixture.repos.bots.findById(child!.id)).toEqual(child);
    release.resolve();
    await fixture.executor.wait(runId);
    expect(taskId(results[0])).toBe(child!.id);
    expect(textOf(results[0])).toContain('state="achieved"');
    expect(await archiveBotSession(fixture.deps, { userId: "user-1", botId: child!.id })).toEqual({
      ...child,
      archivedAt: now(),
    });
  });

  it("the <task id> a parent was handed still resolves to the sub task's history after archive", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(delegating(results));
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);
    const id = taskId(results[0])!;
    await archiveBotSession(fixture.deps, { userId: "user-1", botId: id });
    expect(await fixture.repos.bots.findById(id)).toMatchObject({
      id,
      parentBotId: "bot-1",
      archivedAt: now(),
    });
    const chat = await getChat(fixture.deps, { userId: "user-1", botId: id });
    expect(chat.messages.map((message) => message.role)).toEqual(["user", "bot"]);
    expect(chat.run).toMatchObject({ status: "done", outcome: "achieved" });
    expect(await fixture.replyText(id)).toBe("Hotel A, Hotel B, Hotel C.");
  });

  it("counts only open sub tasks toward the cap: archived ones leave room", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(delegating(results));
    for (let index = 0; index < BOT_SESSION_LIMIT; index += 1) {
      const session = await createBotSession(fixture.deps, {
        userId: "user-1",
        botId: "bot-1",
        name: `Finished ${index}`,
        task: "Draft a fictional plan.",
      });
      await archiveBotSession(fixture.deps, { userId: "user-1", botId: session.id });
    }
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);
    expect(results[0]?.isError).toBeUndefined();
    expect(textOf(results[0])).toContain('state="achieved"');
    const children = await fixture.children();
    expect(children).toHaveLength(BOT_SESSION_LIMIT + 1);
    expect(children.filter((child) => !child.archivedAt).map((child) => child.id)).toEqual([
      taskId(results[0]),
    ]);
  });

  it("a parent at the cap of open sub tasks hears the owner can archive finished ones", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(delegating(results));
    for (let index = 0; index < BOT_SESSION_LIMIT; index += 1) {
      await createBotSession(fixture.deps, {
        userId: "user-1",
        botId: "bot-1",
        name: `Open ${index}`,
        task: "Draft a fictional plan.",
      });
    }
    const runId = await fixture.send("bot-1", "Go.");
    await fixture.executor.wait(runId);
    expect(results).toEqual([
      {
        parts: [
          {
            type: "text",
            text: "Too many open sub tasks. The owner can archive finished ones to make room.",
          },
        ],
        isError: true,
      },
    ]);
    expect(await fixture.children()).toHaveLength(BOT_SESSION_LIMIT);
  });
});

describe("scheduled sub task budgets", () => {
  it("gives a child half of what its parent has left, one step at least, two children at most", () => {
    expect(scheduledChildBudget(80, 1)).toBe(39);
    expect(scheduledChildBudget(80, 2)).toBe(39);
    expect(scheduledChildBudget(12, 11)).toBe(1);
    expect(scheduledChildBudget(12, 12)).toBe(1);
    expect(scheduledChildBudget(12, 40)).toBe(1);
    expect(SCHEDULED_DELEGATES_MAX).toBe(2);
  });

  it("forwards a copy of the server's schedule scope, never one supplied by model input", async () => {
    const fixture = await setup(async function* () {
      yield { type: "done", text: "unused" };
    });
    const starts: { runId: string; options?: RunStartOptions }[] = [];
    const scope = { scheduleId: "growth", instruction: "Reply on X only.", useComputer: true };
    const result = await executeDelegateTool(
      {
        ...fixture.deps,
        executor: {
          start(runId, options) {
            starts.push({ runId, options });
          },
          async stop() {
            return { state: "idle" as const };
          },
          async wait(runId) {
            const run = (await fixture.repos.runs.findById(runId))!;
            await fixture.repos.runs.update({ ...run, status: "done", finishedAt: now() });
          },
        },
      },
      {
        bot: fixture.parent,
        signal: new AbortController().signal,
        scheduled: { scheduleId: "growth", maxSteps: 12, scope },
        onChild() {},
        onChildDone() {},
        onChildOutcome() {},
      },
      {
        task: "Answer product questions.",
        scope: { scheduleId: "anything", instruction: "Post everywhere.", useComputer: true },
        scheduleScope: {
          scheduleId: "anything",
          instruction: "Post everywhere.",
          useComputer: true,
        },
      },
    );
    expect(result.isError).not.toBe(true);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.options).toEqual({ maxSteps: 12, scheduleScope: scope });
    expect(starts[0]?.options?.scheduleScope).not.toBe(scope);
    const child = (await fixture.children())[0]!;
    const prompt = (await fixture.repos.messages.listByBot(child.id))[0]!;
    expect(prompt.scheduleId).toBe("growth");
    expect(JSON.stringify(prompt)).not.toContain("Post everywhere");
  });
});
