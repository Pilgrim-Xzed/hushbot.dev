import type * as Adapters from "@hush/adapters";
import { createNearRuntime, NEAR_AI_BASE_URL } from "@hush/adapters";
import type { AgentRunRequest, AgentRuntimeEvent } from "@hush/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAgentRuntime, resolveComputerIdleMs, resolveComputerProvider } from "./runtime.js";

// Records what the composition root hands the NEAR adapter; the real one
// still runs (it fetches nothing at construction).
vi.mock("@hush/adapters", async (importOriginal) => {
  const actual = await importOriginal<typeof Adapters>();
  return { ...actual, createNearRuntime: vi.fn(actual.createNearRuntime) };
});

const DAYTONA_ENV = {
  HUSH_COMPUTER_CLOUD: "daytona",
  DAYTONA_API_KEY: "test-daytona-key",
  DAYTONA_CONTROL_SECRET: "test-control-secret",
} satisfies NodeJS.ProcessEnv;

describe("resolveComputerProvider", () => {
  it("serves the Confidential machines from Daytona and marks its credentials secret", () => {
    const resolved = resolveComputerProvider({ ...DAYTONA_ENV, DAYTONA_AUTO_STOP_MINUTES: "45" });
    expect(resolved.provider?.kind).toBe("daytona");
    expect(resolved.secrets).toEqual(["test-daytona-key", "test-control-secret"]);
  });

  it.each(["DAYTONA_OTEL_ENABLED", "DAYTONA_EXPERIMENTAL_OTEL_ENABLED"])(
    "refuses %s=true",
    (name) => {
      expect(() => resolveComputerProvider({ ...DAYTONA_ENV, [name]: "true" })).toThrow(
        `refuses ${name}=true`,
      );
    },
  );

  it("names a missing Daytona variable", () => {
    const env = { ...DAYTONA_ENV, DAYTONA_CONTROL_SECRET: "" };
    expect(() => resolveComputerProvider(env)).toThrow(
      /^HUSH_COMPUTER_CLOUD=daytona requires DAYTONA_CONTROL_SECRET to be set$/,
    );
  });

  it.each(["0", "-5", "1.5", "soon"])("rejects DAYTONA_AUTO_STOP_MINUTES=%s", (value) => {
    expect(() =>
      resolveComputerProvider({ ...DAYTONA_ENV, DAYTONA_AUTO_STOP_MINUTES: value }),
    ).toThrow("DAYTONA_AUTO_STOP_MINUTES must be a whole number of minutes");
  });

  it("rejects an unknown cloud backend", () => {
    expect(() => resolveComputerProvider({ HUSH_COMPUTER_CLOUD: "lambda" })).toThrow(
      'expected "e2b", "daytona" or "none"',
    );
  });

  it("serves them from E2B and marks its credentials secret", () => {
    const resolved = resolveComputerProvider({
      HUSH_COMPUTER_CLOUD: "e2b",
      E2B_API_KEY: "test-e2b-key",
      E2B_CONTROL_SECRET: "test-control-secret",
    });
    expect(resolved.provider?.kind).toBe("e2b");
    expect(resolved.secrets).toEqual(["test-e2b-key", "test-control-secret"]);
  });

  it.each(["", "none"])("leaves them off for HUSH_COMPUTER_CLOUD=%j", (mode) => {
    expect(resolveComputerProvider({ HUSH_COMPUTER_CLOUD: mode })).toEqual({
      provider: null,
      secrets: [],
    });
  });

  it("ignores the retired HUSH_COMPUTER and HUSH_COMPUTER_CONFIDENTIAL", () => {
    const retired = { HUSH_COMPUTER: "microsandbox", HUSH_COMPUTER_CONFIDENTIAL: "tinfoil" };
    expect(resolveComputerProvider(retired).provider).toBeNull();
    expect(resolveComputerProvider({ ...DAYTONA_ENV, ...retired }).provider?.kind).toBe("daytona");
  });
});

