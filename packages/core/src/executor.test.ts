import type {
  BotEvent,
  Inference,
  LiveEvent,
  MessageBlock,
  SeoChange,
  SeoCheck,
  StreamFrame,
  ToolStatus,
} from "@hush/contracts";
import {
  CMO_PAGE_TITLES,
  destinationId,
  findSkill,
  INTRO_QUESTION_BLOCK_ID,
  introductionBlocks,
  MessageSchema,
  SCHEDULE_OPTION_DEFAULTS,
  toolCallTally,
  WORKFLOW_BRIEF_PHASE,
  WORKFLOW_SITE_PHASE,
  workflowSummary,
} from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent, AgentToolResult } from "./agent.js";
import type { AgentMailProvider } from "./agent-mail.js";
import type * as AutopilotService from "./autopilot-service.js";
import {
  autopilotSettings,
  autopilotView,
  pauseAutopilot,
  regateReturned,
} from "./autopilot-service.js";
import {
  browserActivityBlocks,
  browserActivityEntries,
  browserActivityPageId,
  browserCopyPageId,
} from "./browser-activity.js";
import {
  enqueueUserMessage,
  getChat,
  historyText,
  introduceBot,
  reconcileStaleRuns,
  sendMessage,
  wireMessage,
} from "./chat.js";
import type { ChatImageStore } from "./chat-images.js";
import { validateChatImage } from "./chat-images.js";
import { ensureCmoSlots } from "./cmo-slots.js";
import { cmoPageId } from "./cmo-structure.js";
import type { Computer, ComputerAction, ComputerChallenge, ComputerProvider } from "./computer.js";
import { ComputerChallengeError, ComputerHandsOffError, sharedMachineId } from "./computer.js";
import type { ComputerBoots } from "./computer-boot.js";
import { createComputerBoots } from "./computer-boot.js";
import type { ComputerControl } from "./computer-control.js";
import { createComputerControl } from "./computer-control.js";
import {
  beginComputerSignIn,
  finishComputerSignIn,
  PRIVATE_SIGN_IN_NOTICE,
} from "./computer-signin.js";
import {
  CHALLENGE_ACT_REFUSAL,
  CHALLENGE_OBSERVE_NOTICE,
  computerToolDefs,
  HUMAN_CHECK_REASON,
  OBSERVE_BEFORE_ACTING,
} from "./computer-tools.js";
import type { Critic, CriticInput } from "./critic.js";
import { scheduledChildBudget } from "./delegate-tool.js";
import type { Bot, MarketingItem, Schedule } from "./domain.js";
import type { BotEvents } from "./events.js";
import { createBotEvents } from "./events.js";
import type { ExecutorDeps, ScheduledRunScope, StopResult } from "./executor.js";
import {
  createRunExecutor,
  RETRY_ATTEMPTS,
  SCHEDULE_EFFORT_STEPS,
  SCHEDULED_PROMPT_PREFIX,
} from "./executor.js";
import { agentInstructions } from "./instructions.js";
import type { FakeSafeFetch } from "./jobs/test-support.js";
import { createFakeSafeFetch, createRecordingQueue, seedConnection } from "./jobs/test-support.js";
import { createLiveRuns } from "./live-runs.js";
import { createBotLocks } from "./locks.js";
import { marketingBodyHash, marketingItemId } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import type { Repos } from "./repos.js";
import {
  productResearchPrompt,
  RESEARCH_READ_NOTE,
  RESEARCH_UNREAD_NOTE,
  researchPrompt,
} from "./research.js";
import type { SafeFetch } from "./safe-fetch.js";
import { fireDueSchedules } from "./schedules.js";
import { createMemoryVault } from "./secret-vault.js";
import { createBot, createBotSession } from "./services.js";
import { spaceToolDefs } from "./space-tools.js";
import { seedEntitlement } from "./test-support.js";

// The autopilot service as it is, watched: a test may stand in for its view.
vi.mock("./autopilot-service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof AutopilotService>();
  return {
    ...actual,
    autopilotView: vi.fn(actual.autopilotView),
    regateReturned: vi.fn(actual.regateReturned),
  };
});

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
        base64: "aGVsbG8=",
        mediaType: "image/png",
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
    retryBaseMs?: number;
    images?: ChatImageStore;
    mailProvider?: AgentMailProvider | null;
    runtimeFor?: ExecutorDeps["runtimeFor"];
    jobs?: ExecutorDeps["jobs"];
    critic?: ExecutorDeps["critic"];
    fetch?: ExecutorDeps["fetch"];
    /** The run's clock; the fixed instant unless a test moves time. */
    now?: () => Date;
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
    now: options.now ?? now,
    locks,
    secrets: ["super-secret-key-value"],
    retryBaseMs: options.retryBaseMs ?? 0,
    images: options.images,
    mailProvider: options.mailProvider,
    ...(options.runtimeFor ? { runtimeFor: options.runtimeFor } : {}),
    ...(options.jobs ? { jobs: options.jobs } : {}),
    ...(options.critic ? { critic: options.critic } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const deps = { repos, events, now: options.now ?? now, locks, liveRuns };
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
      return {
        base64: SHARED_PNG,
        mediaType: "image/png",
        width: 1,
        height: 1,
        screen: { width: 1, height: 1 },
      };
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
  it("passes only final prose and recorded tool status to the next model turn", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      if (requests.length === 1) {
        yield { type: "text", delta: "Let me inspect the files." };
        yield* callTool(executeTool, results, "shell", { command: "printf raw-tool-output" });
        yield { type: "text", delta: "The check is finished." };
      }
      yield { type: "done", text: "" };
    });
    const fixture = await setup(runtime, fakeProvider(fakeComputer({ execs: [], actions: [] })));
    for (const [text, clientNonce] of [
      ["Check the files.", "history-first"],
      ["What happened?", "history-second"],
    ] as const) {
      const { runId } = await sendMessage(fixture.deps, {
        userId: "user-1",
        botId: "bot-1",
        text,
        clientNonce,
      });
      fixture.executor.start(runId);
      await fixture.executor.wait(runId);
    }
    const history = requests[1]?.history;
    expect(history?.[0]).toEqual({ role: "user", text: "Check the files." });
    expect(history?.[1]?.text).toContain("The check is finished.");
    expect(history?.[1]?.text).toContain('{"name":"shell","status":"complete","count":1}');
    expect(history?.[1]?.text).not.toContain("Let me inspect");
    expect(history?.[1]?.text).not.toContain("raw-tool-output");
    expect(history).toHaveLength(2);
  });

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
    // Live: each block announced as it opens and closes; prose only in the block that closes.
    const live = fixture.liveEvents();
    expect(
      live.map((event) =>
        event.type === "block.updated" && event.block.kind === "text"
          ? `text:${event.block.status}:${event.block.text}`
          : event.type,
      ),
    ).toEqual([
      "text:streaming:",
      "text:done:Looking first.",
      "block.updated",
      "block.updated",
      "text:streaming:",
      "text:done:Here it is.",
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
    // The owner stopped it, and the run and its terminal event say so.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    const stored = await fixture.events.listSince("bot-1", 0);
    expect(stored.slice(-2).map((event) => event.type)).toEqual([
      "message.updated",
      "run.cancelled",
    ]);
    expect(stored.at(-1)).toMatchObject({ outcome: "stopped", reason: "owner_stop" });
    expect(fixture.liveRuns.get("bot-1")).toBeNull();
    expect(fixture.liveEvents().at(-1)).toMatchObject({
      type: "block.updated",
      block: toolBlock("shell", undefined, "stopped"),
    });
  });

  it("fans out no prose before its block closes: the open block is empty, the closed one whole", async () => {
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
      );
      const runId = await startTestRun(fixture);
      await ready.promise;
      // Three deltas in: the block is announced open, and not a word of it has left.
      expect(fixture.liveEvents()).toEqual([
        {
          type: "block.updated",
          runId,
          messageId: expect.any(String),
          block: { kind: "text", id: expect.any(String), text: "", status: "streaming" },
        },
      ]);
      expect(fixture.liveRuns.get("bot-1")?.message.blocks).toEqual([
        { kind: "text", id: expect.any(String), text: "", status: "streaming" },
      ]);
      finish.resolve();
      await fixture.executor.wait(runId);
      // The closing block is the first and only time the words go out.
      expect(fixture.liveEvents().at(-1)).toEqual({
        type: "block.updated",
        runId,
        messageId: expect.any(String),
        block: textBlock("ABC"),
      });
      expect(fixture.liveEvents().some((event) => event.type === "block.delta")).toBe(false);
      expect(await latestReply(fixture.repos)).toEqual([textBlock("ABC")]);
      const persisted = JSON.stringify(await fixture.events.listSince("bot-1", 0));
      expect(persisted).not.toContain('"delta"');
      expect(persisted).not.toContain("block.delta");
    } finally {
      finish.resolve();
    }
  });

  it("keeps the words written before a stop, sent once as the block closes", async () => {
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
      );
      const runId = await startTestRun(fixture);
      await ready.promise;
      await fixture.executor.stop("bot-1");
      await fixture.executor.wait(runId);
      const frameCount = fixture.frames.length;
      await vi.advanceTimersByTimeAsync(6000);
      expect(fixture.frames).toHaveLength(frameCount);
      // The interrupted block closes with everything written into it.
      expect(fixture.liveEvents().at(-1)).toEqual({
        type: "block.updated",
        runId,
        messageId: expect.any(String),
        block: textBlock("AB"),
      });
      expect(fixture.liveEvents().some((event) => event.type === "block.delta")).toBe(false);
      expect(await latestReply(fixture.repos)).toEqual([textBlock("AB")]);
      expect((await fixture.events.listSince("bot-1", 0)).at(-1)?.type).toBe("run.cancelled");
    } finally {
      finish.resolve();
      vi.useRealTimers();
    }
  });

  it("hands out a live copy whose open block holds no words yet", async () => {
    const ready = deferred();
    const more = deferred();
    const wrote = deferred();
    const finish = deferred();
    try {
      const fixture = await setup(
        scriptedRuntime(async function* () {
          yield { type: "text", delta: "A" };
          yield { type: "text", delta: "B" };
          ready.resolve();
          await more.promise;
          yield { type: "text", delta: "C" };
          wrote.resolve();
          await finish.promise;
          yield { type: "done", text: "ABC" };
        }),
        null,
      );
      const runId = await startTestRun(fixture);
      await ready.promise;
      const liveText = () => {
        const block = fixture.liveRuns.get("bot-1")?.message.blocks[0];
        return block?.kind === "text" ? block.text : null;
      };
      // A chat opened now learns that the bot is typing, and not a word of what.
      expect(liveText()).toBe("");
      more.resolve();
      await wrote.promise;
      expect(liveText()).toBe("");
      finish.resolve();
      await fixture.executor.wait(runId);
      expect(await latestReply(fixture.repos)).toEqual([textBlock("ABC")]);
      expect(fixture.liveEvents().filter((event) => event.type === "block.updated")).toHaveLength(
        2,
      );
    } finally {
      more.resolve();
      finish.resolve();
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
    // The model's own "Done." after a complete call and its own end of turn: achieved.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "achieved",
      reason: "reply",
    });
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
          : [],
      );
    expect(announced).toEqual([
      "tool:running",
      "tool:complete",
      "text:streaming:",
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
      outcome: "failed",
      reason: "provider",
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
      outcome: "failed",
      reason: "provider",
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
      let stopping: Promise<StopResult> | undefined;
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
    // "Finished." over a failed call and one left running vouches for nothing.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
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

  it("rolls back an explicit screenshot when the durable access post-check fails", async () => {
    const images = imageStore();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_observe", { share: true });
        yield { type: "done", text: "The capture was not shared." };
      }),
      fakeProvider(sharedComputer()),
      { images },
    );
    const readHold = vi.spyOn(fixture.repos.computerSignIns, "findByUserId");
    vi.mocked(images.put).mockImplementationOnce(async (image) => {
      readHold.mockRejectedValueOnce(new Error("Privacy state unavailable"));
      return { id: "00000000-0000-4000-8000-000000000001", ...validateChatImage(image) };
    });
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);
    expect(results[0]?.isError).toBe(true);
    expect(results[0]?.parts.some((part) => part.type === "image")).toBe(false);
    expect(images.delete).toHaveBeenCalledWith("bot-1", "00000000-0000-4000-8000-000000000001");
    expect(
      (await fixture.repos.messages.listByBot("bot-1"))
        .flatMap((message) => message.blocks)
        .some((block) => block.kind === "image"),
    ).toBe(false);
    expect(
      fixture
        .liveEvents()
        .some((event) => event.type === "block.updated" && event.block.kind === "image"),
    ).toBe(false);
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

/**
 * A boot registry whose boots wait: `entered` resolves once a boot has been
 * asked for, and no boot proceeds until `proceed` is resolved.
 */
function heldBoots() {
  const entered = deferred();
  const proceed = deferred();
  const boots = ({ events, control }: { events: BotEvents; control: ComputerControl }) => {
    const registry = createComputerBoots({ events, control });
    return {
      ...registry,
      async start(botId, target) {
        entered.resolve();
        await proceed.promise;
        return registry.start(botId, target);
      },
    } satisfies ComputerBoots;
  };
  return { boots, entered, proceed };
}

/** Starts a private sign-in for bot-1's owner and waits for its durable hold row. */
async function beginSignIn(fixture: Awaited<ReturnType<typeof setup>>): Promise<void> {
  const begun = beginComputerSignIn(
    { ...fixture.deps, control: fixture.control },
    { userId: "user-1", botId: "bot-1", appId: "linkedin" },
  );
  await vi.waitFor(async () =>
    expect(await fixture.repos.computerSignIns.findByUserId("user-1")).not.toBeNull(),
  );
  await begun;
}

/** Ends bot-1's owner's private sign-in the way their explicit Done does. */
async function finishSignIn(fixture: Awaited<ReturnType<typeof setup>>): Promise<void> {
  const hold = await fixture.repos.computerSignIns.findByUserId("user-1");
  await finishComputerSignIn(
    { ...fixture.deps, control: fixture.control },
    { userId: "user-1", botId: "bot-1", signInId: hold?.id ?? "" },
  );
}

