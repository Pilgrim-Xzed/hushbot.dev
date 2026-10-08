import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type * as Adapters from "@hush/adapters";
import {
  createMicrosandboxComputerProvider,
  createNearRuntime,
  NEAR_AI_BASE_URL,
} from "@hush/adapters";
import type { AgentRunRequest, AgentRuntimeEvent } from "@hush/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveAgentRuntime,
  resolveComputerIdleMs,
  resolveComputerProviders,
  resolvePrivateRuntime,
} from "./runtime.js";

// Records what the composition root hands the microsandbox and NEAR adapters;
// the real ones still run (neither spawns nor fetches anything at construction).
vi.mock("@hush/adapters", async (importOriginal) => {
  const actual = await importOriginal<typeof Adapters>();
  return {
    ...actual,
    createMicrosandboxComputerProvider: vi.fn(actual.createMicrosandboxComputerProvider),
    createNearRuntime: vi.fn(actual.createNearRuntime),
  };
});

const NO_PRIVATE_MODEL = { privateModel: false };

const DAYTONA_ENV = {
  HUSH_COMPUTER_CLOUD: "daytona",
  DAYTONA_API_KEY: "test-daytona-key",
  DAYTONA_CONTROL_SECRET: "test-control-secret",
} satisfies NodeJS.ProcessEnv;

describe("resolveComputerProviders cloud slot", () => {
  it("serves the cloud slot from Daytona and marks its credentials secret", () => {
    const resolved = resolveComputerProviders(
      { ...DAYTONA_ENV, DAYTONA_AUTO_STOP_MINUTES: "45" },
      NO_PRIVATE_MODEL,
    );
    expect(resolved.providers?.cloud?.kind).toBe("daytona");
    expect(resolved.secrets).toEqual(["test-daytona-key", "test-control-secret"]);
  });

  it.each(["DAYTONA_OTEL_ENABLED", "DAYTONA_EXPERIMENTAL_OTEL_ENABLED"])(
    "refuses %s=true",
    (name) => {
      expect(() =>
        resolveComputerProviders({ ...DAYTONA_ENV, [name]: "true" }, NO_PRIVATE_MODEL),
      ).toThrow(`refuses ${name}=true`);
    },
  );

  it("names a missing Daytona variable", () => {
    const env = { ...DAYTONA_ENV, DAYTONA_CONTROL_SECRET: "" };
    expect(() => resolveComputerProviders(env, NO_PRIVATE_MODEL)).toThrow(
      /^HUSH_COMPUTER_CLOUD=daytona requires DAYTONA_CONTROL_SECRET to be set$/,
    );
  });

  it.each(["0", "-5", "1.5", "soon"])("rejects DAYTONA_AUTO_STOP_MINUTES=%s", (value) => {
    expect(() =>
      resolveComputerProviders(
        { ...DAYTONA_ENV, DAYTONA_AUTO_STOP_MINUTES: value },
        NO_PRIVATE_MODEL,
      ),
    ).toThrow("DAYTONA_AUTO_STOP_MINUTES must be a whole number of minutes");
  });

  it("rejects an unknown cloud backend", () => {
    expect(() =>
      resolveComputerProviders({ HUSH_COMPUTER_CLOUD: "lambda" }, NO_PRIVATE_MODEL),
    ).toThrow('expected "e2b", "daytona" or "none"');
  });
});

