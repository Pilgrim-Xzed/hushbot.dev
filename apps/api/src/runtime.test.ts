import type * as Adapters from "@hush/adapters";
import {
  createDaytonaComputerProvider,
  createE2bComputerProvider,
  createNearRuntime,
  NEAR_AI_BASE_URL,
} from "@hush/adapters";
import type { AgentRunRequest, AgentRuntimeEvent } from "@hush/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveAgentRuntime,
  resolveComputerEgress,
  resolveComputerIdleMs,
  resolveComputerProvider,
} from "./runtime.js";

// Records what the composition root hands the adapters; the real ones still
// run (they fetch nothing at construction).
vi.mock("@hush/adapters", async (importOriginal) => {
  const actual = await importOriginal<typeof Adapters>();
  return {
    ...actual,
    createNearRuntime: vi.fn(actual.createNearRuntime),
    createE2bComputerProvider: vi.fn(actual.createE2bComputerProvider),
    createDaytonaComputerProvider: vi.fn(actual.createDaytonaComputerProvider),
  };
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

  it.each(["America/Los_Angeles", "UTC", "America/Argentina/Buenos_Aires", "Etc/GMT+5"])(
    "accepts HUSH_COMPUTER_TIMEZONE=%s",
    (zone) => {
      const e2b = { HUSH_COMPUTER_CLOUD: "e2b", E2B_API_KEY: "k", E2B_CONTROL_SECRET: "s" };
      for (const env of [e2b, DAYTONA_ENV]) {
        expect(
          resolveComputerProvider({ ...env, HUSH_COMPUTER_TIMEZONE: zone }).provider,
        ).not.toBeNull();
      }
    },
  );

  // Offsets and POSIX rules are TZ syntax too, but not a zone a site could place.
  it.each([
    "Mars/Olympus",
    "+05:00",
    "PST8PDT,M3.2.0,M11.1.0",
    "../../etc/passwd",
    "America/Los Angeles",
  ])("rejects HUSH_COMPUTER_TIMEZONE=%s", (zone) => {
    expect(() => resolveComputerProvider({ ...DAYTONA_ENV, HUSH_COMPUTER_TIMEZONE: zone })).toThrow(
      "HUSH_COMPUTER_TIMEZONE must be an IANA time zone",
    );
  });

  it.each(["", "none"])("leaves them off for HUSH_COMPUTER_CLOUD=%j", (mode) => {
    expect(resolveComputerProvider({ HUSH_COMPUTER_CLOUD: mode })).toEqual({
      provider: null,
      egress: null,
      secrets: [],
    });
  });

  it("ignores the retired HUSH_COMPUTER and HUSH_COMPUTER_CONFIDENTIAL", () => {
    const retired = { HUSH_COMPUTER: "microsandbox", HUSH_COMPUTER_CONFIDENTIAL: "tinfoil" };
    expect(resolveComputerProvider(retired).provider).toBeNull();
    expect(resolveComputerProvider({ ...DAYTONA_ENV, ...retired }).provider?.kind).toBe("daytona");
  });
});