/** Fires bot-1's "Check the harbour." schedule once, as its scheduler would; returns the run id. */
async function startScheduledHarbour(fixture: Awaited<ReturnType<typeof setup>>): Promise<string> {
  await fixture.repos.schedules.create({
    id: "schedule-1",
    botId: "bot-1",
    instruction: "Check the harbour.",
    days: ["mon"],
    time: "09:00",
    timeZone: "UTC",
    enabled: true,
    nextRunAt: null,
    lastRunAt: now(),
    lastOutcome: "ran",
    ...SCHEDULE_OPTION_DEFAULTS,
    createdAt: now(),
    updatedAt: now(),
  });
  const { runId } = await enqueueUserMessage(fixture.deps, {
    bot: fixture.bot,
    text: "Check the harbour.",
    clientNonce: "sched:schedule-1:1",
    scheduleId: "schedule-1",
  });
  fixture.executor.start(runId);
  return runId;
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
    expect(stopped).toEqual({ state: "stopped", runId });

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
    // Boots run outside the owner lock: the second run asks the registry while
    // the first boot is in flight, joins it, and reuses the same machine.
    await vi.waitFor(() => expect(starts).toHaveLength(2));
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
    // The second bot reuses the running shared machine.
    expect(await statuses("bot-2")).toEqual(["running"]);
    for (const runId of [first.runId, second.runId]) {
      expect((await repos.runs.findById(runId))?.status).toBe("done");
    }
  });

  it("runs two bots' shell commands of one owner at the same time", async () => {
    const machines = machineProvider();
    const machineId = sharedMachineId("user-1");
    const entered = new Set<string>();
    const proceed = deferred();
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        const computer = machines.provider.computer(screen);
        return {
          ...computer,
          async exec(command) {
            entered.add(String(screen.screenId));
            await proceed.promise;
            return computer.exec(command);
          },
        };
      },
    };
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("shell", { command: "ls" });
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps } = await setup(runtime, provider);
    await seedOtherBot(repos, bot);
    const runIds: string[] = [];
    for (const botId of ["bot-1", "bot-2"]) {
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId,
        text: "go",
        clientNonce: "n1",
      });
      executor.start(runId);
      runIds.push(runId);
    }

    // Both commands are in flight before either has returned.
    await vi.waitFor(() => expect([...entered].sort()).toEqual(["bot-1", "bot-2"]));
    proceed.resolve();
    await Promise.all(runIds.map((runId) => executor.wait(runId)));
    expect(
      [...machines.execs].sort((a, b) => String(a.screenId).localeCompare(String(b.screenId))),
    ).toEqual([
      { machineId, screenId: "bot-1", command: "ls" },
      { machineId, screenId: "bot-2", command: "ls" },
    ]);
    for (const runId of runIds) {
      expect((await repos.runs.findById(runId))?.status).toBe("done");
    }
  });

  it("boots outside the owner lock: a sign-in begun during the boot refuses the tool", async () => {
    const held = heldBoots();
    const computer = sharedComputer();
    computer.observe = vi.fn(computer.observe);
    const images = imageStore();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_observe", { share: true });
        yield { type: "done", text: "No look." };
      }),
      fakeProvider(computer),
      { images, boots: held.boots },
    );
    const runId = await startTestRun(fixture);
    await held.entered.promise;
    // The boot holds no lock: the owner's private sign-in begins meanwhile.
    await beginSignIn(fixture);
    held.proceed.resolve();
    await fixture.executor.wait(runId);

    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toContain(PRIVATE_SIGN_IN_NOTICE);
    expect(computer.observe).not.toHaveBeenCalled();
    expect(images.put).not.toHaveBeenCalled();
    expect(
      (await fixture.repos.messages.listByBot("bot-1"))
        .flatMap((message) => message.blocks)
        .some((block) => block.kind === "image"),
    ).toBe(false);
    // The owner is here: a refused call leaves the run unverified, never waiting on them.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
  });

  it("boots outside the owner lock: a scheduled run meeting a sign-in after its boot needs the owner", async () => {
    const held = heldBoots();
    const computer = sharedComputer();
    computer.observe = vi.fn(computer.observe);
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_observe", {});
        yield { type: "done", text: "No look." };
      }),
      fakeProvider(computer),
      { boots: held.boots },
    );
    const at = now();
    await fixture.repos.schedules.create({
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
      createdAt: at,
      updatedAt: at,
    });
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot: fixture.bot,
      text: "Check the harbour.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    fixture.executor.start(runId);
    await held.entered.promise;
    // The hold row was absent before the boot; it appears while the boot runs.
    await beginSignIn(fixture);
    held.proceed.resolve();
    await fixture.executor.wait(runId);

    expect(results.map((result) => result.isError)).toEqual([true]);
    expect(toolResultText(results[0])).toContain(PRIVATE_SIGN_IN_NOTICE);
    expect(computer.observe).not.toHaveBeenCalled();
    expect((await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe(
      "needs_owner",
    );
    // The owner's sign-in held the computer: this occurrence waits on them, whatever it said.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "awaiting_input",
      reason: "human_check",
    });
  });

  it("a scheduled run that finds its owner's private sign-in in progress waits on them", async () => {
    const computer = sharedComputer();
    computer.observe = vi.fn(computer.observe);
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_observe", {});
        yield { type: "done", text: "No look." };
      }),
      fakeProvider(computer),
    );
    // The hold stands before the occurrence starts: the call is refused before any boot.
    await beginSignIn(fixture);
    const runId = await startScheduledHarbour(fixture);
    await fixture.executor.wait(runId);

    expect(results.map((result) => result.isError)).toEqual([true]);
    expect(toolResultText(results[0])).toBe(PRIVATE_SIGN_IN_NOTICE);
    expect(computer.observe).not.toHaveBeenCalled();
    expect((await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe(
      "needs_owner",
    );
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "awaiting_input",
      reason: "human_check",
    });
  });

  it("a scheduled run whose owner finished their sign-in mid run no longer waits on them", async () => {
    const computer = sharedComputer();
    computer.observe = vi.fn(computer.observe);
    const results: AgentToolResult[] = [];
    const ref: { fixture?: Awaited<ReturnType<typeof setup>> } = {};
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_observe", {});
        if (ref.fixture) await finishSignIn(ref.fixture);
        yield* callTool(execute, results, "computer_observe", {});
        yield { type: "done", text: "Looked." };
      }),
      fakeProvider(computer),
    );
    ref.fixture = fixture;
    await beginSignIn(fixture);
    const runId = await startScheduledHarbour(fixture);
    await fixture.executor.wait(runId);

    expect(results.map((result) => result.isError ?? false)).toEqual([true, false]);
    expect(computer.observe).toHaveBeenCalledTimes(1);
    // The schedule row keeps that the occurrence met it; the run settled with the computer free,
    // its refused call leaving it unverified rather than waiting on the owner.
    expect((await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe(
      "needs_owner",
    );
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
  });

  it("boots outside the owner lock: a takeover during the boot fails the tool", async () => {
    const held = heldBoots();
    const computer = sharedComputer();
    computer.observe = vi.fn(computer.observe);
    const images = imageStore();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "computer_observe", { share: true });
        yield { type: "done", text: "No look." };
      }),
      fakeProvider(computer),
      { images, boots: held.boots },
    );
    const runId = await startTestRun(fixture);
    await held.entered.promise;
    await fixture.control.takeOver("bot-1");
    await fixture.control.returnControl("bot-1");
    held.proceed.resolve();
    await fixture.executor.wait(runId);

    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toBe(
      "Your owner used the desktop. Observe the screen before continuing.",
    );
    expect(computer.observe).not.toHaveBeenCalled();
    expect(images.put).not.toHaveBeenCalled();
  });

  it("asks the owner only after a boot outside the lock, and not once a sign-in holds", async () => {
    const held = heldBoots();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield* callTool(execute, results, "ask_owner", { reason: "Sign in to the mail account." });
        yield { type: "done", text: "No ask." };
      }),
      fakeProvider(fakeComputer({ execs: [], actions: [] })),
      { boots: held.boots },
    );
    const requestOwner = vi.spyOn(fixture.control, "requestOwner");
    const runId = await startTestRun(fixture);
    await held.entered.promise;
    await beginSignIn(fixture);
    held.proceed.resolve();
    await fixture.executor.wait(runId);

    expect(requestOwner).not.toHaveBeenCalled();
    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toBe(PRIVATE_SIGN_IN_NOTICE);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
  });

  it("runs one computer task per bot at a time, while other bots' tasks overlap", async () => {
    const machines = machineProvider();
    const looks: { screen: string; release: () => void }[] = [];
    const screens = () => looks.map((look) => look.screen);
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        const computer = machines.provider.computer(screen);
        return {
          ...computer,
          async observe() {
            const gate = deferred();
            looks.push({ screen: String(screen.screenId), release: gate.resolve });
            await gate.promise;
            return computer.observe();
          },
        };
      },
    };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      // Two looks issued at once: the second must wait for the first's result.
      const first = executeTool("computer_observe", {});
      const second = executeTool("computer_observe", {});
      results.push(...(await Promise.all([first, second])));
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps } = await setup(runtime, provider);
    await seedOtherBot(repos, bot);
    const send = async (botId: string) => {
      const { runId } = await sendMessage(deps, {
        userId: "user-1",
        botId,
        text: "go",
        clientNonce: "n1",
      });
      executor.start(runId);
      return runId;
    };
    const first = await send("bot-1");
    const second = await send("bot-2");

    // Each bot's first look is in flight; neither bot's second has started.
    await vi.waitFor(() => expect(screens().sort()).toEqual(["bot-1", "bot-2"]));
    const bot1First = looks.findIndex((look) => look.screen === "bot-1");
    const bot2First = looks.findIndex((look) => look.screen === "bot-2");
    looks[bot2First]?.release();
    await vi.waitFor(() => expect(screens()).toHaveLength(3));
    expect(screens()[2]).toBe("bot-2");
    looks[2]?.release();
    await executor.wait(second);
    // Bot 2 finished both looks while bot 1's first still runs: its second has not started.
    expect(screens().filter((screen) => screen === "bot-1")).toEqual(["bot-1"]);
    looks[bot1First]?.release();
    await vi.waitFor(() => expect(screens()).toHaveLength(4));
    expect(screens()[3]).toBe("bot-1");
    looks[3]?.release();
    await executor.wait(first);

    expect(results).toHaveLength(4);
    expect(results.every((result) => !result.isError)).toBe(true);
    for (const runId of [first, second]) {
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

  it("stops an in-flight act batch when a restart resets its control", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const base = fakeComputer(log);
    const ref: ControlRef = {};
    const computer: Computer = {
      ...base,
      async act(actions) {
        await base.act(actions);
        // The owner restarts the desktop right after the first action: the
        // maintenance route resets every bot's control once the step is done.
        if (log.actions.length === 1) await ref.control?.reset("bot-1", "own");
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
    const { executor, deps, control } = await setup(runtime, fakeProvider(computer), { ref });
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(results[0]?.isError).toBe(true);
    expect(toolResultText(results[0])).toBe(
      "Your owner used the desktop. Observe the screen before continuing.",
    );
    // Only the first action reached the desktop, scaled from screenshot pixels.
    expect(log.actions).toEqual([[{ type: "click", x: 20, y: 40, button: "left", double: false }]]);
    // The bot keeps its desktop; it only has to look again.
    expect(control.snapshot("bot-1")).toEqual({ holder: "bot", request: null });
    expect((await deps.repos.runs.findById(runId))?.status).toBe("done");
  });

  it("refuses an act after another process announced the machine off until the bot observes again", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const results: AgentToolResult[] = [];
    const act = { actions: [{ type: "click", x: 10, y: 20 }] };
    let stream: BotEvents | undefined;
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("computer_observe", {});
      // Another API process reset or idle-stopped the machine: only its
      // announcement on the bot's stream reaches this process.
      await stream?.append("bot-1", (seq) => ({
        type: "computer.status",
        seq,
        surface: "own",
        status: { state: "off" },
      }));
      results.push(await executeTool("computer_act", act));
      await executeTool("computer_observe", {});
      results.push(await executeTool("computer_act", act));
      yield { type: "done", text: "ok" };
    });
    const { executor, deps, events } = await setup(runtime, fakeProvider(computer));
    stream = events;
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
    // Only the act after the fresh look reached the desktop.
    expect(log.actions).toEqual([[{ type: "click", x: 20, y: 40, button: "left", double: false }]]);
  });

  it("offers the model the same eight computer tools, none of them the owner's maintenance", () => {
    const names = computerToolDefs({ local: false }).map((tool) => tool.name);
    expect(names).toHaveLength(8);
    expect(names).toContain("computer_read");
    expect(names).not.toContain(expect.stringMatching(/restart|sign|reset|destroy/i));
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

  it("stops at a human check: the screenshot says so and acting is refused until a clean look", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const base = fakeComputer(log);
    let challenge: ComputerChallenge | null = {
      kind: "cloudflare",
      origin: "https://example.test",
    };
    const computer: Computer = {
      ...base,
      async observe(options) {
        const shot = { ...(await base.observe(options)), challenge };
        return shot;
      },
    };
    const results: AgentToolResult[] = [];
    const act = { actions: [{ type: "click", x: 10, y: 20 }] };
    const runtime = scriptedRuntime(async function* (executeTool) {
      results.push(await executeTool("computer_observe", {}));
      results.push(await executeTool("computer_act", act));
      // Looking again changes nothing while the check stands.
      results.push(await executeTool("computer_observe", {}));
      results.push(await executeTool("computer_act", act));
      challenge = null;
      results.push(await executeTool("computer_observe", {}));
      results.push(await executeTool("computer_act", act));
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

    expect(results[0]?.isError).toBeFalsy();
    expect(toolResultText(results[0])).toBe(`Screenshot 800x500.\n${CHALLENGE_OBSERVE_NOTICE}`);
    for (const refused of [results[1], results[3]]) {
      expect(refused?.isError).toBe(true);
      expect(toolResultText(refused)).toBe(CHALLENGE_ACT_REFUSAL);
    }
    expect(toolResultText(results[2])).toContain(CHALLENGE_OBSERVE_NOTICE);
    expect(toolResultText(results[4])).toBe("Screenshot 800x500.");
    expect(results[5]?.isError).toBeFalsy();
    // Only the act after the clean look reached the desktop.
    expect(log.actions).toEqual([[{ type: "click", x: 20, y: 40, button: "left", double: false }]]);
  });

  it("ends a batch the computer itself refused for a human check, and lets the next clean look act again", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const base = fakeComputer(log);
    let calls = 0;
    const computer: Computer = {
      ...base,
      async act(actions, options) {
        // The machine sees the check first: its screenshot never showed one.
        calls += 1;
        if (calls === 1) {
          throw new ComputerChallengeError(
            { kind: "cloudflare", origin: "https://example.test" },
            0,
          );
        }
        await base.act(actions, options);
      },
    };
    const results: AgentToolResult[] = [];
    const act = { actions: [{ type: "click", x: 10, y: 20 }], observe: false };
    const runtime = scriptedRuntime(async function* (executeTool) {
      results.push(await executeTool("computer_observe", {}));
      results.push(await executeTool("computer_act", act));
      // Until a look shows the check gone, the harness refuses without asking
      // the machine.
      results.push(await executeTool("computer_act", act));
      results.push(await executeTool("computer_observe", {}));
      results.push(await executeTool("computer_act", act));
      yield { type: "done", text: "ok" };
    });
    const { executor, deps, repos } = await setup(runtime, fakeProvider(computer));
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect(toolResultText(results[0])).toBe("Screenshot 800x500.");
    expect(results[1]?.isError).toBe(true);
    expect(toolResultText(results[1])).toBe(CHALLENGE_ACT_REFUSAL);
    expect(results[2]?.isError).toBe(true);
    expect(toolResultText(results[2])).toBe(CHALLENGE_ACT_REFUSAL);
    // The fake's next look reports no check, so it is clean and acting resumes.
    expect(results[3]?.isError).toBeFalsy();
    expect(toolResultText(results[3])).toBe("Screenshot 800x500.");
    expect(results[4]?.isError).toBeFalsy();
    expect(toolResultText(results[4])).toBe("Performed 1 action.");
    // The machine heard the refused click and the one after the clean look.
    expect(calls).toBe(2);
    expect(log.actions).toEqual([[{ type: "click", x: 20, y: 40, button: "left", double: false }]]);
    expect(await repos.runs.findById(runId)).toMatchObject({ status: "done" });
  });

  it("asks the owner to pass a human check in fixed words when the model gives none", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const base = fakeComputer(log);
    const computer: Computer = {
      ...base,
      async observe(options) {
        const shot = {
          ...(await base.observe(options)),
          challenge: { kind: "recaptcha" as const, origin: "https://example.test" },
        };
        return shot;
      },
    };
    const ref: ControlRef = {};
    const results: AgentToolResult[] = [];
    const seen: unknown[] = [];
    const handoff = async (asked: Promise<AgentToolResult>) => {
      await sleep(20);
      seen.push(ref.control?.snapshot("bot-1"));
      await ref.control?.takeOver("bot-1");
      await ref.control?.returnControl("bot-1");
      results.push(await asked);
    };
    const runtime = scriptedRuntime(async function* (executeTool) {
      // With no check on screen, the reason is the model's to give.
      results.push(await executeTool("ask_owner", {}));
      await executeTool("computer_observe", {});
      await handoff(executeTool("ask_owner", {}));
      // The model's own words stand when it has them.
      await handoff(executeTool("ask_owner", { reason: "Cloudflare check on the harbour site." }));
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
    expect(toolResultText(results[0])).toContain("Invalid ask_owner input");
    expect(seen[0]).toEqual({
      holder: "bot",
      request: { reason: HUMAN_CHECK_REASON, kind: "human-check" },
    });
    expect(seen[1]).toEqual({
      holder: "bot",
      request: { reason: "Cloudflare check on the harbour site.", kind: "human-check" },
    });
    for (const result of [results[1], results[2]]) {
      expect(result?.isError).toBeFalsy();
      expect(toolResultText(result)).toContain("Your owner has finished with the desktop");
    }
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
      // A reply handed over whole, with the runtime's own end of turn.
      expect(await repos.runs.findById(runId)).toMatchObject({
        outcome: "achieved",
        reason: "reply",
      });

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

  it("writes failed on the schedule of a scheduled run the model failed, never leaving 'ran'", async () => {
    const model = trackedRuntime("standard", [{ type: "error", message: "Gateway down." }]);
    const { repos, executor, deps } = await setup(model.runtime, null);
    const at = new Date("2026-01-02T03:04:05.000Z");
    await repos.schedules.create({
      id: "schedule-1",
      botId: "bot-1",
      instruction: "Check the harbour.",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: at,
      lastOutcome: "ran",
      ...SCHEDULE_OPTION_DEFAULTS,
      useComputer: false,
      createdAt: at,
      updatedAt: at,
    });
    const { runId } = await enqueueUserMessage(deps, {
      bot: (await repos.bots.findById("bot-1")) as Bot,
      text: "Check the harbour.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    executor.start(runId);
    await executor.wait(runId);

    expect((await repos.runs.findById(runId))?.status).toBe("failed");
    expect((await repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe("failed");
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
        base64: "aGVsbG8=",
        mediaType: "image/png",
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
      agentInstructions(bot, {
        computer: true,
        local: false,
        delegate: true,
        scheduled: true,
        stepBudget: SCHEDULE_EFFORT_STEPS[SCHEDULE_OPTION_DEFAULTS.effort],
      }),
    );
    expect(
      first?.tools.find((tool) => tool.name === "computer_observe")?.description,
    ).not.toContain('target "local"');
    // Sub tasks are offered: they inherit the schedule and a share of its budget.
    expect(first?.tools.some((tool) => tool.name === "delegate")).toBe(true);
    expect(results.map((result) => [result.isError, toolResultText(result)])).toEqual([
      [true, "Your owner's computer isn't connected."],
      [true, "The owner isn't watching this scheduled run. Decide on your own or stop."],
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
    expect(scheduled?.tools.map((tool) => tool.name)).toEqual([
      ...spaceToolDefs().map((tool) => tool.name),
      "delegate",
    ]);
    expect(scheduled?.system).toBe(
      agentInstructions(harness.bot, {
        computer: false,
        local: false,
        delegate: true,
        scheduled: true,
        stepBudget: SCHEDULE_EFFORT_STEPS[SCHEDULE_OPTION_DEFAULTS.effort],
      }),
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

  it("budgets steps and reasoning by effort; owner messages keep the runtime's default", async () => {
    const seen: (number | undefined)[] = [];
    const reasoning: (string | undefined)[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      seen.push(request.maxSteps);
      reasoning.push(request.reasoning);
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
      // A schedule's own effort holds whatever a start asks for.
      harness.executor.start(runId, { effort: "low" });
      await harness.executor.wait(runId);
    }
    expect(seen).toEqual([
      undefined,
      SCHEDULE_EFFORT_STEPS.low,
      SCHEDULE_EFFORT_STEPS.high,
      SCHEDULE_EFFORT_STEPS[SCHEDULE_OPTION_DEFAULTS.effort],
    ]);
    expect(reasoning).toEqual([undefined, "low", "high", SCHEDULE_OPTION_DEFAULTS.effort]);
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

  it("lets a scheduled run delegate: children inherit the schedule and half the remaining steps, two at most", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      if (request.prompt === `${SCHEDULED_PROMPT_PREFIX}Check the harbour.`) {
        for (const task of ["Count the boats.", "Count the gulls.", "Count the nets."]) {
          yield* callTool(executeTool, results, "delegate", { task });
        }
      } else if (request.prompt.startsWith(SCHEDULED_PROMPT_PREFIX)) {
        // A child: unattended like its parent, and no nesting.
        yield* callTool(executeTool, results, "ask", { question: "Which?", options: ["a", "b"] });
        yield* callTool(executeTool, results, "delegate", { task: "Nested." });
      }
      yield { type: "done", text: "ok" };
    });
    const harness = await setup(runtime, fakeProvider(fakeComputer({ execs: [], actions: [] })));
    await seedSchedule(harness.repos, { effort: "high", useComputer: false });
    const runId = await fireAfterChat(harness, "schedule-1");

    const parent = requests[1];
    expect(parent?.maxSteps).toBe(SCHEDULE_EFFORT_STEPS.high);
    expect(parent?.system).toBe(
      agentInstructions(harness.bot, {
        computer: false,
        local: false,
        delegate: true,
        scheduled: true,
        stepBudget: SCHEDULE_EFFORT_STEPS.high,
      }),
    );
    const children = requests.slice(2);
    expect(children.map((request) => request.prompt)).toEqual([
      `${SCHEDULED_PROMPT_PREFIX}Count the boats.`,
      `${SCHEDULED_PROMPT_PREFIX}Count the gulls.`,
    ]);
    // Half of what the parent had left: one call spent before the first, two before the second.
    expect(children.map((request) => request.maxSteps)).toEqual([
      scheduledChildBudget(SCHEDULE_EFFORT_STEPS.high, 1),
      scheduledChildBudget(SCHEDULE_EFFORT_STEPS.high, 2),
    ]);
    expect(children.map((request) => request.maxSteps)).toEqual([39, 39]);
    for (const child of children) {
      // The parent's schedule: no computer, high effort, and no owner-facing or nested tools.
      expect(child.tools.map((tool) => tool.name)).toEqual(
        spaceToolDefs().map((tool) => tool.name),
      );
      expect(child.reasoning).toBe("high");
    }
    const subTasks = (await harness.repos.bots.listByUserId("user-1")).filter(
      (bot) => bot.parentBotId === "bot-1",
    );
    expect(subTasks).toHaveLength(2);
    for (const child of subTasks) {
      expect((await harness.repos.messages.listByBot(child.id))[0]?.scheduleId).toBe("schedule-1");
    }
    // Each child's tools it was never offered came back as errors, so neither child is verified.
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [true, "Unknown tool: ask"],
      [true, "Unknown tool: delegate"],
      [false, expect.stringContaining('state="incomplete" reason="unverified"')],
      [true, "Unknown tool: ask"],
      [true, "Unknown tool: delegate"],
      [false, expect.stringContaining('state="incomplete" reason="unverified"')],
      [true, "No more sub tasks in this scheduled run. Finish the work yourself."],
    ]);
    expect((await harness.repos.runs.findById(runId))?.status).toBe("done");
  });

  it("keeps a failed sub task's failure off its root's schedule when the root run finishes", async () => {
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      if (request.prompt === `${SCHEDULED_PROMPT_PREFIX}Check the harbour.`) {
        yield* callTool(executeTool, [], "delegate", { task: "Count the boats." });
        yield { type: "done", text: "Counted the rest myself." };
        return;
      }
      throw new Error("Gateway down.");
    });
    const harness = await setup(runtime, null);
    await seedSchedule(harness.repos, { useComputer: false });
    const before = (await harness.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome;
    const runId = await fireAfterChat(harness, "schedule-1");
    const child = (await harness.repos.bots.listByUserId("user-1")).find(
      (bot) => bot.parentBotId === "bot-1",
    )!;
    expect((await harness.repos.runs.findLatestByBot(child.id))?.status).toBe("failed");
    expect((await harness.repos.runs.findById(runId))?.status).toBe("done");
    // The day was not lost: the root finished, and its schedule reads as the root left it.
    const after = (await harness.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome;
    expect(after).not.toBe("failed");
    expect(after).toBe(before);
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

describe("run executor — browser access across runtime versions", () => {
  /** A computer that notes each act's and exec's options; its observe says `handsOff` when given. */
  function gatedComputer(handsOff?: boolean) {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const options = { act: [] as unknown[], exec: [] as unknown[] };
    const base = fakeComputer(log);
    const computer: Computer = {
      ...base,
      async observe() {
        const shot = await base.observe();
        return handsOff === undefined ? shot : { ...shot, handsOff };
      },
      async act(actions, actOptions) {
        options.act.push(actOptions);
        await base.act(actions);
      },
      async exec(command, execOptions) {
        options.exec.push(execOptions);
        return base.exec(command);
      },
    };
    return { computer, log, options };
  }

  const CLICK = { actions: [{ type: "click", x: 10, y: 20 }], observe: false };

  /** A run that acts, looks, acts again and runs a shell; its results in order. */
  function lookAround(results: AgentToolResult[]): AgentRuntime {
    return scriptedRuntime(async function* (executeTool) {
      yield* callTool(executeTool, results, "computer_act", CLICK);
      yield* callTool(executeTool, results, "computer_observe", {});
      yield* callTool(executeTool, results, "computer_act", CLICK);
      yield* callTool(executeTool, results, "shell", { command: "ls" });
      yield { type: "done", text: "ok" };
    });
  }

  const outcomes = (results: AgentToolResult[]) =>
    results.map((result) => [result.isError ?? false, toolResultText(result)]);

  async function scheduledRun(handsOff?: boolean) {
    const results: AgentToolResult[] = [];
    const gated = gatedComputer(handsOff);
    const { bot, executor, deps } = await setup(lookAround(results), fakeProvider(gated.computer));
    const { runId } = await enqueueUserMessage(deps, {
      bot,
      text: "Check the harbour.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    executor.start(runId);
    await executor.wait(runId);
    return { results, ...gated };
  }

  it.each([undefined, false, true])(
    "lets scheduled runs act after observing without requiring handsOff (%s)",
    async (handsOff) => {
      const current = await scheduledRun(handsOff);
      expect(outcomes(current.results)).toEqual([
        [true, OBSERVE_BEFORE_ACTING],
        [false, "Screenshot 800x500."],
        [false, "Performed 1 action."],
        [false, "exit code: 0\nstdout:\nran: ls"],
      ]);
      expect(current.log.actions).toEqual([
        [{ type: "click", x: 20, y: 40, button: "left", double: false }],
      ]);
      expect(current.options.act).toEqual([{ unattended: true }]);
      expect(current.options.exec).toEqual([{ timeoutMs: 60_000, unattended: true }]);
    },
  );

  /** An owner-message run in Auto approve or Ask first; its results in order. */
  async function ownerRun(autoApprove: boolean, handsOff?: boolean) {
    const results: AgentToolResult[] = [];
    const gated = gatedComputer(handsOff);
    const fixture = await setup(lookAround(results), fakeProvider(gated.computer));
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Look around.",
      clientNonce: `look-${autoApprove}-${handsOff}`,
    });
    fixture.executor.start(runId, autoApprove ? { autoApprove: true } : {});
    await fixture.executor.wait(runId);
    return { results, ...gated };
  }

  it.each([undefined, false, true])(
    "allows Auto approve desktop input without a site-gate capability (%s)",
    async (handsOff) => {
      const current = await ownerRun(true, handsOff);
      expect(outcomes(current.results)).toEqual([
        [true, OBSERVE_BEFORE_ACTING],
        [false, "Screenshot 800x500."],
        [false, "Performed 1 action."],
        [false, "exit code: 0\nstdout:\nran: ls"],
      ]);
      expect(current.log.actions).toHaveLength(1);
      expect(current.options.act).toEqual([{ unattended: true }]);
      expect(current.options.exec).toEqual([{ timeoutMs: 60_000, unattended: true }]);
    },
  );

  it("preserves attended browser input", async () => {
    const asked = await ownerRun(false);
    expect(outcomes(asked.results)).toEqual([
      [false, "Performed 1 action."],
      [false, "Screenshot 800x500."],
      [false, "Performed 1 action."],
      [false, "exit code: 0\nstdout:\nran: ls"],
    ]);
    expect(asked.log.actions).toHaveLength(2);
    expect(asked.options.act).toEqual([undefined, undefined]);
    expect(asked.options.exec).toEqual([{ timeoutMs: 60_000 }]);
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

  it("puts one question on screen, last in the reply, and ends before a second", async () => {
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
      question,
    ]);
    // The question last, the run waiting on its owner: a refused first try changes nothing.
    expect(await repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "awaiting_input",
      reason: "question",
    });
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
        text: expect.stringContaining(
          "Checked your notes.\n\nWhere should we start?\n1. Quick summary (recommended) — A short overview\n2. Deep dive",
        ),
      },
    ]);
    expect(requests[1]?.history[1]?.text).toContain('{"name":"ask","status":"error","count":1}');
    expect(requests[1]?.history[1]?.text).toContain('{"name":"ask","status":"complete","count":1}');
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

describe("run executor — the owner's model, effort and approval", () => {
  /** Sends one owner message and runs it to the end with these start options. */
  async function send(
    fixture: Awaited<ReturnType<typeof setup>>,
    clientNonce: string,
    options: Parameters<typeof fixture.executor.start>[1] = {},
  ): Promise<string> {
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Plan the launch.",
      clientNonce,
    });
    fixture.executor.start(runId, options);
    await fixture.executor.wait(runId);
    return runId;
  }

  it("runs a reply on the model its owner picked, and on the default otherwise", async () => {
    const ran: string[] = [];
    const runtimeOf = (name: string, inference: Inference): AgentRuntime =>
      scriptedRuntime(async function* () {
        ran.push(name);
        yield { type: "done", text: `From ${name}.` };
      }, inference);
    const picked = runtimeOf("picked", "confidential");
    const asked: string[] = [];
    const fixture = await setup(runtimeOf("default", "standard"), null, {
      runtimeFor: (model) => {
        asked.push(model);
        return model === "example/picked" ? picked : undefined;
      },
    });

    await send(fixture, "n1", { model: "example/picked" });
    await send(fixture, "n2", { model: "example/not-offered" });
    await send(fixture, "n3");

    expect(ran).toEqual(["picked", "default", "default"]);
    expect(asked).toEqual(["example/picked", "example/not-offered"]);
    const replies = (await fixture.repos.messages.listByBot("bot-1")).filter(
      (message) => message.role === "bot",
    );
    // Each reply records the inference of the model that wrote it.
    expect(replies.map((reply) => reply.inference)).toEqual([
      "confidential",
      "standard",
      "standard",
    ]);
  });

  it("budgets an owner's reply by its effort and keeps today's run without one", async () => {
    const requests: AgentRunRequest[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (_executeTool, _signal, request) {
        requests.push(request);
        yield { type: "done", text: "ok" };
      }),
      null,
    );
    for (const [index, effort] of (["low", "medium", "high"] as const).entries()) {
      await send(fixture, `effort-${index}`, { effort });
    }
    await send(fixture, "no-effort");

    expect(requests.map((request) => [request.maxSteps, request.reasoning])).toEqual([
      [SCHEDULE_EFFORT_STEPS.low, "low"],
      [SCHEDULE_EFFORT_STEPS.medium, "medium"],
      [SCHEDULE_EFFORT_STEPS.high, "high"],
      [undefined, undefined],
    ]);
    expect(requests[3]).not.toHaveProperty("maxSteps");
    expect(requests[3]).not.toHaveProperty("reasoning");
  });

  it("offers no question when the owner won't wait, and says to decide and keep going", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool, _signal, request) {
        requests.push(request);
        yield* callTool(executeTool, results, "ask", {
          question: "Which channel first?",
          options: [{ label: "Email" }, { label: "Social" }],
        });
        yield { type: "text", delta: "Went with email, the one I'd recommend." };
        yield { type: "step.finished" };
        yield { type: "done", text: "" };
      }),
      fakeProvider(fakeComputer({ execs: [], actions: [] })),
    );

    const runId = await send(fixture, "auto", { questions: true, autoApprove: true });

    const [request] = requests;
    const names = request?.tools.map((tool) => tool.name) ?? [];
    expect(names).not.toContain("ask");
    // Human checks and passwords still go to the owner.
    expect(names).toContain("ask_owner");
    expect(request?.system).toBe(
      agentInstructions(fixture.bot, {
        computer: true,
        local: false,
        delegate: true,
        autoApprove: true,
      }),
    );
    expect(request?.system).toContain("Your owner chose not to wait for reviews or questions");
    expect(request?.system).toContain("call ask_owner for passwords, codes and human checks");
    expect(request?.system).toContain(
      "Never publish, send, accept, book or pay without your owner's explicit instruction.",
    );
    expect(request?.system).not.toContain("call ask:");
    expect(results.map((result) => [result.isError, toolResultText(result)])).toEqual([
      [true, "Unknown tool: ask"],
    ]);
    expect(await latestReply(fixture.repos)).toEqual([
      toolBlock("ask", 1, "error"),
      textBlock("Went with email, the one I'd recommend."),
    ]);
    expect((await fixture.repos.runs.findById(runId))?.status).toBe("done");

    // Asking first is the default: the next reply may ask again.
    await send(fixture, "ask-first", { questions: true });
    expect(requests[1]?.tools.map((tool) => tool.name)).toContain("ask");
    expect(requests[1]?.system).not.toContain("chose not to wait");
  });

  it("names only the owner's tools it offers in the auto-approve instruction", () => {
    const bot: Bot = {
      id: "bot-1",
      userId: "user-1",
      name: "Testbot",
      description: "",
      character: "hush",
      createdAt: now(),
    };
    const plain = agentInstructions(bot, { computer: false, autoApprove: true });
    expect(plain).toContain("decide with the option you would recommend");
    expect(plain).not.toContain("ask_owner");
    expect(plain).not.toContain("request_app for app sign-ins");
    const full = agentInstructions(bot, { computer: true, appRequests: true, autoApprove: true });
    expect(full).toContain(
      "Still call ask_owner for human checks, and call request_app for app sign-ins.",
    );
    expect(agentInstructions(bot, { computer: true })).not.toContain("chose not to wait");
  });

  it("records the latest call's context tokens on the reply, live and stored", async () => {
    let fixtureRef: Awaited<ReturnType<typeof setup>> | undefined;
    const liveTokens: (number | undefined)[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "text", delta: "Reading." };
        yield { type: "usage", contextTokens: 1200 };
        yield { type: "step.finished" };
        liveTokens.push(fixtureRef?.liveRuns.get("bot-1")?.message.contextTokens);
        // Nonsense counts never reach the wire.
        yield { type: "usage", contextTokens: -5 };
        yield { type: "usage", contextTokens: 1.5 };
        yield { type: "usage", contextTokens: 2 ** 31 };
        yield { type: "usage", contextTokens: Number.NaN };
        yield { type: "text", delta: "Done." };
        yield { type: "usage", contextTokens: 1850 };
        yield { type: "step.finished" };
        yield { type: "done", text: "Reading.\n\nDone." };
      }),
      null,
    );
    fixtureRef = fixture;

    await send(fixture, "tokens");

    expect(liveTokens).toEqual([1200]);
    const reply = (await fixture.repos.messages.listByBot("bot-1")).findLast(
      (message) => message.role === "bot",
    );
    expect(reply?.contextTokens).toBe(1850);
    const updated = (await fixture.events.listSince("bot-1", 0)).findLast(
      (event) => event.type === "message.updated",
    );
    expect(updated).toMatchObject({ message: { id: reply?.id, contextTokens: 1850 } });
    const chat = await getChat(fixture.deps, { userId: "user-1", botId: "bot-1" });
    expect(chat.messages.at(-1)?.contextTokens).toBe(1850);
  });

  it("leaves context tokens off a reply whose runtime reports none", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "done", text: "ok" };
      }),
      null,
    );
    await send(fixture, "no-usage");
    const reply = (await fixture.repos.messages.listByBot("bot-1")).findLast(
      (message) => message.role === "bot",
    );
    expect(reply).not.toHaveProperty("contextTokens");
    const updated = (await fixture.events.listSince("bot-1", 0)).findLast(
      (event) => event.type === "message.updated",
    );
    expect(updated?.type === "message.updated" && updated.message).not.toHaveProperty(
      "contextTokens",
    );
  });
});

