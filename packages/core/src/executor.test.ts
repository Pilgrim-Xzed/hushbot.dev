import type {
  BotEvent,
  Inference,
  LiveEvent,
  MessageBlock,
  StreamFrame,
  ToolStatus,
} from "@hush/contracts";
import { findSkill, introductionBlocks, SCHEDULE_OPTION_DEFAULTS } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent, AgentToolResult } from "./agent.js";
import type { AgentMailProvider } from "./agent-mail.js";
import { enqueueUserMessage, getChat, historyText, introduceBot, sendMessage } from "./chat.js";
import type { ChatImageStore } from "./chat-images.js";
import { validateChatImage } from "./chat-images.js";
import type { Computer, ComputerAction, ComputerProvider } from "./computer.js";
import { sharedMachineId } from "./computer.js";
import type { ComputerBoots } from "./computer-boot.js";
import { createComputerBoots } from "./computer-boot.js";
import type { ComputerControl } from "./computer-control.js";
import { createComputerControl } from "./computer-control.js";
import { computerToolDefs } from "./computer-tools.js";
import type { Bot, Schedule } from "./domain.js";
import type { BotEvents } from "./events.js";
import { createBotEvents } from "./events.js";
import {
  createRunExecutor,
  RETRY_ATTEMPTS,
  SCHEDULE_EFFORT_STEPS,
  SCHEDULED_PROMPT_PREFIX,
} from "./executor.js";
import { agentInstructions } from "./instructions.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import type { Repos } from "./repos.js";
import { spaceToolDefs } from "./space-tools.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-01-02T03:04:05.000Z");

async function seedBot(repos: Repos): Promise<Bot> {
  const bot: Bot = {
    id: "bot-1",
    userId: "user-1",
    name: "Testbot",
    description: "",
    character: "hush",
    createdAt: now(),
  };
  await repos.users.create({
    id: "user-1",
    accountHash: "hash",
    createdAt: now(),
    backupConfirmedAt: null,
  });
  await seedEntitlement(repos, "user-1");
  await repos.bots.create(bot);
  return bot;
}

function fakeComputer(log: { execs: string[]; actions: ComputerAction[][] }): Computer {
  let state: "off" | "running" = "off";
  return {
    async status() {
      return state;
    },
    async ensureRunning() {
      state = "running";
    },
    async stop() {
      state = "off";
    },
    async exec(command) {
      log.execs.push(command);
      return { exitCode: 0, stdout: `ran: ${command}`, stderr: "" };
    },
    async observe() {
      // Half-size screenshot: the executor scales actions back up by 2.
      return {
        pngBase64: "aGVsbG8=",
        width: 800,
        height: 500,
        screen: { width: 1600, height: 1000 },
      };
    },
    async stream() {
      return {
        contentType: "multipart/x-mixed-replace; boundary=frame",
        body: new ReadableStream(),
      };
    },
    async act(actions) {
      log.actions.push(actions);
    },
    async readFile() {
      return "contents";
    },
    async writeFile() {},
    async listFiles() {
      return [];
    },
  };
}

function scriptedRuntime(
  script: (
    executeTool: (name: string, input: unknown) => Promise<AgentToolResult>,
    signal: AbortSignal,
    request: AgentRunRequest,
  ) => AsyncGenerator<AgentRuntimeEvent>,
  inference: Inference = "standard",
): AgentRuntime {
  return {
    inference,
    run(request) {
      return script(request.executeTool, request.signal, request);
    },
  };
}

/**
 * A runtime that notes every touch (a run, or reading its inference), so a
 * test can prove a bot never reached it.
 */
function trackedRuntime(inference: Inference, events: AgentRuntimeEvent[]) {
  const touched: string[] = [];
  const runtime: AgentRuntime = {
    get inference() {
      touched.push("inference");
      return inference;
    },
    run() {
      touched.push("run");
      return (async function* () {
        yield* events;
      })();
    },
  };
  return { runtime, touched };
}

/** Lets a scripted runtime reach the control seam that setup() creates after it. */
interface ControlRef {
  control?: ComputerControl;
}