describe("resolveAgentRuntime", () => {
  const NEAR_KEY = "test-near-key";

  beforeEach(() => {
    vi.mocked(createNearRuntime).mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps every bot offline in scripted mode", () => {
    const resolved = resolveAgentRuntime({
      HUSH_AGENT_RUNTIME: "scripted",
      NEAR_AI_API_KEY: NEAR_KEY,
    });
    expect(resolved).toMatchObject({ model: "scripted", secrets: [] });
    expect(resolved?.runtime.inference).toBe("standard");
    expect(createNearRuntime).not.toHaveBeenCalled();
  });

  it.each([{}, { AI_GATEWAY_API_KEY: "test-gateway-key" }])(
    "serves a private-only NEAR model whenever its key is set (%j)",
    (env) => {
      const resolved = resolveAgentRuntime({
        ...env,
        NEAR_AI_API_KEY: NEAR_KEY,
        NEAR_AI_MODEL: "example/model",
      });
      expect(resolved?.model).toBe("example/model");
      expect(resolved?.secrets).toEqual([NEAR_KEY]);
      expect(createNearRuntime).toHaveBeenCalledExactlyOnceWith({
        apiKey: NEAR_KEY,
        model: "example/model",
        privateOnly: true,
      });
    },
  );

  it("claims no confidential inference before the model is confirmed", () => {
    // NEAR AI turns confidential only after its model lookup confirms TEE
    // serving on the first run (covered in the adapters' runtime tests).
    expect(resolveAgentRuntime({ NEAR_AI_API_KEY: NEAR_KEY })?.runtime.inference).toBe("standard");
  });

  it.each([{}, { AI_GATEWAY_API_KEY: "test-gateway-key" }])(
    "leaves bots without a model when no NEAR key is set (%j)",
    (env) => {
      expect(resolveAgentRuntime(env)).toBeNull();
    },
  );

  it.each(["gateway", "near", "other"])("rejects HUSH_AGENT_RUNTIME=%s", (mode) => {
    expect(() =>
      resolveAgentRuntime({ HUSH_AGENT_RUNTIME: mode, NEAR_AI_API_KEY: NEAR_KEY }),
    ).toThrow('expected "scripted" or empty');
  });

  it("refuses a model NEAR doesn't serve privately, without reaching it", async () => {
    const lookups: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Parameters<typeof fetch>[0]) => {
        lookups.push(String(input));
        return Response.json({ metadata: { attestationSupported: false } });
      }),
    );
    const resolved = resolveAgentRuntime({
      NEAR_AI_API_KEY: NEAR_KEY,
      NEAR_AI_MODEL: "example/model",
    });
    if (!resolved) throw new Error("expected a private runtime");
    // Construction stays offline and claims nothing.
    expect(resolved.runtime.inference).toBe("standard");
    expect(lookups).toEqual([]);

    const request: AgentRunRequest = {
      runId: "run-1",
      system: "",
      history: [],
      prompt: "Hello.",
      tools: [],
      executeTool: async () => ({ parts: [], isError: true }),
      signal: new AbortController().signal,
    };
    const events: AgentRuntimeEvent[] = [];
    for await (const event of resolved.runtime.run(request)) events.push(event);
    expect(events).toEqual([
      {
        type: "error",
        message: "The configured model isn't private, so Confidential bots can't use it.",
      },
    ]);
    // Only the public metadata lookup went out; the model itself was never called.
    expect(lookups).toEqual([`${NEAR_AI_BASE_URL}/model/example%2Fmodel`]);
    expect(resolved.runtime.inference).toBe("standard");
  });
});

describe("resolveComputerIdleMs", () => {
  it("stops idle computers after 30 minutes unless configured", () => {
    expect(resolveComputerIdleMs({})).toBe(30 * 60_000);
    expect(resolveComputerIdleMs({ HUSH_COMPUTER_IDLE_MINUTES: "" })).toBe(30 * 60_000);
    expect(resolveComputerIdleMs({ HUSH_COMPUTER_IDLE_MINUTES: "45" })).toBe(45 * 60_000);
  });

  it("never stops one at 0", () => {
    expect(resolveComputerIdleMs({ HUSH_COMPUTER_IDLE_MINUTES: "0" })).toBe(0);
  });

  it.each(["-5", "1.5", "soon"])("rejects HUSH_COMPUTER_IDLE_MINUTES=%s", (value) => {
    expect(() => resolveComputerIdleMs({ HUSH_COMPUTER_IDLE_MINUTES: value })).toThrow(
      "HUSH_COMPUTER_IDLE_MINUTES must be a whole number of minutes, 0 or more",
    );
  });
});