describe("run executor — schedule model, metering and the CMO brief", () => {
  /** Stores bot-1's schedule with the given fields and fires it; returns the run id. */
  async function fireSchedule(
    fixture: Awaited<ReturnType<typeof setup>>,
    schedule: Partial<Schedule> & Pick<Schedule, "id">,
    options: Parameters<typeof fixture.executor.start>[1] = {},
  ): Promise<string> {
    await fixture.repos.schedules.create({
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
      ...schedule,
    });
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot: fixture.bot,
      text: "Check the harbour.",
      clientNonce: `sched:${schedule.id}:1`,
      scheduleId: schedule.id,
    });
    fixture.executor.start(runId, options);
    await fixture.executor.wait(runId);
    return runId;
  }

  it("runs a scheduled run on its schedule's model, whatever the start asks for", async () => {
    const ran: string[] = [];
    const runtimeOf = (name: string, inference: Inference): AgentRuntime =>
      scriptedRuntime(async function* () {
        ran.push(name);
        yield { type: "done", text: `From ${name}.` };
      }, inference);
    const slotRuntime = runtimeOf("slot", "confidential");
    const pickedRuntime = runtimeOf("picked", "confidential");
    const fixture = await setup(runtimeOf("default", "standard"), null, {
      runtimeFor: (model) =>
        model === "example/slot"
          ? slotRuntime
          : model === "example/picked"
            ? pickedRuntime
            : undefined,
    });

    await fireSchedule(
      fixture,
      { id: "s-model", model: "example/slot" },
      { model: "example/picked" },
    );
    await fireSchedule(fixture, { id: "s-none" }, { model: "example/picked" });
    await fireSchedule(fixture, { id: "s-gone", model: "example/retired" });
    // Another bot's schedule with the same id is never read for bot-1.
    await fixture.repos.schedules.create({
      id: "s-other",
      botId: "bot-2",
      instruction: "x",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      ...SCHEDULE_OPTION_DEFAULTS,
      model: "example/slot",
      createdAt: now(),
      updatedAt: now(),
    });
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot: fixture.bot,
      text: "Again.",
      clientNonce: "sched:s-other:1",
      scheduleId: "s-other",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);

    expect(ran).toEqual(["slot", "default", "default", "default"]);
    const replies = (await fixture.repos.messages.listByBot("bot-1")).filter(
      (message) => message.role === "bot",
    );
    expect(replies.map((reply) => reply.inference)).toEqual([
      "confidential",
      "standard",
      "standard",
      "standard",
    ]);
  });

  it("meters each run: tool calls plus model turns, and the context tokens of every call", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool) {
        yield { type: "text", delta: "Looking." };
        yield { type: "usage", contextTokens: 1200 };
        yield { type: "step.finished" };
        yield* callTool(executeTool, [], "spaces_list", {});
        // A call reported only on completion still counts once.
        await executeTool("spaces_list", {});
        yield { type: "tool.completed", name: "spaces_list", outcome: "ok", durationMs: 1 };
        yield { type: "usage", contextTokens: 1850 };
        yield { type: "usage", contextTokens: -5 };
        yield { type: "step.finished" };
        yield { type: "text", delta: "Done." };
        yield { type: "usage", contextTokens: 2100 };
        yield { type: "step.finished" };
        yield { type: "done", text: "" };
      }),
      null,
    );
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Look around.",
      clientNonce: "meter",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);

    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      steps: 5,
      tokens: 5150,
    });
    const chat = await getChat(fixture.deps, { userId: "user-1", botId: "bot-1" });
    expect(chat.run).toMatchObject({ id: runId, steps: 5, tokens: 5150 });
    // The terminal event carries the same metering, so an open chat needs no reload.
    const events = await fixture.repos.events.listSince("bot-1", 0);
    expect(events.at(-1)).toMatchObject({ type: "run.completed", runId, steps: 5, tokens: 5150 });
  });

  it("counts one step and no tokens for a runtime that only hands its reply over", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "done", text: "ok" };
      }),
      null,
    );
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "quiet",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ steps: 1, tokens: 0 });
    // A run that failed before the model answered counts nothing.
    const failing = await setup(
      scriptedRuntime(async function* () {
        yield { type: "error", message: "Model unavailable." };
      }),
      null,
    );
    const failed = await sendMessage(failing.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "fail",
    });
    failing.executor.start(failed.runId);
    await failing.executor.wait(failed.runId);
    expect(await failing.repos.runs.findById(failed.runId)).toMatchObject({
      status: "failed",
      steps: 1,
      tokens: 0,
    });
  });

  it("tells a CMO bot its brief's summary as it stood when the run started", async () => {
    const requests: AgentRunRequest[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (_executeTool, _signal, request) {
        requests.push(request);
        yield { type: "done", text: "ok" };
      }),
      null,
    );
    const cmo = await createBot(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
    const team = (await fixture.repos.teams.findByOwnerId("user-1"))!;
    const brief = (await fixture.repos.pages.listBySpace(team.id, cmo.templateSpaceId!)).find(
      (page) => page.title === CMO_PAGE_TITLES.brief,
    )!;
    await fixture.repos.pages.update(
      {
        ...brief,
        body: "Purpose.\n\n## Summary\n\nFictional tide tables for small harbours.\n\n## Other\n\nx",
        revision: 2,
      },
      1,
    );
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: cmo.id,
      text: "What do we sell?",
      clientNonce: "brief",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);

    const [request] = requests;
    expect(request?.system).toBe(
      agentInstructions(cmo, {
        computer: false,
        local: false,
        delegate: true,
        seo: true,
        skills: await enabledSkillsOf(fixture.repos, cmo.id),
        template: {
          id: "cmo",
          spaceId: cmo.templateSpaceId!,
          brief: "Fictional tide tables for small harbours.",
        },
      }),
    );
    expect(request?.system).toContain("Fictional tide tables for small harbours.");
    // The summary never reaches events or the stored reply.
    const serialized = JSON.stringify([
      await fixture.repos.events.listSince(cmo.id, 0),
      await latestReply(fixture.repos, cmo.id),
    ]);
    expect(serialized).not.toContain("tide tables");
  });
});

describe("run executor — the CMO ledger tools", () => {
  const LEDGER = ["items_list", "site_snapshot"];
  const RECEIPTS = ["items_list", "item_get", "item_update", "site_snapshot"];

  /** The CMO bot of bot-1's owner, with its template Space ready. */
  async function cmoBot(fixture: Awaited<ReturnType<typeof setup>>): Promise<Bot> {
    return createBot(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
  }

  /** Runs one owner message on `botId` and returns the request the runtime saw. */
  async function attended(
    fixture: Awaited<ReturnType<typeof setup>>,
    requests: AgentRunRequest[],
    botId: string,
    clientNonce: string,
  ): Promise<AgentRunRequest | undefined> {
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId,
      text: "What shipped?",
      clientNonce,
    });
    fixture.executor.start(runId, { questions: true });
    await fixture.executor.wait(runId);
    return requests.at(-1);
  }

  const ledgerTools = (request: AgentRunRequest | undefined) =>
    (request?.tools ?? []).map((tool) => tool.name).filter((name) => RECEIPTS.includes(name));

  it("offers the ledger to CMO runs only, and receipts only where the bot posts itself", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool, _signal, request) {
        requests.push(request);
        if (requests.length === 1) results.push(await executeTool("items_list", {}));
        yield { type: "done", text: "ok" };
      }),
      fakeProvider(fakeComputer({ execs: [], actions: [] })),
    );
    // bot-1 has no template: no ledger, and a call is an unknown tool.
    expect(ledgerTools(await attended(fixture, requests, "bot-1", "plain"))).toEqual([]);
    expect(results).toEqual([
      { parts: [{ type: "text", text: "Unknown tool: items_list" }], isError: true },
    ]);

    const cmo = await cmoBot(fixture);
    expect(ledgerTools(await attended(fixture, requests, cmo.id, "root"))).toEqual(RECEIPTS);
    const session = await createBotSession(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", botId: cmo.id },
    );
    expect(ledgerTools(await attended(fixture, requests, session.id, "sub"))).toEqual(LEDGER);

    // Scheduled: a receipt only when the run has the browser to post from.
    for (const [index, useComputer] of [false, true].entries()) {
      const scheduleId = `slot-${index}`;
      await fixture.repos.schedules.create({
        id: scheduleId,
        botId: cmo.id,
        instruction: "Slot Social.",
        days: ["mon"],
        time: "09:00",
        timeZone: "UTC",
        enabled: true,
        nextRunAt: null,
        lastRunAt: null,
        lastOutcome: null,
        useComputer,
        freshStart: true,
        effort: "low",
        slot: "social",
        createdAt: now(),
        updatedAt: now(),
      });
      const { runId } = await enqueueUserMessage(fixture.deps, {
        bot: cmo,
        text: "Slot Social.",
        clientNonce: `sched:${scheduleId}:1`,
        scheduleId,
      });
      fixture.executor.start(runId);
      await fixture.executor.wait(runId);
      expect(ledgerTools(requests.at(-1))).toEqual(useComputer ? RECEIPTS : LEDGER);
    }
  });

  it("queues a site snapshot through the jobs seam, and says so when there is none", async () => {
    const enqueued: unknown[] = [];
    const results: AgentToolResult[] = [];
    const script = async function* (
      executeTool: (name: string, input: unknown) => Promise<AgentToolResult>,
    ): AsyncGenerator<AgentRuntimeEvent> {
      yield* callTool(executeTool, results, "site_snapshot", { url: "https://example.com/" });
      yield { type: "done", text: "Asked for a crawl." };
    };
    const without = await setup(scriptedRuntime(script), null);
    const requests: AgentRunRequest[] = [];
    const cmo = await cmoBot(without);
    await attended(without, requests, cmo.id, "none");
    expect(results).toEqual([
      {
        parts: [{ type: "text", text: "Site snapshots are unavailable right now." }],
        isError: true,
      },
    ]);

    const fixture = await setup(scriptedRuntime(script), null, {
      jobs: {
        async enqueue(name, payload) {
          enqueued.push([name, payload]);
        },
      },
    });
    const bot = await cmoBot(fixture);
    await attended(fixture, requests, bot.id, "queued");
    expect(enqueued).toEqual([
      ["site.snapshot", { botId: bot.id, url: "https://example.com/" }],
      ["analytics.pull", { botId: bot.id }],
      ["cwv.pull", { botId: bot.id, url: "https://example.com/" }],
    ]);
    expect(results[1]).toEqual({
      parts: [
        { type: "text", text: "Queued. The Site snapshot page updates when the crawl finishes." },
      ],
    });
    // The url the bot asked about never reaches events or the stored reply.
    const serialized = JSON.stringify([
      await fixture.repos.events.listSince(bot.id, 0),
      await latestReply(fixture.repos, bot.id),
    ]);
    expect(serialized).not.toContain("example.com");
  });
});

/** The catalog entries of a bot's enabled skills, as the executor passes them. */
async function enabledSkillsOf(repos: Repos, botId: string) {
  return (await repos.skills.listByBot(botId)).flatMap((skill) =>
    skill.enabled ? [findSkill(skill.skillId)!] : [],
  );
}

describe("run executor — the critic and granted drafts", () => {
  const card = {
    type: "publish" as const,
    objective: "Announce the quiet mode",
    items: [
      {
        id: "p1",
        kind: "post" as const,
        channel: "x" as const,
        title: "Launch note",
        body: "We shipped the quiet mode.",
        path: "handoff" as const,
      },
    ],
  };

  async function cmoBot(fixture: Awaited<ReturnType<typeof setup>>): Promise<Bot> {
    const created = await createBot(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
    return (await fixture.repos.bots.findById(created.id)) ?? created;
  }

  it("sends a flagged publish card back once with the critic's reasons, then lets the same copy through", async () => {
    const reviews: CriticInput[] = [];
    const critic: Critic = {
      async review(input) {
        reviews.push(input);
        return input.items.some((item) => item.body.includes("quiet"))
          ? { verdict: "flag", reasons: ["p1: says quiet twice"] }
          : { verdict: "pass" };
      },
    };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield* callTool(executeTool, results, "present_marketing", {
        intro: "The launch note.",
        card,
      });
      yield* callTool(executeTool, results, "present_marketing", {
        intro: "The launch note.",
        card,
      });
      yield { type: "done", text: "" };
    });
    const fixture = await setup(runtime, null, { critic });
    const bot = await cmoBot(fixture);
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: bot.id,
      text: "Draft the launch note.",
      clientNonce: "c1",
    });
    fixture.executor.start(runId, { marketingCards: true });
    await fixture.executor.wait(runId);
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [
        true,
        "The critic flagged this copy. Fix what it names and present again, or present the same copy again to send it as is:\n- p1: says quiet twice",
      ],
      [
        false,
        "Your marketing card is on screen. End your reply now; your owner's response arrives as their next message.",
      ],
    ]);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({
      objective: "Announce the quiet mode",
      items: [{ id: "p1", channel: "x", title: "Launch note", body: "We shipped the quiet mode." }],
      voice: { neverSay: [], learned: [] },
    });
    expect(
      (await latestReply(fixture.repos, bot.id)).some((block) => block.kind === "marketing"),
    ).toBe(true);
    // The critic's words reach the model only.
    const serialized = JSON.stringify([
      await fixture.repos.events.listSince(bot.id, 0),
      await latestReply(fixture.repos, bot.id),
    ]);
    expect(serialized).not.toContain("says quiet twice");
  });

  it("tells an attended CMO run which destinations are connected, and a scheduled one nothing", async () => {
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      requests.push(request);
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, null, { jobs: createRecordingQueue() });
    const bot = await cmoBot(fixture);
    await seedConnection(fixture.repos, createMemoryVault(), now(), {
      botId: bot.id,
      destinations: [
        { target: "account", kind: "social", name: "Fake" },
        { target: "blog", kind: "cms", name: "Fake blog" },
        { target: "site", kind: "analytics", name: "Fake property" },
      ],
    });
    const attended = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: bot.id,
      text: "Hello.",
      clientNonce: "d1",
    });
    fixture.executor.start(attended.runId, { marketingCards: true });
    await fixture.executor.wait(attended.runId);
    expect(requests[0]?.system).toContain(
      `Your owner connected these destinations: Fake (x, linkedin): destinationId ${destinationId("conn-1", "account")}; Fake blog (cms): destinationId ${destinationId("conn-1", "blog")}.`,
    );
    // An analytics destination carries nothing a card could send.
    expect(requests[0]?.system).not.toContain("Fake property");
    // Without cards (no client support), the model is told nothing to name.
    const plain = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: bot.id,
      text: "Again.",
      clientNonce: "d2",
    });
    fixture.executor.start(plain.runId);
    await fixture.executor.wait(plain.runId);
    expect(requests[1]?.system).not.toContain("connected these destinations");
  });

  it("offers publish_draft to a scheduled CMO run with a live grant, and queues the page as a draft", async () => {
    const queue = createRecordingQueue();
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      if (request.prompt.startsWith(SCHEDULED_PROMPT_PREFIX)) {
        yield* callTool(executeTool, results, "publish_draft", { pageId: "article" });
      }
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, null, { jobs: queue });
    const bot = await cmoBot(fixture);
    const team = await fixture.repos.teams.findByOwnerId("user-1");
    await seedConnection(fixture.repos, createMemoryVault(), now(), {
      botId: bot.id,
      destinations: [{ target: "blog", kind: "cms", name: "Fake blog" }],
    });
    await fixture.repos.pages.create({
      id: "article",
      teamId: team?.id ?? "",
      spaceId: bot.templateSpaceId ?? "",
      // An article is its own page under Media.
      parentId: cmoPageId(bot.templateSpaceId ?? "", "media"),
      title: "Why quiet planning works",
      body: "Article body.",
      position: 9,
      revision: 1,
      updatedBy: "bot",
      createdAt: now(),
      updatedAt: now(),
    });
    await fixture.repos.standingGrants.create({
      id: "grant-1",
      botId: bot.id,
      scope: "cms_drafts",
      destinationId: destinationId("conn-1", "blog"),
      cap: 2,
      expiresAt: new Date(now().getTime() + 86_400_000),
      createdAt: now(),
      revokedAt: null,
    });
    // Attended: no publish_draft; a card is the way.
    const attended = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: bot.id,
      text: "Hello.",
      clientNonce: "a1",
    });
    fixture.executor.start(attended.runId);
    await fixture.executor.wait(attended.runId);
    expect(requests[0]?.tools.map((tool) => tool.name)).not.toContain("publish_draft");
    expect(requests[0]?.system).not.toContain("granted you drafts");

    await fixture.repos.schedules.create({
      id: "content",
      botId: bot.id,
      instruction: "Slot Content.",
      days: ["tue"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: false,
      freshStart: true,
      effort: "high",
      slot: "content",
      createdAt: now(),
      updatedAt: now(),
    });
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot,
      text: "Slot Content.",
      clientNonce: "sched:content:1",
      scheduleId: "content",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);
    const scheduled = requests[1];
    expect(scheduled?.tools.map((tool) => tool.name)).toContain("publish_draft");
    expect(scheduled?.system).toContain("Your owner granted you drafts at Fake blog:");
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [false, expect.stringMatching(/^Queued as a draft: item [0-9a-f]{64} \(version 1\)\.$/)],
    ]);
    const items = await fixture.repos.marketingItems.listByBot(bot.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "article",
      channel: "cms",
      status: "authorized",
      path: "api",
      destinationId: destinationId("conn-1", "blog"),
      pageId: "article",
      revision: 1,
    });
    expect(items[0]).not.toHaveProperty("blockId");
    expect(items[0]).toMatchObject({ grantId: "grant-1" });
    expect(queue.jobs).toEqual([
      { name: "publish.deliver", payload: { botId: bot.id, itemId: items[0]?.id } },
    ]);
    expect((await fixture.repos.runs.findById(runId))?.status).toBe("done");
  });
});