describe("resolveComputerEgress", () => {
  const CONTROL_SECRET = "test-control-secret";
  const SECRET = "test-egress-secret-0123456789abcdef";
  const FINGERPRINT = "0123456789abcdef".repeat(4);
  const EGRESS_ENV = {
    HUSH_EGRESS_ADDRESS: "203.0.113.10:443",
    HUSH_EGRESS_FINGERPRINT: FINGERPRINT,
    HUSH_EGRESS_SECRET: SECRET,
  } satisfies NodeJS.ProcessEnv;
  const E2B_ENV = {
    HUSH_COMPUTER_CLOUD: "e2b",
    E2B_API_KEY: "test-e2b-key",
    E2B_CONTROL_SECRET: CONTROL_SECRET,
  } satisfies NodeJS.ProcessEnv;

  beforeEach(() => {
    vi.mocked(createE2bComputerProvider).mockClear();
    vi.mocked(createDaytonaComputerProvider).mockClear();
  });

  /** The error a configuration throws, checked to name no configured value. */
  function failure(env: NodeJS.ProcessEnv): string {
    let message = "";
    try {
      resolveComputerEgress(env, CONTROL_SECRET);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    for (const value of Object.values(env)) {
      if (value && value.length > 4) expect(message).not.toContain(value);
    }
    return message;
  }

  it.each([
    {},
    { HUSH_EGRESS_ADDRESS: "", HUSH_EGRESS_FINGERPRINT: "", HUSH_EGRESS_SECRET: "" },
    { HUSH_EGRESS_ADDRESS: "  " },
  ])("is off when none is set (%j)", (env) => {
    expect(resolveComputerEgress(env, CONTROL_SECRET)).toBeUndefined();
  });

  it("reads the proxy's address, pinned certificate and secret", () => {
    expect(resolveComputerEgress(EGRESS_ENV, CONTROL_SECRET)).toEqual({
      host: "203.0.113.10",
      port: 443,
      fingerprint: FINGERPRINT,
      secret: SECRET,
    });
    expect(
      resolveComputerEgress(
        { ...EGRESS_ENV, HUSH_EGRESS_ADDRESS: " egress.example.test:8443 " },
        CONTROL_SECRET,
      ),
    ).toMatchObject({ host: "egress.example.test", port: 8443 });
  });

  it.each([
    "egress-1.example.test",
    "123.example.test",
    "203.0.113.10.example.test",
    "egress.example.1a",
  ])("takes the name %s, as the sandbox does", (host) => {
    expect(
      resolveComputerEgress({ ...EGRESS_ENV, HUSH_EGRESS_ADDRESS: `${host}:443` }, CONTROL_SECRET),
    ).toMatchObject({ host, port: 443 });
  });

  it("trims the secret the way the proxy does", () => {
    const egress = resolveComputerEgress(
      { ...EGRESS_ENV, HUSH_EGRESS_SECRET: ` \t${SECRET}\r\n` },
      CONTROL_SECRET,
    );
    expect(egress?.secret).toBe(SECRET);
    const e2b = resolveComputerProvider({
      ...E2B_ENV,
      ...EGRESS_ENV,
      HUSH_EGRESS_SECRET: `${SECRET}\r`,
    });
    expect(e2b.secrets).toEqual(["test-e2b-key", CONTROL_SECRET, SECRET]);
    expect(vi.mocked(createE2bComputerProvider).mock.calls[0]?.[0].egress?.secret).toBe(SECRET);
  });

  it("normalizes a fingerprint written with colons or in uppercase", () => {
    const colons = FINGERPRINT.toUpperCase().match(/../g)?.join(":");
    expect(
      resolveComputerEgress({ ...EGRESS_ENV, HUSH_EGRESS_FINGERPRINT: colons }, CONTROL_SECRET)
        ?.fingerprint,
    ).toBe(FINGERPRINT);
  });

  it.each(["HUSH_EGRESS_ADDRESS", "HUSH_EGRESS_FINGERPRINT", "HUSH_EGRESS_SECRET"] as const)(
    "names a missing %s when the others are set",
    (name) => {
      expect(failure({ ...EGRESS_ENV, [name]: "" })).toMatch(
        new RegExp(`^HUSH_EGRESS_\\w+ requires ${name} to be set$`),
      );
    },
  );

  it.each([
    "203.0.113.10",
    "203.0.113.10:",
    ":443",
    "203.0.113.10:0",
    "203.0.113.10:65536",
    "203.0.113.10:44x",
    "203.0.113.10:+443",
    "999.1.1.1:443",
    "203.0.113:443",
    "[2001:db8::1]:443",
    "egress_proxy.example.test:443",
    "-egress.example.test:443",
    "egress..example.test:443",
    "egress.123:443",
    "egress.example.0:443",
    "1.2.3.4.5:443",
    `${"a".repeat(64)}.example.test:443`,
    "https://203.0.113.10:443",
  ])("rejects HUSH_EGRESS_ADDRESS=%s", (address) => {
    expect(failure({ ...EGRESS_ENV, HUSH_EGRESS_ADDRESS: address })).toBe(
      "HUSH_EGRESS_ADDRESS must be host:port, an IPv4 address or DNS name and a port from 1 to 65535",
    );
  });

  it.each(["abc123", FINGERPRINT.slice(1), `${FINGERPRINT}00`, `g${FINGERPRINT.slice(1)}`])(
    "rejects HUSH_EGRESS_FINGERPRINT=%s",
    (fingerprint) => {
      expect(failure({ ...EGRESS_ENV, HUSH_EGRESS_FINGERPRINT: fingerprint })).toBe(
        "HUSH_EGRESS_FINGERPRINT must be the SHA-256 of the egress proxy's certificate, 64 hex characters",
      );
    },
  );

  it("refuses a short secret, or the control secret", () => {
    expect(failure({ ...EGRESS_ENV, HUSH_EGRESS_SECRET: "too-short-secret" })).toBe(
      "HUSH_EGRESS_SECRET must be at least 32 characters",
    );
    const shared = "test-control-secret-shared-with-egress";
    expect(() =>
      resolveComputerEgress({ ...EGRESS_ENV, HUSH_EGRESS_SECRET: shared }, shared),
    ).toThrow(/^HUSH_EGRESS_SECRET must differ from the computers' control secret$/);
  });

  it("measures and compares the secret after trimming it", () => {
    for (const padded of [" ".repeat(40), `${"s".repeat(30)}\r\n  `]) {
      expect(failure({ ...EGRESS_ENV, HUSH_EGRESS_SECRET: padded })).toBe(
        "HUSH_EGRESS_SECRET must be at least 32 characters",
      );
    }
    const shared = "test-control-secret-shared-with-egress";
    for (const [secret, controlSecret] of [
      [`${shared} `, shared],
      [`\t${shared}\r`, shared],
      [shared, `${shared}\n`],
    ] as const) {
      expect(() =>
        resolveComputerEgress({ ...EGRESS_ENV, HUSH_EGRESS_SECRET: secret }, controlSecret),
      ).toThrow(/^HUSH_EGRESS_SECRET must differ from the computers' control secret$/);
    }
  });

  it("hands both clouds the egress and marks its secret", () => {
    const egress = { host: "203.0.113.10", port: 443, fingerprint: FINGERPRINT, secret: SECRET };
    const e2b = resolveComputerProvider({ ...E2B_ENV, ...EGRESS_ENV });
    expect(e2b.secrets).toEqual(["test-e2b-key", CONTROL_SECRET, SECRET]);
    expect(e2b.egress).toEqual(egress);
    expect(vi.mocked(createE2bComputerProvider).mock.calls[0]?.[0]).toMatchObject({ egress });

    const daytona = resolveComputerProvider({ ...DAYTONA_ENV, ...EGRESS_ENV });
    expect(daytona.secrets).toEqual(["test-daytona-key", "test-control-secret", SECRET]);
    expect(daytona.egress).toEqual(egress);
    expect(vi.mocked(createDaytonaComputerProvider).mock.calls[0]?.[0]).toMatchObject({ egress });
  });

  it("hands both clouds the owner routes along with the egress", () => {
    const egressRoutes = async () => [];
    resolveComputerProvider({ ...E2B_ENV, ...EGRESS_ENV }, { egressRoutes });
    resolveComputerProvider({ ...DAYTONA_ENV, ...EGRESS_ENV }, { egressRoutes });
    expect(vi.mocked(createE2bComputerProvider).mock.calls[0]?.[0].egressRoutes).toBe(egressRoutes);
    expect(vi.mocked(createDaytonaComputerProvider).mock.calls[0]?.[0].egressRoutes).toBe(
      egressRoutes,
    );
  });

  it("refuses the cloud's own control secret as the egress secret", () => {
    const shared = "test-control-secret-shared-with-egress";
    expect(() =>
      resolveComputerProvider({
        ...DAYTONA_ENV,
        ...EGRESS_ENV,
        DAYTONA_CONTROL_SECRET: shared,
        HUSH_EGRESS_SECRET: shared,
      }),
    ).toThrow("HUSH_EGRESS_SECRET must differ from the computers' control secret");
  });

  it("hands neither cloud an egress or owner routes when it is off", () => {
    const egressRoutes = async () => [];
    expect(resolveComputerProvider(E2B_ENV, { egressRoutes }).egress).toBeNull();
    expect(resolveComputerProvider(DAYTONA_ENV, { egressRoutes }).egress).toBeNull();
    for (const create of [createE2bComputerProvider, createDaytonaComputerProvider]) {
      const options = vi.mocked(create).mock.calls[0]?.[0];
      expect(options).not.toHaveProperty("egress");
      expect(options).not.toHaveProperty("egressRoutes");
    }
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
