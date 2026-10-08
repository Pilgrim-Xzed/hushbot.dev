import type { BotEvent, Inference } from "@hush/contracts";
import { BOT_COMPUTER_TYPES, findSkill, SCHEDULE_OPTION_DEFAULTS } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent, AgentToolResult } from "./agent.js";
import type { AgentMailProvider } from "./agent-mail.js";
import { enqueueUserMessage, sendMessage } from "./chat.js";
import type { ChatImageStore } from "./chat-images.js";
import { validateChatImage } from "./chat-images.js";
import type { Computer, ComputerAction, ComputerProvider, ComputerProviders } from "./computer.js";
import { sharedMachineId } from "./computer.js";
import type { ComputerBoots } from "./computer-boot.js";
import { createComputerBoots } from "./computer-boot.js";
import type { ComputerControl } from "./computer-control.js";
import { createComputerControl } from "./computer-control.js";
import { computerToolDefs } from "./computer-tools.js";
import type { Bot, Schedule } from "./domain.js";
import type { BotEvents } from "./events.js";
import { createBotEvents } from "./events.js";
import { createRunExecutor, SCHEDULE_EFFORT_STEPS, SCHEDULED_PROMPT_PREFIX } from "./executor.js";
import { agentInstructions } from "./instructions.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import type { Repos } from "./repos.js";
import { spaceToolDefs } from "./space-tools.js";
import { seedEntitlement } from "./test-support.js";

const now = () => new Date("2026-01-02T03:04:05.000Z");

async function seedBot(
  repos: Repos,
  computerType: Bot["computerType"] = "confidential",
): Promise<Bot> {
  const bot: Bot = {
    id: "bot-1",
    userId: "user-1",
    name: "Testbot",
    description: "",
    character: "hush",
    computerType,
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
  computers: ComputerProviders | null,
  options: {
    handoffTimeoutMs?: number;
    ref?: ControlRef;
    computerType?: Bot["computerType"];
    boots?: (deps: { events: BotEvents; control: ComputerControl }) => ComputerBoots;
    localComputers?: ComputerProvider | null;
    /** Confidential bots' model; the same runtime as everyone else's unless given. */
    privateRuntime?: AgentRuntime;
    progressFlushMs?: number;
    emitTextProgress?: boolean;
    images?: ChatImageStore;
    mailProvider?: AgentMailProvider | null;
  } = {},
) {
  const repos = createMemoryRepos();
  const bot = await seedBot(repos, options.computerType);
  const events = createBotEvents(repos.events);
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
    runtime,
    privateRuntime: options.privateRuntime ?? runtime,
    computers,
    localComputers: options.localComputers ?? null,
    boots,
    control,
    now,
    locks,
    secrets: ["super-secret-key-value"],
    progressFlushMs: options.progressFlushMs ?? 0,
    emitTextProgress: options.emitTextProgress,
    images: options.images,
    mailProvider: options.mailProvider,
  });
  const deps = { repos, events, now, locks };
  return { repos, bot, events, executor, deps, control, boots };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const expectedStep = (label: string, durationMs: number, status = "complete") => ({
  label,
  count: 1,
  callId: expect.any(String),
  status,
  durationMs,
});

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