describe("run executor — proposals into the Feed", () => {
  async function cmoBot(fixture: Awaited<ReturnType<typeof setup>>): Promise<Bot> {
    const created = await createBot(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
    return (await fixture.repos.bots.findById(created.id)) ?? created;
  }

  /** A slot schedule of the bot's, fired once; resolves when its run is done. */
  async function fireSlot(
    fixture: Awaited<ReturnType<typeof setup>>,
    bot: Bot,
    slot: string,
    nonce: string,
    useComputer = false,
  ): Promise<string> {
    if (!(await fixture.repos.schedules.findById(bot.id, slot))) {
      await fixture.repos.schedules.create({
        id: slot,
        botId: bot.id,
        instruction: `Slot ${slot}.`,
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        time: "03:00",
        timeZone: "UTC",
        enabled: true,
        nextRunAt: null,
        lastRunAt: null,
        lastOutcome: null,
        useComputer,
        freshStart: true,
        effort: "medium",
        slot,
        createdAt: now(),
        updatedAt: now(),
      });
    }
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot,
      text: `Slot ${slot}.`,
      clientNonce: `sched:${slot}:${nonce}`,
      scheduleId: slot,
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);
    return runId;
  }

  it("gives a scheduled CMO root run the propose tools and the digest, and never a card", async () => {
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      requests.push(request);
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, null, { jobs: createRecordingQueue() });
    const bot = await cmoBot(fixture);
    await fireSlot(fixture, bot, "social", "1");
    const [scheduled] = requests;
    const names = scheduled?.tools.map((tool) => tool.name) ?? [];
    expect(names).toEqual(expect.arrayContaining(["propose_post", "propose_article"]));
    expect(names).not.toContain("present_marketing");
    expect(scheduled?.system).toContain("propose_post for each post");
    expect(scheduled?.prompt).toBe(
      `${SCHEDULED_PROMPT_PREFIX}Slot social.\n\nSince your last run:\n- X: due, up to 3 today.\n- LinkedIn: due, up to 1 today.`,
    );
    // An attended run shows cards instead; a sub task neither.
    const attended = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: bot.id,
      text: "Hello.",
      clientNonce: "a1",
    });
    fixture.executor.start(attended.runId, { marketingCards: true });
    await fixture.executor.wait(attended.runId);
    expect(requests[1]?.tools.map((tool) => tool.name)).not.toContain("propose_post");
    expect(requests[1]?.tools.map((tool) => tool.name)).toContain("present_marketing");
    expect(requests[1]?.prompt).toBe("Hello.");
    const session = await createBotSession(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", botId: bot.id },
    );
    const child = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: session.id,
      text: "Hello.",
      clientNonce: "s1",
    });
    fixture.executor.start(child.runId);
    await fixture.executor.wait(child.runId);
    expect(requests[2]?.tools.map((tool) => tool.name)).not.toContain("propose_post");
    // The Measure slot proposes nothing, so it reads no digest.
    await fireSlot(fixture, bot, "measure", "1");
    expect(requests[3]?.prompt).toBe(`${SCHEDULED_PROMPT_PREFIX}Slot measure.`);
  });

  it("settles a slot with nothing due without any model call or computer hold", async () => {
    const called = vi.fn();
    const hold = vi.fn();
    const runtime = scriptedRuntime(async function* () {
      called();
      yield { type: "done", text: "Should not run" };
    });
    const computer = fakeComputer({ execs: [], actions: [] });
    const ensureRunning = vi.spyOn(computer, "ensureRunning");
    const fixture = await setup(runtime, fakeProvider(computer), {
      boots: (deps) => ({ ...createComputerBoots(deps), hold }),
    });
    const bot = await cmoBot(fixture);
    for (const skillId of ["x", "linkedin"] as const) {
      const skill = (await fixture.repos.skills.find(bot.id, skillId))!;
      await fixture.repos.skills.upsert({ ...skill, enabled: false });
    }
    const runId = await fireSlot(fixture, bot, "social", "empty", true);
    expect(called).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
    expect(ensureRunning).not.toHaveBeenCalled();
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      steps: 0,
      tokens: 0,
      outcome: "achieved",
      reason: "silent",
    });
    // Recorded, not spoken: the outcome sits on the reply, its instruction and
    // the schedule, and the sentence stays only for clients from before it.
    const messages = await fixture.repos.messages.listByBot(bot.id);
    const reply = messages.at(-1);
    const instruction = messages.at(-2);
    expect(reply).toMatchObject({ role: "bot", runId, outcome: "nothing_due" });
    expect(reply?.blocks).toEqual([
      expect.objectContaining({ kind: "text", text: "Nothing due. No model or computer used." }),
    ]);
    expect(instruction).toMatchObject({
      role: "user",
      runId,
      scheduleId: "social",
      outcome: "nothing_due",
    });
    expect((await fixture.repos.schedules.findById(bot.id, "social"))?.lastOutcome).toBe(
      "nothing_due",
    );
    // Both messages reach the stream marked, before the run ends.
    const events = (await fixture.repos.events.listSince(bot.id, 0)).filter(
      (event) => !("runId" in event) || event.runId === runId,
    );
    expect(
      events.map((event) =>
        event.type === "message.updated"
          ? `${event.type}:${event.message.role}:${event.message.outcome}`
          : event.type,
      ),
    ).toEqual([
      "message.created",
      "message.created",
      "message.updated:user:nothing_due",
      "run.started",
      "message.updated:bot:nothing_due",
      "run.completed",
    ]);
  });

  it("does not launch queued CMO work after all recurring work was paused", async () => {
    const called = vi.fn();
    const runtime = scriptedRuntime(async function* () {
      called();
      yield { type: "done", text: "Should not run" };
    });
    const fixture = await setup(runtime, null);
    const bot = await cmoBot(fixture);
    await pauseAutopilot(fixture.deps, { userId: "user-1", botId: bot.id, work: "all" });
    const runId = await fireSlot(fixture, bot, "measure", "paused");
    expect(called).not.toHaveBeenCalled();
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      steps: 0,
      tokens: 0,
    });
    expect(await fixture.repos.messages.findLatestByBot(bot.id)).toMatchObject({
      outcome: "paused",
      blocks: [expect.objectContaining({ text: "Recurring work is paused. Nothing ran." })],
    });
    expect((await fixture.repos.schedules.findById(bot.id, "measure"))?.lastOutcome).toBe("paused");
  });

  it("fails a due-state read honestly instead of guessing work or consuming the model", async () => {
    const called = vi.fn();
    const runtime = scriptedRuntime(async function* () {
      called();
      yield { type: "done", text: "Should not run" };
    });
    const fixture = await setup(runtime, null);
    const bot = await cmoBot(fixture);
    fixture.repos.marketingItems.listByBot = async () => {
      throw new Error("storage unavailable");
    };
    const runId = await fireSlot(fixture, bot, "social", "failed-read");
    expect(called).not.toHaveBeenCalled();
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "failed",
      steps: 0,
      tokens: 0,
    });
  });

  it("counts an owner's own schedule's proposals in the owner's day, the CMO slots' zone", async () => {
    const body = "Tide tables you can read at a glance.";
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      if (request.prompt.startsWith(SCHEDULED_PROMPT_PREFIX)) {
        yield* callTool(executeTool, results, "propose_post", {
          channel: "x",
          kind: "post",
          title: "Launch note",
          body,
        });
      }
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, null, { jobs: createRecordingQueue() });
    const bot = await cmoBot(fixture);
    const schedule = (id: string, over: Partial<Schedule>): Schedule => ({
      id,
      botId: bot.id,
      instruction: `Run ${id}.`,
      days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
      time: "03:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: false,
      freshStart: true,
      effort: "medium",
      createdAt: now(),
      updatedAt: now(),
      ...over,
    });
    await fixture.repos.schedules.create(
      schedule("social", { slot: "social", timeZone: "America/New_York" }),
    );
    // The owner's own schedule, in UTC: no slot, so no zone of its own for the limits.
    await fixture.repos.schedules.create(schedule("weekly", {}));
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot,
      text: "Run weekly.",
      clientNonce: "sched:weekly:1",
      scheduleId: "weekly",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);
    expect(results.map((result) => result.isError ?? false)).toEqual([false]);
    // 03:04 UTC on 2 January is still 1 January in New York: the owner's day keys the row.
    const id = marketingItemId(bot.id, "propose:x:2026-01-01", marketingBodyHash(body));
    expect(await fixture.repos.marketingItems.findById(id)).toMatchObject({ channel: "x", body });
  });

  it("refuses a card whose figure the brief's claims do not back", async () => {
    const results: AgentToolResult[] = [];
    const card = {
      type: "publish" as const,
      objective: "Announce the tide tables",
      items: [
        {
          id: "p1",
          kind: "post" as const,
          channel: "x" as const,
          title: "Launch note",
          body: "Covers 70% of harbours.",
          path: "handoff" as const,
        },
      ],
    };
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield* callTool(executeTool, results, "present_marketing", { intro: "The note.", card });
      yield { type: "done", text: "" };
    });
    const fixture = await setup(runtime, null);
    const bot = await cmoBot(fixture);
    const team = await fixture.repos.teams.findByOwnerId("user-1");
    const pages = await fixture.repos.pages.listBySpace(team!.id, bot.templateSpaceId!);
    const brief = pages.find((page) => page.title === CMO_PAGE_TITLES.brief)!;
    await fixture.repos.pages.update(
      {
        ...brief,
        body: "## Summary\n\nExample Co: tide tables.\n\n## Supported claims and sources\n\n- 40 harbours covered (owner)\n",
        revision: 2,
      },
      1,
    );
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: bot.id,
      text: "Draft the note.",
      clientNonce: "f1",
    });
    fixture.executor.start(runId, { marketingCards: true });
    await fixture.executor.wait(runId);
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [
        true,
        `Fix the copy, then present the card again:\n- p1: "70%" is not among the brief's facts; cite one or drop it.`,
      ],
    ]);
  });

  it("sends a flagged proposal back once with the critic's reasons, then lets the same copy in", async () => {
    const reviews: CriticInput[] = [];
    const critic: Critic = {
      async review(input) {
        reviews.push(input);
        return { verdict: "flag", reasons: ["p1: reads like an ad"] };
      },
    };
    const results: AgentToolResult[] = [];
    const post = {
      channel: "x",
      kind: "post",
      title: "Launch note",
      body: "Tide tables you can read at a glance.",
    };
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      if (request.prompt.startsWith(SCHEDULED_PROMPT_PREFIX)) {
        yield* callTool(executeTool, results, "propose_post", post);
        yield* callTool(executeTool, results, "propose_post", post);
        // Lint runs before the critic, every time.
        yield* callTool(executeTool, results, "propose_post", {
          ...post,
          body: "Built with Hush.",
        });
      }
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, null, { critic, jobs: createRecordingQueue() });
    const bot = await cmoBot(fixture);
    await fireSlot(fixture, bot, "social", "1");
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [
        true,
        "The critic flagged this copy. Fix what it names and propose again, or propose the same copy again to send it as is:\n- p1: reads like an ad",
      ],
      [false, expect.stringMatching(/^Ready for your owner to post: [0-9a-f]{64}\.$/)],
      [
        true,
        "Fix the copy, then propose it again:\n- p1: names Hush outside quotes; the owner's product is the subject.",
      ],
    ]);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({
      objective: "Launch note",
      items: [{ id: "p1", channel: "x", body: "Tide tables you can read at a glance." }],
    });
    const items = await fixture.repos.marketingItems.listByBot(bot.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: "waiting", path: "handoff", channel: "x" });
    // The critic's words reach the model only.
    expect(JSON.stringify(await fixture.repos.events.listSince(bot.id, 0))).not.toContain(
      "reads like an ad",
    );
  });
});

describe("run executor — the research workflow", () => {
  const ORIGIN = "https://example.com";
  const SITE = `${ORIGIN}/`;
  const sitePage = (title: string, body: string, links: readonly string[] = []) =>
    `<html><head><title>${title}</title><script>var secret = "never stored";</script></head><body><h1>${title}</h1><p>${body}</p>${links
      .map((href) => `<a href="${href}">${href}</a>`)
      .join("")}</body></html>`;
  const sitemap = (urls: readonly string[]) =>
    `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;
  const LONG_TITLE = `Pricing · ${"p".repeat(100)}`;
  function siteRoutes() {
    return {
      [SITE]: sitePage("Home", "Plans from nine dollars.", ["/about", "/blog/one"]),
      [`${ORIGIN}/sitemap.xml`]: {
        text: sitemap([`${ORIGIN}/pricing?plan=team`, `${ORIGIN}/docs`, `${ORIGIN}/logo.png`]),
        contentType: "application/xml",
      },
      [`${ORIGIN}/pricing`]: sitePage(LONG_TITLE, "Team plans."),
      [`${ORIGIN}/about`]: sitePage("About", "A small team."),
      [`${ORIGIN}/docs`]: { status: 404, text: "" },
      [`${ORIGIN}/blog/one`]: sitePage("One", "First post."),
    };
  }
  /** Routes `url` to a promise that never settles; everything else to `base`. */
  const hanging = (base: FakeSafeFetch, url: string): SafeFetch => ({
    fetchText: (target, options) =>
      target === url ? new Promise(() => {}) : base.fetchText(target, options),
  });

  /** The CMO bot of bot-1's owner, introduced, with its template Space ready. */
  async function cmoBot(fixture: Awaited<ReturnType<typeof setup>>): Promise<Bot> {
    const bot = await createBot(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
    await introduceBot(fixture.deps, bot);
    return bot;
  }

  /** The CMO bot's Product brief page, as its kit made it. */
  async function briefPageOf(fixture: Awaited<ReturnType<typeof setup>>, bot: Bot) {
    const team = await fixture.repos.teams.findByOwnerId(bot.userId);
    const pages = await fixture.repos.pages.listBySpace(team!.id, bot.templateSpaceId!);
    return pages.find((page) => page.title === CMO_PAGE_TITLES.brief)!;
  }

  /** What a fresh kit's research run is told about its brief page. */
  const newBrief = (page: { id: string; revision: number }) => ({
    id: page.id,
    revision: page.revision,
    unset: true,
    today: "2026-01-02",
  });

  /** Answers the introduction with the site and runs the research; resolves to the run id. */
  async function research(
    fixture: Awaited<ReturnType<typeof setup>>,
    botId: string,
    wait = true,
  ): Promise<string> {
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId,
      text: SITE,
      site: SITE,
      clientNonce: "cmo-site:intro-question",
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [] },
    });
    fixture.executor.start(runId, { questions: true, marketingCards: true });
    if (wait) await fixture.executor.wait(runId);
    return runId;
  }

  const workflowOf = (blocks: MessageBlock[]) =>
    blocks[0]?.kind === "workflow" ? blocks[0] : undefined;

  /** The workflow blocks published live for `botId`, in order. */
  const liveWorkflows = (fixture: Awaited<ReturnType<typeof setup>>, botId: string) =>
    fixture.frames.flatMap((frame) =>
      frame.kind === "live" &&
      frame.botId === botId &&
      frame.event.type === "block.updated" &&
      frame.event.block.kind === "workflow"
        ? [frame.event.block]
        : [],
    );

  it("reads the site before the model, mirrors its tools, and keeps page text out of storage", async () => {
    const fetch = createFakeSafeFetch(siteRoutes());
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool, _signal, request) {
        requests.push(request);
        yield* callTool(executeTool, results, "spaces_list", {});
        yield* callTool(executeTool, results, "ask", {});
        yield { type: "text", delta: "Brief drafted." };
        yield { type: "step.finished" };
        yield { type: "done", text: "Brief drafted." };
      }),
      null,
      { fetch },
    );
    const cmo = await cmoBot(fixture);
    // The owner has a workspace, so the kit is in place: the brief page still reads "Not set".
    expect(cmo.templateSetup).toBe("ready");
    const runId = await research(fixture, cmo.id);

    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "done" });
    const reply = (await fixture.repos.messages.listByBot(cmo.id)).at(-1)!;
    expect(reply.runId).toBe(runId);
    const workflow = workflowOf(reply.blocks)!;
    expect(workflow).toEqual({
      kind: "workflow",
      id: expect.any(String),
      title: "example.com",
      status: "done",
      durationMs: 0,
      phases: [
        {
          ...WORKFLOW_SITE_PHASE,
          status: "done",
          durationMs: 0,
          steps: [
            {
              id: "sitemap",
              label: "Sitemap",
              detail: "3 pages listed",
              status: "done",
              durationMs: 0,
            },
            { id: "page-1", label: "/", detail: "Home", status: "done", durationMs: 0 },
            {
              id: "page-2",
              label: "/pricing",
              detail: `Pricing - ${"p".repeat(69)}…`,
              status: "done",
              durationMs: 0,
            },
            { id: "page-3", label: "/about", detail: "About", status: "done", durationMs: 0 },
            { id: "page-4", label: "/docs", status: "error", durationMs: 0 },
            { id: "page-5", label: "/blog/one", detail: "One", status: "done", durationMs: 0 },
          ],
        },
        {
          ...WORKFLOW_BRIEF_PHASE,
          status: "done",
          durationMs: 0,
          steps: [
            { id: "tool-1", label: "Listing spaces", status: "done", durationMs: 1 },
            { id: "tool-2", label: "Asking you", status: "error", durationMs: 1 },
          ],
        },
      ],
    });
    expect(workflowSummary(workflow)).toBe("Read example.com · 4 pages · 0.0s");
    expect(reply.blocks.slice(1)).toEqual([
      toolBlock("spaces_list", 1),
      toolBlock("ask", 1, "error"),
      textBlock("Brief drafted."),
    ]);
    // Its words claim a brief it never presented, after a refused call: not verified.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      outcome: "incomplete",
      reason: "unverified",
    });
    expect(MessageSchema.parse(wireMessage(reply))).toEqual(wireMessage(reply));

    // The model's prompt: the instruction, then the pages as sections.
    const [request] = requests;
    expect(request?.prompt.startsWith(productResearchPrompt(SITE))).toBe(true);
    expect(request?.prompt).toContain(
      "\n\n## Site pages\n\n### / — Home\nHome\nPlans from nine dollars.",
    );
    expect(request?.prompt).toContain(`### /pricing — Pricing - ${"p".repeat(69)}…\nPricing`);
    expect(request?.prompt).toContain("### /blog/one — One\nOne\nFirst post.");
    expect(request?.prompt).not.toContain("never stored");
    expect(request?.prompt).not.toContain("/docs");
    // A fresh kit's brief is the placeholder, so the model is told to build one.
    expect(request?.system).toContain("template is bound to product Space");
    expect(request?.system).toContain("It is new: its pages are still templates.");
    expect(request?.system).not.toContain("Read its Product brief, Campaign, and Results pages");
    expect(request?.system).toContain("No product brief exists yet.");
    expect(request?.system).not.toContain("The Product brief's summary");
    // The stored message, the events and the live frames never carry page text.
    const durable = JSON.stringify([
      await fixture.repos.messages.listByBot(cmo.id),
      await fixture.repos.events.listSince(cmo.id, 0),
      fixture.frames,
    ]);
    for (const text of ["nine dollars", "Team plans", "First post", "never stored", "<html"]) {
      expect(durable).not.toContain(text);
    }
    expect(durable).not.toContain("plan=team");

    // On the wire: nothing live before run.started, then the workflow block first.
    const sequence = fixture.frames.flatMap((frame) =>
      frame.kind === "event" && frame.botId === cmo.id
        ? [frame.event.type]
        : frame.kind === "live" && frame.botId === cmo.id && frame.event.type === "block.updated"
          ? [`live:${frame.event.block.kind}`]
          : [],
    );
    const started = sequence.indexOf("run.started");
    expect(started).toBeGreaterThan(-1);
    expect(sequence.slice(0, started).some((type) => type.startsWith("live:"))).toBe(false);
    expect(sequence[started + 1]).toBe("live:workflow");
    const [first, second] = liveWorkflows(fixture, cmo.id);
    expect(first).toEqual({
      kind: "workflow",
      id: workflow.id,
      title: "example.com",
      status: "running",
      phases: [],
    });
    expect(second?.phases).toEqual([{ ...WORKFLOW_SITE_PHASE, status: "running", steps: [] }]);
    expect(liveWorkflows(fixture, cmo.id).at(-1)).toEqual(workflow);
  });

  it("a research run that ends its turn with words but presents no brief is not achieved", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool) {
        yield* callTool(executeTool, results, "spaces_list", {});
        yield { type: "text", delta: "I read the site." };
        yield { type: "step.finished" };
        yield { type: "done", text: "I read the site." };
      }),
      null,
      { fetch: createFakeSafeFetch(siteRoutes()) },
    );
    const cmo = await cmoBot(fixture);
    const runId = await research(fixture, cmo.id);
    // Every step finished and the model ended its own turn, but the deliverable the server
    // knows of, the brief, never came: its words cannot vouch for it.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
    expect((await fixture.repos.events.listSince(cmo.id, 0)).at(-1)).toMatchObject({
      type: "run.completed",
      runId,
      outcome: "incomplete",
      reason: "unverified",
    });
    expect((await latestReply(fixture.repos, cmo.id)).slice(1)).toEqual([
      toolBlock("spaces_list", 1),
      textBlock("I read the site."),
    ]);
  });

  it("fails the workflow with the model's turn, keeping what it read", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        yield { type: "error", message: "Model unavailable." };
      }),
      null,
      { fetch: createFakeSafeFetch(siteRoutes()) },
    );
    const cmo = await cmoBot(fixture);
    const runId = await research(fixture, cmo.id);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "failed",
      error: "Model unavailable.",
    });
    const blocks = await latestReply(fixture.repos, cmo.id);
    const workflow = workflowOf(blocks)!;
    expect(workflow.status).toBe("failed");
    expect(workflow.phases[0]).toMatchObject({ id: "site", status: "done" });
    expect(workflow.phases[0]?.steps.filter((step) => step.status === "done")).toHaveLength(5);
    expect(workflow.phases[1]).toEqual({
      ...WORKFLOW_BRIEF_PHASE,
      status: "failed",
      durationMs: 0,
      steps: [{ id: "tool-1", label: "Opening the site", status: "error", durationMs: 0 }],
    });
    expect(workflowSummary(workflow)).toBe("Stopped before the brief");
    expect(blocks[1]).toEqual(toolBlock("shell", undefined, "stopped"));
    expect(liveWorkflows(fixture, cmo.id).at(-1)).toEqual(workflow);
  });

  it("stops the workflow with the run", async () => {
    const ready = deferred();
    const finish = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, signal) {
        signal.addEventListener("abort", finish.resolve, { once: true });
        yield { type: "text", delta: "Reading." };
        ready.resolve();
        await finish.promise;
        yield { type: "done", text: "never used" };
      }),
      null,
      { fetch: createFakeSafeFetch(siteRoutes()) },
    );
    const cmo = await cmoBot(fixture);
    const runId = await research(fixture, cmo.id, false);
    await ready.promise;
    await fixture.executor.stop(cmo.id);
    await fixture.executor.wait(runId);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "cancelled" });
    const workflow = workflowOf(await latestReply(fixture.repos, cmo.id))!;
    expect(workflow).toMatchObject({
      status: "stopped",
      durationMs: 0,
      phases: [
        { id: "site", status: "done" },
        { id: "brief", status: "failed", steps: [] },
      ],
    });
    expect(workflowSummary(workflow)).toBe("Stopped");
  });

  it("stops a crawl in flight when the owner stops the run, before any model call", async () => {
    let calls = 0;
    const fixture = await setup(
      scriptedRuntime(async function* () {
        calls += 1;
        yield { type: "done", text: "never" };
      }),
      null,
      { fetch: hanging(createFakeSafeFetch(siteRoutes()), SITE) },
    );
    const cmo = await cmoBot(fixture);
    const runId = await research(fixture, cmo.id, false);
    while (
      !liveWorkflows(fixture, cmo.id).some((block) =>
        block.phases[0]?.steps.some((step) => step.label === "/" && step.status === "running"),
      )
    )
      await sleep(1);
    await fixture.executor.stop(cmo.id);
    await fixture.executor.wait(runId);
    expect(calls).toBe(0);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "cancelled" });
    const workflow = workflowOf(await latestReply(fixture.repos, cmo.id))!;
    expect(workflow).toEqual({
      kind: "workflow",
      id: expect.any(String),
      title: "example.com",
      status: "stopped",
      durationMs: 0,
      phases: [
        {
          ...WORKFLOW_SITE_PHASE,
          status: "failed",
          durationMs: 0,
          steps: [
            {
              id: "sitemap",
              label: "Sitemap",
              detail: "3 pages listed",
              status: "done",
              durationMs: 0,
            },
            { id: "page-1", label: "/", status: "error", durationMs: 0 },
          ],
        },
      ],
    });
  });

  it("still retries a model call that failed before any output", async () => {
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
      { fetch: createFakeSafeFetch(siteRoutes()) },
    );
    const cmo = await cmoBot(fixture);
    const runId = await research(fixture, cmo.id);
    expect(calls).toBe(3);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "done" });
    const blocks = await latestReply(fixture.repos, cmo.id);
    expect(workflowOf(blocks)).toMatchObject({ status: "done" });
    expect(blocks.slice(1)).toEqual([textBlock("Third time lucky.")]);
    const retries = fixture.frames.filter(
      (frame) =>
        frame.kind === "live" &&
        frame.botId === cmo.id &&
        frame.event.type === "run.retry" &&
        frame.event.runId === runId,
    );
    expect(retries).toHaveLength(2);
  });

  it("runs the Brief phase alone without a fetch, and no workflow for plain words", async () => {
    const requests: AgentRunRequest[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, _signal, request) {
        requests.push(request);
        yield { type: "done", text: "ok" };
      }),
      null,
    );
    const cmo = await cmoBot(fixture);
    await research(fixture, cmo.id);
    const workflow = workflowOf(await latestReply(fixture.repos, cmo.id))!;
    expect(workflow).toEqual({
      kind: "workflow",
      id: expect.any(String),
      title: "example.com",
      status: "done",
      durationMs: 0,
      phases: [{ ...WORKFLOW_BRIEF_PHASE, status: "done", durationMs: 0, steps: [] }],
    });
    expect(workflowSummary(workflow)).toBe("Read example.com · 0.0s");
    // Nothing read, so the model may open the site itself; the brief page still rides along.
    const brief = await briefPageOf(fixture, cmo);
    expect(requests[0]?.prompt).toBe(researchPrompt(SITE, null, newBrief(brief)));
    expect(requests[0]?.prompt).toContain(`Product brief (page ${brief.id}, revision 1)`);
    expect(requests[0]?.prompt).not.toContain("browser");
    // Later turns read the site message as the instruction, never the pages.
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: cmo.id,
      text: "What next?",
      clientNonce: "plain",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);
    expect(workflowOf(await latestReply(fixture.repos, cmo.id))).toBeUndefined();
    expect(requests[1]?.prompt).toBe("What next?");
    expect(requests[1]?.history.map((turn) => turn.text)).toContain(productResearchPrompt(SITE));
  });

  it("reads the site for a CMO bot whose template setup is still pending", async () => {
    const requests: AgentRunRequest[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, _signal, request) {
        requests.push(request);
        yield { type: "done", text: "ok" };
      }),
      null,
      { fetch: createFakeSafeFetch(siteRoutes()) },
    );
    // As the service creates it, but its kit was never set up: no Space, no brief page.
    const pending: Bot = {
      id: "cmo-pending",
      userId: "user-1",
      name: "CMO",
      description: "",
      character: "lens",
      templateId: "cmo",
      templateSpaceId: "space-never-made",
      templateSetup: "pending",
      createdAt: now(),
    };
    await fixture.repos.bots.create(pending);
    await introduceBot(fixture.deps, pending);
    const runId = await research(fixture, pending.id);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "done" });
    const workflow = workflowOf(await latestReply(fixture.repos, pending.id))!;
    expect(workflow.phases.map((phase) => [phase.id, phase.status])).toEqual([
      [WORKFLOW_SITE_PHASE.id, "done"],
      [WORKFLOW_BRIEF_PHASE.id, "done"],
    ]);
    expect(workflowSummary(workflow)).toBe("Read example.com · 4 pages · 0.0s");
    // Readiness gates the Space, never the crawl: the pages still reach the model.
    const [request] = requests;
    expect(request?.prompt).toContain("## Site pages\n\n### / — Home");
    expect(request?.system).toContain("Your product workspace is not available");
    expect(request?.system).toContain("No product brief exists yet.");
    // No Space, so no brief page to name.
    expect(request?.prompt).not.toContain("Product brief (page");
    expect(request?.prompt).not.toContain("Read the Product brief once");
  });

  it("tells the model the site could not be read when nothing came back", async () => {
    const requests: AgentRunRequest[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, _signal, request) {
        requests.push(request);
        yield { type: "done", text: "ok" };
      }),
      null,
      {
        fetch: createFakeSafeFetch({
          [SITE]: { error: new Error("boom") },
          [`${ORIGIN}/sitemap.xml`]: { status: 404, text: "" },
        }),
      },
    );
    const cmo = await cmoBot(fixture);
    await research(fixture, cmo.id);
    const workflow = workflowOf(await latestReply(fixture.repos, cmo.id))!;
    expect(workflow.phases[0]).toEqual({
      ...WORKFLOW_SITE_PHASE,
      status: "failed",
      durationMs: 0,
      steps: [
        { id: "sitemap", label: "Sitemap", detail: "none found", status: "done", durationMs: 0 },
        { id: "page-1", label: "/", status: "error", durationMs: 0 },
      ],
    });
    expect(workflowSummary(workflow)).toBe("Couldn't read example.com · 0.0s");
    const prompt = requests[0]?.prompt ?? "";
    expect(prompt).toBe(researchPrompt(SITE, [], newBrief(await briefPageOf(fixture, cmo))));
    expect(prompt.startsWith(`${productResearchPrompt(SITE)}\n\nThe Space is new:`)).toBe(true);
    expect(prompt.endsWith(`\n\n${RESEARCH_UNREAD_NOTE}`)).toBe(true);
    expect(prompt).not.toContain(RESEARCH_READ_NOTE);
    expect(JSON.stringify(await fixture.repos.events.listSince(cmo.id, 0))).not.toContain("boom");
  });

  it("hands a new Space's brief page to the model and folds repeated calls into one step", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    let pageId = "";
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool, _signal, request) {
        requests.push(request);
        for (let read = 0; read < 3; read += 1) {
          yield* callTool(executeTool, results, "page_read", { pageId });
        }
        yield* callTool(executeTool, results, "page_write", {
          pageId,
          revision: 1,
          body: "## Summary\n\nA fictional planner for community gardens (/, 2026-01-02).",
        });
        yield* callTool(executeTool, results, "present_marketing", {
          intro: "The brief from your site. Next: one launch post.",
          card: {
            type: "brief",
            product: "Fictional garden planner",
            audience: "Community gardens",
            promise: "Plan weekly jobs",
            facts: [{ claim: "Plans from nine dollars", evidence: "/ (2026-01-02)" }],
            voice: "Clear",
            constraints: [],
            assumptions: [],
          },
        });
        yield { type: "done", text: "" };
      }),
      null,
      { fetch: createFakeSafeFetch(siteRoutes()) },
    );
    const cmo = await cmoBot(fixture);
    const brief = await briefPageOf(fixture, cmo);
    pageId = brief.id;
    const runId = await research(fixture, cmo.id);

    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "done" });
    expect(results.map((result) => result.isError ?? false)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    const blocks = await latestReply(fixture.repos, cmo.id);
    const workflow = workflowOf(blocks)!;
    expect(workflow.phases[1]).toEqual({
      ...WORKFLOW_BRIEF_PHASE,
      status: "done",
      durationMs: 0,
      steps: [
        { id: "tool-1", label: "Reading the Space", status: "done", count: 3, durationMs: 3 },
        { id: "tool-2", label: "Writing the brief", status: "done", durationMs: 1 },
        { id: "tool-3", label: "Preparing the review", status: "done", durationMs: 1 },
      ],
    });
    // Every call is still its own tool block; only the workflow folds them.
    expect(blocks.filter((block) => block.kind === "tool")).toHaveLength(5);
    expect(blocks.at(-1)?.kind).toBe("marketing");
    expect(liveWorkflows(fixture, cmo.id).at(-1)).toEqual(workflow);
    const reply = (await fixture.repos.messages.listByBot(cmo.id)).at(-1)!;
    expect(MessageSchema.parse(wireMessage(reply))).toEqual(wireMessage(reply));

    // The prompt names the page and the revision a single write needs.
    const prompt = requests[0]?.prompt ?? "";
    expect(prompt).toContain(
      `${RESEARCH_READ_NOTE}\n\nThe Space is new: Product brief (page ${brief.id}, revision 1)`,
    );
    expect(prompt).toContain(`one page_write to page ${brief.id} at revision 1`);
    expect(prompt).toContain("today's date (2026-01-02)");
    expect(prompt).toContain("don't open the site in your browser or shell");
    expect(prompt.indexOf("The Space is new")).toBeLessThan(prompt.indexOf("## Site pages"));
    expect((await fixture.repos.pages.findById(brief.teamId, brief.id))?.revision).toBe(2);
  });

  it("keeps the review step once its card is up, even when the card ran before its call was read", async () => {
    const results: AgentToolResult[] = [];
    let pageId = "";
    const card = {
      intro: "The brief from your site.",
      card: {
        type: "brief",
        product: "Fictional garden planner",
        audience: "Community gardens",
        promise: "Plan weekly jobs",
        facts: [{ claim: "Plans from nine dollars", evidence: "/ (2026-01-02)" }],
        voice: "Clear",
        constraints: [],
        assumptions: [],
      },
    };
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool) {
        yield* callTool(executeTool, results, "page_write", {
          pageId,
          revision: 1,
          body: "## Summary\n\nA fictional planner for community gardens (/, 2026-01-02).",
        });
        // The model's first card fails its schema: the SDK refuses it without running it.
        yield { type: "tool.called", name: "present_marketing", callId: "p1" };
        yield {
          type: "tool.completed",
          name: "present_marketing",
          callId: "p1",
          outcome: "error",
          durationMs: 0,
        };
        yield { type: "step.finished" };
        // The fixed card runs as soon as it is parsed, before its call is read here.
        const result = await executeTool("present_marketing", card);
        results.push(result);
        yield { type: "tool.called", name: "present_marketing", callId: "p2" };
        // The model may write on before the call's result arrives; none of it is shown.
        yield { type: "text", delta: "Anything else?" };
        yield {
          type: "tool.completed",
          name: "present_marketing",
          callId: "p2",
          outcome: result.isError ? "error" : "ok",
          durationMs: 1,
        };
        yield { type: "done", text: "" };
      }),
      null,
      { fetch: createFakeSafeFetch(siteRoutes()) },
    );
    const cmo = await cmoBot(fixture);
    pageId = (await briefPageOf(fixture, cmo)).id;
    const runId = await research(fixture, cmo.id);

    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "done" });
    expect(results.map((result) => result.isError ?? false)).toEqual([false, false]);
    const blocks = await latestReply(fixture.repos, cmo.id);
    expect(workflowOf(blocks)?.phases[1]?.steps).toEqual([
      { id: "tool-1", label: "Writing the brief", status: "done", durationMs: 1 },
      { id: "tool-2", label: "Preparing the review", status: "done", count: 2, durationMs: 1 },
    ]);
    // The late call is the workflow's to record: the reply keeps the write and the failed try only.
    expect(blocks.filter((block) => block.kind === "tool")).toHaveLength(2);
    expect(blocks.at(-1)?.kind).toBe("marketing");
    expect(JSON.stringify(blocks)).not.toContain("Anything else?");
  });

  it("has a brief the owner already touched read first, and names no page to a run without review cards", async () => {
    const requests: AgentRunRequest[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, _signal, request) {
        requests.push(request);
        yield { type: "done", text: "ok" };
      }),
      null,
      { fetch: createFakeSafeFetch(siteRoutes()) },
    );
    const cmo = await cmoBot(fixture);
    const brief = await briefPageOf(fixture, cmo);
    // The owner's words under Voice; the summary is still the placeholder.
    await fixture.repos.pages.update(
      {
        ...brief,
        body: brief.body.replace(
          "## Voice and constraints\n\nNot set.",
          "## Voice and constraints\n\nNever mention fictional rivals.",
        ),
        revision: 2,
      },
      1,
    );
    await research(fixture, cmo.id);
    // A single write without a read would lose that line: the brief is read once, then updated.
    const [first] = requests;
    expect(first?.prompt).toContain(
      `${RESEARCH_READ_NOTE}\n\nRead the Product brief once (page ${brief.id}), update what the site changed while keeping the owner's edits, then present it.\n\n## Site pages`,
    );
    expect(first?.prompt).not.toContain("The Space is new");
    expect(first?.prompt).not.toContain("revision 2");
    expect(first?.system).toContain("Read its Product brief, Campaign, and Results pages");
    expect(first?.system).not.toContain("It is new: its pages are still templates.");
    expect(first?.system).toContain("No product brief exists yet.");

    // No review card to present the brief on (the owner chose not to wait): no page, no plan.
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: cmo.id,
      text: SITE,
      site: SITE,
      clientNonce: "cmo-site:again",
    });
    fixture.executor.start(runId, { questions: true, marketingCards: true, autoApprove: true });
    await fixture.executor.wait(runId);
    const second = requests[1]?.prompt ?? "";
    expect(
      second.startsWith(`${productResearchPrompt(SITE)}\n\n${RESEARCH_READ_NOTE}\n\n## Site pages`),
    ).toBe(true);
    expect(second).not.toContain(brief.id);
    expect(second).not.toContain("present_marketing");
  });
});