describe("resolveComputerProviders container slot", () => {
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "hush-runtime-"));
    vi.mocked(createMicrosandboxComputerProvider).mockClear();
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  /** A stand-in msb binary; nothing runs it at construction. */
  function fakeBinary(file: string, mode = 0o755): string {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "#!/bin/sh\nexit 1\n");
    chmodSync(file, mode);
    return file;
  }

  /** Sees no real msb install: an empty home and PATH under the scratch dir. */
  function isolated(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return {
      HOME: path.join(scratch, "home"),
      PATH: path.join(scratch, "bin"),
      HUSH_COMPUTER: "microsandbox",
      ...extra,
    };
  }

  it("serves the slot from microsandbox with HUSH_MSB_PATH, the image and the data dir", () => {
    const msbPath = fakeBinary(path.join(scratch, "tools", "msb"));
    const dataDir = path.join(scratch, "data");
    const resolved = resolveComputerProviders(
      isolated({
        HUSH_MSB_PATH: msbPath,
        HUSH_COMPUTER_IMAGE: "hush/computer:test",
        DATA_DIR: dataDir,
      }),
      NO_PRIVATE_MODEL,
    );
    expect(resolved.providers?.container?.kind).toBe("microsandbox");
    expect(resolved.secrets).toEqual([]);
    expect(createMicrosandboxComputerProvider).toHaveBeenCalledExactlyOnceWith({
      image: "hush/computer:test",
      dataDir,
      msbPath,
    });
  });

  it("finds msb in ~/.microsandbox/bin before PATH", () => {
    const installed = fakeBinary(path.join(scratch, "home", ".microsandbox", "bin", "msb"));
    fakeBinary(path.join(scratch, "bin", "msb"));
    resolveComputerProviders(isolated({}), NO_PRIVATE_MODEL);
    expect(createMicrosandboxComputerProvider).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ image: "hush/computer:local", msbPath: installed }),
    );
  });

  it("falls back to msb on PATH", () => {
    const onPath = fakeBinary(path.join(scratch, "bin", "msb"));
    resolveComputerProviders(isolated({}), NO_PRIVATE_MODEL);
    expect(createMicrosandboxComputerProvider).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ msbPath: onPath }),
    );
  });

  it("refuses to start when msb is not installed", () => {
    fakeBinary(path.join(scratch, "bin", "msb"), 0o644);
    expect(() => resolveComputerProviders(isolated({}), NO_PRIVATE_MODEL)).toThrow(
      /^HUSH_COMPUTER=microsandbox requires msb, .* set HUSH_MSB_PATH/,
    );
    expect(createMicrosandboxComputerProvider).not.toHaveBeenCalled();
  });

  it("refuses a HUSH_MSB_PATH that is not an executable file, without echoing it", () => {
    const candidates = [
      path.join(scratch, "missing", "msb"),
      fakeBinary(path.join(scratch, "plain", "msb"), 0o644),
      scratch,
    ];
    for (const candidate of candidates) {
      expect(() =>
        resolveComputerProviders(isolated({ HUSH_MSB_PATH: candidate }), NO_PRIVATE_MODEL),
      ).toThrow(/^HUSH_MSB_PATH must point to the msb binary$/);
    }
    expect(createMicrosandboxComputerProvider).not.toHaveBeenCalled();
  });

  it("serves the slot from Docker when HUSH_COMPUTER=docker", () => {
    const resolved = resolveComputerProviders({ HUSH_COMPUTER: "docker" }, NO_PRIVATE_MODEL);
    expect(resolved.providers?.container?.kind).toBe("docker");
    expect(createMicrosandboxComputerProvider).not.toHaveBeenCalled();
  });

  it.each(["", "none"])("leaves the slot off for HUSH_COMPUTER=%j", (mode) => {
    expect(
      resolveComputerProviders({ HUSH_COMPUTER: mode }, NO_PRIVATE_MODEL).providers,
    ).toBeNull();
  });

  it("rejects an unknown container backend", () => {
    expect(() => resolveComputerProviders({ HUSH_COMPUTER: "podman" }, NO_PRIVATE_MODEL)).toThrow(
      'Unknown HUSH_COMPUTER value "podman" (expected "docker", "microsandbox" or "none")',
    );
  });
});

describe("resolveAgentRuntime inference", () => {
  it("claims confidential inference for no runtime before a model is confirmed", () => {
    // NEAR AI turns confidential only after its model lookup confirms TEE
    // serving on the first run (covered in the adapters' runtime tests).
    const near = resolveAgentRuntime({ HUSH_AGENT_RUNTIME: "near", NEAR_AI_API_KEY: "test-key" });
    expect(near?.runtime.inference).toBe("standard");
    const gateway = resolveAgentRuntime({ AI_GATEWAY_API_KEY: "test-key" });
    expect(gateway?.runtime.inference).toBe("standard");
    const scripted = resolveAgentRuntime({ HUSH_AGENT_RUNTIME: "scripted" });
    expect(scripted?.runtime.inference).toBe("standard");
  });
});

