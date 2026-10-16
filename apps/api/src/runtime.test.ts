import type * as Adapters from "@hush/adapters";
import {
  createDaytonaComputerProvider,
  createE2bComputerProvider,
  createGatewayRuntime,
} from "@hush/adapters";
import { createMemoryRepos } from "@hush/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPostgresJobQueue,
  resolveAgentRuntime,
  resolveComputerEgress,
  resolveComputerIdleMs,
  resolveComputerProvider,
  resolveJobQueue,
} from "./runtime.js";

// Records what the composition root hands the adapters; the real ones still
// run (they fetch nothing at construction).
vi.mock("@hush/adapters", async (importOriginal) => {
  const actual = await importOriginal<typeof Adapters>();
  return {
    ...actual,
    createGatewayRuntime: vi.fn(actual.createGatewayRuntime),
    createE2bComputerProvider: vi.fn(actual.createE2bComputerProvider),
    createDaytonaComputerProvider: vi.fn(actual.createDaytonaComputerProvider),
  };
});

// The external queue's only database use is one insert; Prisma itself never loads here.
const executeRaw = vi.fn(async () => 1);
vi.mock("@hush/db", () => ({ createDb: vi.fn(() => ({ $executeRaw: executeRaw })) }));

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

  it("serves in-memory machines offline from HUSH_COMPUTER_CLOUD=fake", () => {
    const resolved = resolveComputerProvider({ HUSH_COMPUTER_CLOUD: "fake" });
    expect(resolved.provider?.kind).toBe("fake");
    expect(resolved.egress).toBeNull();
    expect(resolved.secrets).toEqual([]);
  });

  it("rejects an unknown cloud backend", () => {
    expect(() => resolveComputerProvider({ HUSH_COMPUTER_CLOUD: "lambda" })).toThrow(
      'expected "e2b", "daytona", "fake" or "none"',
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
  const GATEWAY_KEY = "test-gateway-key";

  beforeEach(() => {
    vi.mocked(createGatewayRuntime).mockClear();
  });

  it("keeps every bot offline in scripted mode", async () => {
    const resolved = resolveAgentRuntime({
      HUSH_AGENT_RUNTIME: "scripted",
      AI_GATEWAY_API_KEY: GATEWAY_KEY,
      HUSH_MODELS: "example/other",
    });
    expect(resolved).toMatchObject({ model: "scripted", models: ["scripted"], secrets: [] });
    expect(resolved?.runtime.inference).toBe("standard");
    expect(resolved?.runtimeFor("scripted")).toBe(resolved?.runtime);
    expect(resolved?.runtimeFor("example/other")).toBeUndefined();
    // Described without asking anyone.
    const fetchImpl = vi.fn<typeof fetch>();
    expect(await resolved?.describeModels({ fetchImpl })).toEqual([
      { id: "scripted", name: "Scripted", contextWindow: null },
    ]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(createGatewayRuntime).not.toHaveBeenCalled();
  });

  it("serves HUSH_MODEL through the gateway whenever its key is set", () => {
    const resolved = resolveAgentRuntime({
      AI_GATEWAY_API_KEY: GATEWAY_KEY,
      HUSH_MODEL: "example/model",
    });
    expect(resolved?.model).toBe("example/model");
    expect(resolved?.secrets).toEqual([GATEWAY_KEY]);
    expect(createGatewayRuntime).toHaveBeenCalledExactlyOnceWith({
      apiKey: GATEWAY_KEY,
      model: "example/model",
    });
  });

  it.each([{}, { HUSH_MODEL: "" }, { HUSH_MODEL: "  " }])(
    "defaults to MiMo V2.6 Pro UltraSpeed (%j)",
    (env) => {
      const resolved = resolveAgentRuntime({ ...env, AI_GATEWAY_API_KEY: GATEWAY_KEY });
      expect(resolved?.model).toBe("xiaomi/mimo-v2.6-pro-ultraspeed");
      expect(resolved?.models).toEqual(["xiaomi/mimo-v2.6-pro-ultraspeed"]);
    },
  );

  it("offers HUSH_MODELS after the default, trimmed and once each", () => {
    const resolved = resolveAgentRuntime({
      AI_GATEWAY_API_KEY: GATEWAY_KEY,
      HUSH_MODEL: "deepseek/deepseek-v4.1-flash",
      HUSH_MODELS:
        " xiaomi/mimo-v2.6-pro, deepseek/deepseek-v4.1-flash,,anthropic/claude-sonnet-4.5 ,xiaomi/mimo-v2.6-pro ",
    });
    expect(resolved?.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(resolved?.models).toEqual([
      "deepseek/deepseek-v4.1-flash",
      "xiaomi/mimo-v2.6-pro",
      "anthropic/claude-sonnet-4.5",
    ]);
    expect(
      resolveAgentRuntime({ AI_GATEWAY_API_KEY: GATEWAY_KEY, HUSH_MODELS: "" })?.models,
    ).toEqual(["xiaomi/mimo-v2.6-pro-ultraspeed"]);
  });

  it("makes each offered model's runtime once, on first use, and none for any other", () => {
    const resolved = resolveAgentRuntime({
      AI_GATEWAY_API_KEY: GATEWAY_KEY,
      HUSH_MODEL: "example/default",
      HUSH_MODELS: "example/picked",
    });
    // Only the default is made up front.
    expect(createGatewayRuntime).toHaveBeenCalledExactlyOnceWith({
      apiKey: GATEWAY_KEY,
      model: "example/default",
    });
    expect(resolved?.runtimeFor("example/default")).toBe(resolved?.runtime);
    const picked = resolved?.runtimeFor("example/picked");
    expect(picked?.inference).toBe("standard");
    expect(resolved?.runtimeFor("example/picked")).toBe(picked);
    expect(resolved?.runtimeFor("example/not-offered")).toBeUndefined();
    expect(resolved?.runtimeFor("")).toBeUndefined();
    expect(vi.mocked(createGatewayRuntime).mock.calls).toEqual([
      [{ apiKey: GATEWAY_KEY, model: "example/default" }],
      [{ apiKey: GATEWAY_KEY, model: "example/picked" }],
    ]);
  });

  it("describes the offered models from the public catalog, without the key", async () => {
    const resolved = resolveAgentRuntime({
      AI_GATEWAY_API_KEY: GATEWAY_KEY,
      HUSH_MODEL: "example/default",
      HUSH_MODELS: "example/picked",
    });
    const requests: Request[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      requests.push(new Request(input, init));
      return Response.json({
        data: [{ id: "example/picked", name: "Picked Model", context_window: 262144 }],
      });
    }) as typeof fetch;
    expect(await resolved?.describeModels({ fetchImpl })).toEqual([
      { id: "example/default", name: "example/default", contextWindow: null },
      { id: "example/picked", name: "Picked Model", contextWindow: 262144 },
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.get("authorization")).toBeNull();
    const sent = JSON.stringify([requests[0]?.url, [...(requests[0]?.headers ?? [])]]);
    expect(sent).not.toContain(GATEWAY_KEY);
  });

  it.each([
    ["HUSH_MODEL", { HUSH_MODEL: "no-slash-model" }],
    ["HUSH_MODEL", { HUSH_MODEL: `example/${"x".repeat(120)}` }],
    ["HUSH_MODELS", { HUSH_MODELS: "example/ok,private model fixture" }],
    ["HUSH_MODELS", { HUSH_MODELS: "example/ok,https://evil.test/x" }],
    ["HUSH_MODELS", { HUSH_MODELS: "example/a/b" }],
    ["HUSH_MODELS", { HUSH_MODELS: `example/${"x".repeat(120)}` }],
  ])("refuses a malformed %s, naming the variable but never its value", (name, env) => {
    let message = "";
    try {
      resolveAgentRuntime({ ...env, AI_GATEWAY_API_KEY: GATEWAY_KEY });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(new RegExp(`^${name} must be `));
    for (const value of Object.values(env).flatMap((list) => list.split(","))) {
      expect(message).not.toContain(value);
    }
    expect(message).not.toContain(GATEWAY_KEY);
    expect(createGatewayRuntime).not.toHaveBeenCalled();
  });

  it("never claims confidential inference", () => {
    expect(resolveAgentRuntime({ AI_GATEWAY_API_KEY: GATEWAY_KEY })?.runtime.inference).toBe(
      "standard",
    );
  });

  it.each([{}, { AI_GATEWAY_API_KEY: "" }, { NEAR_AI_API_KEY: "test-near-key" }])(
    "leaves bots without a model when no gateway key is set (%j)",
    (env) => {
      expect(resolveAgentRuntime(env)).toBeNull();
      expect(createGatewayRuntime).not.toHaveBeenCalled();
    },
  );

  it.each(["gateway", "near", "other"])("rejects HUSH_AGENT_RUNTIME=%s", (mode) => {
    expect(() =>
      resolveAgentRuntime({ HUSH_AGENT_RUNTIME: mode, AI_GATEWAY_API_KEY: GATEWAY_KEY }),
    ).toThrow('expected "scripted" or empty');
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

describe("resolveJobQueue", () => {
  const deps = { repos: createMemoryRepos(), now: () => new Date() };

  it("runs jobs in this process unless told otherwise", async () => {
    const resolved = await resolveJobQueue({}, deps);
    try {
      expect(resolved.mode).toBe("memory");
      expect(typeof resolved.queue.enqueue).toBe("function");
    } finally {
      resolved.stop();
    }
    expect((await resolveJobQueue({ HUSH_WORKER: "  " }, deps)).mode).toBe("memory");
  });

  it("hands them to the worker's queue in Postgres when external", async () => {
    const resolved = await resolveJobQueue(
      {
        HUSH_WORKER: "external",
        HUSH_REPOS: "prisma",
        DATABASE_URL: "postgres://hush:secret@127.0.0.1:5435/hush",
      },
      deps,
    );
    expect(resolved.mode).toBe("external");
    const runAt = new Date("2026-03-01T07:00:00.000Z");
    await resolved.queue.enqueue("measure.item", { botId: "bot-1", itemId: "item-1" }, runAt);
    const [strings, ...values] = executeRaw.mock.calls.at(-1) as unknown as [
      TemplateStringsArray,
      ...unknown[],
    ];
    // Parameters only: the name, the payload and the time are never spliced into the SQL.
    expect(strings.join("?")).toContain(
      "graphile_worker.add_job(?, ?::json, run_at => ?::timestamptz)",
    );
    expect(values).toEqual([
      "measure.item",
      '{"botId":"bot-1","itemId":"item-1"}',
      "2026-03-01T07:00:00.000Z",
    ]);
    resolved.stop();
  });

  it("names the missing variable, never a value, and refuses unknown modes", async () => {
    const secret = "postgres://hush:secret@127.0.0.1:5435/hush";
    await expect(
      resolveJobQueue({ HUSH_WORKER: "external", DATABASE_URL: secret }, deps),
    ).rejects.toThrow("HUSH_WORKER=external requires HUSH_REPOS=prisma");
    await expect(
      resolveJobQueue({ HUSH_WORKER: "external", HUSH_REPOS: "prisma" }, deps),
    ).rejects.toThrow("HUSH_WORKER=external requires DATABASE_URL");
    await expect(
      resolveJobQueue({ HUSH_WORKER: "cron", DATABASE_URL: secret }, deps),
    ).rejects.toThrow('Unknown HUSH_WORKER value "cron"');
    await expect(
      resolveJobQueue(
        { HUSH_WORKER: "external", HUSH_REPOS: "memory", DATABASE_URL: secret },
        deps,
      ),
    ).rejects.not.toThrow(secret);
  });
});

describe("createPostgresJobQueue", () => {
  it("enqueues now when no time is given", async () => {
    const calls: unknown[][] = [];
    const queue = createPostgresJobQueue({
      async $executeRaw(_query, ...values) {
        calls.push(values);
        return 1;
      },
    });
    const before = Date.now();
    await queue.enqueue("site.snapshot", { botId: "bot-1", url: "https://example.com/" });
    expect(calls[0]?.[0]).toBe("site.snapshot");
    expect(calls[0]?.[1]).toBe('{"botId":"bot-1","url":"https://example.com/"}');
    const at = Date.parse(calls[0]?.[2] as string);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
  });
});