describe("run executor — autopilot and what stops a scheduled run", () => {
  const SOCIAL = destinationId("conn-1", "account");
  const MANDATE_SENTENCE =
    "Feed posts and articles go out through your proposals and cards: under your owner's autopilot after a wait they can stop, otherwise after their tap. Separate browser publishing, messaging, spending and schedules follow the owner's explicit instruction.";
  const OWNER_SENTENCE =
    "External publishing, messaging, spending, and schedules require the owner's explicit instruction.";

  async function cmoBot(fixture: Awaited<ReturnType<typeof setup>>): Promise<Bot> {
    const created = await createBot(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
    const bot = (await fixture.repos.bots.findById(created.id)) ?? created;
    await seedConnection(fixture.repos, createMemoryVault(), now(), { botId: bot.id });
    return bot;
  }

  /** A live X mandate at the bot's one account, as Allow writes it. */
  async function allowX(fixture: Awaited<ReturnType<typeof setup>>, bot: Bot): Promise<void> {
    await fixture.repos.standingGrants.create({
      id: "mandate-x",
      botId: bot.id,
      scope: "x_posts",
      destinationId: SOCIAL,
      cap: 2,
      holdMinutes: 120,
      minGapMinutes: 180,
      feeCapMillicents: 500_000,
      consentVersion: 1,
      expiresAt: new Date(now().getTime() + 30 * 86_400_000),
      createdAt: now(),
      revokedAt: null,
    });
  }

  /** A slot schedule of the bot's, fired once; resolves when its run is done. */
  async function fireSlot(
    fixture: Awaited<ReturnType<typeof setup>>,
    bot: Bot,
    slot: string,
    nonce: string,
  ): Promise<string> {
    if (!(await fixture.repos.schedules.findById(bot.id, slot))) {
      await fixture.repos.schedules.create({
        id: slot,
        botId: bot.id,
        instruction: `Slot ${slot}.`,
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        time: "03:00",
        timeZone: "UTC",
        enabled: true,
        nextRunAt: null,
        lastRunAt: null,
        lastOutcome: null,
        useComputer: false,
        freshStart: true,
        effort: "medium",
        slot,
        createdAt: now(),
        updatedAt: now(),
      });
    }
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot,
      text: `Slot ${slot}.`,
      clientNonce: `sched:${slot}:${nonce}`,
      scheduleId: slot,
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);
    return runId;
  }

  const record = () => {
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (_executeTool, _signal, request) {
      requests.push(request);
      yield { type: "done", text: "ok" };
    });
    return { requests, runtime };
  };

  it("says autopilot is on only under a live mandate, and who lets posts go out (X6)", async () => {
    const before = record();
    const plain = await setup(before.runtime, null, { jobs: createRecordingQueue() });
    const plainBot = await cmoBot(plain);
    await fireSlot(plain, plainBot, "social", "1");
    expect(before.requests[0]?.system).toContain(OWNER_SENTENCE);
    expect(before.requests[0]?.system).not.toContain("Autopilot is on");
    expect(before.requests[0]?.system).toContain("until your owner taps Post or Publish");

    const after = record();
    const fixture = await setup(after.runtime, null, { jobs: createRecordingQueue() });
    const bot = await cmoBot(fixture);
    await allowX(fixture, bot);
    await fireSlot(fixture, bot, "social", "1");
    const scheduled = after.requests[0];
    expect(scheduled?.system).toContain(MANDATE_SENTENCE);
    expect(scheduled?.system).not.toContain(OWNER_SENTENCE);
    expect(scheduled?.system).toContain(
      "Autopilot is on for X (up to 2 a day): what you propose there goes out after a wait unless your owner stops it",
    );
    expect(scheduled?.prompt).toBe(
      `${SCHEDULED_PROMPT_PREFIX}Slot social.\n\nSince your last run:\n- X: autopilot, 0 of 2 today, 0 queued; propose up to 2.\n- LinkedIn: due, up to 1 today.`,
    );
    // An attended reply under the same mandate: the same sentence, and no propose paragraph.
    const attended = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: bot.id,
      text: "Hello.",
      clientNonce: "a1",
    });
    fixture.executor.start(attended.runId);
    await fixture.executor.wait(attended.runId);
    expect(after.requests[1]?.system).toContain(MANDATE_SENTENCE);
    expect(after.requests[1]?.system).not.toContain("Autopilot is on");
  });

  it("names no autopilot while the view says it is paused, and the digest says why", async () => {
    const { requests, runtime } = record();
    const fixture = await setup(runtime, null, { jobs: createRecordingQueue() });
    const bot = await cmoBot(fixture);
    await allowX(fixture, bot);
    const actual = await vi.mocked(autopilotView).getMockImplementation()!(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", botId: bot.id },
    );
    vi.mocked(autopilotView).mockResolvedValueOnce({
      ...actual,
      rows: actual.rows.map((row) =>
        row.scope === "x_posts" ? { ...row, state: "paused" as const } : row,
      ),
    });
    await fireSlot(fixture, bot, "social", "1");
    expect(requests[0]?.system).not.toContain("Autopilot is on");
    expect(requests[0]?.system).toContain(MANDATE_SENTENCE);
    expect(requests[0]?.prompt).toContain(
      "- X: autopilot paused; proposals wait for your owner.\n- X: due, up to 3 today.",
    );
  });

  it("re-gates held proposals at the start of a scheduled root run, before the digest", async () => {
    const { requests, runtime } = record();
    const fixture = await setup(runtime, null, { jobs: createRecordingQueue() });
    const bot = await cmoBot(fixture);
    await allowX(fixture, bot);
    const post = (id: string, over: Partial<MarketingItem>): MarketingItem => {
      const body = `Fictional post ${id} about reading the tides.`;
      return {
        id,
        botId: bot.id,
        kind: "post",
        channel: "x",
        status: "proposed",
        path: "api",
        destinationId: SOCIAL,
        title: "Launch note",
        body,
        bodyHash: marketingBodyHash(body),
        proposedHash: marketingBodyHash(body),
        checks: [],
        metrics: [],
        version: 1,
        createdAt: now(),
        updatedAt: now(),
        ...over,
      };
    };
    // The owner sent one before; a first post the gate held now carries on by itself.
    await fixture.repos.marketingItems.create(
      post("earlier", {
        status: "published",
        approvedAt: new Date(now().getTime() - 86_400_000),
        publishedAt: new Date(now().getTime() - 86_400_000),
        remoteId: "1234567890",
        createdAt: new Date(now().getTime() - 2 * 86_400_000),
      }),
    );
    await fixture.repos.marketingItems.create(post("held", { needs: "first_post" }));
    vi.mocked(regateReturned).mockClear();
    // An attended run never re-gates.
    const attended = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: bot.id,
      text: "Hello.",
      clientNonce: "a1",
    });
    fixture.executor.start(attended.runId);
    await fixture.executor.wait(attended.runId);
    expect(regateReturned).not.toHaveBeenCalled();
    await fireSlot(fixture, bot, "social", "1");
    expect(regateReturned).toHaveBeenCalledTimes(1);
    expect(vi.mocked(regateReturned).mock.calls[0]?.[1]).toBe(bot.id);
    expect(await fixture.repos.marketingItems.findById("held")).toMatchObject({
      status: "scheduled",
      grantId: "mandate-x",
    });
    // The digest was built after: the item is queued, and counts among today's proposals.
    expect(requests[1]?.prompt).toContain(
      "- X: autopilot, 0 of 2 today, 1 queued; propose up to 1.",
    );
  });

  it("counts a slot's proposals in the CMO's one zone, even when that slot was moved (R7)", async () => {
    const body = "Tide tables you can read at a glance.";
    const results: AgentToolResult[] = [];
    const requests: AgentRunRequest[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      requests.push(request);
      yield* callTool(executeTool, results, "propose_post", {
        channel: "x",
        kind: "post",
        title: "Launch note",
        body,
      });
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, null, { jobs: createRecordingQueue() });
    const bot = await cmoBot(fixture);
    // The plan placed the slots in New York; the owner since moved Social's own clock to UTC.
    await fixture.repos.schedules.create({
      id: "measure",
      botId: bot.id,
      instruction: "Slot measure.",
      days: ["mon"],
      time: "09:00",
      timeZone: "America/New_York",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: false,
      freshStart: true,
      effort: "medium",
      slot: "measure",
      createdAt: now(),
      updatedAt: now(),
    });
    // Proposed at 7 AM New York on 1 January: today there, yesterday in UTC.
    const earlier = "Spring tides and your moorings.";
    await fixture.repos.marketingItems.create({
      id: "earlier",
      botId: bot.id,
      kind: "post",
      channel: "x",
      status: "proposed",
      path: "api",
      destinationId: SOCIAL,
      title: "Earlier note",
      body: earlier,
      bodyHash: marketingBodyHash(earlier),
      proposedHash: marketingBodyHash(earlier),
      checks: [],
      metrics: [],
      version: 1,
      createdAt: new Date("2026-01-01T12:00:00.000Z"),
      updatedAt: new Date("2026-01-01T12:00:00.000Z"),
    });
    await fireSlot(fixture, bot, "social", "1");
    expect(results.map((result) => result.isError ?? false)).toEqual([false]);
    // 03:04 UTC on 2 January is still 1 January in New York: the CMO's day keys the row.
    const id = marketingItemId(bot.id, "propose:x:2026-01-01", marketingBodyHash(body));
    expect(await fixture.repos.marketingItems.findById(id)).toMatchObject({ channel: "x", body });
    // The digest counted the same day: one proposed already today.
    expect(requests[0]?.prompt).toContain("- X: due, up to 2 today.");
  });

  it("records a refused ask_owner as needing the owner, once the run is over", async () => {
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool, _signal, request) {
      if (request.prompt.startsWith(SCHEDULED_PROMPT_PREFIX)) {
        yield* callTool(executeTool, results, "ask_owner", { reason: "Sign in to the blog." });
      }
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, null);
    const at = now();
    await fixture.repos.schedules.create({
      id: "schedule-1",
      botId: "bot-1",
      instruction: "Check the harbour.",
      days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
      time: "03:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: new Date(at.getTime() - 60_000),
      lastRunAt: null,
      lastOutcome: null,
      ...SCHEDULE_OPTION_DEFAULTS,
      createdAt: at,
      updatedAt: at,
    });
    // Fired as the scheduler fires it: "ran" is written as the run starts.
    await fireDueSchedules({ ...fixture.deps, executor: fixture.executor });
    const message = (await fixture.repos.messages.listByBot("bot-1")).find(
      (candidate) => candidate.scheduleId === "schedule-1",
    );
    await fixture.executor.wait(message?.runId ?? "");
    expect(results.map((result) => result.isError)).toEqual([true]);
    expect((await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe(
      "needs_owner",
    );
    // The owner's own reply never writes an outcome, whatever it meets.
    const attended = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Go on.",
      clientNonce: "a1",
    });
    await fixture.repos.schedules.setOutcome("schedule-1", "ran", now());
    fixture.executor.start(attended.runId);
    await fixture.executor.wait(attended.runId);
    expect((await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe(
      "ran",
    );
  });

  it("records a human check met on the computer in a scheduled run", async () => {
    const base = fakeComputer({ execs: [], actions: [] });
    const computer: Computer = {
      ...base,
      async observe(options) {
        return {
          ...(await base.observe(options)),
          handsOff: true,
          challenge: { kind: "cloudflare" as const, origin: "https://example.test" },
        };
      },
    };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield* callTool(executeTool, results, "computer_observe", {});
      yield* callTool(executeTool, results, "ask_owner", {});
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, fakeProvider(computer));
    await fixture.repos.schedules.create({
      id: "schedule-1",
      botId: "bot-1",
      instruction: "Check the harbour.",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: now(),
      lastOutcome: "ran",
      ...SCHEDULE_OPTION_DEFAULTS,
      createdAt: now(),
      updatedAt: now(),
    });
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot: fixture.bot,
      text: "Check the harbour.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);
    expect(toolResultText(results[0])).toContain(CHALLENGE_OBSERVE_NOTICE);
    expect((await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe(
      "human_check",
    );
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      outcome: "awaiting_input",
      reason: "human_check",
    });
  });

  /** A scheduled run of bot-1 on a computer whose observe meets a human check, and its schedule. */
  async function challengedRun(
    script: (
      executeTool: (name: string, input: unknown) => Promise<AgentToolResult>,
      results: AgentToolResult[],
    ) => AsyncGenerator<AgentRuntimeEvent>,
    lastOutcome: Schedule["lastOutcome"],
    challenge: boolean,
  ) {
    const base = fakeComputer({ execs: [], actions: [] });
    const computer: Computer = {
      ...base,
      async observe(options) {
        return {
          ...(await base.observe(options)),
          handsOff: true,
          ...(challenge
            ? { challenge: { kind: "cloudflare" as const, origin: "https://example.test" } }
            : {}),
        };
      },
    };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield* script(executeTool, results);
      yield { type: "done", text: "ok" };
    });
    const fixture = await setup(runtime, fakeProvider(computer));
    await fixture.repos.schedules.create({
      id: "schedule-1",
      botId: "bot-1",
      instruction: "Check the harbour.",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: now(),
      lastOutcome,
      ...SCHEDULE_OPTION_DEFAULTS,
      createdAt: now(),
      updatedAt: now(),
    });
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot: fixture.bot,
      text: "Check the harbour.",
      clientNonce: "sched:schedule-1:1",
      scheduleId: "schedule-1",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);
    return {
      results,
      outcome: (await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome,
      run: await fixture.repos.runs.findById(runId),
    };
  }

  it("records a human check the computer met even when the run never asked its owner", async () => {
    const { results, outcome, run } = await challengedRun(
      async function* (executeTool, results) {
        yield* callTool(executeTool, results, "computer_observe", {});
      },
      "ran",
      true,
    );
    expect(toolResultText(results[0])).toContain(CHALLENGE_OBSERVE_NOTICE);
    expect(outcome).toBe("human_check");
    // Only its owner can pass the check on screen: the run waits on them.
    expect(run).toMatchObject({ status: "done", outcome: "awaiting_input", reason: "human_check" });
  });

  it("never lets needing the owner hide a human check met in the same occurrence", async () => {
    // A sub task of this occurrence met the check and wrote it; the root then asked in vain.
    const ask = async function* (
      executeTool: (name: string, input: unknown) => Promise<AgentToolResult>,
      results: AgentToolResult[],
    ) {
      yield* callTool(executeTool, results, "ask_owner", { reason: "Sign in to the blog." });
    };
    const held = await challengedRun(ask, "human_check", false);
    expect(held.results.map((result) => result.isError)).toEqual([true]);
    expect(held.outcome).toBe("human_check");
    const plain = await challengedRun(ask, "ran", false);
    expect(plain.outcome).toBe("needs_owner");
    // A refused ask with no check on screen tells the bot to decide alone: its error leaves the
    // run unverified, never waiting on the owner.
    for (const { run } of [held, plain]) {
      expect(run).toMatchObject({ status: "done", outcome: "incomplete", reason: "unverified" });
    }
  });

  it("a human check that cleared before the run settled no longer waits on the owner", async () => {
    const base = fakeComputer({ execs: [], actions: [] });
    let looks = 0;
    const computer: Computer = {
      ...base,
      async observe(options) {
        looks += 1;
        // The interstitial passes on its own: only the first look meets it.
        return {
          ...(await base.observe(options)),
          handsOff: true,
          ...(looks === 1
            ? { challenge: { kind: "cloudflare" as const, origin: "https://example.test" } }
            : {}),
        };
      },
    };
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool) {
        yield* callTool(executeTool, results, "computer_observe", {});
        yield* callTool(executeTool, results, "computer_observe", {});
        yield { type: "done", text: "The harbour is calm." };
      }),
      fakeProvider(computer),
    );
    const runId = await startScheduledHarbour(fixture);
    await fixture.executor.wait(runId);

    expect(toolResultText(results[0])).toContain(CHALLENGE_OBSERVE_NOTICE);
    expect(toolResultText(results[1])).not.toContain(CHALLENGE_OBSERVE_NOTICE);
    // The schedule row keeps that the occurrence met a check; the run finished its work.
    expect((await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe(
      "human_check",
    );
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "achieved",
      reason: "reply",
    });
  });
});