describe("streaming activity and explicit screenshots", () => {
  it.each(["done", "cancel"] as const)(
    "final-only mode retains activity and one %s reply without progress timers or writes",
    async (ending) => {
      vi.useFakeTimers({ now: now() });
      const ready = deferred();
      const finish = deferred();
      try {
        const runtime = scriptedRuntime(async function* (_execute, signal) {
          signal.addEventListener("abort", finish.resolve, { once: true });
          yield { type: "text", delta: "Partial " };
          yield { type: "text", delta: "reply" };
          yield { type: "tool.called", name: "shell", callId: "final-tool" };
          yield {
            type: "tool.completed",
            name: "shell",
            callId: "final-tool",
            outcome: "ok",
            durationMs: 1,
          };
          ready.resolve();
          await finish.promise;
          yield { type: "done", text: "Complete reply" };
        });
        const fixture = await setup(runtime, null, {
          progressFlushMs: 50,
          emitTextProgress: false,
        });
        const live: BotEvent[] = [];
        fixture.events.subscribe("bot-1", (event) => live.push(event));
        const runId = await startTestRun(fixture);
        await ready.promise;
        await vi.advanceTimersByTimeAsync(250);
        expect(vi.getTimerCount()).toBe(0);
        expect(live.some((event) => event.type === "progress")).toBe(false);
        const resumed = await fixture.events.listSince("bot-1", 0);
        expect(resumed.map((event) => event.type)).toContain("run.started");
        expect(
          resumed
            .filter((event) => event.type === "tool.called" || event.type === "tool.completed")
            .map((event) => event.callId),
        ).toEqual(["final-tool", "final-tool"]);
        if (ending === "cancel") await fixture.executor.stop("bot-1");
        else finish.resolve();
        await fixture.executor.wait(runId);
        const replies = (await fixture.repos.messages.listByBot("bot-1")).filter(
          (message) => message.role === "bot",
        );
        expect(replies).toHaveLength(1);
        expect(replies[0]?.blocks).toContainEqual({
          kind: "text",
          text: ending === "cancel" ? "Partial reply" : "Complete reply",
        });
        expect(await fixture.repos.runs.findById(runId)).toMatchObject({
          status: ending === "cancel" ? "cancelled" : "done",
        });
        expect(live.slice(-2).map((event) => event.type)).toEqual([
          "message.created",
          ending === "cancel" ? "run.cancelled" : "run.completed",
        ]);
        const eventCount = live.length;
        await vi.advanceTimersByTimeAsync(6000);
        expect(live).toHaveLength(eventCount);
        expect(live.some((event) => event.type === "progress")).toBe(false);
      } finally {
        finish.resolve();
        vi.useRealTimers();
      }
    },
  );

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
      fakeSlots(computer),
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
        fakeSlots(computer),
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

  it("flushes a quiet trailing delta at 50ms and closes its timer before terminal events", async () => {
    vi.useFakeTimers({ now: now() });
    const ready = deferred();
    const finish = deferred();
    try {
      const runtime = scriptedRuntime(async function* () {
        yield { type: "text", delta: "A" };
        yield { type: "text", delta: "B" };
        ready.resolve();
        await finish.promise;
        yield { type: "done", text: "AB" };
      });
      const fixture = await setup(runtime, null, { progressFlushMs: 50 });
      const live: BotEvent[] = [];
      fixture.events.subscribe("bot-1", (event) => live.push(event));
      const runId = await startTestRun(fixture);
      await ready.promise;
      const text = () =>
        live.flatMap((event) => (event.type === "progress" ? [event.delta] : [])).join("");
      expect(text()).toBe("A");
      await vi.advanceTimersByTimeAsync(49);
      expect(text()).toBe("A");
      await vi.advanceTimersByTimeAsync(1);
      expect(text()).toBe("AB");
      finish.resolve();
      await fixture.executor.wait(runId);
      expect(vi.getTimerCount()).toBe(0);
      const terminalCount = live.length;
      await vi.advanceTimersByTimeAsync(1000);
      expect(live).toHaveLength(terminalCount);
      expect(live.at(-1)?.type).toBe("run.completed");
      expect(
        (await fixture.repos.events.listSince("bot-1", 0)).some(
          (event) => event.type === "progress",
        ),
      ).toBe(false);
    } finally {
      finish.resolve();
      vi.useRealTimers();
    }
  });

  it.each(["done", "cancel"] as const)(
    "clears a pending trailing flush when the run ends with %s",
    async (ending) => {
      vi.useFakeTimers({ now: now() });
      const ready = deferred();
      const finish = deferred();
      try {
        const runtime = scriptedRuntime(async function* (_execute, signal) {
          signal.addEventListener("abort", finish.resolve, { once: true });
          yield { type: "text", delta: "A" };
          yield { type: "text", delta: "B" };
          ready.resolve();
          await finish.promise;
          yield { type: "done", text: "AB" };
        });
        const fixture = await setup(runtime, null, { progressFlushMs: 50 });
        const live: BotEvent[] = [];
        fixture.events.subscribe("bot-1", (event) => live.push(event));
        const runId = await startTestRun(fixture);
        await ready.promise;
        if (ending === "cancel") await fixture.executor.stop("bot-1");
        else finish.resolve();
        await fixture.executor.wait(runId);
        const eventCount = live.length;
        await vi.advanceTimersByTimeAsync(6000);
        expect(live).toHaveLength(eventCount);
        expect(live.at(-1)?.type).toBe(ending === "done" ? "run.completed" : "run.cancelled");
        expect(live.filter((event) => event.type === "progress")).toHaveLength(1);
        expect((await fixture.repos.messages.listByBot("bot-1")).at(-1)?.blocks).toEqual([
          { kind: "text", text: "AB" },
        ]);
      } finally {
        finish.resolve();
        vi.useRealTimers();
      }
    },
  );

  it("drains an in-flight timer append before pruning and finalizing", async () => {
    vi.useFakeTimers({ now: now() });
    const ready = deferred();
    const finish = deferred();
    const writing = deferred();
    const releaseWrite = deferred();
    try {
      const runtime = scriptedRuntime(async function* () {
        yield { type: "text", delta: "A" };
        yield { type: "text", delta: "B" };
        ready.resolve();
        await finish.promise;
        yield { type: "done", text: "AB" };
      });
      const fixture = await setup(runtime, null, { progressFlushMs: 50 });
      const append = fixture.repos.events.append.bind(fixture.repos.events);
      vi.spyOn(fixture.repos.events, "append").mockImplementation(async (botId, build) => {
        const event = build(1);
        if (event.type === "progress" && event.delta === "B") {
          writing.resolve();
          await releaseWrite.promise;
        }
        return append(botId, build);
      });
      const live: BotEvent[] = [];
      fixture.events.subscribe("bot-1", (event) => live.push(event));
      const runId = await startTestRun(fixture);
      await ready.promise;
      await vi.advanceTimersByTimeAsync(50);
      await writing.promise;
      finish.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(live.some((event) => event.type === "run.completed")).toBe(false);
      releaseWrite.resolve();
      await fixture.executor.wait(runId);
      expect(live.slice(-3).map((event) => event.type)).toEqual([
        "progress",
        "message.created",
        "run.completed",
      ]);
      expect(
        (await fixture.repos.events.listSince("bot-1", 0)).some(
          (event) => event.type === "progress",
        ),
      ).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      finish.resolve();
      releaseWrite.resolve();
      vi.useRealTimers();
    }
  });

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
    const blocks = (await fixture.repos.messages.listByBot("bot-1")).at(-1)?.blocks;
    expect(blocks?.[0]).toEqual({
      kind: "steps",
      durationMs: 13,
      steps: [
        { callId: "first", label: "Shell", count: 1, status: "complete", durationMs: 4 },
        { callId: "second", label: "Shell", count: 1, status: "error", durationMs: 9 },
        { callId: "unfinished", label: "Shell", count: 1, status: "stopped" },
      ],
    });
    const events = await fixture.events.listSince("bot-1", 0);
    expect(
      events
        .filter((event) => event.type === "tool.completed")
        .map((event) => [event.callId, event.outcome]),
    ).toEqual([
      ["second", "error"],
      ["first", "ok"],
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
      fakeSlots(sharedComputer()),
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
      "steps",
      "text",
      "image",
      "image",
      "image",
    ]);
    const attachments = messages.at(-1)?.blocks.filter((block) => block.kind === "image");
    expect(attachments).toHaveLength(3);
    expect(attachments?.[0]).toEqual({
      kind: "image",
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
    });
    expect(persisted).not.toContain(SHARED_PNG);
    expect(persisted).not.toContain("private-tool-output-fixture");
    const activity = (await fixture.events.listSince("bot-1", 0)).filter(
      (event) => event.type === "tool.called" || event.type === "tool.completed",
    );
    expect(activity[0]).toMatchObject({ type: "tool.called", callId: expect.any(String) });
    expect(activity[1]).toMatchObject({ type: "tool.completed", callId: activity[0]?.callId });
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
        fakeSlots(computer),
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
        fakeSlots(computer),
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
      fakeSlots(sharedComputer()),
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

/** The same fake provider in every slot, for tests indifferent to the bot's type. */
function fakeSlots(computer: Computer): ComputerProviders {
  const provider = fakeProvider(computer);
  return { confidential: provider, cloud: provider, container: provider };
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
  const slots: ComputerProviders = { confidential: provider, cloud: provider, container: provider };
  return { slots, machines, execs };
}

/** A second bot of bot-1's owner, of the same computer type. */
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
    const { repos, deps, executor } = await setup(runtime, fakeSlots(computer), {
      computerType: "container",
    });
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
    expect(await repos.messages.listByBot("bot-1")).toHaveLength(1);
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
    const { repos, deps, executor } = await setup(runtime, fakeSlots(computer), {
      computerType: "container",
    });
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
    const computers = fakeSlots(computer);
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
    expect(reply?.blocks).toEqual([
      {
        kind: "steps",
        steps: [expectedStep("Shell", 12), expectedStep("Shell", 8)],
        durationMs: 20,
      },
      { kind: "text", text: "All finished." },
    ]);

    const events = await repos.events.listSince("bot-1", 0);
    const types = events.map((event) => event.type);
    expect(types).toContain("run.started");
    expect(types).toContain("tool.called");
    expect(types).toContain("computer.status");
    expect(types.at(-1)).toBe("run.completed");
    // Progress deltas are pruned once the durable message exists.
    expect(types).not.toContain("progress");
    // Tool events carry names only — never arguments or results.
    for (const event of events) {
      const serialized = JSON.stringify(event);
      expect(serialized).not.toContain("echo hi");
      expect(serialized).not.toContain("ran:");
    }
  });

  it("boots the computer once and emits status transitions in order", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const computer = fakeComputer(log);
    const computers = fakeSlots(computer);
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
    const { executor, deps } = await setup(runtime, fakeSlots(computer));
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
    const { repos, executor, deps } = await setup(runtime, fakeSlots(computer));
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
    const { repos, executor, deps, boots } = await setup(runtime, fakeSlots(computer), {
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
    expect(messages[1]?.blocks).toEqual([{ kind: "text", text: "partial" }]);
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
    expect(messages[1]?.blocks).toEqual([{ kind: "text", text: "thinking…" }]);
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

  it("routes each bot to its computer type's slot; an empty slot means no computer", async () => {
    // Each bot reaches the provider in its own type's slot, never another slot's.
    for (const computerType of BOT_COMPUTER_TYPES) {
      const logs = {
        confidential: { execs: [] as string[], actions: [] as ComputerAction[][] },
        cloud: { execs: [] as string[], actions: [] as ComputerAction[][] },
        container: { execs: [] as string[], actions: [] as ComputerAction[][] },
      };
      const routed = scriptedRuntime(async function* (executeTool) {
        await executeTool("shell", { command: `echo ${computerType}` });
        yield { type: "done", text: "ok" };
      });
      const a = await setup(
        routed,
        {
          confidential: fakeProvider(fakeComputer(logs.confidential)),
          cloud: fakeProvider(fakeComputer(logs.cloud)),
          container: fakeProvider(fakeComputer(logs.container)),
        },
        { computerType },
      );
      const first = await sendMessage(a.deps, {
        userId: "user-1",
        botId: "bot-1",
        text: "go",
        clientNonce: "n1",
      });
      a.executor.start(first.runId);
      await a.executor.wait(first.runId);
      for (const slot of BOT_COMPUTER_TYPES) {
        expect(logs[slot].execs).toEqual(slot === computerType ? [`echo ${computerType}`] : []);
      }
      expect((await a.repos.runs.findById(first.runId))?.status).toBe("done");
    }

    // A "container" bot with a null container slot runs with no computer at all.
    const results: AgentToolResult[] = [];
    const slotless = scriptedRuntime(async function* (executeTool) {
      results.push(await executeTool("shell", { command: "ls" }));
      yield { type: "done", text: "done" };
    });
    const confidentialComputer = fakeComputer({ execs: [], actions: [] });
    const cloudComputer = fakeComputer({ execs: [], actions: [] });
    const b = await setup(
      slotless,
      {
        confidential: fakeProvider(confidentialComputer),
        cloud: fakeProvider(cloudComputer),
        container: null,
      },
      { computerType: "container" },
    );
    const second = await sendMessage(b.deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    b.executor.start(second.runId);
    await b.executor.wait(second.runId);
    expect(results[0]?.isError).toBe(true);
    // Nothing booted: the other slots' computers stay off and no status was announced.
    expect(await confidentialComputer.status()).toBe("off");
    expect(await cloudComputer.status()).toBe("off");
    const types = (await b.repos.events.listSince("bot-1", 0)).map((event) => event.type);
    expect(types).not.toContain("computer.status");
  });

  it("puts an owner's cloud or container bots on one machine, a screen each", async () => {
    for (const computerType of BOT_COMPUTER_TYPES) {
      const machines = machineProvider();
      const runtime = scriptedRuntime(async function* (executeTool) {
        await executeTool("shell", { command: "ls" });
        yield { type: "done", text: "ok" };
      });
      const { repos, bot, executor, deps } = await setup(runtime, machines.slots, {
        computerType,
      });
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

      if (computerType === "confidential") {
        // A machine per bot, each on its default screen, each booted.
        expect(machines.execs).toEqual([
          { machineId: "bot-1", screenId: null, command: "ls" },
          { machineId: "bot-2", screenId: null, command: "ls" },
        ]);
        expect([...machines.machines.values()].map((machine) => machine.boots)).toEqual([1, 1]);
      } else {
        // The second bot found its owner's machine running: no second boot.
        const machineId = sharedMachineId("user-1", computerType);
        expect(machines.execs).toEqual([
          { machineId, screenId: "bot-1", command: "ls" },
          { machineId, screenId: "bot-2", command: "ls" },
        ]);
        expect([...machines.machines.keys()]).toEqual([machineId]);
        expect(machines.machines.get(machineId)?.boots).toBe(1);
      }
    }
  });

  it("lets two bots of one owner share one boot of their machine", async () => {
    let open: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const machines = machineProvider(() => opened);
    const machineId = sharedMachineId("user-1", "cloud");
    const starts: { botId: string; machineId: string }[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      await executeTool("shell", { command: "ls" });
      yield { type: "done", text: "ok" };
    });
    const { repos, bot, executor, deps } = await setup(runtime, machines.slots, {
      computerType: "cloud",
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
    const { repos, executor, deps, control } = await setup(runtime, fakeSlots(computer));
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
    const { executor, deps } = await setup(runtime, fakeSlots(computer), { ref });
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
    const { events, executor, deps, control } = await setup(runtime, fakeSlots(computer), {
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
    const { repos, executor, deps, control } = await setup(runtime, fakeSlots(computer));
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
    expect(messages[1]?.blocks).toEqual([
      { kind: "steps", steps: [expectedStep("Ask owner", 1)], durationMs: 1 },
      { kind: "text", text: "Thanks." },
    ]);
  });

  it("tells the bot when its owner never came", async () => {
    const log = { execs: [] as string[], actions: [] as ComputerAction[][] };
    const results: AgentToolResult[] = [];
    const runtime = scriptedRuntime(async function* (executeTool) {
      results.push(await executeTool("ask_owner", { reason: "Enter the code." }));
      yield { type: "done", text: "ok" };
    });
    const { executor, deps, control } = await setup(runtime, fakeSlots(fakeComputer(log)), {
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
    const { repos, events, executor, deps } = await setup(runtime, fakeSlots(computer));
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

  it("runs a confidential bot on the private model and records its inference", async () => {
    const standard = trackedRuntime("standard", [{ type: "done", text: "standard" }]);
    const privateModel = trackedRuntime("confidential", [{ type: "done", text: "private" }]);
    const { repos, executor, deps } = await setup(standard.runtime, null, {
      computerType: "confidential",
      privateRuntime: privateModel.runtime,
    });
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
    expect(standard.touched).toEqual([]);
  });

  it("runs cloud and container bots on the standard model, never the private one", async () => {
    for (const computerType of ["cloud", "container"] as const) {
      const standard = trackedRuntime("standard", [{ type: "done", text: "standard" }]);
      const privateModel = trackedRuntime("confidential", [{ type: "done", text: "private" }]);
      const { repos, executor, deps } = await setup(standard.runtime, null, {
        computerType,
        privateRuntime: privateModel.runtime,
      });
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
        blocks: [{ kind: "text", text: "standard" }],
        inference: "standard",
      });
      expect(standard.touched).toContain("run");
      expect(privateModel.touched).toEqual([]);
    }
  });

  it("fails a confidential run on the private model's error, never falling back", async () => {
    const standard = trackedRuntime("standard", [{ type: "done", text: "standard" }]);
    const privateModel = trackedRuntime("standard", [
      { type: "error", message: "No private model connected." },
    ]);
    const { repos, executor, deps } = await setup(standard.runtime, null, {
      computerType: "confidential",
      privateRuntime: privateModel.runtime,
    });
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
    // No reply: only the owner's prompt is in the chat.
    expect((await repos.messages.listByBot("bot-1")).map((m) => m.role)).toEqual(["user"]);
    expect(privateModel.touched).toContain("run");
    expect(standard.touched).toEqual([]);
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
      fakeSlots(fakeComputer({ execs: [], actions: [] })),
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
      fakeSlots(fakeComputer({ execs: [], actions: [] })),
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
      fakeSlots(fakeComputer({ execs: [], actions: [] })),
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
    executor.start(runId);
    await executor.wait(runId);

    expect(request?.tools.map((tool) => tool.name)).toEqual(
      spaceToolDefs().map((tool) => tool.name),
    );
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
      {
        kind: "steps",
        steps: [
          expectedStep("Create space", 1),
          expectedStep("Write page", 1),
          expectedStep("Read page", 1),
          expectedStep("Search pages", 1),
          expectedStep("List spaces", 1),
        ],
        durationMs: 5,
      },
      { kind: "text", text: "Noted." },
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
    const { executor, deps, control } = await setup(runtime, fakeSlots(computer));
    await control.takeOver("bot-1");
    const { runId } = await sendMessage(deps, {
      userId: "user-1",
      botId: "bot-1",
      text: "go",
      clientNonce: "n1",
    });
    executor.start(runId);
    // The owner never hands the desktop back: a space tool must not wait for it.
    await executor.wait(runId);

    expect(request?.tools.map((tool) => tool.name)).toEqual([
      ...spaceToolDefs().map((tool) => tool.name),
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
      fakeSlots(fakeComputer({ execs: [], actions: [] })),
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
    expect(first?.system).toBe(agentInstructions(bot, { computer: true, local: false }));
    expect(
      first?.tools.find((tool) => tool.name === "computer_observe")?.description,
    ).not.toContain('target "local"');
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
    executor.start(sent.runId);
    await executor.wait(sent.runId);
    const second = requests[1];
    expect(second?.prompt).toBe("Thanks.");
    expect(second?.system).toBe(agentInstructions(bot, { computer: true, local: true }));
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
    const harness = await setup(runtime, fakeSlots(computer));
    await seedSchedule(harness.repos, { useComputer: false });
    const runId = await fireAfterChat(harness, "schedule-1");

    const scheduled = requests[1];
    expect(scheduled?.tools.map((tool) => tool.name)).toEqual(
      spaceToolDefs().map((tool) => tool.name),
    );
    expect(scheduled?.system).toBe(
      agentInstructions(harness.bot, { computer: false, local: false }),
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
    const harness = await setup(runtime, fakeSlots(fakeComputer({ execs: [], actions: [] })));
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
    const { repos, bot, executor, deps, control } = await setup(runtime, fakeSlots(computer));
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
      executor.start(runId);
      await executor.wait(runId);
    };

    await run("n1");
    expect(requests[0]?.tools.map((tool) => tool.name)).toEqual(
      spaceToolDefs().map((tool) => tool.name),
    );
    expect(requests[0]?.system).toBe(agentInstructions(bot, { computer: false, local: false }));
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
      }),
    );
    expect(results.map((result) => [result.isError ?? false, toolResultText(result)])).toEqual([
      [false, playbookOf("researcher")],
      [true, "That skill isn't on this bot."],
      [true, "That skill isn't on this bot."],
      [true, expect.stringContaining("Invalid skill_read input")],
    ]);
    expect((await repos.messages.listByBot("bot-1"))[3]?.blocks[0]).toEqual({
      kind: "steps",
      steps: [
        expectedStep("Read skill", 1),
        ...Array.from({ length: 3 }, () => expectedStep("Read skill", 1, "error")),
      ],
      durationMs: 4,
    });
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
    const { repos, bot, executor, deps, control } = await setup(runtime, fakeSlots(computer));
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
      expect(saved).toContain("Read mail");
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
