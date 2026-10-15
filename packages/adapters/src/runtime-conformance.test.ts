import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent, AgentToolResult } from "@hush/core";
import {
  computerToolDefs,
  marketingToolDefs,
  normalizeQuestion,
  questionToolDefs,
  spaceToolDefs,
} from "@hush/core";
import type { ModelMessage, streamText } from "ai";
import { APICallError } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { createGatewayRuntime } from "./gateway-runtime.js";
import { createModelRuntime } from "./model-runtime.js";
import type { ScriptedTurn } from "./scripted-runtime.js";
import { createScriptedRuntime } from "./scripted-runtime.js";

interface ToolCallLog {
  name: string;
  input: unknown;
}

function makeRequest(overrides: Partial<AgentRunRequest> = {}): {
  request: AgentRunRequest;
  calls: ToolCallLog[];
  controller: AbortController;
} {
  const calls: ToolCallLog[] = [];
  const controller = new AbortController();
  const request: AgentRunRequest = {
    runId: "run-1",
    system: "You are a quiet bot.",
    history: [{ role: "user", text: "earlier question" }],
    prompt: "do the thing",
    tools: computerToolDefs({ local: false }),
    async executeTool(name, input) {
      calls.push({ name, input });
      if (name === "shell") {
        return { parts: [{ type: "text", text: "exit code: 0\nstdout:\nhush" }] };
      }
      if (name === "computer_observe") {
        return { parts: [{ type: "image", base64: "aGk=", mediaType: "image/png" }] };
      }
      return { parts: [{ type: "text", text: "ok" }] };
    },
    signal: controller.signal,
    ...overrides,
  };
  return { request, calls, controller };
}

async function collect(runtime: AgentRuntime, request: AgentRunRequest) {
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run(request)) events.push(event);
  return events;
}

function assertToolPairing(events: AgentRuntimeEvent[]): void {
  const pending: string[] = [];
  for (const event of events) {
    if (event.type === "tool.called") pending.push(event.name);
    if (event.type === "tool.completed") {
      expect(pending.pop()).toBe(event.name);
      expect(event.durationMs).toBeGreaterThanOrEqual(0);
    }
  }
  expect(pending).toEqual([]);
}

/** A step ends right before every tool call and before the run is done. */
function assertStepsFinished(events: AgentRuntimeEvent[]): void {
  for (const [index, event] of events.entries()) {
    if (event.type === "tool.called" || event.type === "done") {
      expect(events[index - 1]?.type).toBe("step.finished");
    }
  }
}