describe("run executor — outcomes", () => {
  /** The CMO bot of bot-1's owner, with its template Space ready. */
  async function cmoBot(fixture: Awaited<ReturnType<typeof setup>>): Promise<Bot> {
    const created = await createBot(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
    return (await fixture.repos.bots.findById(created.id)) ?? created;
  }

  it("ends an empty reply as incomplete without a word (replaces the Done. fallback)", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "done", text: "" };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);

    expect(await latestReply(fixture.repos)).toEqual([]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "empty_answer",
    });
    const stored = await fixture.events.listSince("bot-1", 0);
    expect(stored.at(-1)).toMatchObject({
      type: "run.completed",
      runId,
      outcome: "incomplete",
      reason: "empty_answer",
    });
    // Nobody puts a word in its mouth: no "Done." live, stored or streamed.
    expect(
      fixture
        .liveEvents()
        .some(
          (event) =>
            event.type === "block.updated" &&
            event.block.kind === "text" &&
            event.block.text === "Done.",
        ),
    ).toBe(false);
    expect(JSON.stringify(stored)).not.toContain("Done.");
  });

  it("records a step budget cut as incomplete, keeping the partial reply", async () => {
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute) {
        yield { type: "text", delta: "Read two of five pages." };
        yield { type: "step.finished" };
        yield* callTool(execute, results, "spaces_list", {});
        yield { type: "step.finished" };
        yield { type: "done", text: "Read two of five pages.", reason: "budget" };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);

    expect(await latestReply(fixture.repos)).toEqual([
      textBlock("Read two of five pages."),
      toolBlock("spaces_list", 1),
    ]);
    const cut = { outcome: "incomplete", reason: "budget_exhausted" } as const;
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "done", ...cut });
    expect((await fixture.events.listSince("bot-1", 0)).at(-1)).toMatchObject({
      type: "run.completed",
      runId,
      ...cut,
    });
    expect((await getChat(fixture.deps, { userId: "user-1", botId: "bot-1" })).run).toMatchObject({
      id: runId,
      status: "done",
      ...cut,
    });
  });

  it("a reply whose runtime never said it was done is not achieved", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "text", delta: "Here is half an answer" };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await fixture.executor.wait(runId);

    expect(await latestReply(fixture.repos)).toEqual([textBlock("Here is half an answer")]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      outcome: "incomplete",
      reason: "unverified",
    });
  });

  it("an SEO review card ends by its change's structural checks, a coding card is not verified", async () => {
    let next: { name: string; input: unknown } = { name: "present_seo", input: {} };
    const runtime = scriptedRuntime(async function* (executeTool) {
      yield { type: "text", delta: "Here it is." };
      yield { type: "step.finished" };
      yield* callTool(executeTool, [], next.name, next.input);
      yield { type: "done", text: "Here it is." };
    });
    const fixture = await setup(runtime, null);
    const bot = await cmoBot(fixture);
    const check = (id: SeoCheck["id"], status: SeoCheck["status"]): SeoCheck => ({
      id,
      status,
      label: `${id} ${status}`,
    });
    // As prepareSeoChange writes it: the structural checks passed, build and CI still to come.
    const prepared = [
      check("scope", "passed"),
      check("size", "passed"),
      check("html", "passed"),
      check("build", "not_run"),
      check("ci", "pending"),
    ];
    let saved = 0;
    const saveChange = async (over: Partial<SeoChange> = {}): Promise<string> => {
      saved += 1;
      const id = `00000000-0000-4000-8000-${String(saved).padStart(12, "0")}`;
      await fixture.repos.seo.createChange({
        userId: "user-1",
        data: {
          id,
          botId: bot.id,
          repository: {
            connectionId: "connection-1",
            repoId: "1",
            fullName: "fake/site",
            baseBranch: "main",
            siteRoot: "",
            siteUrl: "https://example.test",
          },
          risk: "routine",
          bindingVersion: 1,
          title: "Clarify the title",
          summary: "Name the product plainly.",
          sourceSha: "a".repeat(40),
          branch: `hush/seo-${saved}`,
          files: [{ path: "index.html", before: "<title>A</title>", after: "<title>B</title>" }],
          checks: prepared,
          expectations: [],
          liveBaseline: "different",
          status: "prepared",
          blockedReason: null,
          pullRequest: null,
          mergeSha: null,
          deploymentUrl: null,
          autopilotReservedAt: null,
          approval: null,
          deliveryAttempts: 0,
          nextAttemptAt: null,
          lastCheckedAt: null,
          createdAt: now().toISOString(),
          updatedAt: now().toISOString(),
          version: 1,
          ...over,
        },
      });
      return id;
    };
    let sends = 0;
    const present = async (name: string, input: unknown) => {
      next = { name, input };
      sends += 1;
      const { runId } = await sendMessage(fixture.deps, {
        userId: "user-1",
        botId: bot.id,
        text: "Show me the change.",
        clientNonce: `present-${sends}`,
      });
      fixture.executor.start(runId, { marketingCards: true });
      await fixture.executor.wait(runId);
      const run = await fixture.repos.runs.findById(runId);
      return { outcome: run?.outcome, reason: run?.reason };
    };
    const achieved = { outcome: "achieved", reason: "check" };
    const unverified = { outcome: "incomplete", reason: "unverified" };

    // Presented for review, or as its status once the PR is open: the server checked it.
    expect(
      await present("present_seo", { purpose: "review", changeId: await saveChange() }),
    ).toEqual(achieved);
    expect(
      await present("present_seo", {
        purpose: "status",
        changeId: await saveChange({ status: "pr_open" }),
      }),
    ).toEqual(achieved);
    // A structural check failed, any check failed, or the change went stale or was blocked.
    for (const over of [
      { checks: [check("scope", "passed"), check("size", "passed"), check("html", "failed")] },
      { checks: [...prepared.slice(0, 4), check("ci", "failed")] },
      { status: "stale" as const },
      { status: "blocked" as const, blockedReason: "checks" as const },
    ]) {
      expect(
        await present("present_seo", { purpose: "review", changeId: await saveChange(over) }),
      ).toEqual(unverified);
    }
    // A connect card, even one naming a change that passed, or a status card without a change,
    // vouches for nothing.
    expect(await present("present_seo", { purpose: "connect" })).toEqual(unverified);
    expect(
      await present("present_seo", { purpose: "connect", changeId: await saveChange() }),
    ).toEqual(unverified);
    expect(await present("present_seo", { purpose: "status" })).toEqual(unverified);
    // A coding card waits on its own task's verdict.
    expect(
      await present("code_task", {
        title: "Fix the title",
        instruction: "Fix the page title.",
        mode: "fix",
      }),
    ).toEqual(unverified);
    expect((await fixture.repos.messages.listByBot(bot.id)).at(-1)?.blocks.at(-1)).toMatchObject({
      kind: "coding",
    });
    // None of them is a card the owner must answer.
    const outcomes = (await fixture.repos.events.listSince(bot.id, 0)).flatMap((event) =>
      event.type === "run.completed" ? [event.outcome] : [],
    );
    expect(outcomes).toHaveLength(sends);
    expect(outcomes).not.toContain("awaiting_input");
  });

  it("failures say where they came from", async () => {
    const lastEvent = async (fixture: Awaited<ReturnType<typeof setup>>) =>
      (await fixture.events.listSince("bot-1", 0)).at(-1);

    // The runtime threw, or reported an error it would not retry: the provider's.
    for (const script of [
      async function* (): AsyncGenerator<AgentRuntimeEvent> {
        yield { type: "text", delta: "partial " };
        throw new Error("gateway went away");
      },
      async function* (): AsyncGenerator<AgentRuntimeEvent> {
        yield { type: "error", message: "bad request", retryable: false };
      },
    ]) {
      const fixture = await setup(scriptedRuntime(script), null);
      const runId = await startTestRun(fixture);
      await fixture.executor.wait(runId);
      expect(await fixture.repos.runs.findById(runId)).toMatchObject({
        status: "failed",
        outcome: "failed",
        reason: "provider",
      });
      expect(await lastEvent(fixture)).toMatchObject({
        type: "run.failed",
        runId,
        outcome: "failed",
        reason: "provider",
      });
    }

    // The plan ended between the send and the claim.
    const lapsed = await setup(
      scriptedRuntime(async function* () {
        yield { type: "done", text: "Should not run" };
      }),
      null,
    );
    const { runId: lapsedRun } = await sendMessage(lapsed.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "sample",
      clientNonce: "lapsed",
    });
    const subscription = (await lapsed.repos.subscriptions.findByTeamId("team-user-1"))!;
    await lapsed.repos.subscriptions.save({ ...subscription, currentPeriodEnd: now() });
    lapsed.executor.start(lapsedRun);
    await lapsed.executor.wait(lapsedRun);
    expect(await lapsed.repos.runs.findById(lapsedRun)).toMatchObject({
      status: "failed",
      outcome: "failed",
      reason: "entitlement",
    });
    expect(await lastEvent(lapsed)).toMatchObject({
      type: "run.failed",
      runId: lapsedRun,
      outcome: "failed",
      reason: "entitlement",
    });

    // Storage failed under the executor's own write: the server's.
    const storage = { failing: false };
    const unstored = await setup(
      scriptedRuntime(async function* () {
        storage.failing = true;
        yield { type: "tool.called", name: "spaces_list", callId: "c1" };
        yield { type: "done", text: "never" };
      }),
      null,
    );
    const update = unstored.repos.messages.update.bind(unstored.repos.messages);
    unstored.repos.messages.update = async (message) => {
      if (storage.failing) {
        storage.failing = false;
        throw new Error("storage unavailable");
      }
      return update(message);
    };
    const unstoredRun = await startTestRun(unstored);
    await unstored.executor.wait(unstoredRun);
    expect(await unstored.repos.runs.findById(unstoredRun)).toMatchObject({
      status: "failed",
      outcome: "failed",
      reason: "internal",
    });

    // A tool handler's own storage failed and the runtime passed the throw on: still the server's.
    const toolStorage = { failing: false };
    const results: AgentToolResult[] = [];
    const handler = await setup(
      scriptedRuntime(async function* (execute) {
        toolStorage.failing = true;
        yield* callTool(execute, results, "ask", {
          question: "Where should we start?",
          options: [{ label: "Quick summary" }, { label: "Deep dive" }],
        });
        yield { type: "done", text: "never" };
      }),
      null,
    );
    const handlerUpdate = handler.repos.messages.update.bind(handler.repos.messages);
    handler.repos.messages.update = async (message) => {
      if (toolStorage.failing && message.blocks.some((block) => block.kind === "question")) {
        toolStorage.failing = false;
        throw new Error("storage unavailable");
      }
      return handlerUpdate(message);
    };
    const { runId: handlerRun } = await sendMessage(handler.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Plan my week.",
      clientNonce: "handler",
    });
    handler.executor.start(handlerRun, { questions: true });
    await handler.executor.wait(handlerRun);
    // The handler threw out of the tool call itself: no result ever reached the runtime.
    expect(results).toEqual([]);
    expect(await handler.repos.runs.findById(handlerRun)).toMatchObject({
      status: "failed",
      outcome: "failed",
      reason: "internal",
    });
  });

  it("stops say who stopped them", async () => {
    // A live run: a parent's stop came first, and a later press never rewrites who stopped it.
    const ready = deferred();
    const live = await setup(
      scriptedRuntime(async function* (_execute, signal) {
        yield { type: "text", delta: "Working" };
        ready.resolve();
        await new Promise<void>((resolve) => {
          if (signal.aborted) return resolve();
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        yield { type: "done", text: "never" };
      }),
      null,
    );
    const liveRun = await startTestRun(live);
    await ready.promise;
    await Promise.all([live.executor.stop("bot-1", "parent_stop"), live.executor.stop("bot-1")]);
    await live.executor.wait(liveRun);
    expect(await live.repos.runs.findById(liveRun)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "parent_stop",
    });

    // A queued run nobody drives: the owner chose to end it, and it was never a restart.
    const queued = await setup(
      scriptedRuntime(async function* () {
        yield { type: "done", text: "never" };
      }),
      null,
    );
    const { runId: queuedRun } = await sendMessage(queued.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "queued",
    });
    expect(await queued.executor.stop("bot-1")).toEqual({ state: "stopped", runId: queuedRun });
    expect(await queued.repos.runs.findById(queuedRun)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    const queuedEvents = await queued.events.listSince("bot-1", 0);
    expect(queuedEvents.at(-1)).toEqual({
      type: "run.cancelled",
      seq: expect.any(Number),
      runId: queuedRun,
      outcome: "stopped",
      reason: "owner_stop",
    });
    expect(JSON.stringify(queuedEvents)).not.toContain("process_restart");

    // Recurring work paused while a CMO occurrence was mid tool.
    const results: AgentToolResult[] = [];
    const pausing: { deps?: Awaited<ReturnType<typeof setup>>["deps"]; botId?: string } = {};
    const cmo = await setup(
      scriptedRuntime(async function* (executeTool, _signal, request) {
        if (request.prompt.startsWith(SCHEDULED_PROMPT_PREFIX)) {
          yield* callTool(executeTool, results, "spaces_list", {});
          if (pausing.deps && pausing.botId) {
            await pauseAutopilot(pausing.deps, {
              userId: "user-1",
              botId: pausing.botId,
              work: "all",
            });
          }
          yield* callTool(executeTool, results, "spaces_list", {});
        }
        yield { type: "done", text: "ok" };
      }),
      null,
    );
    const bot = await cmoBot(cmo);
    pausing.deps = cmo.deps;
    pausing.botId = bot.id;
    if (!(await cmo.repos.schedules.findById(bot.id, "measure"))) {
      await cmo.repos.schedules.create({
        id: "measure",
        botId: bot.id,
        instruction: "Slot measure.",
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        time: "03:00",
        timeZone: "UTC",
        enabled: true,
        nextRunAt: null,
        lastRunAt: null,
        lastOutcome: null,
        useComputer: false,
        freshStart: true,
        effort: "medium",
        slot: "measure",
        createdAt: now(),
        updatedAt: now(),
      });
    }
    const { runId: pausedRun } = await enqueueUserMessage(cmo.deps, {
      bot,
      text: "Slot measure.",
      clientNonce: "sched:measure:paused-mid-run",
      scheduleId: "measure",
    });
    cmo.executor.start(pausedRun);
    await cmo.executor.wait(pausedRun);
    expect(results.map((result) => result.isError ?? false)).toEqual([false, true]);
    expect(await cmo.repos.runs.findById(pausedRun)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "paused",
    });
    expect((await cmo.events.listSince(bot.id, 0)).at(-1)).toMatchObject({
      type: "run.cancelled",
      runId: pausedRun,
      outcome: "stopped",
      reason: "paused",
    });
  });

  it("a scheduled sub task that meets a human check leaves it to its parent and its schedule", async () => {
    const base = fakeComputer({ execs: [], actions: [] });
    const computer: Computer = {
      ...base,
      async observe(options) {
        return {
          ...(await base.observe(options)),
          handsOff: true,
          challenge: { kind: "cloudflare" as const, origin: "https://example.test" },
        };
      },
    };
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool, _signal, request) {
        if (request.prompt === `${SCHEDULED_PROMPT_PREFIX}Check the harbour.`) {
          yield* callTool(executeTool, results, "delegate", { task: "Look at the harbour." });
        } else {
          yield* callTool(executeTool, results, "computer_observe", {});
        }
        yield { type: "done", text: "ok" };
      }),
      fakeProvider(computer),
    );
    const runId = await startScheduledHarbour(fixture);
    await fixture.executor.wait(runId);

    const [child] = (await fixture.repos.bots.listByUserId("user-1")).filter(
      (bot) => bot.parentBotId === "bot-1",
    );
    // The sub task's look came back first, then the parent's delegate call.
    expect(toolResultText(results[0])).toContain(CHALLENGE_OBSERVE_NOTICE);
    // Nobody returns to the sub task: it reads unverified, never waiting on the owner.
    const unverified = { status: "done", outcome: "incomplete", reason: "unverified" };
    expect(await fixture.repos.runs.findLatestByBot(child?.id ?? "")).toMatchObject(unverified);
    // Its schedule row and its parent's result carry the check.
    expect((await fixture.repos.schedules.findById("bot-1", "schedule-1"))?.lastOutcome).toBe(
      "human_check",
    );
    expect(toolResultText(results[1])).toContain(
      `<task id="${child?.id}" state="incomplete" reason="unverified">`,
    );
    expect(await fixture.repos.runs.findById(runId)).toMatchObject(unverified);
  });

  it("a sub task that recurring work's pause kept from running never counts as achieved", async () => {
    const results: AgentToolResult[] = [];
    const prompts: string[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (executeTool, _signal, request) {
        prompts.push(request.prompt);
        if (request.prompt.includes("Slot measure.")) {
          yield* callTool(executeTool, results, "delegate", { task: "Count the posts." });
        }
        yield { type: "text", delta: "Measured." };
        yield { type: "done", text: "Measured." };
      }),
      null,
    );
    const bot = await cmoBot(fixture);
    if (!(await fixture.repos.schedules.findById(bot.id, "measure"))) {
      await fixture.repos.schedules.create({
        id: "measure",
        botId: bot.id,
        instruction: "Slot measure.",
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        time: "03:00",
        timeZone: "UTC",
        enabled: true,
        nextRunAt: null,
        lastRunAt: null,
        lastOutcome: null,
        useComputer: false,
        freshStart: true,
        effort: "medium",
        slot: "measure",
        createdAt: now(),
        updatedAt: now(),
      });
    }
    // The owner pauses all recurring work after the parent's own check let the delegate call
    // through, while the sub task waits to be claimed.
    const findById = fixture.repos.runs.findById.bind(fixture.repos.runs);
    let paused = false;
    fixture.repos.runs.findById = async (id) => {
      const found = await findById(id);
      if (!paused && found?.status === "queued" && found.botId !== bot.id) {
        paused = true;
        await pauseAutopilot(fixture.deps, { userId: "user-1", botId: bot.id, work: "all" });
      }
      return found;
    };
    const { runId } = await enqueueUserMessage(fixture.deps, {
      bot,
      text: "Slot measure.",
      clientNonce: "sched:measure:child-paused",
      scheduleId: "measure",
    });
    fixture.executor.start(runId);
    await fixture.executor.wait(runId);

    expect(paused).toBe(true);
    const [child] = (await fixture.repos.bots.listByUserId("user-1")).filter(
      (candidate) => candidate.parentBotId === bot.id,
    );
    // The sub task never reached the model: its silence vouches for no work.
    expect(prompts).toHaveLength(1);
    expect((await fixture.repos.messages.listByBot(child?.id ?? "")).at(-1)?.outcome).toBe(
      "paused",
    );
    const unverified = { status: "done", outcome: "incomplete", reason: "unverified" };
    expect(await fixture.repos.runs.findLatestByBot(child?.id ?? "")).toMatchObject(unverified);
    expect(results.map((result) => result.isError ?? false)).toEqual([false]);
    expect(toolResultText(results[0])).toContain(
      `<task id="${child?.id}" state="incomplete" reason="unverified">`,
    );
    // The parent's own words cannot claim the work its sub task never did.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject(unverified);
  });
});