describe("resolveComputerProviders confidential slot", () => {
  const CLOUD_ENVS = {
    e2b: {
      HUSH_COMPUTER_CLOUD: "e2b",
      E2B_API_KEY: "test-e2b-key",
      E2B_CONTROL_SECRET: "test-control-secret",
    },
    daytona: DAYTONA_ENV,
  } satisfies Record<string, NodeJS.ProcessEnv>;

  it.each(["e2b", "daytona"] as const)(
    "serves Confidential bots from the %s cloud provider itself with a private model",
    (kind) => {
      const resolved = resolveComputerProviders(CLOUD_ENVS[kind], { privateModel: true });
      expect(resolved.providers?.cloud?.kind).toBe(kind);
      expect(resolved.providers?.confidential).toBe(resolved.providers?.cloud);
      // The shared provider's credentials are listed once.
      expect(resolved.secrets).toEqual([...new Set(resolved.secrets)]);
      expect(resolved.secrets).toHaveLength(2);
    },
  );

  it("leaves the slot off without a private model", () => {
    const resolved = resolveComputerProviders(DAYTONA_ENV, NO_PRIVATE_MODEL);
    expect(resolved.providers?.cloud?.kind).toBe("daytona");
    expect(resolved.providers?.confidential).toBeNull();
    expect(resolved.secrets).toEqual(["test-daytona-key", "test-control-secret"]);
  });

  it("leaves the slot off without a cloud backend", () => {
    expect(resolveComputerProviders({}, { privateModel: true }).providers).toBeNull();
  });

  it("ignores the retired HUSH_COMPUTER_CONFIDENTIAL", () => {
    const env = { ...DAYTONA_ENV, HUSH_COMPUTER_CONFIDENTIAL: "tinfoil" };
    for (const privateModel of [true, false]) {
      const { providers } = resolveComputerProviders(env, { privateModel });
      expect(providers?.confidential).toBe(privateModel ? providers?.cloud : null);
    }
    const alone = { HUSH_COMPUTER_CONFIDENTIAL: "tinfoil" };
    expect(resolveComputerProviders(alone, { privateModel: true }).providers).toBeNull();
  });
});

describe("resolvePrivateRuntime", () => {
  const NEAR_KEY = "test-near-key";
  const GATEWAY_KEY = "test-gateway-key";

  beforeEach(() => {
    vi.mocked(createNearRuntime).mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps Confidential bots offline in scripted mode", () => {
    const resolved = resolvePrivateRuntime({
      HUSH_AGENT_RUNTIME: "scripted",
      NEAR_AI_API_KEY: NEAR_KEY,
    });
    expect(resolved).toMatchObject({ model: "scripted", secrets: [] });
    expect(resolved?.runtime.inference).toBe("standard");
    expect(createNearRuntime).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { HUSH_AGENT_RUNTIME: "near" },
    { AI_GATEWAY_API_KEY: GATEWAY_KEY },
    { HUSH_AGENT_RUNTIME: "gateway", AI_GATEWAY_API_KEY: GATEWAY_KEY },
  ])("serves a private-only NEAR model whenever its key is set (%j)", (env) => {
    const resolved = resolvePrivateRuntime({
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
  });

  it("defaults to the NEAR model the standard runtime uses", () => {
    const standard = resolveAgentRuntime({ HUSH_AGENT_RUNTIME: "near", NEAR_AI_API_KEY: NEAR_KEY });
    expect(resolvePrivateRuntime({ NEAR_AI_API_KEY: NEAR_KEY })?.model).toBe(standard?.model);
  });

  it.each([
    {},
    { HUSH_AGENT_RUNTIME: "near" },
    { HUSH_AGENT_RUNTIME: "gateway", AI_GATEWAY_API_KEY: GATEWAY_KEY },
  ])("leaves Confidential bots without a model when no NEAR key is set (%j)", (env) => {
    expect(resolvePrivateRuntime(env)).toBeNull();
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
    const resolved = resolvePrivateRuntime({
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