describe("scripted runtime", () => {
  it("never claims confidential inference", () => {
    expect(createScriptedRuntime().inference).toBe("standard");
    expect(createScriptedRuntime({ script: [{ kind: "done", text: "ok" }] }).inference).toBe(
      "standard",
    );
  });

  it("runs the default tool-using script in a sane order", async () => {
    const { request, calls } = makeRequest();
    const events = await collect(createScriptedRuntime(), request);

    expect(events[0]?.type).toBe("text");
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    if (done?.type === "done") expect(done.text).toContain("exit code 0");
    const doneIndex = events.findIndex((event) => event.type === "done");
    const firstText = events.findIndex((event) => event.type === "text");
    expect(firstText).toBeGreaterThanOrEqual(0);
    expect(firstText).toBeLessThan(doneIndex);
    assertToolPairing(events);
    assertStepsFinished(events);
    expect(calls.map((call) => call.name)).toEqual(["shell", "computer_observe"]);
    expect(calls[0]?.input).toEqual({ command: "echo hush" });
    // Everything the closing text says was streamed first.
    const streamed = events.flatMap((event) => (event.type === "text" ? [event.delta] : []));
    if (done?.type === "done") expect(streamed.at(-1)).toBe(done.text);
  });

  it("streams two text deltas, ends the step, then is done when no tools are available", async () => {
    const { request, calls } = makeRequest({ tools: [] });
    const events = await collect(createScriptedRuntime(), request);

    expect(events.map((event) => event.type)).toEqual(["text", "text", "step.finished", "done"]);
    expect(calls).toEqual([]);
  });

  it("looks through the spaces, and runs nothing, without a computer", async () => {
    const { request, calls } = makeRequest({ tools: spaceToolDefs() });
    const events = await collect(createScriptedRuntime(), request);

    expect(events.map((event) => event.type)).toEqual([
      "text",
      "step.finished",
      "tool.called",
      "tool.completed",
      "text",
      "step.finished",
      "done",
    ]);
    assertToolPairing(events);
    expect(calls).toEqual([{ name: "spaces_list", input: {} }]);
    const done = events.at(-1);
    if (done?.type === "done") expect(done.text).toContain("No computer is attached");
  });

  it("ignores a request's step budget", async () => {
    const { request, calls } = makeRequest({ maxSteps: 1 });
    const events = await collect(createScriptedRuntime(), request);

    assertToolPairing(events);
    expect(calls.map((call) => call.name)).toEqual(["shell", "computer_observe"]);
    expect(events.at(-1)?.type).toBe("done");
  });

  it("reports no usage and ignores a request's reasoning, having no model", async () => {
    const { request, calls } = makeRequest({ reasoning: "high" });
    const events = await collect(createScriptedRuntime(), request);

    expect(events.some((event) => event.type === "usage")).toBe(false);
    expect(calls.map((call) => call.name)).toEqual(["shell", "computer_observe"]);
    expect(events.at(-1)?.type).toBe("done");
  });

  it("lists the spaces before the computer checks when both are offered", async () => {
    const { request, calls } = makeRequest({
      tools: [...spaceToolDefs(), ...computerToolDefs({ local: false })],
    });
    const events = await collect(createScriptedRuntime(), request);

    assertToolPairing(events);
    expect(calls.map((call) => call.name)).toEqual(["spaces_list", "shell", "computer_observe"]);
    const done = events.at(-1);
    if (done?.type === "done") expect(done.text).toContain("exit code 0");
  });

  it("asks a question when the prompt says ask me, only where ask is offered", async () => {
    const tools = [...spaceToolDefs(), ...questionToolDefs({ enabled: true })];
    const { request, calls } = makeRequest({ prompt: "Could you ASK ME first?", tools });
    const events = await collect(createScriptedRuntime(), request);

    expect(events.map((event) => event.type)).toEqual([
      "text",
      "step.finished",
      "tool.called",
      "tool.completed",
      "step.finished",
      "done",
    ]);
    assertToolPairing(events);
    assertStepsFinished(events);
    expect(events.at(-1)).toEqual({ type: "done", text: "Happy to help.", reason: "end_turn" });
    expect(calls.map((call) => call.name)).toEqual(["ask"]);
    // The demo's question is one the executor would put on screen.
    expect(normalizeQuestion(calls[0]?.input)).toMatchObject({
      ok: true,
      question: { question: "Where should we start?", recommended: 0 },
    });

    // Without the tool (a scheduled run, a sub task), or without the words, the usual run.
    const withoutTool = makeRequest({ prompt: "Ask me first.", tools: spaceToolDefs() });
    await collect(createScriptedRuntime(), withoutTool.request);
    expect(withoutTool.calls.map((call) => call.name)).toEqual(["spaces_list"]);
    const withoutWords = makeRequest({ prompt: "Do the thing.", tools });
    await collect(createScriptedRuntime(), withoutWords.request);
    expect(withoutWords.calls.map((call) => call.name)).toEqual(["spaces_list"]);
  });

  it("ends a replay after a turn-ending tool succeeds, and carries on after a failed one", async () => {
    const script: ScriptedTurn[] = [
      { kind: "text", delta: "Checked the notes. " },
      { kind: "tool", name: "ask", input: { question: "Which?" } },
      { kind: "text", delta: "Picked the first." },
      { kind: "done", text: "Checked the notes. Picked the first." },
    ];
    const tools = [...spaceToolDefs(), ...questionToolDefs({ enabled: true })];
    const asked = makeRequest({ tools });
    const events = await collect(createScriptedRuntime({ script }), asked.request);

    expect(events.map((event) => event.type)).toEqual([
      "text",
      "step.finished",
      "tool.called",
      "tool.completed",
      "step.finished",
      "done",
    ]);
    assertToolPairing(events);
    assertStepsFinished(events);
    expect(events.at(-1)).toEqual({ type: "done", text: "Checked the notes.", reason: "end_turn" });
    expect(asked.calls.map((call) => call.name)).toEqual(["ask"]);

    const refused = makeRequest({
      tools,
      async executeTool() {
        return { parts: [{ type: "text", text: "Pick the default." }], isError: true };
      },
    });
    const carriedOn = await collect(createScriptedRuntime({ script }), refused.request);
    expect(carriedOn.map((event) => event.type)).toEqual([
      "text",
      "step.finished",
      "tool.called",
      "tool.completed",
      "text",
      "step.finished",
      "done",
    ]);
    expect(carriedOn.at(-1)).toEqual({
      type: "done",
      text: "Checked the notes. Picked the first.",
      reason: "end_turn",
    });

    // A tool that doesn't end the turn never stops a replay.
    const notEnding = makeRequest({ tools: spaceToolDefs() });
    const ran = await collect(createScriptedRuntime({ script }), notEnding.request);
    expect(ran.at(-1)).toEqual({
      type: "done",
      text: "Checked the notes. Picked the first.",
      reason: "end_turn",
    });
  });

  it("replays a provided script", async () => {
    const { request } = makeRequest();
    const events = await collect(
      createScriptedRuntime({
        script: [
          { kind: "text", delta: "Hi" },
          { kind: "tool", name: "shell", input: { command: "echo scripted" } },
          { kind: "done", text: "Scripted done." },
        ],
      }),
      request,
    );

    expect(events.map((event) => event.type)).toEqual([
      "text",
      "step.finished",
      "tool.called",
      "tool.completed",
      "step.finished",
      "done",
    ]);
  });

  it("scripted done turns carry a reason, end_turn unless the script sets one", async () => {
    const run = async (script?: ScriptedTurn[]) =>
      (await collect(createScriptedRuntime(script ? { script } : {}), makeRequest().request)).at(
        -1,
      );

    expect(
      await run([
        { kind: "text", delta: "Partial" },
        { kind: "done", text: "Partial", reason: "budget" },
      ]),
    ).toEqual({
      type: "done",
      text: "Partial",
      reason: "budget",
    });
    expect(await run([{ kind: "done", text: "All set." }])).toEqual({
      type: "done",
      text: "All set.",
      reason: "end_turn",
    });
    // The default run ends its own turn too.
    expect(await run()).toMatchObject({ type: "done", reason: "end_turn" });
  });

  it("ends promptly when aborted mid-run", async () => {
    const { request, calls, controller } = makeRequest();
    const abortingRequest: AgentRunRequest = {
      ...request,
      async executeTool(name, input) {
        controller.abort();
        return request.executeTool(name, input);
      },
    };
    const events = await collect(createScriptedRuntime(), abortingRequest);

    expect(calls.map((call) => call.name)).toEqual(["shell"]);
    expect(events.some((event) => event.type === "done")).toBe(false);
    expect(events.at(-1)?.type).toBe("tool.completed");
  });
});