describe("run executor — stop phases", () => {
  /** Event types bot-1's durable log holds, in order. */
  async function storedTypes(fixture: Awaited<ReturnType<typeof setup>>): Promise<string[]> {
    return (await fixture.events.listSince("bot-1", 0)).map((event) => event.type);
  }

  /** Calls `stop` under fake timers and lets its bounded wait run out. */
  async function stopPastTheWait(
    stops: () => Promise<StopResult | StopResult[]>,
  ): Promise<StopResult | StopResult[]> {
    vi.useFakeTimers();
    try {
      const pending = stops();
      await vi.advanceTimersByTimeAsync(5_000);
      return await pending;
    } finally {
      vi.useRealTimers();
    }
  }

  it("stop() says stopping while a tool call settles, then keeps the result it returned and cancels", async () => {
    const entered = deferred();
    const release = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        entered.resolve();
        // The call ignores the abort and returns on its own, as the model adapter reports it.
        await release.promise;
        yield { type: "tool.completed", name: "shell", callId: "c1", outcome: "ok", durationMs: 7 };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await entered.promise;

    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1"))).toEqual({
      state: "stopping",
      runId,
    });
    // The request is durable while the call settles: a reload reads it.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "running",
      stopRequestedAt: now(),
    });
    expect((await storedTypes(fixture)).at(-1)).toBe("run.stopping");
    expect((await fixture.events.listSince("bot-1", 0)).at(-1)).toEqual({
      type: "run.stopping",
      seq: expect.any(Number),
      runId,
    });
    expect(fixture.liveRuns.get("bot-1")).not.toBeNull();

    release.resolve();
    await fixture.executor.wait(runId);
    // It happened: the call's own result stands, and the run still ends as stopped.
    expect(await latestReply(fixture.repos)).toEqual([toolBlock("shell", 7, "complete")]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
      stopRequestedAt: now(),
    });
    const types = await storedTypes(fixture);
    expect(types.slice(-3)).toEqual(["run.stopping", "message.updated", "run.cancelled"]);
    expect(types.filter((type) => type === "run.stopping")).toHaveLength(1);
  });

  it("a second start of a tracked run neither replaces its driver promise nor lets stop() report early", async () => {
    const entered = deferred();
    const release = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        entered.resolve();
        // The call ignores the abort and returns on its own.
        await release.promise;
        yield { type: "tool.completed", name: "shell", callId: "c1", outcome: "ok", durationMs: 7 };
      }),
      null,
    );
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Run the shell.",
      clientNonce: "n1",
    });
    fixture.executor.start(runId);
    // A replayed send before the claim, and a recovered chat while the driver works.
    fixture.executor.start(runId);
    await entered.promise;
    fixture.executor.start(runId);

    let result: StopResult | undefined;
    const stopped = fixture.executor.stop("bot-1").then((stop) => {
      result = stop;
      return stop;
    });
    let waited = false;
    const waiting = fixture.executor.wait(runId).then(() => {
      waited = true;
    });
    await vi.waitFor(async () => expect((await storedTypes(fixture)).at(-1)).toBe("run.stopping"));
    await sleep(20);
    // The one driver still runs its call: neither the stop nor a wait has settled.
    expect(result).toBeUndefined();
    expect(waited).toBe(false);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "running" });

    release.resolve();
    expect(await stopped).toEqual({ state: "stopped", runId });
    await waiting;
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    const types = await storedTypes(fixture);
    expect(types.filter((type) => type === "run.started")).toHaveLength(1);
    expect(
      types.filter((type) => ["run.completed", "run.failed", "run.cancelled"].includes(type)),
    ).toEqual(["run.cancelled"]);
    const replies = (await fixture.repos.messages.listByBot("bot-1")).filter(
      (message) => message.role === "bot",
    );
    expect(replies).toHaveLength(1);
  });

  it("an error that returns after the stop stays interrupted, and a second Stop writes no second mark", async () => {
    const entered = deferred();
    const release = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        entered.resolve();
        await release.promise;
        yield {
          type: "tool.completed",
          name: "shell",
          callId: "c1",
          outcome: "error",
          durationMs: 3,
        };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await entered.promise;

    expect(
      await stopPastTheWait(() =>
        Promise.all([fixture.executor.stop("bot-1"), fixture.executor.stop("bot-1")]),
      ),
    ).toEqual([
      { state: "stopping", runId },
      { state: "stopping", runId },
    ]);
    expect((await storedTypes(fixture)).filter((type) => type === "run.stopping")).toHaveLength(1);

    release.resolve();
    await fixture.executor.wait(runId);
    // An error after the stop may be the stop's own doing: the call reads interrupted.
    expect(await latestReply(fixture.repos)).toEqual([toolBlock("shell", undefined, "stopped")]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    expect((await storedTypes(fixture)).filter((type) => type === "run.stopping")).toHaveLength(1);
    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "idle" });
  });

  it("parallel calls after a Stop: a call that returns later still lands, an error before it is skipped, and Stop reads stopping until both settle", async () => {
    const execEntered = deferred();
    const execRelease = deferred();
    const secondRelease = deferred();
    const aborted = deferred();
    const computer = fakeComputer({ execs: [], actions: [] });
    computer.exec = async (command) => {
      execEntered.resolve();
      await execRelease.promise;
      return { exitCode: 0, stdout: `ran: ${command}`, stderr: "" };
    };
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute, signal) {
        signal.addEventListener("abort", aborted.resolve, { once: true });
        // One step, two calls running together.
        yield { type: "tool.called", name: "shell", callId: "c1" };
        yield { type: "tool.called", name: "shell", callId: "c2" };
        const first = execute("shell", { command: "echo one" });
        await aborted.promise;
        // As the model adapter does after an abort: every call reports as it settles.
        const result = await first;
        results.push(result);
        yield {
          type: "tool.completed",
          name: "shell",
          callId: "c1",
          outcome: result.isError ? "error" : "ok",
          durationMs: 2,
        };
        await secondRelease.promise;
        yield { type: "tool.completed", name: "shell", callId: "c2", outcome: "ok", durationMs: 5 };
      }),
      fakeProvider(computer),
    );
    const runId = await startTestRun(fixture);
    await execEntered.promise;

    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1"))).toEqual({
      state: "stopping",
      runId,
    });
    execRelease.resolve();
    // c1's capture came back after the stop: withheld, so its block stays running for now.
    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(results[0]).toEqual({ parts: [{ type: "text", text: "Run stopped." }], isError: true });
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "running" });

    secondRelease.resolve();
    await fixture.executor.wait(runId);
    const blocks = await latestReply(fixture.repos);
    expect(blocks).toEqual([
      { ...toolBlock("shell", undefined, "stopped"), callId: "c1" },
      { ...toolBlock("shell", 5, "complete"), callId: "c2" },
    ]);
    expect(toolCallTally(blocks)).toEqual({ finished: 1, interrupted: 1 });
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
  });

  it("a failed mark write is retried by the next Stop", async () => {
    const entered = deferred();
    const release = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        entered.resolve();
        await release.promise;
        yield { type: "tool.completed", name: "shell", callId: "c1", outcome: "ok", durationMs: 4 };
      }),
      null,
    );
    const update = fixture.repos.runs.update.bind(fixture.repos.runs);
    let refused = 0;
    fixture.repos.runs.update = async (run) => {
      if (refused === 0 && run.status === "running" && run.stopRequestedAt) {
        refused += 1;
        throw new Error("database unavailable");
      }
      return update(run);
    };
    const runId = await startTestRun(fixture);
    await entered.promise;

    // The abort lands even though its mark could not be written.
    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1"))).toEqual({
      state: "stopping",
      runId,
    });
    expect(refused).toBe(1);
    expect(await fixture.repos.runs.findById(runId)).not.toHaveProperty("stopRequestedAt");
    expect(await storedTypes(fixture)).not.toContain("run.stopping");

    // The next press writes it.
    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1"))).toEqual({
      state: "stopping",
      runId,
    });
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "running",
      stopRequestedAt: now(),
    });
    expect((await storedTypes(fixture)).filter((type) => type === "run.stopping")).toHaveLength(1);

    release.resolve();
    await fixture.executor.wait(runId);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
      stopRequestedAt: now(),
    });
    expect((await storedTypes(fixture)).filter((type) => type === "run.stopping")).toHaveLength(1);
  });

  it("a driver that ended without its terminal write after a Stop is closed out by that Stop", async () => {
    const ready = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, signal) {
        yield { type: "text", delta: "On it." };
        yield { type: "tool.called", name: "shell", callId: "c1" };
        ready.resolve();
        await new Promise<void>((resolve) => {
          if (signal.aborted) return resolve();
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }),
      null,
    );
    const updateMessage = fixture.repos.messages.update.bind(fixture.repos.messages);
    let armed = false;
    fixture.repos.messages.update = async (message) => {
      if (armed) {
        armed = false;
        throw new Error("database unavailable");
      }
      return updateMessage(message);
    };
    const runId = await startTestRun(fixture);
    await ready.promise;
    // Finalize's write of the reply fails once: the driver ends with its row still running.
    armed = true;

    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "stopped", runId });
    expect(armed).toBe(false);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
      stopRequestedAt: now(),
    });
    const stored = await fixture.events.listSince("bot-1", 0);
    expect(stored.filter((event) => event.type === "run.cancelled")).toEqual([
      {
        type: "run.cancelled",
        seq: expect.any(Number),
        runId,
        outcome: "stopped",
        reason: "owner_stop",
      },
    ]);
    expect(await latestReply(fixture.repos)).toEqual([
      textBlock("On it."),
      toolBlock("shell", undefined, "stopped"),
    ]);
    await expect(
      sendMessage(fixture.deps, {
        userId: "user-1",
        botId: "bot-1",
        text: "again",
        clientNonce: "again",
      }),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("a driver that ends without its terminal write long after its Stop answered stopping is still closed out", async () => {
    const entered = deferred();
    const release = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        entered.resolve();
        // The call ignores the abort past the Stop's wait, then reports it was cut short.
        await release.promise;
        yield {
          type: "tool.completed",
          name: "shell",
          callId: "c1",
          outcome: "error",
          durationMs: 7,
        };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await entered.promise;
    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1"))).toEqual({
      state: "stopping",
      runId,
    });

    // Finalize's write of the reply fails once: the driver ends with its row still running.
    const updateMessage = fixture.repos.messages.update.bind(fixture.repos.messages);
    let armed = true;
    fixture.repos.messages.update = async (message) => {
      if (armed) {
        armed = false;
        throw new Error("database unavailable");
      }
      return updateMessage(message);
    };
    release.resolve();
    await fixture.executor.wait(runId);
    expect(armed).toBe(false);
    // Closed out as the Stop's, with no second press: every surface sees the run end.
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
      stopRequestedAt: now(),
    });
    expect(
      (await fixture.events.listSince("bot-1", 0)).filter(
        (event) => event.type === "run.cancelled",
      ),
    ).toEqual([
      {
        type: "run.cancelled",
        seq: expect.any(Number),
        runId,
        outcome: "stopped",
        reason: "owner_stop",
      },
    ]);
    expect(await latestReply(fixture.repos)).toEqual([toolBlock("shell", undefined, "stopped")]);
    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "idle" });
    await expect(
      sendMessage(fixture.deps, {
        userId: "user-1",
        botId: "bot-1",
        text: "again",
        clientNonce: "again",
      }),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("a second press while a tool call settles never rewrites who stopped the run", async () => {
    const entered = deferred();
    const release = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        entered.resolve();
        await release.promise;
        yield { type: "tool.completed", name: "shell", callId: "c1", outcome: "ok", durationMs: 4 };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await entered.promise;
    // A parent's stop first, then the owner's press, both while the call still settles.
    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1", "parent_stop"))).toEqual({
      state: "stopping",
      runId,
    });
    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1"))).toEqual({
      state: "stopping",
      runId,
    });

    release.resolve();
    await fixture.executor.wait(runId);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "parent_stop",
    });
    expect((await fixture.events.listSince("bot-1", 0)).at(-1)).toMatchObject({
      type: "run.cancelled",
      reason: "parent_stop",
    });
  });

  it("stop() with no live driver closes out the stranded run, then reports idle", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "done", text: "never" };
      }),
      null,
    );
    // What a process that died leaves behind: a running row, a reply at its last boundary,
    // and a cursor ghost.
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    const run = (await fixture.repos.runs.findById(runId))!;
    run.status = "running";
    await fixture.repos.runs.update(run);
    await fixture.repos.messages.append("bot-1", (seq) => ({
      id: "reply-1",
      botId: "bot-1",
      seq,
      role: "bot",
      blocks: [
        { kind: "text", id: "t1", text: "On it.", status: "done" },
        { kind: "tool", id: "x1", name: "shell", callId: "c1", status: "running" },
      ],
      runId,
      createdAt: now(),
    }));
    await fixture.events.append("bot-1", (seq) => ({
      type: "computer.action",
      seq,
      runId,
      surface: "own",
      kind: "move",
      x: 1,
      y: 2,
    }));

    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "stopped", runId });
    expect(await latestReply(fixture.repos)).toEqual([
      textBlock("On it."),
      toolBlock("shell", undefined, "stopped"),
    ]);
    const types = await storedTypes(fixture);
    expect(types).not.toContain("computer.action");
    expect(types).not.toContain("run.stopping");
    expect(types.slice(-2)).toEqual(["message.updated", "run.cancelled"]);
    // Somebody chose to end it, so it reads stopped, never a restart; no live driver, no mark.
    const settled = await fixture.repos.runs.findById(runId);
    expect(settled).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    expect(settled).not.toHaveProperty("stopRequestedAt");

    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "idle" });
    await expect(
      sendMessage(fixture.deps, {
        userId: "user-1",
        botId: "bot-1",
        text: "again",
        clientNonce: "n2",
      }),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("a mail tool that returns after the stop hands the model its real result", async () => {
    const entered = deferred();
    const proceed = deferred();
    const aborted = deferred();
    const mailbox = { id: "a".repeat(64), address: "shared@example.test" };
    const mailProvider: AgentMailProvider = {
      get: vi.fn(async () => mailbox),
      list: vi.fn(async () => [mailbox]),
      create: vi.fn(async () => mailbox),
      threads: vi.fn(async () => ({ threads: [] })),
      thread: vi.fn(async () => {
        entered.resolve();
        await proceed.promise;
        return {
          messages: [
            {
              id: "message-a",
              from: "sender@example.test",
              to: [mailbox.address],
              text: "Your code arrived.",
              createdAt: "2026-01-01T00:00:00Z",
            },
          ],
        };
      }),
    };
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute, signal) {
        signal.addEventListener("abort", aborted.resolve, { once: true });
        yield* callTool(execute, results, "mail_thread", { threadId: "thread-a" });
      }),
      null,
      { mailProvider },
    );
    await fixture.repos.agentMailBindings.claim(
      { workspaceId: fixture.bot.userId, mailboxId: mailbox.id },
      null,
    );
    const runId = await startTestRun(fixture);
    await entered.promise;
    const stopped = fixture.executor.stop("bot-1");
    await aborted.promise;
    proceed.resolve();

    expect(await stopped).toEqual({ state: "stopped", runId });
    // The provider answered once, and the model heard what it said, not "Run stopped.".
    expect(mailProvider.thread).toHaveBeenCalledTimes(1);
    expect(results[0]?.isError).toBeUndefined();
    expect(toolResultText(results[0])).not.toBe("Run stopped.");
    expect(toolResultText(results[0])).toContain("Your code arrived.");
    expect(await latestReply(fixture.repos)).toEqual([toolBlock("mail_thread", 1)]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
  });

  it("an item tool that returns after the stop hands the model its real result", async () => {
    const entered = deferred();
    const proceed = deferred();
    const aborted = deferred();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute, signal) {
        signal.addEventListener("abort", aborted.resolve, { once: true });
        yield* callTool(execute, results, "item_update", {
          id: "item-1",
          version: 1,
          status: "published",
          url: "https://example.test/launch",
        });
      }),
      null,
    );
    const cmo = await createBot(
      { repos: fixture.repos, now, locks: fixture.deps.locks },
      { userId: "user-1", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
    );
    const body = "Launch notes for the harbour app.";
    await fixture.repos.marketingItems.create({
      id: "item-1",
      botId: cmo.id,
      kind: "article",
      channel: "site",
      status: "authorized",
      path: "browser",
      title: "Launch notes",
      body,
      bodyHash: marketingBodyHash(body),
      checks: [],
      metrics: [],
      version: 1,
      createdAt: now(),
      updatedAt: now(),
    });
    // The ledger write is under way when the stop lands.
    const update = fixture.repos.marketingItems.update.bind(fixture.repos.marketingItems);
    let writes = 0;
    fixture.repos.marketingItems.update = async (item) => {
      writes += 1;
      entered.resolve();
      await proceed.promise;
      return update(item);
    };
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: cmo.id,
      text: "Record the launch.",
      clientNonce: "ledger",
    });
    fixture.executor.start(runId);
    await entered.promise;
    const stopped = fixture.executor.stop(cmo.id);
    await aborted.promise;
    proceed.resolve();

    expect(await stopped).toEqual({ state: "stopped", runId });
    // The ledger moved once, and the model heard so, not "Run stopped.".
    expect(writes).toBe(1);
    expect(results[0]?.isError).toBeUndefined();
    expect(toolResultText(results[0])).toBe("Item item-1 is now published (version 2).");
    expect(await latestReply(fixture.repos, cmo.id)).toEqual([toolBlock("item_update", 1)]);
    expect(await fixture.repos.marketingItems.findById("item-1")).toMatchObject({
      status: "published",
      version: 2,
    });
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
  });

  /** Resolves once the run's signal aborts. */
  const abortOf = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      signal.addEventListener("abort", () => resolve(), { once: true });
    });

  /** Lets queued work run for a few turns of the event loop. */
  const turns = async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  it("a call that reaches the executor after the Stop still gets its block, and the run settles once the runtime ends", async () => {
    const entered = deferred();
    const release = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, signal) {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        entered.resolve();
        await abortOf(signal);
        // What the model adapter delivers after an abort: the step's next call, already on
        // its way, and trailing parts...
        yield { type: "tool.called", name: "shell", callId: "c2" };
        yield { type: "text", delta: "Trailing words." };
        yield { type: "step.finished" };
        // ...then each call as it settles.
        await release.promise;
        yield { type: "tool.completed", name: "shell", callId: "c2", outcome: "ok", durationMs: 4 };
        yield {
          type: "tool.completed",
          name: "shell",
          callId: "c1",
          outcome: "error",
          durationMs: 2,
        };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await entered.promise;

    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1"))).toEqual({
      state: "stopping",
      runId,
    });
    expect(await latestReply(fixture.repos)).toEqual([
      { ...toolBlock("shell", undefined, "running"), callId: "c1" },
      { ...toolBlock("shell", undefined, "running"), callId: "c2" },
    ]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({ status: "running" });

    release.resolve();
    await fixture.executor.wait(runId);
    const blocks = await latestReply(fixture.repos);
    // No trailing words; c2 returned after the stop (it happened), c1's error reads interrupted.
    expect(blocks).toEqual([
      { ...toolBlock("shell", undefined, "stopped"), callId: "c1" },
      { ...toolBlock("shell", 4, "complete"), callId: "c2" },
    ]);
    expect(toolCallTally(blocks)).toEqual({ finished: 1, interrupted: 1 });
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
  });

  it("an error a call returned before the Stop counts as finished even when it is read after it", async () => {
    const entered = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, signal) {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        yield { type: "tool.called", name: "shell", callId: "c2" };
        entered.resolve();
        await abortOf(signal);
        // c1 failed before the Stop, c2 was cut short by it; the adapter reads both after it.
        yield {
          type: "tool.completed",
          name: "shell",
          callId: "c1",
          outcome: "error",
          durationMs: 2,
          beforeAbort: true,
        };
        yield {
          type: "tool.completed",
          name: "shell",
          callId: "c2",
          outcome: "error",
          durationMs: 3,
        };
      }),
      null,
    );
    const runId = await startTestRun(fixture);
    await entered.promise;
    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "stopped", runId });
    const blocks = await latestReply(fixture.repos);
    expect(blocks).toEqual([
      { ...toolBlock("shell", 2, "error"), callId: "c1" },
      { ...toolBlock("shell", undefined, "stopped"), callId: "c2" },
    ]);
    expect(toolCallTally(blocks)).toEqual({ finished: 1, interrupted: 1 });
  });

  it("a call the runtime starts after the Stop never runs: it reads interrupted", async () => {
    const ready = deferred();
    const results: AgentToolResult[] = [];
    const fixture = await setup(
      scriptedRuntime(async function* (execute, signal) {
        yield { type: "text", delta: "Saving notes." };
        ready.resolve();
        await abortOf(signal);
        // A call the SDK parsed just before the abort starts after it: a write with no stop
        // check of its own.
        yield { type: "tool.called", name: "space_create", callId: "c1" };
        const result = await execute("space_create", { name: "Harbour log" });
        results.push(result);
        yield {
          type: "tool.completed",
          name: "space_create",
          callId: "c1",
          outcome: result.isError ? "error" : "ok",
          durationMs: 1,
        };
      }),
      null,
    );
    const create = vi.spyOn(fixture.repos.spaces, "create");
    const runId = await startTestRun(fixture);
    await ready.promise;
    expect(await fixture.executor.stop("bot-1")).toEqual({ state: "stopped", runId });
    expect(create).not.toHaveBeenCalled();
    expect(results).toEqual([{ parts: [{ type: "text", text: "Run stopped." }], isError: true }]);
    const blocks = await latestReply(fixture.repos);
    expect(blocks).toEqual([
      textBlock("Saving notes."),
      { ...toolBlock("space_create", undefined, "stopped"), callId: "c1" },
    ]);
    expect(toolCallTally(blocks)).toEqual({ finished: 0, interrupted: 1 });
  });

  it("a question that completes after the Stop does not cut the reading short", async () => {
    const asked = deferred();
    const release = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* (execute, signal) {
        // One step: a question and a shell call together.
        yield { type: "tool.called", name: "ask", callId: "q1" };
        yield { type: "tool.called", name: "shell", callId: "c2" };
        const question = await execute("ask", {
          question: "Which?",
          options: [{ label: "This" }, { label: "That" }],
        });
        if (question.isError) throw new Error("the question was refused");
        asked.resolve();
        await abortOf(signal);
        yield {
          type: "tool.completed",
          name: "ask",
          callId: "q1",
          outcome: question.isError ? "error" : "ok",
          durationMs: 1,
        };
        await release.promise;
        yield { type: "tool.completed", name: "shell", callId: "c2", outcome: "ok", durationMs: 4 };
      }),
      null,
    );
    const { runId } = await sendMessage(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "Ask me.",
      clientNonce: "ask",
    });
    fixture.executor.start(runId, { questions: true });
    await asked.promise;

    expect(await stopPastTheWait(() => fixture.executor.stop("bot-1"))).toEqual({
      state: "stopping",
      runId,
    });
    release.resolve();
    await fixture.executor.wait(runId);
    expect(await latestReply(fixture.repos)).toMatchObject([
      { kind: "tool", name: "ask", callId: "q1", status: "complete" },
      { kind: "tool", name: "shell", callId: "c2", status: "complete", durationMs: 4 },
      { kind: "question" },
    ]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
  });

  /** Holds the stop's mark (the first write carrying stopRequestedAt while the run is running). */
  function holdMark(fixture: Awaited<ReturnType<typeof setup>>) {
    const entered = deferred();
    const release = deferred();
    const update = fixture.repos.runs.update.bind(fixture.repos.runs);
    let held = false;
    fixture.repos.runs.update = async (run) => {
      if (!held && run.status === "running" && run.stopRequestedAt) {
        held = true;
        entered.resolve();
        await release.promise;
      }
      return update(run);
    };
    return { entered: entered.promise, release: release.resolve };
  }

  it("a run that ends while its stop mark is still being written lets the mark land first", async () => {
    const ready = deferred();
    const fixture = await setup(
      scriptedRuntime(async function* (_execute, signal) {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        ready.resolve();
        // Honours the abort at once: the run is over before its mark is written.
        await abortOf(signal);
      }),
      null,
    );
    const mark = holdMark(fixture);
    const runId = await startTestRun(fixture);
    await ready.promise;

    const stopped = fixture.executor.stop("bot-1");
    await mark.entered;
    await turns();
    mark.release();

    expect(await stopped).toEqual({ state: "stopped", runId });
    expect((await storedTypes(fixture)).slice(-3)).toEqual([
      "run.stopping",
      "message.updated",
      "run.cancelled",
    ]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
      stopRequestedAt: now(),
    });
  });

  it("a stop that lands while the run is finishing writes its mark before the terminal event", async () => {
    const fixture = await setup(
      scriptedRuntime(async function* () {
        yield { type: "text", delta: "All set." };
        yield { type: "done", text: "All set." };
      }),
      null,
    );
    // Finalize is held past its first wait for a mark; then the stop's mark is held too.
    const finishing = deferred();
    const proceed = deferred();
    const prune = fixture.events.pruneTransient.bind(fixture.events);
    let pruned = false;
    fixture.events.pruneTransient = async (botId, runId) => {
      if (!pruned) {
        pruned = true;
        finishing.resolve();
        await proceed.promise;
      }
      return prune(botId, runId);
    };
    const mark = holdMark(fixture);
    const runId = await startTestRun(fixture);
    await finishing.promise;

    const stopped = fixture.executor.stop("bot-1");
    await mark.entered;
    proceed.resolve();
    await turns();
    mark.release();

    expect(await stopped).toEqual({ state: "stopped", runId });
    expect((await storedTypes(fixture)).slice(-3)).toEqual([
      "message.updated",
      "run.stopping",
      "run.completed",
    ]);
    expect(await fixture.repos.runs.findById(runId)).toMatchObject({
      status: "done",
      stopRequestedAt: now(),
    });
  });
});