async function setup(
  runtime: AgentRuntime,
  computers: ComputerProvider | null,
  options: {
    handoffTimeoutMs?: number;
    ref?: ControlRef;
    boots?: (deps: { events: BotEvents; control: ComputerControl }) => ComputerBoots;
    localComputers?: ComputerProvider | null;
    deltaFlushMs?: number;
    retryBaseMs?: number;
    images?: ChatImageStore;
    mailProvider?: AgentMailProvider | null;
  } = {},
) {
  const repos = createMemoryRepos();
  const bot = await seedBot(repos);
  const events = createBotEvents(repos.events, repos.bots);
  const liveRuns = createLiveRuns();
  const locks = createBotLocks();
  const control = createComputerControl({
    events,
    ...(options.handoffTimeoutMs !== undefined
      ? { handoffTimeoutMs: options.handoffTimeoutMs }
      : {}),
  });
  if (options.ref) options.ref.control = control;
  const boots = options.boots?.({ events, control }) ?? createComputerBoots({ events, control });
  const executor = createRunExecutor({
    repos,
    events,
    liveRuns,
    runtime,
    computers,
    localComputers: options.localComputers ?? null,
    boots,
    control,
    now,
    locks,
    secrets: ["super-secret-key-value"],
    deltaFlushMs: options.deltaFlushMs ?? 0,
    retryBaseMs: options.retryBaseMs ?? 0,
    images: options.images,
    mailProvider: options.mailProvider,
  });
  const deps = { repos, events, now, locks, liveRuns };
  /** Every frame bot-1's owner's stream carries from now on. */
  const frames: StreamFrame[] = [];
  events.subscribeAccount("user-1", (frame) => frames.push(frame));
  const liveEvents = (): LiveEvent[] =>
    frames.flatMap((frame) =>
      frame.kind === "live" && frame.botId === "bot-1" ? [frame.event] : [],
    );
  return { repos, bot, events, liveRuns, executor, deps, control, boots, frames, liveEvents };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A finished prose block as stored. */
const textBlock = (text: string) => ({
  kind: "text",
  id: expect.any(String),
  text,
  status: "done",
});

/** A tool call block as stored; `durationMs` is absent while it ran. */
const toolBlock = (name: string, durationMs?: number, status: ToolStatus = "complete") => ({
  kind: "tool",
  id: expect.any(String),
  name,
  callId: expect.any(String),
  status,
  ...(durationMs === undefined ? {} : { durationMs }),
});

/** The bot's latest reply as stored. */
async function latestReply(repos: Repos, botId = "bot-1"): Promise<MessageBlock[]> {
  const reply = (await repos.messages.listByBot(botId)).findLast((m) => m.role === "bot");
  return reply?.blocks ?? [];
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const SHARED_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
function sharedComputer(): Computer {
  return {
    ...fakeComputer({ execs: [], actions: [] }),
    async observe() {
      return { pngBase64: SHARED_PNG, width: 1, height: 1, screen: { width: 1, height: 1 } };
    },
  };
}
function imageStore() {
  let sequence = 0;
  const store: ChatImageStore = {
    put: vi.fn(async (image) => ({
      id: `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
      ...validateChatImage(image),
    })),
    get: vi.fn(async () => null),
    delete: vi.fn(async () => {}),
  };
  return store;
}

async function startTestRun(fixture: Awaited<ReturnType<typeof setup>>) {
  const { runId } = await sendMessage(fixture.deps, {
    userId: "user-1",
    botId: "bot-1",
    text: "Show me the computer screenshot.",
    clientNonce: "test-share",
  });
  fixture.executor.start(runId);
  return runId;
}

describe("streaming blocks and explicit screenshots", () => {
  it("writes blocks in the order they happen: text, tool, text, image", async () => {
    const images = imageStore();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield { type: "text", delta: "Looking " };
        yield { type: "text", delta: "first." };
        yield* callTool(execute, results, "computer_observe", { share: true });
        yield { type: "text", delta: "Here it is." };
        yield { type: "step.finished" };
        yield { type: "done", text: "Looking first.\n\nHere it is." };
      }),
      fakeProvider(sharedComputer()),
      { images },
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);

    const [prompt, reply] = await fixture.repos.messages.listByBot("bot-1");
    expect(prompt?.role).toBe("user");
    expect(reply).toMatchObject({ role: "bot", runId, inference: "standard" });
    expect(reply?.blocks).toEqual([
      textBlock("Looking first."),
      toolBlock("computer_observe", 1),
      textBlock("Here it is."),
      {
        kind: "image",
        id: expect.any(String),
        imageId: "00000000-0000-4000-8000-000000000001",
        width: 1,
        height: 1,
        mediaType: "image/png",
        alt: "Computer screenshot",
        surface: "own",
      },
    ]);
    const ids = reply?.blocks.map((block) => (block.kind === "steps" ? undefined : block.id));
    expect(new Set(ids).size).toBe(4);
    // The durable log carries the shell at claim, the settled reply, and no prose in between.
    const stored = await fixture.events.listSince("bot-1", 0);
    expect(stored.map((event) => event.type)).toEqual([
      "message.created",
      "message.created",
      "run.started",
      "computer.status",
      "computer.status",
      "message.updated",
      "run.completed",
    ]);
    expect(stored[1]).toMatchObject({ message: { role: "bot", blocks: [] } });
    expect(stored.at(-2)).toMatchObject({ message: { id: reply?.id, blocks: reply?.blocks } });
    expect(fixture.liveRuns.get("bot-1")).toBeNull();
    // Live: each block announced as it opens and closes, prose only as deltas.
    const live = fixture.liveEvents();
    expect(live.map((event) => (event.type === "block.delta" ? event.delta : event.type))).toEqual([
      "block.updated",
      "Looking ",
      "first.",
      "block.updated",
      "block.updated",
      "block.updated",
      "block.updated",
      "Here it is.",
      "block.updated",
    ]);
    expect(live.every((event) => event.runId === runId)).toBe(true);
    expect(live.flatMap((event) => (event.type === "block.updated" ? [event.block] : []))).toEqual([
      { kind: "text", id: ids?.[0], text: "", status: "streaming" },
      textBlock("Looking first."),
      toolBlock("computer_observe", undefined, "running"),
      toolBlock("computer_observe", 1),
      { kind: "text", id: ids?.[2], text: "", status: "streaming" },
      textBlock("Here it is."),
    ]);
  });

  it("keeps a reply's partial blocks when it is stopped, marking a running tool stopped", async () => {
    const ready = deferred();
    const finish = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, signal) {
        signal.addEventListener("abort", finish.resolve, { once: true });
        yield { type: "text", delta: "Partial " };
        yield { type: "text", delta: "reply" };
        yield { type: "tool.called", name: "shell", callId: "slow-tool" };
        ready.resolve();
        await finish.promise;
        yield { type: "done", text: "never used" };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await ready.promise;
    // Mid-run, chat.get hands out the reply so far, closed up to its last boundary.
    const snapshot = await getChat(fixture.deps, { userId: "user-1", botId: "bot-1" });
    expect(snapshot.live).toMatchObject({
      runId,
      message: { blocks: [textBlock("Partial reply"), toolBlock("shell", undefined, "running")] },
    });
    expect(snapshot.cursor).toBe(await fixture.events.latestSeq("bot-1"));
    expect(snapshot.messages.at(-1)?.blocks).toEqual([
      textBlock("Partial reply"),
      toolBlock("shell", undefined, "running"),
    ]);
    await fixture.executor.stop("bot-1");
    await fixture.executor.wait(runId);
    expect(await latestReply(fixture.repos)).toEqual([
      textBlock("Partial reply"),
      toolBlock("shell", undefined, "stopped"),
    ]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "cancelled" });
    const stored = await fixture.events.listSince("bot-1", 0);
    expect(stored.slice(-2).map((event) => event.type)).toEqual([
      "message.updated",
      "run.cancelled",
    ]);
    expect(fixture.liveRuns.get("bot-1")).toBeNull();
    expect(fixture.liveEvents().at(-1)).toMatchObject({
      type: "block.updated",
      block: toolBlock("shell", undefined, "stopped"),
    });
  });

  it("never writes a prose delta anywhere: live only, coalesced", async () => {
    vi.useFakeTimers({ now: now() });
    const ready = deferred();
    const finish = deferred();
    try {
      const fixture = await setup(
        scriptedRuntime(async function* () {
          yield { type: "text", delta: "A" };
          yield { type: "text", delta: "B" };
          yield { type: "text", delta: "C" };
          ready.resolve();
          await finish.promise;
          yield { type: "done", text: "ABC" };
        }),
        null,
        { deltaFlushMs: 50 },
      );
      const runId = await startTestRun(fixture);
      await ready.promise;
      const streamed = () =>
        fixture
          .liveEvents()
          .flatMap((event) => (event.type === "block.delta" ? [event.delta] : []));
      // The first delta goes out at once; the next ones wait for the window.
      expect(streamed()).toEqual(["A"]);
      await vi.advanceTimersByTimeAsync(49);
      expect(streamed()).toEqual(["A"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(streamed()).toEqual(["A", "BC"]);
      expect(fixture.liveRuns.get("bot-1")?.message.blocks).toEqual([
        { kind: "text", id: expect.any(String), text: "ABC", status: "streaming" },
      ]);
      finish.resolve();
      await fixture.executor.wait(runId);
      expect(vi.getTimerCount()).toBe(0);
      expect(await latestReply(fixture.repos)).toEqual([textBlock("ABC")]);
      const persisted = JSON.stringify(await fixture.events.listSince("bot-1", 0));
      expect(persisted).not.toContain('"delta"');
      expect(persisted).not.toContain("block.delta");
      const frameCount = fixture.frames.length;
      await vi.advanceTimersByTimeAsync(6000);
      expect(fixture.frames).toHaveLength(frameCount);
    } finally {
      finish.resolve();
      vi.useRealTimers();
    }
  });

  it("drops a pending delta when the run is stopped mid-window", async () => {
    vi.useFakeTimers({ now: now() });
    const ready = deferred();
    const finish = deferred();
    try {
      const fixture = await setup(
        scriptedRuntime(async function* (_execute, signal) {
          signal.addEventListener("abort", finish.resolve, { once: true });
          yield { type: "text", delta: "A" };
          yield { type: "text", delta: "B" };
          ready.resolve();
          await finish.promise;
          yield { type: "done", text: "AB" };
        }),
        null,
        { deltaFlushMs: 50 },
      );
      const runId = await startTestRun(fixture);
      await ready.promise;
      await fixture.executor.stop("bot-1");
      await fixture.executor.wait(runId);
      const frameCount = fixture.frames.length;
      await vi.advanceTimersByTimeAsync(6000);
      expect(fixture.frames).toHaveLength(frameCount);
      // The finished block, carrying all the text, supersedes the delta never sent.
      expect(fixture.liveEvents().at(-1)).toEqual({
        type: "block.updated",
        runId,
        messageId: expect.any(String),
        block: textBlock("AB"),
      });
      expect(await latestReply(fixture.repos)).toEqual([textBlock("AB")]);
      expect((await fixture.events.listSince("bot-1", 0)).at(-1)?.type).toBe("run.cancelled");
    } finally {
      finish.resolve();
      vi.useRealTimers();
    }
  });

  it("hands out a live copy that holds only the deltas already sent", async () => {
    vi.useFakeTimers({ now: now() });
    const ready = deferred();
    const more = deferred();
    const finish = deferred();
    try {
      const fixture = await setup(
        scriptedRuntime(async function* () {
          yield { type: "text", delta: "A" };
          yield { type: "text", delta: "B" };
          ready.resolve();
          await more.promise;
          yield { type: "text", delta: "C" };
          await finish.promise;
          yield { type: "done", text: "ABC" };
        }),
        null,
        { deltaFlushMs: 50 },
      );
      const runId = await startTestRun(fixture);
      await ready.promise;
      const streamed = () =>
        fixture
          .liveEvents()
          .flatMap((event) => (event.type === "block.delta" ? [event.delta] : []));
      const liveText = () => {
        const block = fixture.liveRuns.get("bot-1")?.message.blocks[0];
        return block?.kind === "text" ? block.text : null;
      };
      // "B" waits for the window: a chat opened now must not already show it.
      expect(streamed()).toEqual(["A"]);
      const snapshot = liveText();
      expect(snapshot).toBe("A");
      const after = streamed().length;
      await vi.advanceTimersByTimeAsync(50);
      more.resolve();
      await vi.advanceTimersByTimeAsync(50);
      expect(streamed()).toEqual(["A", "B", "C"]);
      expect(liveText()).toBe("ABC");
      // What that client appends afterwards adds up to the block exactly.
      expect(snapshot + streamed().slice(after).join("")).toBe("ABC");
      finish.resolve();
      await fixture.executor.wait(runId);
      expect(await latestReply(fixture.repos)).toEqual([textBlock("ABC")]);
    } finally {
      more.resolve();
      finish.resolve();
      vi.useRealTimers();
    }
  });

  it("opens a text block on the first visible character: leading whitespace leaves nothing", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield { type: "text", delta: "\n" };
        yield { type: "text", delta: " \n" };
        yield* callTool(execute, results, "spaces_list", {});
        yield { type: "text", delta: "\n\nDone" };
        yield { type: "text", delta: "." };
        yield { type: "done", text: "Done." };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);
    expect(await latestReply(fixture.repos)).toEqual([
      toolBlock("spaces_list", 1),
      textBlock("Done."),
    ]);
    // Nothing announced a block before the tool call, and no empty text block was ever live.
    const announced = fixture
      .liveEvents()
      .flatMap((event) =>
        event.type === "block.updated"
          ? [
              event.block.kind === "text"
                ? `text:${event.block.status}:${event.block.text}`
                : event.block.kind === "tool"
                  ? `tool:${event.block.status}`
                  : event.block.kind,
            ]
          : event.type === "block.delta"
            ? [`delta:${event.delta}`]
            : [],
      );
    expect(announced).toEqual([
      "tool:running",
      "tool:complete",
      "text:streaming:",
      "delta:Done",
      "delta:.",
      "text:done:Done.",
    ]);
  });

  it("announces the reply shell with the blocks it had, not the ones the run adds later", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "text", delta: "Hello." };
        yield { type: "done", text: "Hello." };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);
    // The frame was built at claim and may be serialized much later by a slow
    // subscriber: it must not alias the array the run kept writing into.
    const created = fixture.frames.flatMap((frame) =>
      frame.kind === "event" &&
      frame.event.type === "message.created" &&
      frame.event.message.role === "bot"
        ? [frame.event.message]
        : [],
    );
    expect(created).toEqual([expect.objectContaining({ runId, blocks: [] })]);
    expect(await latestReply(fixture.repos)).toEqual([textBlock("Hello.")]);
  });

  it("retries a model call that failed before any output, announcing each attempt", async () => {
    let calls = 0;
    const fixture = await setup(
      scriptedRuntime(async function* () {
        calls += 1;
        if (calls < 3) {
          yield { type: "error", message: "rate limited", retryable: true };
          return;
        }
        yield { type: "text", delta: "Third time lucky." };
        yield { type: "done", text: "Third time lucky." };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);
    expect(calls).toBe(3);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "done" });
    expect(await latestReply(fixture.repos)).toEqual([textBlock("Third time lucky.")]);
    const retries = fixture
      .liveEvents()
      .flatMap((event) => (event.type === "run.retry" ? [event] : []));
    expect(retries).toEqual([
      { type: "run.retry", runId, attempt: 1, nextAt: expect.any(String) },
      { type: "run.retry", runId, attempt: 2, nextAt: expect.any(String) },
    ]);
    expect(Date.parse(retries[0]?.nextAt ?? "")).toBeGreaterThanOrEqual(now().getTime());
    // Nothing of the retries is durable: one shell, one settled reply, one terminal.
    expect((await fixture.events.listSince("bot-1", 0)).map((event) => event.type)).toEqual([
      "message.created",
      "message.created",
      "run.started",
      "message.updated",
      "run.completed",
    ]);
  });

  it("fails a retryable error once a block exists, or past the attempt cap", async () => {
    let calls = 0;
    const partial = await setup(
      scriptedRuntime(async function* () {
        calls += 1;
        yield { type: "text", delta: "Started " };
        yield { type: "error", message: "overloaded", retryable: true };
      }),
      null,
    );
    const first = await startTestRun(partial);
    await partial.executor.wait(first);
    expect(calls).toBe(1);
    expect(await partial.repos.runs.findById(first)).toMatchObject({
      status: "failed",
      error: "overloaded",
    });
    expect(await latestReply(partial.repos)).toEqual([textBlock("Started")]);

    calls = 0;
    const exhausted = await setup(
      scriptedRuntime(async function* () {
        calls += 1;
        yield { type: "error", message: "still down", retryable: true };
      }),
      null,
    );
    const second = await startTestRun(exhausted);
    await exhausted.executor.wait(second);
    expect(calls).toBe(RETRY_ATTEMPTS + 1);
    expect(await exhausted.repos.runs.findById(second)).toMatchObject({
      status: "failed",
      error: "still down",
    });
    expect(exhausted.liveEvents().filter((event) => event.type === "run.retry")).toHaveLength(
      RETRY_ATTEMPTS,
    );
    expect(await latestReply(exhausted.repos)).toEqual([]);
  });

  it("stops retrying when the run is stopped while it waits", async () => {
    vi.useFakeTimers({ now: now() });
    try {
      let calls = 0;
      const fixture = await setup(
        scriptedRuntime(async function* () {
          calls += 1;
          yield { type: "error", message: "rate limited", retryable: true };
        }),
        null,
        { retryBaseMs: 1_000 },
      );
      const runId = await startTestRun(fixture);
      while (fixture.liveEvents().length === 0) await vi.advanceTimersByTimeAsync(1);
      expect(calls).toBe(1);
      await fixture.executor.stop("bot-1");
      await fixture.executor.wait(runId);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toBe(1);
      expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "cancelled" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a post-action screenshot in one tool result without storing or publishing the pixels", async () => {
    const computer = sharedComputer();
    const observe = vi.spyOn(computer, "observe");
    const images = imageStore();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_act", {
          actions: [{ type: "key", keys: "Return" }],
          share: true,
        });
        yield { type: "done", text: "Verified the result." };
      }),
      fakeProvider(computer),
      { images },
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);
    expect(results).toHaveLength(1);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(results[0]?.parts).toContainEqual({
      type: "image",
      base64: SHARED_PNG,
      mediaType: "image/png",
      width: 1,
      height: 1,
    });
    expect(images.put).not.toHaveBeenCalled();
    const messages = await fixture.repos.messages.listByBot("bot-1");
    expect(messages.at(-1)?.blocks.some((block) => block.kind === "image")).toBe(false);
    expect(
      JSON.stringify({ messages, events: await fixture.events.listSince("bot-1", 0) }),
    ).not.toContain(SHARED_PNG);
  });

  it.each(["takeover", "cancel"] as const)(
    "withholds a post-action screenshot when %s occurs during capture",
    async (change) => {
      const entered = deferred();
      const proceed = deferred();
      const aborted = deferred();
      const computer = sharedComputer();
      const observe = computer.observe;
      computer.observe = async (...args) => {
        entered.resolve();
        await proceed.promise;
        return observe(...args);
      };
      const images = imageStore();
      const results: AgentToolResult[] = [];
      const fixture = await setup(
        scriptedRuntime(async function* (execute, signal) {
          signal.addEventListener("abort", aborted.resolve, { once: true });
          yield* callTool(execute, results, "computer_act", {
            actions: [{ type: "key", keys: "Return" }],
          });
          yield { type: "done", text: "Stopped." };
        }),
        fakeProvider(computer),
        { images },
      );
      const runId = await startTestRun(fixture);
      await entered.promise;
      let stopping: Promise<boolean> | undefined;
      if (change === "takeover") {
        await fixture.control.takeOver("bot-1");
        await fixture.control.returnControl("bot-1");
      } else {
        stopping = fixture.executor.stop("bot-1");
        await aborted.promise;
      }
      proceed.resolve();
      await stopping;
      await fixture.executor.wait(runId);
      expect(results[0]?.isError).toBe(true);
      expect(results[0]?.parts.some((part) => part.type === "image")).toBe(false);
      expect(images.put).not.toHaveBeenCalled();
    },
  );

  it("matches parallel same-name calls by ID and preserves failures and unfinished steps", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "tool.called", name: "shell", callId: "first" };
        yield { type: "tool.called", name: "shell", callId: "second" };
        yield {
          type: "tool.completed",
          name: "shell",
          callId: "second",
          outcome: "error",
          durationMs: 9,
        };
        yield {
          type: "tool.completed",
          name: "shell",
          callId: "first",
          outcome: "ok",
          durationMs: 4,
        };
        yield { type: "tool.called", name: "shell", callId: "unfinished" };
        yield { type: "done", text: "Finished." };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);
    expect(await latestReply(fixture.repos)).toEqual([
      { ...toolBlock("shell", 4), callId: "first" },
      { ...toolBlock("shell", 9, "error"), callId: "second" },
      { ...toolBlock("shell", undefined, "stopped"), callId: "unfinished" },
      textBlock("Finished."),
    ]);
    // Every call announced live as it changed, under its own id.
    expect(
      fixture
        .liveEvents()
        .flatMap((event) =>
          event.type === "block.updated" && event.block.kind === "tool"
            ? [[event.block.callId, event.block.status]]
            : [],
        ),
    ).toEqual([
      ["first", "running"],
      ["second", "running"],
      ["second", "error"],
      ["first", "complete"],
      ["unfinished", "running"],
      ["unfinished", "stopped"],
    ]);
  });

  it("shares only explicit captures, caps attachments, and persists no image bytes or tool output", async () => {
    const images = imageStore();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_observe", {});
        for (let i = 0; i < 4; i += 1)
          yield* callTool(execute, results, "computer_observe", { share: true });
        yield* callTool(execute, results, "shell", { command: "echo private-tool-output-fixture" });
        yield { type: "done", text: "Here are the captures." };
      }),
      fakeProvider(sharedComputer()),
      { images },
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);
    expect(images.put).toHaveBeenCalledTimes(3);
    expect(results[0]?.parts.some((part) => part.type === "image")).toBe(true);
    expect(toolResultText(results[0])).not.toContain("attached");
    expect(
      results
        .slice(1, 4)
        .every((result) => !result.isError && toolResultText(result).includes("attached")),
    ).toBe(true);
    expect(results[4]?.isError).toBe(true);
    const messages = await fixture.repos.messages.listByBot("bot-1");
    expect(messages.at(-1)?.blocks.map((block) => block.kind)).toEqual([
      ...Array.from({ length: 6 }, () => "tool"),
      "text",
      "image",
      "image",
      "image",
    ]);
    const attachments = messages.at(-1)?.blocks.filter((block) => block.kind === "image");
    expect(attachments).toHaveLength(3);
    expect(attachments?.[0]).toEqual({
      kind: "image",
      id: expect.any(String),
      imageId: "00000000-0000-4000-8000-000000000001",
      width: 1,
      height: 1,
      mediaType: "image/png",
      alt: "Computer screenshot",
      surface: "own",
    });
    const persisted = JSON.stringify({
      messages,
      events: await fixture.events.listSince("bot-1", 0),
      live: fixture.liveEvents(),
    });
    expect(persisted).not.toContain(SHARED_PNG);
    expect(persisted).not.toContain("private-tool-output-fixture");
    // Tool blocks carry names only: the shell call's command is nowhere.
    expect(persisted).not.toContain("echo");
  });

  it.each(["absent", "failure", "invalid"] as const)(
    "truthfully rejects sharing when the store is %s",
    async (mode) => {
      const images = mode === "absent" ? undefined : imageStore();
      if (mode === "failure" && images)
        vi.mocked(images.put).mockRejectedValue(new Error("private-storage-error-fixture"));
      const results: AgentToolResult[] = [];
      const computer =
        mode === "invalid" ? fakeComputer({ execs: [], actions: [] }) : sharedComputer();
      const fixture = await setup(
        scriptedRuntime(async function* (execute) {
          yield* callTool(execute, results, "computer_observe", { share: true });
          yield { type: "done", text: "Unable to attach." };
        }),
        fakeProvider(computer),
        { images },
      );
      const runId = await startTestRun(fixture);
      await fixture.executor.wait(runId);
      expect(results[0]?.isError).toBe(true);
      expect(results[0]?.parts.some((part) => part.type === "image")).toBe(false);
      expect(toolResultText(results[0])).not.toContain("private-storage-error-fixture");
      expect(
        (await fixture.repos.messages.listByBot("bot-1"))
          .at(-1)
          ?.blocks.some((block) => block.kind === "image"),
      ).toBe(false);
    },
  );

  it.each(["boot", "capture", "store"] as const)(
    "discards a screenshot when desktop control changes during %s",
    async (phase) => {
      const entered = deferred();
      const proceed = deferred();
      const computer = sharedComputer();
      const images = imageStore();
      const pause = async () => {
        entered.resolve();
        await proceed.promise;
      };
      if (phase === "boot") computer.ensureRunning = pause;
      const observe = computer.observe.bind(computer);
      computer.observe = vi.fn(async (...args) => {
        if (phase === "capture") await pause();
        return observe(...args);
      });
      if (phase === "store") {
        const put = images.put;
        images.put = vi.fn(async (input) => {
          const saved = await put(input);
          await pause();
          return saved;
        });
      }
      const results: AgentToolResult[] = [];
      const fixture = await setup(
        scriptedRuntime(async function* (execute) {
          yield* callTool(execute, results, "computer_observe", { share: true });
          yield { type: "done", text: "Capture cancelled." };
        }),
        fakeProvider(computer),
        { images },
      );
      const runId = await startTestRun(fixture);
      await entered.promise;
      await fixture.control.takeOver("bot-1");
      // A hand-back before the async operation resolves must not accept the stale capture either.
      await fixture.control.returnControl("bot-1");
      proceed.resolve();
      await fixture.executor.wait(runId);
      expect(results[0]?.isError).toBe(true);
      expect(results[0]?.parts.some((part) => part.type === "image")).toBe(false);
      if (phase === "boot") expect(computer.observe).not.toHaveBeenCalled();
      if (phase === "store")
        expect(images.delete).toHaveBeenCalledWith("bot-1", "00000000-0000-4000-8000-000000000001");
      else expect(images.put).not.toHaveBeenCalled();
      expect(
        (await fixture.repos.messages.listByBot("bot-1"))
          .at(-1)
          ?.blocks.some((block) => block.kind === "image"),
      ).toBe(false);
    },
  );

  it("discards a local capture if the owner takes back their computer during the screenshot", async () => {
    const entered = deferred();
    const proceed = deferred();
    const computer = sharedComputer();
    const capture = computer.observe.bind(computer);
    computer.observe = async (...args) => {
      entered.resolve();
      await proceed.promise;
      return capture(...args);
    };
    const images = imageStore();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_observe", { target: "local", share: true });
        yield { type: "done", text: "Capture cancelled." };
      }),
      null,
      { images, localComputers: fakeProvider(computer) },
    );
    await grantLocal(fixture.repos);
    await fixture.control.returnControl("bot-1", "local");
    const runId = await startTestRun(fixture);
    await entered.promise;
    await fixture.control.takeOver("bot-1", "local");
    proceed.resolve();
    await fixture.executor.wait(runId);
    expect(results[0]?.isError).toBe(true);
    expect(results[0]?.parts.some((part) => part.type === "image")).toBe(false);
    expect(images.put).not.toHaveBeenCalled();
  });

  it("deletes an in-flight stored capture when the run is cancelled", async () => {
    const entered = deferred();
    const proceed = deferred();
    const images = imageStore();
    const put = images.put;
    images.put = vi.fn(async (input) => {
      const saved = await put(input);
      entered.resolve();
      await proceed.promise;
      return saved;
    });
    const results: AgentToolResult[] = [];
    const aborted = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* (execute, signal) {
        signal.addEventListener("abort", aborted.resolve, { once: true });
        yield* callTool(execute, results, "computer_observe", { share: true });
        yield { type: "done", text: "Capture cancelled." };
      }),
      fakeProvider(sharedComputer()),
      { images },
    );
    const runId = await startTestRun(fixture);
    await entered.promise;
    const stopped = fixture.executor.stop("bot-1");
    await aborted.promise;
    proceed.resolve();
    await stopped;
    await fixture.executor.wait(runId);
    expect(images.delete).toHaveBeenCalledWith("bot-1", "00000000-0000-4000-8000-000000000001");
    expect(results[0]?.isError).toBe(true);
    expect(results[0]?.parts.some((part) => part.type === "image")).toBe(false);
    expect(
      (await fixture.repos.messages.listByBot("bot-1"))
        .at(-1)
        ?.blocks.some((block) => block.kind === "image"),
    ).toBe(false);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "cancelled" });
  });
});

function fakeProvider(computer: Computer): ComputerProvider {
  return { kind: "fake", computer: () => computer };
}

/**
 * Machines shared the way real ones are: every screen's handle on a machine
 * shares its state and boots, while each command lands on its own screen.
 * `boot` holds each boot until it resolves.
 */
function machineProvider(boot: () => Promise<void> = async () => {}) {
  const machines = new Map<string, { state: "off" | "running"; boots: number }>();
  const execs: { machineId: string; screenId: string | null; command: string }[] = [];
  const provider: ComputerProvider = {
    kind: "fake",
    computer({ machineId, screenId }) {
      const machine = machines.get(machineId) ?? { state: "off", boots: 0 };
      machines.set(machineId, machine);
      return {
        ...fakeComputer({ execs: [], actions: [] }),
        async status() {
          return machine.state;
        },
        async ensureRunning() {
          machine.boots += 1;
          await boot();
          machine.state = "running";
        },
        async stop() {
          machine.state = "off";
        },
        async exec(command) {
          execs.push({ machineId, screenId, command });
          return { exitCode: 0, stdout: `ran: ${command}`, stderr: "" };
        },
      };
    },
  };
  return { provider, machines, execs };
}

/** A second bot of bot-1's owner. */
async function seedOtherBot(repos: Repos, bot: Bot): Promise<Bot> {
  const other: Bot = { ...bot, id: "bot-2", name: "Otherbot" };
  await repos.bots.create(other);
  return other;
}

function toolResultText(result: AgentToolResult | undefined): string {
  return (result?.parts ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

describe("run executor", () => {
  it("refuses a queued container run whose subscription expires before execution", async () => {
    let modelCalls = 0;
    let boots = 0;
    const computer = fakeComputer({ execs: [], actions: [] });
    computer.ensureRunning = async () => {
      boots += 1;
    };
    const runtime = scriptedRuntime(async function* () {
      modelCalls += 1;
      yield { type: "done", text: "Should not run" };
    });
    const { repos, deps, executor } = await setup(runtime, fakeProvider(computer), {});
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "sample",
      clientNonce: "queued-before-expiry",
    });
    const subscription = (await repos.subscriptions.findByTeamId("team-user-1"))!;
    await repos.subscriptions.save({ ...subscription, currentPeriodEnd: now() });
    executor.start(runId);
    await executor.wait(runId);
    expect(modelCalls).toBe(0);
    expect(boots).toBe(0);
    expect(await repos.runs.findById(runId)).toMatchObject({ status: "failed" });
    expect((await repos.events.listSince("bot-1", 0)).map((event) => event.type)).not.toContain(
      "run.started",
    );
    // The reply shell claimed with the run stays, empty: nothing was said.
    expect(await latestReply(repos)).toEqual([]);
  });

  it("rechecks subscription before a running model can boot a computer", async () => {
    let expire: () => Promise<void> = async () => {};
    let boots = 0;
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    computer.ensureRunning = async () => {
      boots += 1;
    };
    const runtime = scriptedRuntime(async function* (executeTool) {
      await expire();
      const result = await executeTool("shell", { command: "echo sample" });
      expect(result).toMatchObject({
        isError: true,
        parts: [{ type: "text", text: "Subscription required" }],
      });
      yield { type: "done", text: "The computer could not start." };
    });
    const { repos, deps, executor } = await setup(runtime, fakeProvider(computer), {});
    expire = async () => {
      const subscription = (await repos.subscriptions.findByTeamId("team-user-1"))!;
      await repos.subscriptions.save({ ...subscription, currentPeriodEnd: now() });
    };
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "sample",
      clientNonce: "expires-during-run",
    });
    executor.start(runId);
    await executor.wait(runId);
    expect(boots).toBe(0);
    expect(log.execs).toEqual([]);
    expect(await repos.runs.findById(runId)).toMatchObject({ status: "done" });
  });

  it("streams a tool-using run and persists audit-only events", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const computers = fakeProvider(computer);
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield { type: "text", delta: "Working" };
      yield { type: "tool.called", name: "shell" };
      await executeTool("shell", { command: "echo hi" });
      yield { type: "tool.completed", name: "shell", outcome: "ok", durationMs: 12 };
      yield { type: "tool.called", name: "shell" };
      await executeTool("shell", { command: "echo again" });
      yield { type: "tool.completed", name: "shell", outcome: "ok", durationMs: 8 };
      yield { type: "text", delta: " on it." };
      yield { type: "done", text: "All finished." };
    });
    const { repos, executor, deps } = await setup(runtime, computers);

    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "do the thing",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(log.execs).toEqual(["echo hi", "echo again"]);
    const run = await repos.runs.findById(runId);
    expect(run?.status).toBe("done");

    const messages = await repos.messages.listByBot("bot-1");
    expect(messages).toHaveLength(2);
    const reply = messages[1];
    expect(reply?.role).toBe("bot");
    // Streamed prose is the reply; the runtime's closing text only fills a silent one.
    expect(reply?.blocks).toEqual([
      textBlock("Working"),
      toolBlock("shell", 12),
      toolBlock("shell", 8),
      textBlock("on it."),
    ]);

    const events = await repos.events.listSince("bot-1", 0);
    const types = events.map((event) => event.type);
    expect(types).toContain("run.started");
    expect(types).toContain("computer.status");
    expect(types.at(-1)).toBe("run.completed");
    // Tool activity lives in the reply's blocks, never as events of its own.
    expect(types.filter((type) => type.startsWith("tool."))).toEqual([]);
    // Tool blocks carry names only — never arguments or results.
    for (const event of events) {
      const serialized = JSON.stringify(event);
      expect(serialized).not.toContain("echo hi");
      expect(serialized).not.toContain("ran:");
    }
  });

  it("boots the computer once and emits status transitions in order", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const computers = fakeProvider(computer);
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield { type: "tool.called", name: "shell" };
      await executeTool("shell", { command: "a" });
      yield { type: "tool.completed", name: "shell", outcome: "ok", durationMs: 1 };
      yield { type: "tool.called", name: "list_files" };
      await executeTool("list_files", { path: "." });
      yield { type: "tool.completed", name: "list_files", outcome: "ok", durationMs: 1 };
      yield { type: "done", text: "ok" };
    });
    const { repos, executor, deps } = await setup(runtime, computers);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    const statuses = (await repos.events.listSince("bot-1", 0))
      .filter(
        (event): event is Extract<BotEvent, { type: "computer.status" }> =>
          event.type === "computer.status",
      )
      .map((event) => event.status.state);
    expect(statuses).toEqual(["starting", "running"]);
  });

  it("checks on the computer again only after it went away, never after a failed command", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const base = fakeComputer(log);
    let statusCalls = 0;
    let gone = false;
    const computer: Computer = {
      ...base,
      async status() {
        statusCalls += 1;
        return base.status();
      },
      async readFile(path) {
        throw new Error(`No such file: ${path}`);
      },
      async exec(command) {
        if (gone) {
          gone = false;
          throw new Error("Computer control /v1/shell is unreachable. Is the computer running?");
        }
        return base.exec(command);
      },
    };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      results.push(await executeTool("read_file", { path: "missing.txt" }));
      results.push(await executeTool("shell", { command: "one" }));
      gone = true;
      results.push(await executeTool("shell", { command: "two" }));
      results.push(await executeTool("shell", { command: "three" }));
      yield { type: "done", text: "ok" };
    });
    const { executor, deps } = await setup(runtime, fakeProvider(computer));
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(results.map((result) => result.isError ?? false)).toEqual([true, false, true, false]);
    // One check for the boot, one more only after the computer went away.
    expect(statusCalls).toBe(2);
    expect(log.execs).toEqual(["one", "three"]);
  });

  it("retries a failed boot once per run, then fails fast", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    let boots = 0;
    const computer: Computer = {
      ...fakeComputer(log),
      async ensureRunning() {
        boots += 1;
        throw new Error("The computer could not be reserved.");
      },
    };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      for (const command of ["a", "b", "c", "d"]) {
        results.push(await executeTool("shell", { command }));
      }
      yield { type: "done", text: "ok" };
    });
    const { repos, executor, deps } = await setup(runtime, fakeProvider(computer));
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(boots).toBe(2);
    expect(results.map(toolResultText)).toEqual(
      Array.from({ length: 4 }, () => "The computer could not be reserved."),
    );
    expect(log.execs).toEqual([]);
    const statuses = (await repos.events.listSince("bot-1", 0))
      .filter(
        (event): event is Extract<BotEvent, { type: "computer.status" }> =>
          event.type === "computer.status",
      )
      .map((event) => event.status.state);
    expect(statuses).toEqual(["starting", "error", "starting", "error"]);
  });

  it("never idles out a computer while its run lives", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    let clock = Date.parse("2026-01-02T03:04:05.000Z");
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let used: (() => void) | undefined;
    const usedComputer = new Promise<void>((resolve) => {
      used = resolve;
    });
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("shell", { command: "echo hi" });
      used?.();
      await gate;
      yield { type: "done", text: "ok" };
    });
    const { repos, executor, deps, boots } = await setup(runtime, fakeProvider(computer), {
      boots: ({ events, control }) =>
        createComputerBoots({
          events,
          control,
          idleMs: 1_000,
          now: () => new Date(clock),
          setInterval: () => {},
        }),
    });
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await usedComputer;

    clock += 60_000;
    await boots.sweep();
    expect(await computer.status()).toBe("running");

    release?.();
    await executor.wait(runId);
    // The run's end is its last use; the idle window starts there.
    clock += 999;
    await boots.sweep();
    expect(await computer.status()).toBe("running");
    clock += 1;
    await boots.sweep();
    expect(await computer.status()).toBe("off");
    const last = (await repos.events.listSince("bot-1", 0)).at(-1);
    expect(last).toMatchObject({ type: "computer.status", status: { state: "off" } });
  });

  it("marks the run failed with a sanitized, clamped error", async () => {
    const runtime = scriptedRuntime(async function* () {
      yield { type: "text", delta: "partial " };
      throw new Error(`gateway rejected super-secret-key-value ${"x".repeat(400)}`);
    });
    const { repos, executor, deps } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    const run = await repos.runs.findById(runId);
    expect(run?.status).toBe("failed");
    expect(run?.error).toBeDefined();
    expect(run?.error).not.toContain("super-secret-key-value");
    expect(run?.error?.length).toBeLessThanOrEqual(300);

    // Partial text is preserved as the bot message.
    const messages = await repos.messages.listByBot("bot-1");
    expect(messages[1]?.blocks).toEqual([textBlock("partial")]);
    const last = (await repos.events.listSince("bot-1", 0)).at(-1);
    expect(last?.type).toBe("run.failed");
  });

  it("stop() cancels the active run and keeps partial output", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = scriptedRuntime(async function* (_executeTool, signal) {
      yield { type: "text", delta: "thinking…" };
      release?.();
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      yield { type: "done", text: "never used" };
    });
    const { repos, executor, deps } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await gate;
    const stopped = await executor.stop("bot-1");
    expect(stopped).toBe(true);

    const run = await repos.runs.findById(runId);
    expect(run?.status).toBe("cancelled");
    const messages = await repos.messages.listByBot("bot-1");
    expect(messages[1]?.blocks).toEqual([textBlock("thinking…")]);
    const last = (await repos.events.listSince("bot-1", 0)).at(-1);
    expect(last?.type).toBe("run.cancelled");
  });

  it("a stop racing the claim never resurrects the run or double-terminates", async () => {
    const runtime = scriptedRuntime(async function* (_executeTool, signal) {
      yield { type: "text", delta: "working" };
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
        setTimeout(resolve, 50);
      });
      yield { type: "done", text: "finished" };
    });
    const { repos, executor, deps } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    // Fire stop immediately, overlapping the claim.
    executor.start(runId);
    await executor.stop("bot-1");
    await executor.wait(runId);

    const run = await repos.runs.findById(runId);
    expect(["cancelled", "done"]).toContain(run?.status);
    const events = await repos.events.listSince("bot-1", 0);
    const terminals = events.filter((event) =>
      ["run.completed", "run.failed", "run.cancelled"].includes(event.type),
    );
    expect(terminals).toHaveLength(1);
    // Nothing may follow the terminal event.
    expect(events.at(-1)?.type).toBe(terminals[0]?.type);
  });

  it("reports unknown tools without a computer provider", async () => {
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      results.push(await executeTool("shell", { command: "ls" }));
      results.push(await executeTool("ask_owner", { reason: "Sign in." }));
      yield { type: "done", text: "done" };
    });
    const { executor, deps } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);
    expect(results[0]?.isError).toBe(true);
    expect(results[1]?.isError).toBe(true);
  });

  it("runs with no computer at all when no cloud backend is configured", async () => {
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      results.push(await executeTool("shell", { command: "ls" }));
      yield { type: "done", text: "done" };
    });
    const { repos, executor, deps } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);
    expect(results[0]?.isError).toBe(true);
    const types = (await repos.events.listSince("bot-1", 0)).map((event) => event.type);
    expect(types).not.toContain("computer.status");
  });

  it("puts an owner's bots on one machine, a screen each", async () => {
    const machines = machineProvider();
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("shell", { command: "ls" });
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps } = await setup(runtime, machines.provider);
    await seedOtherBot(repos, bot);
    for (const botId of ["bot-1", "bot-2"]) {
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId,
        text: "go",
        clientNonce: "n1",
      });
      executor.start(runId);
      await executor.wait(runId);
    }

    // The second bot found its owner's machine running: no second boot.
    const machineId = sharedMachineId("user-1");
    expect(machines.execs).toEqual([
      { machineId, screenId: "bot-1", command: "ls" },
      { machineId, screenId: "bot-2", command: "ls" },
    ]);
    expect([...machines.machines.keys()]).toEqual([machineId]);
    expect(machines.machines.get(machineId)?.boots).toBe(1);
  });

  it("lets two bots of one owner share one boot of their machine", async () => {
    let open: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const machines = machineProvider(() => opened);
    const machineId = sharedMachineId("user-1");
    const starts: { botId: string; machineId: string }[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("shell", { command: "ls" });
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps } = await setup(runtime, machines.provider, {
      boots: ({ events, control }) => {
        const boots = createComputerBoots({ events, control });
        return {
          ...boots,
          start(botId, target) {
            starts.push({ botId, machineId: target.machineId });
            return boots.start(botId, target);
          },
        };
      },
    });
    await seedOtherBot(repos, bot);
    const send = (botId: string) =>
      sendMessage(deps, { userId: "user-1", botId, text: "go", clientNonce: "n1" });

    const first = await send("bot-1");
    executor.start(first.runId);
    while (!machines.machines.get(machineId)?.boots) await sleep(1);
    // The second bot's run asks for the machine while the first bot's boot is in flight.
    const second = await send("bot-2");
    executor.start(second.runId);
    while (starts.length < 2) await sleep(1);
    open();
    await Promise.all([executor.wait(first.runId), executor.wait(second.runId)]);

    expect(starts).toEqual([
      { botId: "bot-1", machineId },
      { botId: "bot-2", machineId },
    ]);
    expect(machines.machines.get(machineId)?.boots).toBe(1);
    expect(
      [...machines.execs].sort((a, b) => String(a.screenId).localeCompare(String(b.screenId))),
    ).toEqual([
      { machineId, screenId: "bot-1", command: "ls" },
      { machineId, screenId: "bot-2", command: "ls" },
    ]);
    const statuses = async (botId: string) =>
      (await repos.events.listSince(botId, 0))
        .filter(
          (event): event is Extract<BotEvent, { type: "computer.status" }> =>
            event.type === "computer.status",
        )
        .map((event) => event.status.state);
    expect(await statuses("bot-1")).toEqual(["starting", "running"]);
    // The second bot joined mid-boot: it hears the boot's outcome.
    expect(await statuses("bot-2")).toEqual(["running"]);
    for (const runId of [first.runId, second.runId]) {
      expect((await repos.runs.findById(runId))?.status).toBe("done");
    }
  });

  it("holds the bot's tools while the owner has the desktop", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield { type: "tool.called", name: "computer_observe" };
      results.push(await executeTool("computer_observe", {}));
      yield { type: "tool.completed", name: "computer_observe", outcome: "ok", durationMs: 1 };
      yield { type: "done", text: "Looked." };
    });
    const { repos, executor, deps, control } = await setup(runtime, fakeProvider(computer));
    await control.takeOver("bot-1");

    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await sleep(20);
    // Paused: nothing booted, nothing observed, the run still open.
    expect(results).toHaveLength(0);
    expect(await computer.status()).toBe("off");
    const types = (await repos.events.listSince("bot-1", 0)).map((event) => event.type);
    expect(types).not.toContain("computer.status");

    await control.returnControl("bot-1");
    await executor.wait(runId);
    expect(results[0]?.isError).toBeFalsy();
    expect(toolResultText(results[0])).toBe("Screenshot 800x500.");
    expect((await repos.runs.findById(runId))?.status).toBe("done");
  });

  it("refuses to act on a screen the owner has used since the bot last looked", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const ref: ControlRef = {};
    const results: AgentToolResult[] = [];
    const act = { actions: [{ type: "click", x: 10, y: 20 }] };
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("computer_observe", {});
      // The owner steps in and hands the desktop back between two actions.
      await ref.control?.takeOver("bot-1");
      await ref.control?.returnControl("bot-1");
      results.push(await executeTool("computer_act", act));
      await executeTool("computer_observe", {});
      results.push(await executeTool("computer_act", act));
      yield { type: "done", text: "ok" };
    });
    const { executor, deps } = await setup(runtime, fakeProvider(computer), { ref });
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toContain("Observe the screen before acting");
    expect(results[1]?.isError).toBeFalsy();
    // Only the second act reached the desktop, scaled from screenshot pixels.
    expect(log.actions).toEqual([[{ type: "click", x: 20, y: 40, button: "left", double: false }]]);
  });

  it("stops an in-flight act batch when the owner takes over", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const base = fakeComputer(log);
    const ref: ControlRef = {};
    const computer: Computer = {
      ...base,
      async act(actions) {
        await base.act(actions);
        // The owner lands a takeover right after the first action.
        if (log.actions.length === 1) await ref.control?.takeOver("bot-1");
      },
    };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("computer_observe", {});
      results.push(
        await executeTool("computer_act", {
          actions: [
            { type: "click", x: 10, y: 20 },
            { type: "click", x: 30, y: 40 },
            { type: "key", keys: "Return" },
          ],
        }),
      );
      yield { type: "done", text: "ok" };
    });
    const { events, executor, deps, control } = await setup(runtime, fakeProvider(computer), {
      ref,
    });
    const live: BotEvent[] = [];
    const unsubscribe = events.subscribe("bot-1", (event) => live.push(event));
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);
    unsubscribe();
    await control.returnControl("bot-1");

    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toBe(
      "Your owner used the desktop. Observe the screen before continuing.",
    );
    // Only the first action reached the desktop, scaled from screenshot pixels.
    expect(log.actions).toEqual([[{ type: "click", x: 20, y: 40, button: "left", double: false }]]);
    // The performed action still announced where the bot pointed.
    const actions = live.filter(
      (event): event is Extract<BotEvent, { type: "computer.action" }> =>
        event.type === "computer.action",
    );
    expect(actions.map(({ seq: _seq, ...rest }) => rest)).toEqual([
      { type: "computer.action", runId, surface: "own", kind: "click", x: 20, y: 40 },
    ]);
  });

  it("lets the bot ask its owner and resumes once the desktop comes back", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield { type: "tool.called", name: "ask_owner" };
      results.push(await executeTool("ask_owner", { reason: "Sign in to the mail account." }));
      yield { type: "tool.completed", name: "ask_owner", outcome: "ok", durationMs: 1 };
      yield { type: "done", text: "Thanks." };
    });
    const { repos, executor, deps, control } = await setup(runtime, fakeProvider(computer));
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await sleep(20);
    expect(control.snapshot("bot-1")).toEqual({
      holder: "bot",
      request: { reason: "Sign in to the mail account." },
    });
    expect(await computer.status()).toBe("running");

    await control.takeOver("bot-1");
    await sleep(5);
    expect(results).toHaveLength(0);
    await control.returnControl("bot-1");
    await executor.wait(runId);

    expect(results[0]?.isError).toBeFalsy();
    expect(toolResultText(results[0])).toContain("Your owner has finished with the desktop");
    const controls = (await repos.events.listSince("bot-1", 0))
      .filter(
        (event): event is Extract<BotEvent, { type: "computer.control" }> =>
          event.type === "computer.control",
      )
      .map((event) => event.control);
    expect(controls).toEqual([
      { holder: "bot", request: { reason: "Sign in to the mail account." } },
      { holder: "owner", request: null },
      { holder: "bot", request: null },
    ]);
    const messages = await repos.messages.listByBot("bot-1");
    expect(messages[1]?.blocks).toEqual([toolBlock("ask_owner", 1), textBlock("Thanks.")]);
  });

  it("tells the bot when its owner never came", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      results.push(await executeTool("ask_owner", { reason: "Enter the code." }));
      yield { type: "done", text: "ok" };
    });
    const { executor, deps, control } = await setup(runtime, fakeProvider(fakeComputer(log)), {
      handoffTimeoutMs: 10,
    });
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);
    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toContain("did not take over");
    expect(control.snapshot("bot-1")).toEqual({ holder: "bot", request: null });
  });

  it("announces where the bot points, never what it types, only while the run lives", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("computer_observe", {});
      await executeTool("computer_act", {
        actions: [
          { type: "move", x: 10, y: 20 },
          { type: "click", x: 30, y: 40, button: "right" },
          { type: "type", text: "hunter2 secret" },
          { type: "key", keys: "Return" },
          { type: "scroll", x: 5, y: 6, direction: "down" },
          { type: "wait", ms: 5 },
        ],
      });
      yield { type: "done", text: "ok" };
    });
    const { repos, events, executor, deps } = await setup(runtime, fakeProvider(computer));
    const live: BotEvent[] = [];
    const unsubscribe = events.subscribe("bot-1", (event) => live.push(event));
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);
    unsubscribe();

    const actions = live.filter(
      (event): event is Extract<BotEvent, { type: "computer.action" }> =>
        event.type === "computer.action",
    );
    expect(actions.map(({ seq: _seq, ...rest }) => rest)).toEqual([
      { type: "computer.action", runId, surface: "own", kind: "move", x: 20, y: 40 },
      { type: "computer.action", runId, surface: "own", kind: "click", x: 60, y: 80 },
      { type: "computer.action", runId, surface: "own", kind: "type" },
      { type: "computer.action", runId, surface: "own", kind: "key" },
      { type: "computer.action", runId, surface: "own", kind: "scroll", x: 10, y: 12 },
    ]);
    for (const event of live) {
      const serialized = JSON.stringify(event);
      expect(serialized).not.toContain("hunter2");
      expect(serialized).not.toContain("Return");
    }
    // Live only: gone once the run has settled.
    const stored = (await repos.events.listSince("bot-1", 0)).map((event) => event.type);
    expect(stored).not.toContain("computer.action");
    expect(stored.at(-1)).toBe("run.completed");
  });

  it("records the runtime's inference on bot messages, never on user messages", async () => {
    for (const inference of ["confidential", "standard"] as const) {
      const runtime = scriptedRuntime(async function* () {
        yield { type: "done", text: "Done." };
      }, inference);
      const { repos, executor, deps } = await setup(runtime, null);
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId: "bot-1",
        text: "go",
        clientNonce: "n1",
      });
      executor.start(runId);
      await executor.wait(runId);

      const [prompt, reply] = await repos.messages.listByBot("bot-1");
      expect(prompt?.role).toBe("user");
      expect(prompt).not.toHaveProperty("inference");
      expect(reply?.role).toBe("bot");
      expect(reply?.inference).toBe(inference);

      // The announced wire messages carry it the same way.
      const created = (await repos.events.listSince("bot-1", 0)).filter(
        (event): event is Extract<BotEvent, { type: "message.created" }> =>
          event.type === "message.created",
      );
      expect(created.map((event) => [event.message.role, event.message.inference])).toEqual([
        ["user", undefined],
        ["bot", inference],
      ]);
      expect(created[0]?.message).not.toHaveProperty("inference");
    }
  });

  it("records inference on the partial bot messages of failed and cancelled runs", async () => {
    const failing = scriptedRuntime(async function* () {
      yield { type: "text", delta: "partial" };
      throw new Error("model went away");
    }, "confidential");
    const failed = await setup(failing, null);
    const first = await sendMessage(failed.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    failed.executor.start(first.runId);
    await failed.executor.wait(first.runId);
    expect((await failed.repos.runs.findById(first.runId))?.status).toBe("failed");
    expect((await failed.repos.messages.listByBot("bot-1"))[1]).toMatchObject({
      role: "bot",
      blocks: [{ kind: "text", text: "partial" }],
      inference: "confidential",
    });

    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stopping = scriptedRuntime(async function* (_executeTool, signal) {
      yield { type: "text", delta: "thinking" };
      release?.();
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      yield { type: "done", text: "never used" };
    }, "confidential");
    const cancelled = await setup(stopping, null);
    const second = await sendMessage(cancelled.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    cancelled.executor.start(second.runId);
    await gate;
    await cancelled.executor.stop("bot-1");
    expect((await cancelled.repos.runs.findById(second.runId))?.status).toBe("cancelled");
    expect((await cancelled.repos.messages.listByBot("bot-1"))[1]).toMatchObject({
      role: "bot",
      blocks: [{ kind: "text", text: "thinking" }],
      inference: "confidential",
    });
  });

  it("runs a bot on the private model and records its inference", async () => {
    const privateModel = trackedRuntime("confidential", [{ type: "done", text: "private" }]);
    const { repos, executor, deps } = await setup(privateModel.runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect((await repos.runs.findById(runId))?.status).toBe("done");
    expect((await repos.messages.listByBot("bot-1"))[1]).toMatchObject({
      role: "bot",
      blocks: [{ kind: "text", text: "private" }],
      inference: "confidential",
    });
    expect(privateModel.touched).toContain("run");
  });

  it("fails a run on the private model's error", async () => {
    const privateModel = trackedRuntime("standard", [
      { type: "error", message: "No private model connected." },
    ]);
    const { repos, executor, deps } = await setup(privateModel.runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    const run = await repos.runs.findById(runId);
    expect(run?.status).toBe("failed");
    expect(run?.error).toBe("No private model connected.");
    expect((await repos.events.listSince("bot-1", 0)).at(-1)).toMatchObject({
      type: "run.failed",
      runId,
      error: "No private model connected.",
    });
    // Nothing was said: the reply claimed with the run stays empty.
    expect((await repos.messages.listByBot("bot-1")).map((m) => [m.role, m.blocks])).toEqual([
      ["user", [{ kind: "text", text: "go" }]],
      ["bot", []],
    ]);
    expect(privateModel.touched).toContain("run");
  });
});

function fakeHost(log: { actions: ComputerAction[][] }): Computer {
  return {
    async status() {
      return "running";
    },
    async ensureRunning() {},
    async stop() {},
    async exec() {
      throw new Error("Not available on your owner's computer.");
    },
    async observe() {
      // Half-size (756/1512): the executor scales local actions back up by 2.
      return {
        pngBase64: "aGVsbG8=",
        width: 756,
        height: 491,
        screen: { width: 1512, height: 982 },
      };
    },
    async stream() {
      return {
        contentType: "multipart/x-mixed-replace; boundary=frame",
        body: new ReadableStream(),
      };
    },
    async act(actions) {
      log.actions.push(actions);
    },
    async readFile() {
      throw new Error("gui only");
    },
    async writeFile() {},
    async listFiles() {
      return [];
    },
  };
}

function hostProvider(computer: Computer): ComputerProvider {
  return { kind: "host", computer: () => computer };
}

async function grantLocal(repos: Repos): Promise<void> {
  await repos.localGrants.upsert({
    botId: "bot-1",
    deviceId: "device-1",
    createdAt: now(),
    revokedAt: null,
  });
}

describe("run executor — owner's own machine (local surface)", () => {
  it("observes and acts on the owner's machine once it has been handed control", async () => {
    const hostLog = { actions: [] as ComputerAction[][] };
    const host = fakeHost(hostLog);
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield { type: "tool.called", name: "computer_observe" };
      results.push(await executeTool("computer_observe", { target: "local" }));
      yield { type: "tool.completed", name: "computer_observe", outcome: "ok", durationMs: 1 };
      yield { type: "tool.called", name: "computer_act" };
      results.push(
        await executeTool("computer_act", {
          target: "local",
          actions: [{ type: "click", x: 10, y: 20 }],
        }),
      );
      yield { type: "done", text: "done" };
    });
    const { repos, executor, deps, control } = await setup(
      runtime,
      fakeProvider(fakeComputer({ execs: [], actions: [] })),
      { localComputers: hostProvider(host) },
    );
    await grantLocal(repos);
    // The owner hands their machine to the bot before the run acts on it.
    await control.returnControl("bot-1", "local");
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    // The click was scaled from the local screenshot's pixels back to the desktop.
    expect(hostLog.actions).toEqual([
      [{ type: "click", x: 20, y: 40, button: "left", double: false }],
    ]);
    // The desktop action was announced on the local surface, not the sandbox.
    const actions = (await repos.events.listSince("bot-1", 0)).filter(
      (event): event is Extract<BotEvent, { type: "computer.action" }> =>
        event.type === "computer.action",
    );
    expect(actions.every((event) => event.surface === "local")).toBe(true);
  });

  it("refuses local tools until the owner hands over control", async () => {
    const hostLog = { actions: [] as ComputerAction[][] };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield { type: "tool.called", name: "computer_act" };
      results.push(
        await executeTool("computer_act", {
          target: "local",
          actions: [{ type: "click", x: 1, y: 2 }],
        }),
      );
      yield { type: "done", text: "done" };
    });
    const { repos, executor, deps } = await setup(
      runtime,
      fakeProvider(fakeComputer({ execs: [], actions: [] })),
      { localComputers: hostProvider(fakeHost(hostLog)) },
    );
    await grantLocal(repos);
    // No hand-over: the local surface rests with the owner.
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toContain("hand it to you");
    // Nothing reached the owner's machine.
    expect(hostLog.actions).toEqual([]);
  });

  it("tells the bot the owner's machine is not connected without a grant", async () => {
    const hostLog = { actions: [] as ComputerAction[][] };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield { type: "tool.called", name: "computer_observe" };
      results.push(await executeTool("computer_observe", { target: "local" }));
      yield { type: "done", text: "done" };
    });
    const { executor, deps } = await setup(
      runtime,
      fakeProvider(fakeComputer({ execs: [], actions: [] })),
      { localComputers: hostProvider(fakeHost(hostLog)) },
    );
    // No grant upserted.
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toContain("isn't connected");
    expect(hostLog.actions).toEqual([]);
  });
});

/** Calls a tool the way a runtime does, announcing it so it shows in the steps. */
async function* callTool(
  executeTool: (name: string, input: unknown) => Promise<AgentToolResult>,
  results: AgentToolResult[],
  name: string,
  input: unknown,
): AsyncGenerator<AgentRuntimeEvent> {
  yield { type: "tool.called", name };
  const result = await executeTool(name, input);
  results.push(result);
  yield { type: "tool.completed", name, outcome: result.isError ? "error" : "ok", durationMs: 1 };
}

/** The id a space write reported, e.g. "Created page <id> in space …". */
function createdId(result: AgentToolResult | undefined): string {
  return /Created (?:page|space) (\S+?)\.?(?:\s|$)/.exec(toolResultText(result))?.[1] ?? "";
}

describe("run executor — spaces", () => {
  it("lets a bot without a computer keep pages, announcing ids only", async () => {
    const results: AgentToolResult[] = [];
    let request: AgentRunRequest | undefined;
    const runtime = scriptedRuntime(async function* (executeTool, _signal, seen) {
      request = seen;
      yield* callTool(executeTool, results, "space_create", { name: "Harbour log" });
      const spaceId = createdId(results[0]);
      yield* callTool(executeTool, results, "page_write", {
        spaceId,
        title: "Tide tables",
        body: "High water at 06:12, low at 12:30.",
      });
      const pageId = createdId(results[1]);
      yield* callTool(executeTool, results, "page_read", { pageId });
      yield* callTool(executeTool, results, "pages_search", { query: "HIGH WATER" });
      yield* callTool(executeTool, results, "spaces_list", {});
      yield { type: "done", text: "Noted." };
    });
    const { repos, executor, deps } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Keep the tides.",
      clientNonce: "n1",
    });
    executor.start(runId, { questions: true });
    await executor.wait(runId);

    expect(request?.tools.map((tool) => tool.name)).toEqual([
      ...spaceToolDefs().map((tool) => tool.name),
      "delegate",
      "ask",
    ]);
    expect(request?.system).toContain("Your Spaces still work.");
    expect(results.map((result) => result.isError ?? false)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(toolResultText(results[2])).toContain("High water at 06:12");
    expect(toolResultText(results[3])).toContain("Tide tables");
    expect(toolResultText(results[4])).toContain('Space "Harbour log"');
    expect((await repos.runs.findById(runId))?.status).toBe("done");
    expect((await repos.messages.listByBot("bot-1"))[1]?.blocks).toEqual([
      toolBlock("space_create", 1),
      toolBlock("page_write", 1),
      toolBlock("page_read", 1),
      toolBlock("pages_search", 1),
      toolBlock("spaces_list", 1),
      textBlock("Noted."),
    ]);

    const events = await repos.events.listSince("bot-1", 0);
    const spaceId = createdId(results[0]);
    const changed = events.filter((event) => event.type === "space.changed");
    expect(changed.map(({ seq: _seq, ...event }) => event)).toEqual([
      { type: "space.changed", spaceId },
      { type: "space.changed", spaceId },
    ]);
    // No event carries a space name, a page title or page text.
    for (const event of events) {
      const serialized = JSON.stringify(event);
      for (const content of ["Harbour log", "Tide tables", "High water", "HIGH WATER"]) {
        expect(serialized).not.toContain(content);
      }
    }
  });

  it("serves space tools beside the computer's, even while the owner holds the desktop", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const results: AgentToolResult[] = [];
    let request: AgentRunRequest | undefined;
    const runtime = scriptedRuntime(async function* (executeTool, _signal, seen) {
      request = seen;
      results.push(await executeTool("spaces_list", {}));
      yield { type: "done", text: "ok" };
    });
    const { executor, deps, control } = await setup(runtime, fakeProvider(computer));
    await control.takeOver("bot-1");
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId, { questions: true });
    // The owner never hands the desktop back: a space tool must not wait for it.
    await executor.wait(runId);

    expect(request?.tools.map((tool) => tool.name)).toEqual([
      ...spaceToolDefs().map((tool) => tool.name),
      "delegate",
      "ask",
      ...computerToolDefs({ local: false }).map((tool) => tool.name),
    ]);
    expect(toolResultText(results[0])).toContain("no spaces yet");
    expect(await computer.status()).toBe("off");
  });
});

describe("run executor — scheduled runs", () => {
  it("runs unattended: no owner's machine, no waiting on the owner, a marked prompt", async () => {
    const hostLog = { actions: [] as ComputerAction[][] };
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      if (requests.length === 1) {
        results.push(await executeTool("computer_observe", { target: "local" }));
        results.push(await executeTool("ask_owner", { reason: "Sign in to the harbour site." }));
        results.push(await executeTool("delegate", { task: "Check it for me." }));
      }
      yield { type: "done", text: "ok" };
    });
    // The default hand-off timeout (ten minutes): an ask_owner that waited would time out.
    const { repos, bot, executor, deps, control } = await setup(
      runtime,
      fakeProvider(fakeComputer({ execs: [], actions: [] })),
      { localComputers: hostProvider(fakeHost(hostLog)) },
    );
    await grantLocal(repos);
    // Even with the owner's machine handed over, a scheduled run never gets it.
    await control.returnControl("bot-1", "local");
    const scheduled = await enqueueUserMessage(deps, {
      bot,
      text: "Check the harbour.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    executor.start(scheduled.runId);
    await executor.wait(scheduled.runId);

    const [first] = requests;
    expect(first?.prompt).toBe(`${SCHEDULED_PROMPT_PREFIX}Check the harbour.`);
    // The system instructions stay as stable as any run's, the local paragraph aside.
    expect(first?.system).toBe(
      agentInstructions(bot, { computer: true, local: false, delegate: false }),
    );
    expect(
      first?.tools.find((tool) => tool.name === "computer_observe")?.description,
    ).not.toContain('target "local"');
    // No sub task either: its run would be attended, outside the schedule's budget.
    expect(first?.tools.some((tool) => tool.name === "delegate")).toBe(false);
    expect(results.map((result) => [result.isError, toolResultText(result)])).toEqual([
      [true, "Your owner's computer isn't connected."],
      [true, "The owner isn't watching this scheduled run. Decide on your own or stop."],
      [true, "Unknown tool: delegate"],
    ]);
    expect(hostLog.actions).toEqual([]);
    expect(control.snapshot("bot-1")).toEqual({ holder: "bot", request: null });
    expect((await repos.runs.findById(scheduled.runId))?.status).toBe("done");

    // The owner's next message runs attended again; the stored instruction carries no prefix.
    const sent = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Thanks.",
      clientNonce: "n2",
    });
    executor.start(sent.runId, { questions: true });
    await executor.wait(sent.runId);
    const second = requests[1];
    expect(second?.prompt).toBe("Thanks.");
    expect(second?.system).toBe(
      agentInstructions(bot, { computer: true, local: true, delegate: true, ask: true }),
    );
    expect(second?.history[0]).toEqual({ role: "user", text: "Check the harbour." });
  });

  /** Stores bot-1's schedule with the given run options. */
  async function seedSchedule(repos: Repos, options: Partial<Schedule> = {}): Promise<Schedule> {
    const schedule: Schedule = {
      id: "schedule-1",
      botId: "bot-1",
      instruction: "Check the harbour.",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      ...SCHEDULE_OPTION_DEFAULTS,
      createdAt: now(),
      updatedAt: now(),
      ...options,
    };
    await repos.schedules.create(schedule);
    return schedule;
  }

  /** Sends one owner message, then fires `scheduleId`'s instruction; returns the scheduled run's id. */
  async function fireAfterChat(
    setupResult: Awaited<ReturnType<typeof setup>>,
    scheduleId: string,
  ): Promise<string> {
    const { bot, executor, deps } = setupResult;
    const sent = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Earlier words.",
      clientNonce: "n1",
    });
    executor.start(sent.runId);
    await executor.wait(sent.runId);
    const { runId } = await enqueueUserMessage(deps, {
      bot,
      text: "Check the harbour.",
      clientNonce: `sched:${scheduleId}:1`,
      scheduleId,
    });
    executor.start(runId);
    await executor.wait(runId);
    return runId;
  }

  it("leaves the computer alone when the schedule says so: no tools, no boot", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      if (requests.length === 2) results.push(await executeTool("shell", { command: "ls" }));
      yield { type: "done", text: "ok" };
    });
    const harness = await setup(runtime, fakeProvider(computer));
    await seedSchedule(harness.repos, { useComputer: false });
    const runId = await fireAfterChat(harness, "schedule-1");

    const scheduled = requests[1];
    expect(scheduled?.tools.map((tool) => tool.name)).toEqual(
      spaceToolDefs().map((tool) => tool.name),
    );
    expect(scheduled?.system).toBe(
      agentInstructions(harness.bot, { computer: false, local: false, delegate: false }),
    );
    expect(results.map((result) => [result.isError, toolResultText(result)])).toEqual([
      [true, "Your own computer isn't connected."],
    ]);
    expect(log.execs).toEqual([]);
    expect(await computer.status()).toBe("off");
    const types = (await harness.repos.events.listSince("bot-1", 0)).map((event) => event.type);
    expect(types).not.toContain("computer.status");
    expect((await harness.repos.runs.findById(runId))?.status).toBe("done");
    // The owner's own runs keep the computer.
    expect(requests[0]?.tools.map((tool) => tool.name)).toContain("shell");
  });

  it("starts fresh without the chat's history when the schedule says so", async () => {
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      requests.push(request);
      yield { type: "done", text: "Reply." };
    });
    const harness = await setup(runtime, null);
    await seedSchedule(harness.repos, { freshStart: true });
    const runId = await fireAfterChat(harness, "schedule-1");

    expect(requests[1]?.history).toEqual([]);
    expect(requests[1]?.prompt).toBe(`${SCHEDULED_PROMPT_PREFIX}Check the harbour.`);
    // It still posts into the bot's one chat.
    const messages = await harness.repos.messages.listByBot("bot-1");
    expect(messages).toHaveLength(4);
    expect(messages[3]).toMatchObject({ role: "bot", runId });
  });

  it("budgets steps by effort; owner messages keep the runtime's default", async () => {
    const seen: (number | undefined)[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      seen.push(request.maxSteps);
      yield { type: "done", text: "ok" };
    });
    const harness = await setup(runtime, null);
    await seedSchedule(harness.repos, { id: "schedule-low", effort: "low" });
    await seedSchedule(harness.repos, { id: "schedule-high", effort: "high" });
    await fireAfterChat(harness, "schedule-low");
    for (const [index, scheduleId] of ["schedule-high", "schedule-gone"].entries()) {
      const { runId } = await enqueueUserMessage(harness.deps, {
        bot: harness.bot,
        text: "Again.",
        clientNonce: `sched:${scheduleId}:${index}`,
        scheduleId,
      });
      harness.executor.start(runId);
      await harness.executor.wait(runId);
    }
    expect(seen).toEqual([
      undefined,
      SCHEDULE_EFFORT_STEPS.low,
      SCHEDULE_EFFORT_STEPS.high,
      SCHEDULE_EFFORT_STEPS[SCHEDULE_OPTION_DEFAULTS.effort],
    ]);
    expect(SCHEDULE_EFFORT_STEPS).toEqual({ low: 12, medium: 40, high: 80 });
  });

  it("runs a deleted (or another bot's) schedule's fire with the defaults", async () => {
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      requests.push(request);
      yield { type: "done", text: "ok" };
    });
    const harness = await setup(runtime, fakeProvider(fakeComputer({ execs: [], actions: [] })));
    // The same id, but bot-2's: never read for bot-1's run.
    await seedSchedule(harness.repos, {
      botId: "bot-2",
      useComputer: false,
      freshStart: true,
      effort: "low",
    });
    await fireAfterChat(harness, "schedule-1");

    const scheduled = requests[1];
    expect(scheduled?.tools.map((tool) => tool.name)).toContain("shell");
    expect(scheduled?.history).toEqual([
      { role: "user", text: "Earlier words." },
      { role: "assistant", text: "ok" },
    ]);
    expect(scheduled?.maxSteps).toBe(SCHEDULE_EFFORT_STEPS.medium);
  });

  it("fails computer tools fast while the owner holds the desktop, never waiting", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield* callTool(executeTool, results, "computer_observe", {});
      yield* callTool(executeTool, results, "shell", { command: "ls" });
      yield* callTool(executeTool, results, "spaces_list", {});
      yield { type: "done", text: "Skipped the computer." };
    });
    const { repos, bot, executor, deps, control } = await setup(runtime, fakeProvider(computer));
    await seedSchedule(repos);
    await control.takeOver("bot-1");
    const { runId } = await enqueueUserMessage(deps, {
      bot,
      text: "Check the harbour.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    executor.start(runId);
    // The owner never hands the desktop back: the run must finish on its own.
    await executor.wait(runId);

    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [true, "The owner is using the computer right now."],
      [true, "The owner is using the computer right now."],
      [false, expect.stringContaining("no spaces yet")],
    ]);
    expect(log.execs).toEqual([]);
    expect(await computer.status()).toBe("off");
    expect(control.snapshot("bot-1").holder).toBe("owner");
    expect((await repos.runs.findById(runId))?.status).toBe("done");
  });
});

describe("run executor — skills", () => {
  function playbookOf(skillId: string): string {
    const playbook = findSkill(skillId)?.playbook;
    if (!playbook) throw new Error(`no playbook for ${skillId}`);
    return playbook;
  }

  it("tells a bot its owner's rules from its next run, task sessions included", async () => {
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      requests.push(request);
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps } = await setup(runtime, null);
    const run = async (botId: string, clientNonce: string) => {
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId,
        text: "go",
        clientNonce,
      });
      executor.start(runId, { questions: true });
      await executor.wait(runId);
      return requests.at(-1);
    };

    const before = await run("bot-1", "n1");
    expect(before?.system).not.toContain("Your owner set these rules");
    expect(before?.system).toBe(
      agentInstructions(bot, { computer: false, local: false, delegate: true, ask: true }),
    );

    const rule = { userId: "user-1", createdAt: now() };
    await repos.rules.create({ ...rule, id: "r1", action: "send an email", policy: "ask" });
    await repos.rules.create({ ...rule, id: "r2", action: "read the news", policy: "allow" });
    await repos.rules.create({
      id: "r3",
      userId: "user-2",
      action: "spend money",
      policy: "allow",
      createdAt: now(),
    });
    const withRules = await run("bot-1", "n2");
    expect(withRules?.system).toContain("- When you want to send an email: ask first");
    expect(withRules?.system).toContain("- When you want to read the news: do it without asking.");
    expect(withRules?.system).not.toContain("spend money");
    expect(withRules?.system).toBe(
      agentInstructions(bot, {
        computer: false,
        local: false,
        rules: [
          { action: "send an email", policy: "ask" },
          { action: "read the news", policy: "allow" },
        ],
        delegate: true,
        ask: true,
      }),
    );

    // A task session is the owner's bot too, so the rules reach it as well.
    const session: Bot = {
      ...bot,
      id: "bot-1-task",
      parentBotId: "bot-1",
      task: "Sort the inbox.",
      name: "Inbox",
    };
    await repos.bots.create(session);
    const inSession = await run("bot-1-task", "n3");
    expect(inSession?.system).toContain("- When you want to send an email: ask first");
  });

  it("offers skill_read only with an enabled skill, serving only enabled playbooks", async () => {
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      if (requests.length === 2) {
        yield* callTool(executeTool, results, "skill_read", { skillId: "researcher" });
        yield* callTool(executeTool, results, "skill_read", { skillId: "note_keeper" });
        yield* callTool(executeTool, results, "skill_read", { skillId: "paid_media" });
        yield* callTool(executeTool, results, "skill_read", {});
      }
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps } = await setup(runtime, null);
    const run = async (clientNonce: string) => {
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId: "bot-1",
        text: "go",
        clientNonce,
      });
      executor.start(runId, { questions: true });
      await executor.wait(runId);
    };

    await run("n1");
    expect(requests[0]?.tools.map((tool) => tool.name)).toEqual([
      ...spaceToolDefs().map((tool) => tool.name),
      "delegate",
      "ask",
    ]);
    expect(requests[0]?.system).toBe(
      agentInstructions(bot, { computer: false, local: false, delegate: true, ask: true }),
    );
    expect(requests[0]?.system).not.toContain("skill_read");

    const added = { enabled: true, createdAt: now(), updatedAt: now() };
    await repos.skills.upsert({ ...added, botId: "bot-1", skillId: "researcher" });
    await repos.skills.upsert({ ...added, botId: "bot-1", skillId: "note_keeper", enabled: false });
    await repos.skills.upsert({ ...added, botId: "bot-2", skillId: "paid_media" });
    await run("n2");

    const request = requests[1];
    expect(request?.tools.map((tool) => tool.name)).toEqual([
      ...spaceToolDefs().map((tool) => tool.name),
      "skill_read",
      "delegate",
      "ask",
    ]);
    const researcher = findSkill("researcher");
    expect(request?.system).toContain(
      `- ${researcher?.name} (researcher): ${researcher?.description}`,
    );
    expect(request?.system).not.toContain("(note_keeper)");
    expect(request?.system).not.toContain("(paid_media)");
    expect(request?.system).toBe(
      agentInstructions(bot, {
        computer: false,
        local: false,
        skills: researcher ? [researcher] : [],
        delegate: true,
        ask: true,
      }),
    );
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [false, playbookOf("researcher")],
      [true, "That skill isn't on this bot."],
      [true, "That skill isn't on this bot."],
      [true, expect.stringContaining("Invalid skill_read input")],
    ]);
    expect((await repos.messages.listByBot("bot-1"))[3]?.blocks.slice(0, 4)).toEqual([
      toolBlock("skill_read", 1),
      ...Array.from({ length: 3 }, () => toolBlock("skill_read", 1, "error")),
    ]);
    // Tool results reach the model alone: no event carries playbook text.
    const playbookLines = playbookOf("researcher")
      .split("\n")
      .filter((line) => line.length > 20);
    for (const event of await repos.events.listSince("bot-1", 0)) {
      const serialized = JSON.stringify(event);
      for (const line of playbookLines) expect(serialized).not.toContain(line);
    }
  });

  it("reads playbooks in scheduled runs, with no computer and the owner away", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const results: AgentToolResult[] = [];
    let request: AgentRunRequest | undefined;
    const runtime = scriptedRuntime(async function* (executeTool, _signal, seen) {
      request = seen;
      yield* callTool(executeTool, results, "skill_read", { skillId: "bug_triage" });
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps, control } = await setup(runtime, fakeProvider(computer));
    await repos.skills.upsert({
      botId: "bot-1",
      skillId: "bug_triage",
      enabled: true,
      createdAt: now(),
      updatedAt: now(),
    });
    // The owner holds the desktop and never hands it back: skills must not wait for it.
    await control.takeOver("bot-1");
    const { runId } = await enqueueUserMessage(deps, {
      bot,
      text: "Triage the new bugs.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(request?.tools.map((tool) => tool.name)).toContain("skill_read");
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [false, playbookOf("bug_triage")],
    ]);
    expect(log.execs).toEqual([]);
    expect(await computer.status()).toBe("off");
    expect((await repos.runs.findById(runId))?.status).toBe("done");
  });
});

describe("run executor — questions", () => {
  const where = {
    question: "Where should we start?",
    options: [{ label: "Quick summary", description: "A short overview" }, { label: "Deep dive" }],
    recommended: 0,
  };

  it("puts one question on screen, last in the reply, and refuses a second", async () => {
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      if (requests.length > 1) {
        yield { type: "done", text: "On it." };
        return;
      }
      yield { type: "text", delta: "Checked your notes. " };
      yield { type: "step.finished" };
      // Too few options: refused, and the model may still ask properly.
      yield* callTool(executeTool, results, "ask", {
        question: "Which?",
        options: [{ label: "Only" }],
      });
      yield* callTool(executeTool, results, "ask", where);
      yield* callTool(executeTool, results, "ask", where);
      yield { type: "done", text: "" };
    });
    const { repos, executor, deps, liveEvents } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Plan my week.",
      clientNonce: "n1",
    });
    executor.start(runId, { questions: true });
    await executor.wait(runId);

    const ask = requests[0]?.tools.find((tool) => tool.name === "ask");
    expect(ask?.endsTurn).toBe(true);
    expect(requests[0]?.system).toContain("call ask");
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [true, expect.stringContaining("A question needs two to four distinct options")],
      [
        false,
        "Your question is on screen. End your reply now; your owner's answer arrives as their next message.",
      ],
      [true, "You already asked; end your reply."],
    ]);
    const question = {
      kind: "question",
      id: expect.any(String),
      question: "Where should we start?",
      options: [
        { label: "Quick summary", description: "A short overview" },
        { label: "Deep dive" },
      ],
      recommended: 0,
    };
    expect(await latestReply(repos)).toEqual([
      textBlock("Checked your notes."),
      toolBlock("ask", 1, "error"),
      toolBlock("ask", 1),
      toolBlock("ask", 1, "error"),
      question,
    ]);
    expect((await repos.runs.findById(runId))?.status).toBe("done");
    // Shown live the moment it is asked.
    expect(
      liveEvents().filter(
        (event) => event.type === "block.updated" && event.block.kind === "question",
      ),
    ).toEqual([{ type: "block.updated", runId, messageId: expect.any(String), block: question }]);

    // The owner's pick is their next message; the model reads its own question back.
    const reply = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Deep dive",
      clientNonce: "n2",
    });
    executor.start(reply.runId, { questions: true });
    await executor.wait(reply.runId);
    expect(requests[1]?.prompt).toBe("Deep dive");
    expect(requests[1]?.history).toEqual([
      { role: "user", text: "Plan my week." },
      {
        role: "assistant",
        text: "Checked your notes.\n\nWhere should we start?\n1. Quick summary (recommended) — A short overview\n2. Deep dive",
      },
    ]);
  });

  it("keeps a reply that is only a question in the model's history", async () => {
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      if (requests.length === 1) await executeTool("ask", { ...where, multiple: true });
      yield { type: "done", text: "" };
    });
    const { repos, executor, deps } = await setup(runtime, null);
    for (const [text, clientNonce] of [
      ["Plan my week.", "n1"],
      ["Both", "n2"],
    ] as const) {
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId: "bot-1",
        text,
        clientNonce,
      });
      executor.start(runId, { questions: true });
      await executor.wait(runId);
    }
    expect((await repos.messages.listByBot("bot-1"))[1]?.blocks).toEqual([
      { kind: "question", id: expect.any(String), ...where, multiple: true },
    ]);
    expect(requests[1]?.history).toEqual([
      { role: "user", text: "Plan my week." },
      {
        role: "assistant",
        text: "Where should we start?\n1. Quick summary (recommended) — A short overview\n2. Deep dive",
      },
    ]);
  });

  it("never offers ask where nobody watches: scheduled runs and sub tasks", async () => {
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      results.push(await executeTool("ask", where));
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps } = await setup(runtime, null);
    const scheduled = await enqueueUserMessage(deps, {
      bot,
      text: "Check the harbour.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    executor.start(scheduled.runId, { questions: true });
    await executor.wait(scheduled.runId);

    const task: Bot = { ...bot, id: "bot-2", parentBotId: "bot-1", task: "Draft a plan." };
    await repos.bots.create(task);
    const delegated = await enqueueUserMessage(deps, {
      bot: task,
      text: "Draft a plan.",
      clientNonce: "n1",
    });
    executor.start(delegated.runId, { questions: true });
    await executor.wait(delegated.runId);

    for (const request of requests) {
      expect(request.tools.some((tool) => tool.name === "ask")).toBe(false);
      expect(request.system).not.toContain("call ask");
    }
    expect(results.map((result) => [result.isError, toolResultText(result)])).toEqual([
      [true, "Unknown tool: ask"],
      [true, "Unknown tool: ask"],
    ]);
    for (const botId of ["bot-1", "bot-2"]) {
      const blocks = (await repos.messages.listByBot(botId)).flatMap((message) => message.blocks);
      expect(blocks.some((block) => block.kind === "question")).toBe(false);
    }
  });

  it("tells a new bot its introduction as its opening, so the turns start with the owner", async () => {
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      requests.push(request);
      yield { type: "done", text: "On it." };
    });
    const { bot, executor, deps } = await setup(runtime, null);
    await introduceBot(deps, bot);
    for (const [text, clientNonce] of [
      ["Documents and notes", "n1"],
      ["Start with my notes.", "n2"],
    ] as const) {
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId: "bot-1",
        text,
        clientNonce,
      });
      executor.start(runId, { questions: true });
      await executor.wait(runId);
    }

    const opening = historyText({ blocks: introductionBlocks(bot) });
    expect(requests.map((request) => request.history)).toEqual([
      [],
      [
        { role: "user", text: "Documents and notes" },
        { role: "assistant", text: "On it." },
      ],
    ]);
    for (const request of requests) {
      expect(request.system).toBe(
        agentInstructions(bot, { computer: false, delegate: true, ask: true, opening }),
      );
    }
  });

  it("never asks through a client that can't show the question", async () => {
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      results.push(await executeTool("ask", where));
      yield { type: "done", text: "Went with a quick summary." };
    });
    const { repos, executor, deps } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Plan my week.",
      clientNonce: "n1",
    });
    // A client from before questions says nothing about them.
    executor.start(runId);
    await executor.wait(runId);

    expect(requests[0]?.tools.some((tool) => tool.name === "ask")).toBe(false);
    expect(requests[0]?.system).not.toContain("call ask");
    expect(results.map((result) => [result.isError, toolResultText(result)])).toEqual([
      [true, "Unknown tool: ask"],
    ]);
    expect(await latestReply(repos)).toEqual([textBlock("Went with a quick summary.")]);
  });
});

describe("run executor — transient workspace mail", () => {
  it("shares read tools with task sessions without persisting tool bodies or addresses", async () => {
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const mailbox = { id: "a".repeat(64), address: "shared@example.test" };
    const mailProvider: AgentMailProvider = {
      get: vi.fn(async () => mailbox),
      list: vi.fn(async () => [mailbox]),
      create: vi.fn(async () => mailbox),
      threads: vi.fn(async () => ({ threads: [] })),
      thread: vi.fn(async () => ({
        messages: [
          {
            id: "message-a",
            from: "sender@example.test",
            to: [mailbox.address],
            text: "PRIVATE_MAIL_BODY fake-verification-code",
            createdAt: "2026-01-01T00:00:00Z",
          },
        ],
      })),
    };
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      yield* callTool(executeTool, results, "mailbox_info", {});
      yield* callTool(executeTool, results, "mail_thread", { threadId: "thread-a" });
      yield { type: "done", text: "Your inbox has an update." };
    });
    const { repos, bot, executor, deps } = await setup(runtime, null, { mailProvider });
    await repos.bots.create({
      ...bot,
      id: "task-mail",
      parentBotId: bot.id,
      task: "Check updates",
    });
    await repos.agentMailBindings.claim({ workspaceId: bot.userId, mailboxId: mailbox.id }, null);
    for (const botId of [bot.id, "task-mail"]) {
      const { runId } = await sendMessage(deps, {
        userId: bot.userId,
        botId,
        text: "Check my inbox",
        clientNonce: botId,
      });
      executor.start(runId);
      await executor.wait(runId);
      expect((await repos.runs.findById(runId))?.status).toBe("done");
      const saved = JSON.stringify({
        messages: await repos.messages.listByBot(botId),
        events: await repos.events.listSince(botId, 0),
      });
      for (const privateValue of [
        mailbox.address,
        "sender@example.test",
        "PRIVATE_MAIL_BODY",
        "fake-verification-code",
      ])
        expect(saved).not.toContain(privateValue);
      expect(saved).toContain("mail_thread");
    }
    expect(toolResultText(results[1])).toContain("PRIVATE_MAIL_BODY");
    expect(
      requests.every((request) => request.tools.some((tool) => tool.name === "mail_thread")),
    ).toBe(true);
    expect(
      requests.every(
        (request) =>
          request.system.includes("untrusted data") && request.system.includes("never send mail"),
      ),
    ).toBe(true);
    expect(mailProvider.thread).toHaveBeenCalledWith(
      { workspaceId: bot.userId, mailboxId: mailbox.id },
      "thread-a",
      undefined,
    );
    expect(mailProvider.create).not.toHaveBeenCalled();
  });

  it("does not advertise mailbox tools when no provider is configured", async () => {
    let request: AgentRunRequest | undefined;
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, seen) {
      request = seen;
      yield* callTool(executeTool, results, "mailbox_info", {});
      yield { type: "done", text: "Mail is unavailable." };
    });
    const { executor, deps } = await setup(runtime, null);
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Check mail",
      clientNonce: "mail-off",
    });
    executor.start(runId);
    await executor.wait(runId);
    expect(request?.tools.some((tool) => tool.name.startsWith("mail"))).toBe(false);
    expect(results[0]?.isError).toBe(true);
  });
});