type StreamPart = Record<string, unknown> & { type: string };

interface FakeTool {
  description?: string;
  execute: (
    input: unknown,
    options: { toolCallId: string; messages: ModelMessage[] },
  ) => Promise<AgentToolResult>;
  toModelOutput: (options: {
    toolCallId: string;
    input: unknown;
    output: AgentToolResult;
  }) => unknown;
}

interface CapturedArgs {
  model: {
    modelId: string;
    provider: string;
    config: {
      headers: () => Promise<Record<string, string>> | Record<string, string>;
    };
  };
  system?: string;
  messages?: ModelMessage[];
  tools?: Record<string, FakeTool>;
  abortSignal?: AbortSignal;
  stopWhen?: unknown;
  maxRetries?: number;
  reasoning?: string;
}

function fakeStreamText(parts: (args: CapturedArgs) => AsyncGenerator<StreamPart>): {
  impl: typeof streamText;
  captured: { args?: CapturedArgs };
} {
  const captured: { args?: CapturedArgs } = {};
  const impl = ((args: CapturedArgs) => {
    captured.args = args;
    return { fullStream: parts(args) };
  }) as unknown as typeof streamText;
  return { impl, captured };
}

function gatewayRuntime(impl: typeof streamText) {
  return createGatewayRuntime({
    apiKey: "test-api-key",
    model: "anthropic/claude-sonnet-4.5",
    streamTextImpl: impl,
  });
}

const toolCallOptions = (toolCallId: string) => ({ toolCallId, messages: [] });