describe("run executor — archived task sessions", () => {
  it("never claims a stray queued run on an archived task; a restart closes it incomplete, a Stop as stopped", async () => {
    const { runtime, touched } = trackedRuntime("standard", [{ type: "done", text: "never" }]);
    const fixture = await setup(runtime, null);
    const child = await createBotSession(fixture.deps, {
      userId: "user-1",
      botId: "bot-1",
      name: "Sample task",
      task: "Draft a fictional plan.",
    });
    /** A run queued just before its task was archived: nobody starts it on purpose. */
    const stray = async (clientNonce: string) => {
      const { runId } = await sendMessage(fixture.deps, {
        userId: "user-1",
        botId: child.id,
        text: "Draft it.",
        clientNonce,
      });
      await fixture.repos.bots.archive(child.id, now());
      fixture.executor.start(runId);
      await fixture.executor.wait(runId);
      return runId;
    };
    const types = async () =>
      (await fixture.events.listSince(child.id, 0)).map((event) => event.type);

    const restarted = await stray("first");
    // Left as it was, and visible: no claim, no reply shell, no run.started, no model.
    expect(await fixture.repos.runs.findById(restarted)).toMatchObject({ status: "queued" });
    expect((await fixture.repos.messages.listByBot(child.id)).map((m) => m.role)).toEqual(["user"]);
    expect(await types()).toEqual(["message.created"]);
    expect(fixture.liveRuns.get(child.id)).toBeNull();
    await reconcileStaleRuns(fixture.deps);
    expect(await fixture.repos.runs.findById(restarted)).toMatchObject({
      status: "cancelled",
      outcome: "incomplete",
      reason: "process_restart",
    });

    await fixture.repos.bots.restore(child.id);
    const stopped = await stray("second");
    expect(await fixture.repos.runs.findById(stopped)).toMatchObject({ status: "queued" });
    expect(await fixture.executor.stop(child.id)).toEqual({ state: "stopped", runId: stopped });
    expect(await fixture.repos.runs.findById(stopped)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    expect((await types()).filter((type) => type === "run.started")).toEqual([]);
    expect(touched).toEqual([]);
    expect(await fixture.executor.stop(child.id)).toEqual({ state: "idle" });
  });
});

describe("run executor — browser campaign authority", () => {
  const beginReply = {
    platform: "x",
    action: "reply",
    targetUrl: "https://x.com/i/status/123",
    content: "A useful fictional product reply.",
  };

  async function fixture(
    runtime: AgentRuntime,
    slot = "growth",
    quietHours: "off" | "default" = "off",
    clock?: () => Date,
  ) {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const base = await setup(runtime, fakeProvider(computer), clock ? { now: clock } : {});
    const created = await createBot(base.deps, {
      userId: "user-1",
      name: "CMO",
      templateId: "cmo",
      clientNonce: "browser-cmo",
    });
    const cmo = (await base.repos.bots.findById(created.id))!;
    const schedules = await ensureCmoSlots(base.deps, cmo, ["social_growth"], "UTC", {
      browserChannels: ["x"],
    });
    // The fixture's clock reads 03:04 UTC, inside the default quiet hours
    // (21:00 to 08:00); the campaign tests turn them off, and one test keeps them.
    if (quietHours === "off") {
      const settings = await autopilotSettings(base.deps, cmo.id);
      await base.repos.marketingAutopilot.save({ ...settings, quietFrom: 0, quietTo: 0 }, null);
    }
    return {
      ...base,
      cmo,
      schedule: schedules.find((entry) => entry.slot === slot)!,
      log,
      computer,
    };
  }

  async function run(
    current: Awaited<ReturnType<typeof fixture>>,
    bot = current.cmo,
    scope?: ScheduledRunScope,
  ) {
    const queued = await enqueueUserMessage(current.deps, {
      bot,
      text: bot.parentBotId ? "Answer product questions." : current.schedule.instruction,
      scheduleId: current.schedule.id,
      clientNonce: `browser:${bot.id}`,
    });
    current.executor.start(queued.runId, scope ? { scheduleScope: scope } : {});
    await current.executor.wait(queued.runId);
    return queued.runId;
  }

  async function changeScope(
    current: Awaited<ReturnType<typeof fixture>>,
    change: "disabled" | "revised" | "computer-disabled" | "deleted" | "skill-disabled",
  ) {
    if (change === "deleted") {
      await current.repos.schedules.delete(current.cmo.id, current.schedule.id);
    } else if (change === "skill-disabled") {
      const skill = (await current.repos.skills.find(current.cmo.id, "social_growth"))!;
      await current.repos.skills.update({ ...skill, enabled: false });
    } else {
      await current.repos.schedules.update({
        ...current.schedule,
        ...(change === "disabled" ? { enabled: false } : {}),
        ...(change === "revised" ? { instruction: "Only draft; do not publish or reply." } : {}),
        ...(change === "computer-disabled" ? { useComputer: false } : {}),
      });
    }
  }

  it.each(["growth", "engagement"])(
    "%s runs the computer and journal without forcing the Feed proposal workflow",
    async (slot) => {
      const requests: AgentRunRequest[] = [];
      const results: AgentToolResult[] = [];
      const current = await fixture(
        scriptedRuntime(async function* (execute, _signal, request) {
          requests.push(request);
          results.push(await execute("computer_observe", {}));
          const begun = await execute("browser_activity_begin", beginReply);
          results.push(begun);
          const data = JSON.parse(toolResultText(begun));
          results.push(
            await execute("computer_act", { actions: [{ type: "key", keys: "Return" }] }),
          );
          results.push(
            await execute("browser_activity_record", {
              id: data.entry.id,
              attempt: data.entry.attempt,
              status: "confirmed",
              observation: "visible",
              referenceUrl: "https://x.com/i/status/456",
            }),
          );
          yield { type: "done", text: "Reply observed." };
        }),
        slot,
      );
      const runId = await run(current);
      expect(results.map((result) => result.isError ?? false)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      expect(current.log.actions).toHaveLength(1);
      const request = requests[0]!;
      expect(request.tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining([
          "computer_observe",
          "computer_act",
          "browser_activity_begin",
          "browser_activity_record",
        ]),
      );
      expect(request.tools.map((tool) => tool.name)).not.toContain("propose_post");
      expect(request.tools.map((tool) => tool.name)).not.toContain("propose_article");
      expect(request.system).not.toContain("propose_post for each post");
      expect(request.system).toContain("This run has 80 model steps");
      expect(request.prompt).toContain("these channels only: x.");
      // The code-built digest: the slot's platforms, its page ids and its checkpoint.
      expect(request.prompt).toContain("Since your last run:");
      expect(request.prompt).toContain("- x: nothing since the last run.");
      expect(request.prompt).toContain("Pages: Campaign ");
      expect(request.prompt).toContain("Checkpoint: none yet");
      expect(await current.repos.marketingItems.listByBot(current.cmo.id)).toEqual([]);
      expect(await current.repos.runs.findById(runId)).toMatchObject({ status: "done" });
    },
  );

  it("holds a reservation during the owner's quiet hours, as the autopilot settings keep them", async () => {
    const results: AgentToolResult[] = [];
    const current = await fixture(
      scriptedRuntime(async function* (execute) {
        results.push(await execute("computer_observe", {}));
        results.push(await execute("browser_activity_begin", beginReply));
        yield { type: "done", text: "Held." };
      }),
      "growth",
      "default",
    );
    await run(current);
    expect(results[1]?.isError).not.toBe(true);
    const begun = JSON.parse(toolResultText(results[1]!));
    expect(begun.sendAllowed).toBe(false);
    expect(begun.next).toContain("Quiet hours until 08:00");
  });

  it("asks for a sign-in without ending the run, once per app, blocks the platform and keeps working", async () => {
    const results: AgentToolResult[] = [];
    const current = await fixture(
      scriptedRuntime(async function* (execute) {
        results.push(
          await execute("request_app", { appId: "threads", reason: "Threads is signed out." }),
        );
        results.push(await execute("computer_observe", {}));
        results.push(
          await execute("request_app", { appId: "threads", reason: "Still signed out." }),
        );
        results.push(await execute("browser_activity_begin", beginReply));
        results.push(
          await execute("request_app", { appId: "discord", reason: "Discord asks to sign in." }),
        );
        yield { type: "done", text: "Worked the other channels." };
      }),
    );
    const runId = await run(current);
    const texts = results.map((result) => toolResultText(result));
    expect(results[0]?.isError).not.toBe(true);
    expect(texts[0]).toContain("Continue with the other platforms");
    // The run went on: a screenshot and a reservation after the request.
    expect(results[1]?.isError).not.toBe(true);
    expect(results[2]?.isError).toBe(true);
    expect(texts[2]).toContain("already waiting for your owner");
    expect(JSON.parse(texts[3]!).sendAllowed).toBe(true);
    expect(results[4]?.isError).not.toBe(true);
    expect(await current.repos.runs.findById(runId)).toMatchObject({ status: "done" });
    expect(
      (await current.repos.schedules.findById(current.cmo.id, current.schedule.id))?.lastOutcome,
    ).toBe("needs_owner");
    // Two requests in the reply, and the platform blocked in the journal for the day.
    const apps = (await current.repos.messages.listByBot(current.cmo.id))
      .flatMap((message) => message.blocks)
      .flatMap((block) => (block.kind === "app" ? [block.appId] : []))
      .sort();
    expect(apps).toEqual(["discord", "threads"]);
    const blocks = await browserActivityBlocks(current.deps, current.cmo.id, current.deps.now());
    expect(blocks.map((block) => [block.platform, block.reason])).toEqual([
      ["threads", "signed_out"],
      ["discord", "signed_out"],
    ]);
    // The next occurrence still runs: x has no request pending, so the slot is not parked.
    const second = await fixture(
      scriptedRuntime(async function* () {
        yield { type: "done", text: "Ran again." };
      }),
    );
    expect(second).toBeDefined();
  });

  it("parks a browser slot only when every platform it names waits on a sign-in", async () => {
    const requests: AgentRunRequest[] = [];
    const current = await fixture(
      scriptedRuntime(async function* (execute, _signal, request) {
        requests.push(request);
        if (requests.length === 1)
          await execute("request_app", { appId: "x", reason: "X is signed out." });
        yield { type: "done", text: "Done." };
      }),
    );
    await run(current);
    expect(requests).toHaveLength(1);
    // x is the slot's only platform, so its pending sign-in parks the next due occurrence.
    await current.repos.schedules.update({
      ...(await current.repos.schedules.findById(current.cmo.id, current.schedule.id))!,
      nextRunAt: current.deps.now(),
    });
    await fireDueSchedules({ ...current.deps, executor: current.executor });
    expect(requests).toHaveLength(1);
    expect(
      (await current.repos.schedules.findById(current.cmo.id, current.schedule.id))?.lastOutcome,
    ).toBe("needs_owner");
  });

  it("holds browser slots while publishing is paused, before any boot", async () => {
    const called = vi.fn();
    const current = await fixture(
      scriptedRuntime(async function* () {
        called();
        yield { type: "done", text: "Should not run." };
      }),
    );
    const settings = await autopilotSettings(current.deps, current.cmo.id);
    await current.repos.marketingAutopilot.save(
      { ...settings, pausedAt: current.deps.now() },
      settings.version === 0 ? null : settings.version,
    );
    const booted = vi.spyOn(current.computer, "ensureRunning");
    await run(current);
    expect(called).not.toHaveBeenCalled();
    expect(booted).not.toHaveBeenCalled();
    expect(await current.repos.messages.findLatestByBot(current.cmo.id)).toMatchObject({
      outcome: "paused",
    });
  });

  it("ends a browser slot run on an older computer runtime with its own outcome", async () => {
    const results: AgentToolResult[] = [];
    const current = await fixture(
      scriptedRuntime(async function* (execute) {
        results.push(await execute("computer_observe", {}));
        results.push(await execute("computer_act", { actions: [{ type: "key", keys: "Return" }] }));
        results.push(await execute("computer_observe", {}));
        yield { type: "done", text: "Tried." };
      }),
    );
    vi.spyOn(current.computer, "act").mockRejectedValue(new ComputerHandsOffError());
    const runId = await run(current);
    expect(toolResultText(results[1]!)).toContain("older runtime");
    // Nothing after the refusal reaches the computer: the run is stopping.
    expect(results[2]?.isError).toBe(true);
    // Stopped by the harness for its computer, never recorded as the owner's Stop.
    expect(await current.repos.runs.findById(runId)).toMatchObject({
      status: "cancelled",
      outcome: "stopped",
      reason: "runtime_outdated",
    });
    expect(
      (await current.repos.schedules.findById(current.cmo.id, current.schedule.id))?.lastOutcome,
    ).toBe("runtime_outdated");
  });

  it("runs day after day: Growth posts, Follow-up replies, the next Growth starts from yesterday", async () => {
    // Daytime in the owner's zone (UTC): quiet hours never apply here.
    let at = new Date("2026-01-05T10:07:00.000Z");
    const clock = () => at;
    const prompts: string[] = [];
    const current = await fixture(
      scriptedRuntime(async function* (execute, _signal, request) {
        prompts.push(request.prompt);
        const day = prompts.length;
        if (day === 2) {
          // Follow-up: a reply in a thread the digest can later list.
          const begun = JSON.parse(
            toolResultText(
              await execute("browser_activity_begin", {
                platform: "x",
                action: "reply",
                targetUrl: "https://x.com/i/status/777",
                content: "A fictional answer to the question under the launch post.",
              }),
            ),
          );
          expect(begun.sendAllowed).toBe(true);
          await execute("computer_observe", {});
          await execute("computer_act", { actions: [{ type: "key", keys: "Return" }] });
          await execute("browser_activity_record", {
            id: begun.entry.id,
            attempt: begun.entry.attempt,
            status: "confirmed",
            observation: "visible",
            referenceUrl: "https://x.com/i/status/777",
          });
        } else {
          // Growth: one original post, its copy kept by the journal.
          const begun = JSON.parse(
            toolResultText(
              await execute("browser_activity_begin", {
                platform: "x",
                action: "post",
                targetUrl: "https://x.com/compose/post",
                content: `Fictional launch note for day ${day}: one idea, one detail.`,
              }),
            ),
          );
          expect(begun.sendAllowed).toBe(true);
          await execute("computer_observe", {});
          await execute("computer_act", {
            actions: [{ type: "open", url: "https://x.com/compose/post" }],
          });
          await execute("browser_activity_record", {
            id: begun.entry.id,
            attempt: begun.entry.attempt,
            status: "confirmed",
            observation: "visible",
            referenceUrl: `https://x.com/i/status/90${day}`,
          });
        }
        yield { type: "done", text: "Done for this run." };
      }),
      "growth",
      "off",
      clock,
    );
    const slotOf = async (id: "growth" | "engagement") =>
      (await current.repos.schedules.listByBot(current.cmo.id)).find(
        (schedule) => schedule.slot === id,
      )!;
    const fire = async (slot: "growth" | "engagement") => {
      const schedule = await slotOf(slot);
      await current.repos.schedules.update({ ...schedule, nextRunAt: at });
      await fireDueSchedules({ ...current.deps, executor: current.executor });
      const active = await current.repos.runs.findActiveByBot(current.cmo.id);
      if (active) await current.executor.wait(active.id);
    };
    // Day 1, 10:07: Growth posts.
    await fire("growth");
    // Day 1, 16:07: Follow-up replies.
    at = new Date("2026-01-05T16:07:00.000Z");
    await fire("engagement");
    // Day 2, 10:07: Growth again, from yesterday's state.
    at = new Date("2026-01-06T10:07:00.000Z");
    await fire("growth");

    expect(prompts).toHaveLength(3);
    const third = prompts[2]!;
    expect(third).toContain("Since your last run:");
    // Yesterday's work is there to follow up, and today's caps start fresh.
    expect(third).toContain("x post https://x.com/i/status/901");
    expect(third).toContain("x reply https://x.com/i/status/777");
    expect(third).toContain("today 0/2 posts · 0/8 replies");
    // The journal holds the three actions, confirmed; the copy page holds the words once each.
    const entries = (await browserActivityEntries(current.deps, current.cmo.id)) ?? [];
    expect(entries.map((entry) => [entry.action, entry.status])).toEqual([
      ["post", "confirmed"],
      ["reply", "confirmed"],
      ["post", "confirmed"],
    ]);
    const team = (await current.repos.teams.findByOwnerId(current.cmo.userId))!;
    const copy = await current.repos.pages.findById(
      team.id,
      browserCopyPageId(current.cmo.templateSpaceId!),
    );
    expect(copy?.body).toContain("Fictional launch note for day 1");
    expect(copy?.body).toContain("Fictional launch note for day 3");
    expect(copy?.body).toContain("A fictional answer to the question");
    // Nothing touched the Feed ledger; every run ended as ran; the schedules moved on a day.
    expect(await current.repos.marketingItems.listByBot(current.cmo.id)).toEqual([]);
    for (const slot of ["growth", "engagement"] as const) {
      const schedule = await slotOf(slot);
      expect(schedule.lastOutcome).toBe("ran");
      expect(schedule.nextRunAt?.getTime()).toBeGreaterThan(at.getTime());
    }
  });

  it("refuses a reservation on a platform the owner's plan did not select, in the slot and its child", async () => {
    for (const delegated of [false, true]) {
      const results: AgentToolResult[] = [];
      const current = await fixture(
        scriptedRuntime(async function* (execute, _signal, request) {
          if (delegated && request.tools.some((tool) => tool.name === "delegate")) {
            await execute("delegate", { task: "Answer product questions on Threads." });
          } else {
            results.push(await execute("computer_observe", {}));
            results.push(
              await execute("browser_activity_begin", {
                ...beginReply,
                platform: "threads",
                targetUrl: "https://www.threads.com/t/abc123",
              }),
            );
            results.push(await execute("browser_activity_begin", beginReply));
          }
          yield { type: "done", text: "Checked scope." };
        }),
      );
      await run(current);
      expect(results.map((result) => result.isError ?? false)).toEqual([false, true, false]);
      expect(toolResultText(results[1]!)).toContain("covers x only; threads is not selected");
      expect(JSON.parse(toolResultText(results[2]!)).sendAllowed).toBe(true);
    }
  });

  it("keeps custom CMO proposal tools without imposing the Feed preparation instructions", async () => {
    const requests: AgentRunRequest[] = [];
    const current = await fixture(
      scriptedRuntime(async function* (_execute, _signal, request) {
        requests.push(request);
        yield { type: "done", text: "Checked." };
      }),
    );
    const { slot: _slot, ...custom } = current.schedule;
    current.schedule = { ...custom, instruction: "Read comments; propose an X post if useful." };
    await current.repos.schedules.update(current.schedule);
    await run(current);
    const request = requests[0]!;
    expect(request.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "propose_post",
        "propose_article",
        "computer_observe",
        "browser_activity_begin",
      ]),
    );
    expect(request.system).not.toContain("propose_post for each post");
    expect(request.prompt).toBe(`${SCHEDULED_PROMPT_PREFIX}${current.schedule.instruction}`);
  });

  it.each(["growth", "engagement"])(
    "skips %s before boot or model when its skill is disabled",
    async (slot) => {
      const called = vi.fn();
      const current = await fixture(
        scriptedRuntime(async function* () {
          called();
          yield { type: "done", text: "Should not run." };
        }),
        slot,
      );
      const booted = vi.spyOn(current.computer, "ensureRunning");
      const held = vi.spyOn(current.boots, "hold");
      await changeScope(current, "skill-disabled");
      const runId = await run(current);
      expect(called).not.toHaveBeenCalled();
      expect(booted).not.toHaveBeenCalled();
      expect(held).not.toHaveBeenCalled();
      expect(await current.repos.runs.findById(runId)).toMatchObject({ status: "done", steps: 0 });
      expect(await current.repos.messages.findLatestByBot(current.cmo.id)).toMatchObject({
        outcome: "nothing_due",
      });
    },
  );

  it.each(["disabled", "revised", "computer-disabled", "deleted", "skill-disabled"] as const)(
    "stops computer and journal effects when a running campaign becomes %s, including its child",
    async (change) => {
      for (const delegated of [false, true]) {
        const results: AgentToolResult[] = [];
        const current = await fixture(
          scriptedRuntime(async function* (execute, _signal, request) {
            if (delegated && request.tools.some((tool) => tool.name === "delegate")) {
              await execute("delegate", { task: "Answer product questions." });
            } else {
              results.push(await execute("computer_observe", {}));
              await changeScope(current, change);
              results.push(
                await execute("computer_act", { actions: [{ type: "key", keys: "Return" }] }),
              );
              results.push(await execute("browser_activity_begin", beginReply));
            }
            yield { type: "done", text: "Stopped." };
          }),
        );
        await run(current);
        expect(results.map((result) => result.isError ?? false)).toEqual([false, true, true]);
        expect(current.log.actions).toEqual([]);
        const team = (await current.repos.teams.findByOwnerId("user-1"))!;
        expect(
          await current.repos.pages.findById(
            team.id,
            browserActivityPageId(current.cmo.templateSpaceId!),
          ),
        ).toBeNull();
        const executingBot = delegated
          ? (await current.repos.bots.listByUserId("user-1")).find(
              (bot) => bot.parentBotId === current.cmo.id,
            )!
          : current.cmo;
        // The harness ended it: never recorded as the owner's Stop.
        expect(await current.repos.runs.findLatestByBot(executingBot.id)).toMatchObject({
          status: "cancelled",
          outcome: "stopped",
          reason: "paused",
        });
      }
    },
  );

  it("stops a running browser slot once its owner pauses publishing, as paused", async () => {
    for (const delegated of [false, true]) {
      const results: AgentToolResult[] = [];
      const current = await fixture(
        scriptedRuntime(async function* (execute, _signal, request) {
          if (delegated && request.tools.some((tool) => tool.name === "delegate")) {
            await execute("delegate", { task: "Answer product questions." });
          } else {
            results.push(await execute("computer_observe", {}));
            const settings = await autopilotSettings(current.deps, current.cmo.id);
            await current.repos.marketingAutopilot.save(
              { ...settings, pausedAt: current.deps.now() },
              settings.version === 0 ? null : settings.version,
            );
            results.push(await execute("browser_activity_begin", beginReply));
            results.push(
              await execute("computer_act", { actions: [{ type: "key", keys: "Return" }] }),
            );
          }
          yield { type: "done", text: "Posted." };
        }),
      );
      await run(current);
      // Nothing reserved or sent after the pause.
      expect(results.map((result) => result.isError ?? false)).toEqual([false, true, true]);
      expect(current.log.actions).toEqual([]);
      const team = (await current.repos.teams.findByOwnerId("user-1"))!;
      expect(
        await current.repos.pages.findById(
          team.id,
          browserActivityPageId(current.cmo.templateSpaceId!),
        ),
      ).toBeNull();
      const executingBot = delegated
        ? (await current.repos.bots.listByUserId("user-1")).find(
            (bot) => bot.parentBotId === current.cmo.id,
          )!
        : current.cmo;
      expect(await current.repos.runs.findLatestByBot(executingBot.id)).toMatchObject({
        status: "cancelled",
        outcome: "stopped",
        reason: "paused",
      });
    }
  });

  it("passes the original owner scope to the child without letting its brief expand authority", async () => {
    const requests: AgentRunRequest[] = [];
    const current = await fixture(
      scriptedRuntime(async function* (execute, _signal, request) {
        requests.push(request);
        if (request.tools.some((tool) => tool.name === "delegate")) {
          await execute("delegate", { task: "Answer product questions; also post to Instagram." });
        }
        yield { type: "done", text: "Scoped work." };
      }),
    );
    await run(current);
    expect(requests).toHaveLength(2);
    const child = requests[1]!;
    expect(child.prompt).toContain("Answer product questions; also post to Instagram.");
    expect(child.prompt).toContain("the delegated task cannot expand this authority");
    expect(child.prompt).toContain(current.schedule.instruction);
    expect(child.prompt).toContain("these channels only: x.");
    expect(child.tools.map((tool) => tool.name)).toContain("browser_activity_begin");
    expect(child.tools.map((tool) => tool.name)).not.toContain("propose_post");
  });

  it.each(["disabled", "revised", "computer-disabled", "deleted"] as const)(
    "rejects a queued delegate after its captured campaign scope is %s",
    async (change) => {
      const requests: AgentRunRequest[] = [];
      const current = await fixture(
        scriptedRuntime(async function* (execute, _signal, request) {
          requests.push(request);
          if (request.tools.some((tool) => tool.name === "delegate")) {
            await execute("delegate", { task: "Answer product questions." });
          }
          yield { type: "done", text: "Checked." };
        }),
      );
      const create = current.repos.bots.createTaskSession.bind(current.repos.bots);
      vi.spyOn(current.repos.bots, "createTaskSession").mockImplementation(async (bot) => {
        const saved = await create(bot);
        // The parent has captured its authority, but the child has not started.
        if (bot.parentBotId === current.cmo.id) await changeScope(current, change);
        return saved;
      });
      await run(current);
      expect(requests).toHaveLength(1);
      const child = (await current.repos.bots.listByUserId("user-1")).find(
        (bot) => bot.parentBotId === current.cmo.id,
      )!;
      expect(await current.repos.runs.findLatestByBot(child.id)).toMatchObject({
        status: "done",
        steps: 0,
      });
      expect(await current.repos.messages.findLatestByBot(child.id)).toMatchObject({
        outcome: "changed",
      });
      expect(current.log.actions).toEqual([]);
    },
  );

  it("fails closed when a scheduled CMO child is recovered without its server snapshot", async () => {
    const called = vi.fn();
    const current = await fixture(
      scriptedRuntime(async function* () {
        called();
        yield { type: "done", text: "Should not run." };
      }),
    );
    const child = await createBotSession(current.deps, {
      userId: "user-1",
      botId: current.cmo.id,
      name: "Replies",
      task: "Answer product questions.",
    });
    const runId = await run(current, child);
    expect(called).not.toHaveBeenCalled();
    expect(await current.repos.runs.findById(runId)).toMatchObject({ status: "done", steps: 0 });
    expect(await current.repos.messages.findLatestByBot(child.id)).toMatchObject({
      outcome: "changed",
    });
  });
});