describe("gateway runtime", () => {
  it("suppresses SDK warning payloads while a real SDK stream succeeds", async () => {
    const previousLogger = globalThis.AI_SDK_LOG_WARNINGS;
    // Exercise the SDK's default logger path instead of relying on another
    // test or runtime having already disabled it.
    globalThis.AI_SDK_LOG_WARNINGS = undefined;
    const loggedWarning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const loggedConsoleWarning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const loggedError = vi.spyOn(console, "error").mockImplementation(() => {});
    const model = new MockLanguageModelV4({
      doStream: {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({
              type: "stream-start",
              warnings: [
                {
                  type: "unsupported",
                  feature: "image",
                  details: "private-warning-payload-fixture",
                },
              ],
            });
            controller.enqueue({ type: "text-start", id: "text-1" });
            controller.enqueue({ type: "text-delta", id: "text-1", delta: "Ready." });
            controller.enqueue({ type: "text-end", id: "text-1" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            });
            controller.close();
          },
        }),
      },
    });
    try {
      const runtime = createModelRuntime({ model, inference: "standard" });
      const events = await collect(runtime, makeRequest().request);
      expect(events).toEqual([
        { type: "text", delta: "Ready." },
        { type: "usage", contextTokens: 2 },
        { type: "step.finished" },
        { type: "done", text: "Ready.", reason: "end_turn" },
      ]);
      expect(model.doStreamCalls).toHaveLength(1);
      expect(loggedWarning).not.toHaveBeenCalled();
      expect(loggedConsoleWarning).not.toHaveBeenCalled();
      expect(loggedError).not.toHaveBeenCalled();
      expect(JSON.stringify(events)).not.toContain("private-warning-payload-fixture");
    } finally {
      globalThis.AI_SDK_LOG_WARNINGS = previousLogger;
      loggedWarning.mockRestore();
      loggedConsoleWarning.mockRestore();
      loggedError.mockRestore();
    }
  });

  it("never logs content-bearing provider errors through the real SDK", async () => {
    const error = Object.assign(new Error("Provider unavailable"), {
      requestBodyValues: {
        prompt: "private-prompt-fixture",
        tools: [{ output: "private-tool-result-fixture" }],
        image: "data:image/png;base64,cHJpdmF0ZS1waXhlbC1maXh0dXJl",
      },
      responseBody: "private-provider-response-fixture",
      url: "https://provider.invalid/private-fixture",
    });
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw error;
      },
    });
    const loggedError = vi.spyOn(console, "error").mockImplementation(() => {});
    const loggedWarning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const loggedInfo = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const runtime = createModelRuntime({ model, inference: "standard" });
      await expect(collect(runtime, makeRequest().request)).rejects.toBe(error);
      expect(model.doStreamCalls).toHaveLength(1);
      expect(loggedError).not.toHaveBeenCalled();
      expect(loggedWarning).not.toHaveBeenCalled();
      expect(loggedInfo).not.toHaveBeenCalled();
    } finally {
      loggedError.mockRestore();
      loggedWarning.mockRestore();
      loggedInfo.mockRestore();
    }
  });

  it("ends each step without exposing raw reasoning or tool contents", async () => {
    const { impl } = fakeStreamText(async function* () {
      yield { type: "reasoning-delta", id: "r1", text: "private-reasoning-fixture" };
      yield { type: "text-delta", id: "t1", text: "Opening the computer." };
      yield {
        type: "tool-call",
        toolCallId: "first",
        toolName: "shell",
        input: { command: "private-command-fixture" },
      };
      yield { type: "tool-call", toolCallId: "second", toolName: "shell", input: {} };
      yield {
        type: "tool-error",
        toolCallId: "second",
        toolName: "shell",
        error: new Error("private-tool-error-fixture"),
      };
      yield {
        type: "tool-result",
        toolCallId: "first",
        toolName: "shell",
        output: { parts: [{ type: "text", text: "private-result-fixture" }] },
      };
      yield { type: "finish-step" };
      yield { type: "finish-step" };
      yield { type: "text-delta", id: "t2", text: "" };
      yield { type: "text-delta", id: "t2", text: "Here is the screenshot." };
      yield { type: "finish-step" };
      yield { type: "finish", finishReason: "stop" };
    });
    const events = await collect(gatewayRuntime(impl), makeRequest().request);
    // No separators are invented: the executor closes a block at each finished step.
    expect(events.map((event) => (event.type === "text" ? event.delta : event.type))).toEqual([
      "Opening the computer.",
      "tool.called",
      "tool.called",
      "tool.completed",
      "tool.completed",
      "step.finished",
      "step.finished",
      "Here is the screenshot.",
      "step.finished",
      "done",
    ]);
    expect(events.at(-1)).toEqual({
      type: "done",
      text: "Opening the computer.\n\nHere is the screenshot.",
      reason: "end_turn",
    });
    expect(events.filter((event) => event.type === "tool.completed")).toEqual([
      { type: "tool.completed", name: "shell", callId: "second", outcome: "error", durationMs: 0 },
      { type: "tool.completed", name: "shell", callId: "first", outcome: "ok", durationMs: 0 },
    ]);
    expect(JSON.stringify(events)).not.toContain("private-");
  });

  it("reports standard inference", () => {
    const runtime = createGatewayRuntime({
      apiKey: "test-api-key",
      model: "anthropic/claude-sonnet-4.5",
    });
    expect(runtime.inference).toBe("standard");
  });

  it("maps stream parts to runtime events and runs tools through executeTool", async () => {
    const { impl } = fakeStreamText(async function* (args) {
      yield { type: "start" };
      yield { type: "text-delta", id: "t1", text: "Hel" };
      yield { type: "text-delta", id: "t1", text: "lo" };
      yield {
        type: "tool-call",
        toolCallId: "c1",
        toolName: "shell",
        input: { command: "echo hi" },
      };
      const shell = args.tools?.shell as FakeTool;
      const output = await shell.execute({ command: "echo hi" }, toolCallOptions("c1"));
      yield { type: "tool-result", toolCallId: "c1", toolName: "shell", input: {}, output };
      yield { type: "tool-call", toolCallId: "c2", toolName: "read_file", input: { path: "x" } };
      const readFile = args.tools?.read_file as FakeTool;
      const failed = await readFile.execute({ path: "x" }, toolCallOptions("c2"));
      yield {
        type: "tool-result",
        toolCallId: "c2",
        toolName: "read_file",
        input: {},
        output: failed,
      };
      yield { type: "finish", finishReason: "stop" };
    });
    const calls: ToolCallLog[] = [];
    const { request } = makeRequest({
      async executeTool(name, input) {
        calls.push({ name, input });
        if (name === "read_file") {
          return { parts: [{ type: "text", text: "no such file" }], isError: true };
        }
        return { parts: [{ type: "text", text: "exit code: 0" }] };
      },
    });
    const events = await collect(gatewayRuntime(impl), request);

    expect(events).toEqual([
      { type: "text", delta: "Hel" },
      { type: "text", delta: "lo" },
      { type: "tool.called", name: "shell", callId: "c1" },
      {
        type: "tool.completed",
        name: "shell",
        callId: "c1",
        outcome: "ok",
        durationMs: expect.any(Number),
      },
      { type: "tool.called", name: "read_file", callId: "c2" },
      {
        type: "tool.completed",
        name: "read_file",
        callId: "c2",
        outcome: "error",
        durationMs: expect.any(Number),
      },
      { type: "done", text: "Hello", reason: "end_turn" },
    ]);
    expect(calls).toEqual([
      { name: "shell", input: { command: "echo hi" } },
      { name: "read_file", input: { path: "x" } },
    ]);
  });

  it("converts tool results for the model, including images and errors", async () => {
    const { impl, captured } = fakeStreamText(async function* () {
      yield { type: "finish", finishReason: "stop" };
    });
    const { request } = makeRequest();
    await collect(gatewayRuntime(impl), request);

    const shell = captured.args?.tools?.shell as FakeTool;
    expect(
      shell.toModelOutput({
        toolCallId: "c1",
        input: {},
        output: { parts: [{ type: "text", text: "exit code: 0" }] },
      }),
    ).toEqual({ type: "text", value: "exit code: 0" });

    const observe = captured.args?.tools?.computer_observe as FakeTool;
    expect(
      observe.toModelOutput({
        toolCallId: "c2",
        input: {},
        output: { parts: [{ type: "image", base64: "aGk=", mediaType: "image/png" }] },
      }),
    ).toEqual({
      type: "content",
      value: [{ type: "file", mediaType: "image/png", data: { type: "data", data: "aGk=" } }],
    });

    expect(
      shell.toModelOutput({
        toolCallId: "c3",
        input: {},
        output: { parts: [{ type: "text", text: "boom" }], isError: true },
      }),
    ).toEqual({ type: "error-text", value: "boom" });
  });

  it("reports a transient provider failure as retryable instead of throwing", async () => {
    const failures = [
      new APICallError({
        message: "rate limited",
        url: "u",
        requestBodyValues: {},
        statusCode: 429,
      }),
      new APICallError({
        message: "bad gateway",
        url: "u",
        requestBodyValues: {},
        statusCode: 502,
      }),
      new APICallError({
        message: "fetch failed",
        url: "u",
        requestBodyValues: {},
        isRetryable: true,
      }),
    ];
    for (const failure of failures) {
      const { impl } = fakeStreamText(async function* () {
        yield { type: "error", error: failure };
        yield { type: "text-delta", id: "t1", text: "never" };
      });
      expect(await collect(gatewayRuntime(impl), makeRequest().request)).toEqual([
        { type: "error", message: failure.message, retryable: true },
      ]);
    }
    const { impl } = fakeStreamText(async function* () {
      yield {
        type: "error",
        error: new APICallError({
          message: "bad request",
          url: "u",
          requestBodyValues: { prompt: "private-prompt-fixture" },
          statusCode: 400,
          isRetryable: false,
        }),
      };
    });
    await expect(collect(gatewayRuntime(impl), makeRequest().request)).rejects.toThrow(
      "bad request",
    );
  });

  it("reports the real gateway's transient failures as retryable, and throws the rest", async () => {
    // The gateway provider wraps every failure in its own error class rather
    // than APICallError, so this drives it end to end over a fake fetch.
    const gatewayFailing = (respond: () => Response | Promise<Response>) => {
      const urls: string[] = [];
      const runtime = createGatewayRuntime({
        apiKey: "test-api-key",
        model: "xiaomi/mimo-v2.6-pro",
        fetchImpl: (async (input: Parameters<typeof fetch>[0]) => {
          urls.push(String(input));
          return respond();
        }) as typeof fetch,
      });
      return { runtime, urls };
    };
    const failure = (status: number, type: string) => () =>
      Response.json({ error: { message: `gateway ${status}`, type } }, { status });

    for (const respond of [
      failure(429, "rate_limit_exceeded"),
      failure(500, "internal_server_error"),
      failure(503, "internal_server_error"),
      () => Promise.reject(new TypeError("fetch failed")),
    ]) {
      const { runtime, urls } = gatewayFailing(respond);
      const events = await collect(runtime, makeRequest().request);
      expect(events).toEqual([{ type: "error", message: expect.any(String), retryable: true }]);
      expect(urls).toHaveLength(1);
      expect(urls[0]?.startsWith("https://ai-gateway.vercel.sh/")).toBe(true);
    }
    for (const respond of [
      failure(400, "invalid_request_error"),
      failure(401, "authentication_error"),
      failure(404, "model_not_found"),
    ]) {
      await expect(
        collect(gatewayFailing(respond).runtime, makeRequest().request),
      ).rejects.toThrow();
    }
  });

  it("passes the api key, model id, prompt and abort signal through", async () => {
    const { impl, captured } = fakeStreamText(async function* () {
      yield { type: "finish", finishReason: "stop" };
    });
    const { request } = makeRequest();
    await collect(gatewayRuntime(impl), request);

    const args = captured.args;
    expect(args?.model.modelId).toBe("anthropic/claude-sonnet-4.5");
    const headers = await args?.model.config.headers();
    expect(headers?.authorization).toBe("Bearer test-api-key");
    expect(args?.abortSignal).toBe(request.signal);
    expect(args?.system).toBe(request.system);
    // The executor owns retries: the SDK never calls the provider twice on its own.
    expect(args?.maxRetries).toBe(0);
    expect(typeof args?.stopWhen).toBe("function");
    expect(args?.messages).toEqual([
      { role: "user", content: "earlier question" },
      { role: "user", content: "do the thing" },
    ]);
    expect(Object.keys(args?.tools ?? {})).toEqual(
      computerToolDefs({ local: false }).map((def) => def.name),
    );
  });

  it("stops at the runtime's step budget unless the request sets its own", async () => {
    const { impl, captured } = fakeStreamText(async function* () {
      yield { type: "finish", finishReason: "stop" };
    });
    /** Whether the captured stop condition ends the loop after `count` steps. */
    const stopsAfter = (count: number): boolean => {
      const stopWhen = captured.args?.stopWhen as (options: { steps: unknown[] }) => boolean;
      return stopWhen({ steps: Array.from({ length: count }) });
    };

    await collect(gatewayRuntime(impl), makeRequest().request);
    expect([stopsAfter(39), stopsAfter(40)]).toEqual([false, true]);

    await collect(gatewayRuntime(impl), makeRequest({ maxSteps: 12 }).request);
    expect([stopsAfter(11), stopsAfter(12), stopsAfter(40)]).toEqual([false, true, false]);

    // The done reason counts against the same budget: twelve tool steps exhaust a request's
    // twelve, never the runtime's forty.
    const { impl: budgetImpl } = fakeStreamText(async function* () {
      for (let step = 0; step < 12; step += 1) yield { type: "finish-step" };
      yield { type: "finish", finishReason: "tool-calls" };
    });
    const doneReasonOf = async (request: AgentRunRequest) => {
      const done = (await collect(gatewayRuntime(budgetImpl), request)).at(-1);
      return done?.type === "done" ? done.reason : undefined;
    };
    expect(await doneReasonOf(makeRequest({ maxSteps: 12 }).request)).toBe("budget");
    expect(await doneReasonOf(makeRequest().request)).toBe("other");
  });

  it("reports why the loop ended: end_turn, budget, length, other", async () => {
    /** The done event of a run whose stream finishes `steps` steps, then the loop with `finishReason`. */
    const doneAfter = async (steps: number, finishReason: string, maxSteps?: number) => {
      const { impl } = fakeStreamText(async function* () {
        yield { type: "text-delta", id: "t1", text: "Partial work." };
        for (let step = 0; step < steps; step += 1) yield { type: "finish-step" };
        yield { type: "finish", finishReason };
      });
      const request = makeRequest(maxSteps === undefined ? {} : { maxSteps }).request;
      return (await collect(gatewayRuntime(impl), request)).at(-1);
    };

    // The budget cut the loop off mid tool use: the last step asked for more tools.
    expect(await doneAfter(3, "tool-calls", 3)).toEqual({
      type: "done",
      text: "Partial work.",
      reason: "budget",
    });
    expect(await doneAfter(1, "stop", 3)).toMatchObject({ reason: "end_turn" });
    expect(await doneAfter(1, "length", 3)).toMatchObject({ reason: "length" });
    expect(await doneAfter(1, "content-filter", 3)).toMatchObject({ reason: "other" });
    expect(await doneAfter(1, "error", 3)).toMatchObject({ reason: "other" });
    // Tool calls under the budget are not a budget stop.
    expect(await doneAfter(1, "tool-calls", 3)).toMatchObject({ reason: "other" });
  });

  it("a turn-ending tool's success ends the turn even at the budget", async () => {
    const tools = [...spaceToolDefs(), ...questionToolDefs({ enabled: true })];
    const doneAfterAsk = async (isError: boolean) => {
      const { impl } = fakeStreamText(async function* () {
        yield { type: "text-delta", id: "t1", text: "Checked the notes." };
        yield { type: "tool-call", toolCallId: "q1", toolName: "ask", input: {} };
        yield {
          type: "tool-result",
          toolCallId: "q1",
          toolName: "ask",
          output: { parts: [{ type: "text", text: "noted" }], ...(isError ? { isError } : {}) },
        };
        yield { type: "finish-step" };
        yield { type: "finish", finishReason: "tool-calls" };
      });
      return (await collect(gatewayRuntime(impl), makeRequest({ tools, maxSteps: 1 }).request)).at(
        -1,
      );
    };

    expect(await doneAfterAsk(false)).toEqual({
      type: "done",
      text: "Checked the notes.",
      reason: "end_turn",
    });
    // A refused ask ends nothing: the budget did.
    expect(await doneAfterAsk(true)).toMatchObject({ reason: "budget" });
  });

  it("asks for the request's reasoning only when it sets one", async () => {
    const { impl, captured } = fakeStreamText(async function* () {
      yield { type: "finish", finishReason: "stop" };
    });
    await collect(gatewayRuntime(impl), makeRequest().request);
    expect(captured.args).not.toHaveProperty("reasoning");

    for (const reasoning of ["low", "medium", "high"] as const) {
      await collect(gatewayRuntime(impl), makeRequest({ reasoning }).request);
      expect(captured.args?.reasoning).toBe(reasoning);
    }
  });

  it("reports each step's context tokens before the step ends, never its contents", async () => {
    const { impl } = fakeStreamText(async function* () {
      yield { type: "text-delta", id: "t1", text: "Looking." };
      yield {
        type: "finish-step",
        usage: { inputTokens: 1200, outputTokens: 34, totalTokens: 1234 },
        response: { id: "private-response-fixture" },
      };
      // Unknown on both sides: nothing to report.
      yield { type: "finish-step", usage: { inputTokens: undefined, outputTokens: undefined } };
      yield { type: "finish-step" };
      // One side known is still a count.
      yield { type: "finish-step", usage: { inputTokens: 1500, outputTokens: undefined } };
      yield { type: "finish-step", usage: { inputTokens: -1, outputTokens: 1.5 } };
      yield { type: "finish", finishReason: "stop" };
    });
    const events = await collect(gatewayRuntime(impl), makeRequest().request);

    expect(events).toEqual([
      { type: "text", delta: "Looking." },
      { type: "usage", contextTokens: 1234 },
      { type: "step.finished" },
      { type: "step.finished" },
      { type: "step.finished" },
      { type: "usage", contextTokens: 1500 },
      { type: "step.finished" },
      { type: "step.finished" },
      { type: "done", text: "Looking.", reason: "end_turn" },
    ]);
    expect(JSON.stringify(events)).not.toContain("private-");
  });

  it("passes reasoning to the model and reports usage through the real SDK", async () => {
    const usage = {
      inputTokens: { total: 900, noCache: 900, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 100, text: 80, reasoning: 20 },
    };
    const model = new MockLanguageModelV4({
      doStream: {
        stream: convertArrayToReadableStream([
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Done." },
          { type: "text-end", id: "t1" },
          { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
        ]),
      },
    });
    const runtime = createModelRuntime({ model, inference: "standard" });
    const events = await collect(runtime, makeRequest({ reasoning: "high" }).request);

    expect(model.doStreamCalls[0]?.reasoning).toBe("high");
    expect(events).toEqual([
      { type: "text", delta: "Done." },
      { type: "usage", contextTokens: 1000 },
      { type: "step.finished" },
      { type: "done", text: "Done.", reason: "end_turn" },
    ]);
    assertStepsFinished(events);
  });

  it("also stops after a step in which a turn-ending tool succeeded", async () => {
    const { impl, captured } = fakeStreamText(async function* () {
      yield { type: "finish", finishReason: "stop" };
    });
    const tools = [...computerToolDefs({ local: false }), ...questionToolDefs({ enabled: true })];
    await collect(gatewayRuntime(impl), makeRequest({ tools, maxSteps: 3 }).request);

    type Step = { toolResults: { toolName: string; output: AgentToolResult }[] };
    const conditions = captured.args?.stopWhen as ((options: { steps: Step[] }) => boolean)[];
    const stops = (steps: Step[]): boolean => conditions.some((stop) => stop({ steps }));
    const step = (toolName: string, isError?: boolean): Step => ({
      toolResults: [
        {
          toolName,
          output: { parts: [{ type: "text", text: "ok" }], ...(isError ? { isError } : {}) },
        },
      ],
    });
    const idle: Step = { toolResults: [] };

    expect(stops([step("ask")])).toBe(true);
    expect(stops([step("shell"), step("ask")])).toBe(true);
    // A failed ask lets the model carry on, as its error tells it to.
    expect(stops([step("ask", true)])).toBe(false);
    expect(stops([step("shell")])).toBe(false);
    // Only the latest step counts, and the step budget still holds.
    expect(stops([step("ask"), idle])).toBe(false);
    expect(stops([idle, idle, idle])).toBe(true);
  });

  it.each([
    {
      toolName: "ask",
      definitions: questionToolDefs({ enabled: true }),
      input: { question: "Which?", options: [{ label: "This" }, { label: "That" }] },
    },
    {
      toolName: "present_marketing",
      definitions: marketingToolDefs({ enabled: true }),
      input: {
        intro: "I drafted the brief from your site.",
        card: {
          type: "brief",
          product: "Fictional planner",
          audience: "Garden clubs",
          promise: "Plan weekly tasks",
          facts: [],
          voice: "Clear",
          constraints: [],
          assumptions: ["Weekly planning is useful"],
        },
      },
    },
  ])(
    "ends the reply at $toolName through the real SDK",
    async ({ toolName, definitions, input }) => {
      const usage = {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      };
      const reply = (isError: boolean) => {
        const model = new MockLanguageModelV4({
          doStream: [
            {
              stream: convertArrayToReadableStream([
                { type: "text-start", id: "t1" },
                { type: "text-delta", id: "t1", delta: "Checked the notes." },
                { type: "text-end", id: "t1" },
                {
                  type: "tool-call",
                  toolCallId: "q1",
                  toolName,
                  input: JSON.stringify(input),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: "tool_calls" },
                  usage,
                },
              ]),
            },
            {
              stream: convertArrayToReadableStream([
                { type: "text-start", id: "t2" },
                { type: "text-delta", id: "t2", delta: "Went with this." },
                { type: "text-end", id: "t2" },
                { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
              ]),
            },
          ],
        });
        const { request, calls } = makeRequest({
          tools: [...spaceToolDefs(), ...definitions],
          async executeTool(name, input) {
            calls.push({ name, input });
            return { parts: [{ type: "text", text: "noted" }], ...(isError ? { isError } : {}) };
          },
        });
        return { model, request, calls };
      };

      const asked = reply(false);
      const events = await collect(
        createModelRuntime({ model: asked.model, inference: "standard" }),
        asked.request,
      );
      expect(asked.model.doStreamCalls).toHaveLength(1);
      expect(asked.calls.map((call) => call.name)).toEqual([toolName]);
      assertToolPairing(events);
      expect(events.at(-1)).toEqual({
        type: "done",
        text: "Checked the notes.",
        reason: "end_turn",
      });

      const refused = reply(true);
      const carriedOn = await collect(
        createModelRuntime({ model: refused.model, inference: "standard" }),
        refused.request,
      );
      expect(refused.model.doStreamCalls).toHaveLength(2);
      expect(carriedOn.at(-1)).toEqual({
        type: "done",
        text: "Checked the notes.\n\nWent with this.",
        reason: "end_turn",
      });
    },
  );

  it("ends quietly on an abort part", async () => {
    const { impl } = fakeStreamText(async function* () {
      yield { type: "text-delta", id: "t1", text: "partial" };
      yield { type: "abort" };
      yield { type: "finish", finishReason: "stop" };
    });
    const { request } = makeRequest();
    const events = await collect(gatewayRuntime(impl), request);

    expect(events).toEqual([{ type: "text", delta: "partial" }]);
  });

  it("ends quietly when the stream throws after the signal aborts", async () => {
    const { request, controller } = makeRequest();
    const { impl } = fakeStreamText(async function* () {
      yield { type: "text-delta", id: "t1", text: "partial" };
      controller.abort();
      throw new Error("aborted underneath");
    });
    const events = await collect(gatewayRuntime(impl), request);

    expect(events).toEqual([{ type: "text", delta: "partial" }]);
  });

  it("throws stream errors out of the iterable", async () => {
    const { impl } = fakeStreamText(async function* () {
      yield { type: "error", error: new Error("bang") };
    });
    const { request } = makeRequest();

    await expect(collect(gatewayRuntime(impl), request)).rejects.toThrow("bang");
  });
});
