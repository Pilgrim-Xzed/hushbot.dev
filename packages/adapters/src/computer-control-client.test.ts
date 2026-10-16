import { readFileSync } from "node:fs";
import { COMPUTER_FRAME_MAX_BYTES } from "@hush/contracts";
import type { EgressRoute } from "@hush/core";
import {
  ComputerChallengeError,
  ComputerFrameUnsupportedError,
  ComputerHandsOffError,
  ComputerPageUnsupportedError,
} from "@hush/core";
import { describe, expect, it, vi } from "vitest";
import type { ComputerControlClientOptions } from "./computer-control-client.js";
import {
  actRequestBody,
  configureEgress,
  configureEgressRoutes,
  controlTokenFor,
  createComputerControlClient,
  createEgressSender,
  EGRESS_UNROUTED_MESSAGE,
  egressPasswordFor,
  ListFilesResponseSchema,
  LooseResponseSchema,
  MAX_EGRESS_ROUTES,
  ObserveResponseSchema,
  observeRequestBody,
  PAGE_REQUEST_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  ReadFileResponseSchema,
  relayDesktopPasswordFor,
  relaySandboxPasswordFor,
  ShellResponseSchema,
  screenshotOf,
  shellRequestBody,
} from "./computer-control-client.js";
import { createFakeComputerProvider } from "./fake-computer.js";
import { createFakeHostComputerProvider } from "./fake-host-computer.js";

const BASE_URL = "http://127.0.0.1:7070";
const TOKEN = "control-test-token";
const LIMITS = { timeoutMs: 5_000, maxBytes: 1024 * 1024 };

interface SentRequest {
  url: string;
  method: string;
  authorization: string | null;
  /** The parsed JSON body; undefined for a GET. */
  body: unknown;
}

/** A fetch that records each request and answers with `reply(pathname)`. */
function recordingFetch(reply: (pathname: string) => Response = () => Response.json({})) {
  const sent: SentRequest[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    sent.push({
      url,
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return reply(new URL(url).pathname);
  }) as typeof fetch;
  return { sent, fetchImpl };
}

/** Answers every route the way the control server would. */
function controlReply(pathname: string): Response {
  switch (pathname) {
    case "/v1/shell":
      return Response.json({ exitCode: 0, stdout: "ok\n", stderr: "" });
    case "/v1/observe":
      return Response.json({
        pngBase64: "iVBORw0KGgo=",
        width: 400,
        height: 250,
        screen: { width: 1920, height: 1200 },
      });
    case "/v1/fs/read":
      return Response.json({ content: "hello" });
    case "/v1/fs/list":
      return Response.json({ entries: [] });
    case "/v1/stream":
      return new Response("--hushframe\r\n", {
        headers: { "content-type": "multipart/x-mixed-replace; boundary=hushframe" },
      });
    default:
      return Response.json({});
  }
}

function clientFor(options: Partial<ComputerControlClientOptions> = {}) {
  const recorder = recordingFetch(controlReply);
  const client = createComputerControlClient({
    baseUrl: BASE_URL,
    token: TOKEN,
    fetchImpl: recorder.fetchImpl,
    ...options,
  });
  return { client, sent: recorder.sent };
}

/** Sends one request to every POST route, as the adapters do. */
async function callEveryRoute(client: ReturnType<typeof createComputerControlClient>) {
  await client.request(ShellResponseSchema, "/v1/shell", { command: "ls", timeoutMs: 1 }, LIMITS);
  await client.request(ObserveResponseSchema, "/v1/observe", { maxWidth: 400 }, LIMITS);
  await client.request(
    LooseResponseSchema,
    "/v1/act",
    { actions: [{ type: "move", x: 1, y: 2 }] },
    LIMITS,
  );
  await client.request(ReadFileResponseSchema, "/v1/fs/read", { path: "a.txt" }, LIMITS);
  await client.request(LooseResponseSchema, "/v1/fs/write", { path: "a", content: "b" }, LIMITS);
  await client.request(ListFilesResponseSchema, "/v1/fs/list", { path: "." }, LIMITS);
}

/** Each sent POST body, by pathname. */
function bodiesByPath(sent: SentRequest[]): Record<string, unknown> {
  return Object.fromEntries(
    sent
      .filter((request) => request.method === "POST")
      .map((r) => [new URL(r.url).pathname, r.body]),
  );
}

describe("computer control client screens", () => {
  it("names its screen on the screen routes and never on the file routes", async () => {
    const { client, sent } = clientFor({ screenId: "bot-1" });
    await callEveryRoute(client);
    expect(bodiesByPath(sent)).toEqual({
      "/v1/shell": { command: "ls", timeoutMs: 1, screen: "bot-1" },
      "/v1/observe": { maxWidth: 400, screen: "bot-1" },
      "/v1/act": { actions: [{ type: "move", x: 1, y: 2 }], screen: "bot-1" },
      // The home is the machine's, shared by every screen.
      "/v1/fs/read": { path: "a.txt" },
      "/v1/fs/write": { path: "a", content: "b" },
      "/v1/fs/list": { path: "." },
    });
    for (const request of sent) expect(request.url.startsWith(`${BASE_URL}/v1/`)).toBe(true);
  });

  it.each([
    ["null", { screenId: null }],
    ["absent", {}],
  ])("sends the original bodies when the screen is %s", async (_label, options) => {
    const { client, sent } = clientFor(options);
    await callEveryRoute(client);
    expect(bodiesByPath(sent)).toEqual({
      "/v1/shell": { command: "ls", timeoutMs: 1 },
      "/v1/observe": { maxWidth: 400 },
      "/v1/act": { actions: [{ type: "move", x: 1, y: 2 }] },
      "/v1/fs/read": { path: "a.txt" },
      "/v1/fs/write": { path: "a", content: "b" },
      "/v1/fs/list": { path: "." },
    });
  });

  it("keeps its own screen over one in the body, without touching the caller's object", async () => {
    const { client, sent } = clientFor({ screenId: "bot-1" });
    const body = { maxWidth: 400, screen: "bot-2" };
    await client.request(ObserveResponseSchema, "/v1/observe", body, LIMITS);
    expect(sent[0]?.body).toEqual({ maxWidth: 400, screen: "bot-1" });
    expect(body).toEqual({ maxWidth: 400, screen: "bot-2" });
  });

  it("asks for its screen's live view in the stream query", async () => {
    const { client, sent } = clientFor({ screenId: "bot-1" });
    const view = await client.stream(new AbortController().signal);
    await view.body.cancel();
    expect(sent.map((request) => request.url)).toEqual([`${BASE_URL}/v1/stream?screen=bot-1`]);
    expect(view.contentType).toBe("multipart/x-mixed-replace; boundary=hushframe");
  });

  it("encodes the screen id in the stream query", async () => {
    const { client, sent } = clientFor({ screenId: "a b&c=d/e" });
    await (await client.stream(new AbortController().signal)).body.cancel();
    expect(sent[0]?.url).toBe(`${BASE_URL}/v1/stream?screen=a%20b%26c%3Dd%2Fe`);
    expect(new URL(sent[0]?.url ?? "").searchParams.get("screen")).toBe("a b&c=d/e");
  });

  it.each([
    ["null", { screenId: null }],
    ["absent", {}],
  ])("streams the default screen with no query when the screen is %s", async (_label, options) => {
    const { client, sent } = clientFor(options);
    await (await client.stream(new AbortController().signal)).body.cancel();
    expect(sent.map((request) => request.url)).toEqual([`${BASE_URL}/v1/stream`]);
  });

  it("probes the machine's health without a screen", async () => {
    const { client, sent } = clientFor({ screenId: "bot-1" });
    expect(await client.probeHealth()).toBe(true);
    expect(sent.map((request) => [request.url, request.authorization])).toEqual([
      [`${BASE_URL}/healthz`, `Bearer ${TOKEN}`],
    ]);
  });

  it("never leaks the token into an error, whichever screen failed", async () => {
    const { fetchImpl } = recordingFetch(() => new Response(`denied ${TOKEN}`, { status: 500 }));
    const client = createComputerControlClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl,
      screenId: "bot-1",
    });
    const error = await client
      .request(LooseResponseSchema, "/v1/act", { actions: [] }, LIMITS)
      .then(
        () => undefined,
        (cause: unknown) => cause as Error,
      );
    expect(error?.message).toBe("Computer control /v1/act failed (500): denied [redacted]");
  });
});

describe("computer control client: runs nobody watches", () => {
  const click = { type: "click", x: 1, y: 2, button: "left", double: false } as const;

  it("says unattended on act and shell only when the run is, keeping the owner's holder", () => {
    expect(actRequestBody([click])).toEqual({ actions: [click] });
    expect(actRequestBody([click], { unattended: false })).toEqual({ actions: [click] });
    expect(actRequestBody([click], { unattended: true })).toEqual({
      actions: [click],
      unattended: true,
    });
    expect(actRequestBody([click], { holder: "owner" })).toEqual({
      actions: [click],
      holder: "owner",
    });
    expect(shellRequestBody("ls", 1_000)).toEqual({ command: "ls", timeoutMs: 1_000 });
    expect(shellRequestBody("ls", 1_000, { timeoutMs: 5, unattended: true })).toEqual({
      command: "ls",
      timeoutMs: 1_000,
      unattended: true,
    });
  });

  it("sends the flag on the screen routes as given", async () => {
    const { client, sent } = clientFor({ screenId: "bot-1" });
    await client.request(
      LooseResponseSchema,
      "/v1/act",
      actRequestBody([click], { unattended: true }),
      LIMITS,
    );
    await client.request(
      ShellResponseSchema,
      "/v1/shell",
      shellRequestBody("ls", 1_000, { unattended: true }),
      LIMITS,
    );
    expect(bodiesByPath(sent)).toEqual({
      "/v1/act": { actions: [click], unattended: true, screen: "bot-1" },
      "/v1/shell": { command: "ls", timeoutMs: 1_000, unattended: true, screen: "bot-1" },
    });
  });

  it("accepts observations with or without the legacy site-gate marker", async () => {
    const shot = {
      pngBase64: "iVBORw0KGgo=",
      width: 400,
      height: 250,
      screen: { width: 1920, height: 1200 },
    };
    for (const [reply, handsOff] of [
      [{ ...shot, handsOff: true }, true],
      [shot, undefined],
    ] as const) {
      const { fetchImpl } = recordingFetch(() => Response.json(reply));
      const client = createComputerControlClient({ baseUrl: BASE_URL, token: TOKEN, fetchImpl });
      const observed = await client.request(ObserveResponseSchema, "/v1/observe", {}, LIMITS);
      expect(observed.handsOff).toBe(handsOff);
    }
  });

  it("has the offline fakes answer like a current image", async () => {
    for (const provider of [createFakeComputerProvider(), createFakeHostComputerProvider()]) {
      const computer = provider.computer({ machineId: "m-example", screenId: "bot-1" });
      await computer.ensureRunning();
      expect((await computer.observe()).handsOff).toBeUndefined();
    }
  });

  /** The error a 409 with this body becomes. */
  async function refusalOf(body: unknown): Promise<unknown> {
    const { fetchImpl } = recordingFetch(() => Response.json(body, { status: 409 }));
    const client = createComputerControlClient({ baseUrl: BASE_URL, token: TOKEN, fetchImpl });
    return client.request(LooseResponseSchema, "/v1/act", { actions: [] }, LIMITS).then(
      () => undefined,
      (cause: unknown) => cause,
    );
  }

  it("maps the computer's hands-off refusal, which names no site", async () => {
    const refused = await refusalOf({ error: "hands_off", performed: 2 });
    expect(refused).toBeInstanceOf(ComputerHandsOffError);
    expect((refused as ComputerHandsOffError).performed).toBe(2);
    expect(((await refusalOf({ error: "hands_off" })) as ComputerHandsOffError).performed).toBe(0);
    // A human check keeps its own error.
    const challenge = { kind: "cloudflare", origin: "https://example.test" };
    const checked = await refusalOf({ error: "challenge", challenge, performed: 1 });
    expect(checked).toBeInstanceOf(ComputerChallengeError);
    expect((checked as ComputerChallengeError).challenge).toEqual(challenge);
    // Any other 409 is an ordinary failure.
    for (const body of [{ error: "hands_off", performed: -1 }, { error: "busy" }]) {
      const other = await refusalOf(body);
      expect(other).not.toBeInstanceOf(ComputerHandsOffError);
      expect((other as Error).message).toContain("failed (409)");
    }
  });
});

describe("computer control client page", () => {
  const URL_READ = "https://forum.example.test/t/42?ref=private-ref";
  const PAGE = { url: URL_READ, title: "Thread 42", total: 5, text: "hello" };

  function pageClient(reply: () => Response) {
    const recorder = recordingFetch(reply);
    const client = createComputerControlClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl: recorder.fetchImpl,
      screenId: "bot-1",
    });
    return { client, sent: recorder.sent };
  }

  it("sends only what was asked, on the bot's screen, and returns the page with its check", async () => {
    const challenge = { kind: "cloudflare", origin: "https://forum.example.test" };
    const { client, sent } = pageClient(() => Response.json({ page: PAGE, challenge }));
    expect(await client.page({ url: URL_READ, offset: 3, limit: 200, links: true })).toEqual({
      ...PAGE,
      challenge,
    });
    // No address, no open: newTab travels only with one.
    await client.page({});
    expect(sent.map((request) => [new URL(request.url).pathname, request.body])).toEqual([
      [
        "/v1/page",
        { url: URL_READ, newTab: false, offset: 3, limit: 200, links: true, screen: "bot-1" },
      ],
      ["/v1/page", { screen: "bot-1" }],
    ]);
    expect(PAGE_REQUEST_TIMEOUT_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS);
    const empty = pageClient(() => Response.json({ page: null }));
    expect(await empty.client.page({})).toBeNull();
  });

  it("maps the computer's answers: 404 an older runtime, 409 a human check, 503 no browser", async () => {
    const refusal = async (response: Response) =>
      pageClient(() => response)
        .client.page({ url: URL_READ })
        .then(
          () => undefined,
          (cause: unknown) => cause,
        );
    expect(await refusal(Response.json({ error: "not found" }, { status: 404 }))).toBeInstanceOf(
      ComputerPageUnsupportedError,
    );
    const challenge = { kind: "hcaptcha", origin: "https://forum.example.test" };
    const checked = await refusal(
      Response.json({ error: "challenge", challenge, performed: 0 }, { status: 409 }),
    );
    expect(checked).toBeInstanceOf(ComputerChallengeError);
    expect((checked as ComputerChallengeError).challenge).toEqual(challenge);
    const missing = await refusal(Response.json({ error: "no browser" }, { status: 503 }));
    expect((missing as Error).message).toBe(
      "The screen's browser did not answer. Open it and try again.",
    );
    const invalid = await refusal(Response.json({ error: "invalid url" }, { status: 400 }));
    expect((invalid as Error).message).toContain("failed (400)");
    // No answer ever carries the address the bot asked for.
    for (const error of [checked, missing, invalid])
      expect((error as Error).message).not.toContain("private-ref");
  });
});

describe("controlTokenFor", () => {
  it("is a stable hex HMAC per machine, distinct across machines and secrets", () => {
    const token = controlTokenFor("secret", "m0123");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(controlTokenFor("secret", "m0123")).toBe(token);
    expect(controlTokenFor("secret", "m4567")).not.toBe(token);
    expect(controlTokenFor("other-secret", "m0123")).not.toBe(token);
  });
});

describe("egressPasswordFor", () => {
  it("matches the egress proxy's test vector", () => {
    expect(egressPasswordFor("test-egress-secret", "machine-1")).toBe(
      "bbde7fe8acb9b2f98ced9a745db7c32c8eb2c96ffffa173696e02a74fa75068a",
    );
  });

  it("is distinct across machines and secrets, and from the control token", () => {
    const password = egressPasswordFor("secret", "m0123");
    expect(password).toMatch(/^[0-9a-f]{64}$/);
    expect(egressPasswordFor("secret", "m4567")).not.toBe(password);
    expect(egressPasswordFor("other-secret", "m0123")).not.toBe(password);
    expect(controlTokenFor("secret", "m0123")).not.toBe(password);
  });
});

describe("configureEgress", () => {
  const egress = {
    host: "203.0.113.10",
    port: 443,
    fingerprint: "0123456789abcdef".repeat(4),
    secret: "test-egress-secret",
  };

  function egressClient(reply: () => Response) {
    const recorder = recordingFetch(reply);
    const client = createComputerControlClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl: recorder.fetchImpl,
      // Not a screen route: the login is the machine's.
      screenId: "bot-1",
    });
    return { client, sent: recorder.sent };
  }

  it("sends the machine's own login, never the secret", async () => {
    const { client, sent } = egressClient(() => Response.json({ ok: true }));
    await configureEgress(client, egress, "machine-1");
    expect(sent).toEqual([
      {
        url: `${BASE_URL}/v1/egress`,
        method: "POST",
        authorization: `Bearer ${TOKEN}`,
        body: {
          host: "203.0.113.10",
          port: 443,
          fingerprint: egress.fingerprint,
          username: "machine-1",
          password: "bbde7fe8acb9b2f98ced9a745db7c32c8eb2c96ffffa173696e02a74fa75068a",
        },
      },
    ]);
    expect(JSON.stringify(sent)).not.toContain(egress.secret);
  });

  it("leaves a control server from before egress (404) alone", async () => {
    const { client, sent } = egressClient(() =>
      Response.json({ error: "not found" }, { status: 404 }),
    );
    await expect(configureEgress(client, egress, "machine-1")).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
  });

  it.each([
    [400, "Computer control /v1/egress failed (400)"],
    [401, "Computer control /v1/egress failed (401)"],
    [500, "Computer control /v1/egress failed (500)"],
    [502, "Computer control /v1/egress failed (502)"],
  ])("fails on a %i so the boot fails closed", async (status, message) => {
    const { client } = egressClient(() => Response.json({ error: "invalid egress" }, { status }));
    await expect(configureEgress(client, egress, "machine-1")).rejects.toThrow(message);
  });

  it("fails when the control server is unreachable or answers oddly", async () => {
    const unreachable = egressClient(() => {
      throw new TypeError("fetch failed");
    });
    await expect(configureEgress(unreachable.client, egress, "machine-1")).rejects.toThrow(
      "Computer control /v1/egress is unreachable.",
    );
    const odd = egressClient(() => new Response("not json", { status: 200 }));
    await expect(configureEgress(odd.client, egress, "machine-1")).rejects.toThrow(
      "Computer control /v1/egress returned a malformed response.",
    );
  });
});

describe("relay link passwords", () => {
  const link = "00000000-0000-4000-8000-000000000001";

  it("match the relay's test vectors", () => {
    expect(relaySandboxPasswordFor("test-egress-secret", link)).toBe(
      "3a8e4baf330a77655df3d91ea217bc3c343ca15a6f8769f75a7010802e8ff27c",
    );
    expect(relayDesktopPasswordFor("test-egress-secret", link, 1_800_000_000)).toBe(
      "cae751b5017b14cfb161c77ee8aa02033be7a944bfcf73a1b56299aec63a126f",
    );
  });

  it("never pass for another role's, another link's or another deadline's", () => {
    const sandbox = relaySandboxPasswordFor("secret", link);
    const desktop = relayDesktopPasswordFor("secret", link, 1_800_000_000);
    const other = "00000000-0000-4000-8000-000000000002";
    expect(new Set([sandbox, desktop, egressPasswordFor("secret", `link:${link}`)]).size).toBe(3);
    expect(relaySandboxPasswordFor("secret", other)).not.toBe(sandbox);
    expect(relaySandboxPasswordFor("other-secret", link)).not.toBe(sandbox);
    expect(relayDesktopPasswordFor("secret", link, 1_800_000_001)).not.toBe(desktop);
    expect(relayDesktopPasswordFor("secret", other, 1_800_000_000)).not.toBe(desktop);
  });
});

describe("configureEgressRoutes", () => {
  const egress = {
    host: "203.0.113.10",
    port: 443,
    fingerprint: "0123456789abcdef".repeat(4),
    secret: "test-egress-secret",
  };
  const link = "00000000-0000-4000-8000-000000000001";
  const route = { screenId: "bot-1", linkId: link };
  const sandboxPassword = "3a8e4baf330a77655df3d91ea217bc3c343ca15a6f8769f75a7010802e8ff27c";

  function routesClient(reply: () => Response) {
    const recorder = recordingFetch(reply);
    const client = createComputerControlClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl: recorder.fetchImpl,
      // Not a screen route: the table is the machine's, naming each screen itself.
      screenId: "bot-9",
    });
    return { client, sent: recorder.sent };
  }

  it("replaces the machine's routes with each screen's link login, never the secret", async () => {
    const { client, sent } = routesClient(() => Response.json({ ok: true }));
    const unrouted = await configureEgressRoutes(client, egress, [
      route,
      { screenId: "bot-2", linkId: "00000000-0000-4000-8000-000000000002" },
    ]);
    expect(unrouted).toEqual(new Set());
    expect(sent).toEqual([
      {
        url: `${BASE_URL}/v1/egress/routes`,
        method: "POST",
        authorization: `Bearer ${TOKEN}`,
        body: {
          routes: [
            { screen: "bot-1", username: `link:${link}`, password: sandboxPassword },
            {
              screen: "bot-2",
              username: "link:00000000-0000-4000-8000-000000000002",
              password: relaySandboxPasswordFor(
                egress.secret,
                "00000000-0000-4000-8000-000000000002",
              ),
            },
          ],
        },
      },
    ]);
    expect(JSON.stringify(sent)).not.toContain(egress.secret);
  });

  it("clears every route with an empty table", async () => {
    const { client, sent } = routesClient(() => Response.json({ ok: true }));
    await configureEgressRoutes(client, egress, []);
    expect(sent.map((request) => request.body)).toEqual([{ routes: [] }]);
  });

  it("rejects active owner routes on a control server from before routes (404)", async () => {
    const missing = () => Response.json({ error: "not found" }, { status: 404 });
    await expect(configureEgressRoutes(routesClient(missing).client, egress, [])).resolves.toEqual(
      new Set(),
    );
    // A route change must fail visibly rather than acknowledge the cloud route.
    await expect(
      configureEgressRoutes(routesClient(missing).client, egress, [
        route,
        { screenId: "bot-2", linkId: link },
      ]),
    ).rejects.toThrow(EGRESS_UNROUTED_MESSAGE);
  });

  it("never sends more routes than a control server takes, naming the rest unrouted", async () => {
    const { client, sent } = routesClient(() => Response.json({ ok: true }));
    const many = Array.from({ length: MAX_EGRESS_ROUTES + 2 }, (_, index) => ({
      screenId: `bot-${index}`,
      linkId: link,
    }));
    const unrouted = await configureEgressRoutes(client, egress, many);
    const body = sent[0]?.body as { routes: Array<{ screen: string }> };
    expect(body.routes.map((each) => each.screen)).toEqual(
      many.slice(0, MAX_EGRESS_ROUTES).map((each) => each.screenId),
    );
    expect(unrouted).toEqual(new Set([`bot-${MAX_EGRESS_ROUTES}`, `bot-${MAX_EGRESS_ROUTES + 1}`]));
  });

  it("caps the routes exactly where the control server does", () => {
    // More than an owner's every bot and task session: (20 + 1) x (1 + 20).
    expect(MAX_EGRESS_ROUTES).toBeGreaterThanOrEqual(21 * 21);
    const control = readFileSync(
      new URL("../../../infra/computer/control.py", import.meta.url),
      "utf8",
    );
    expect(control).toMatch(new RegExp(`^MAX_EGRESS_ROUTES = ${MAX_EGRESS_ROUTES}$`, "m"));
  });

  it.each([400, 401, 500])("fails on a %i so the caller fails closed", async (status) => {
    const { client } = routesClient(() => Response.json({ error: "invalid egress" }, { status }));
    await expect(configureEgressRoutes(client, egress, [])).rejects.toThrow(
      `Computer control /v1/egress/routes failed (${status})`,
    );
  });

  it("redacts each route's password from a failure", async () => {
    const { client } = routesClient(() =>
      Response.json({ error: `echoed ${sandboxPassword}` }, { status: 400 }),
    );
    const error = await configureEgressRoutes(client, egress, [route]).then(
      () => undefined,
      (cause: unknown) => cause as Error,
    );
    expect(error?.message).toContain("[redacted]");
    expect(error?.message).not.toContain(sandboxPassword);
  });
});

describe("createEgressSender", () => {
  const egress = {
    host: "203.0.113.10",
    port: 443,
    fingerprint: "0123456789abcdef".repeat(4),
    secret: "test-egress-secret",
  };
  const screen = { machineId: "machine-1", screenId: "bot-1" };
  const table = [{ screenId: "bot-1", linkId: "00000000-0000-4000-8000-000000000001" }];

  it("does not enable cloud egress while owner routes are pending or fail", async () => {
    let release: (routes: EgressRoute[]) => void = () => {};
    const pending = new Promise<EgressRoute[]>((resolve) => {
      release = resolve;
    });
    const recorder = recordingFetch();
    const client = createComputerControlClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl: recorder.fetchImpl,
    });
    const sender = createEgressSender(egress, async () => pending);
    const sending = sender.send(screen, "desktop-1", () => client);
    await Promise.resolve();
    await Promise.resolve();
    expect(recorder.sent).toEqual([]);
    release(table);
    await sending;
    expect(recorder.sent.map((request) => new URL(request.url).pathname)).toEqual([
      "/v1/egress/routes",
      "/v1/egress",
    ]);

    recorder.sent.length = 0;
    const failed = createEgressSender(egress, async () => {
      throw new Error("Route lookup failed.");
    });
    await expect(failed.send(screen, "desktop-2", () => client)).rejects.toThrow(
      "Route lookup failed.",
    );
    expect(recorder.sent).toEqual([]);
  });

  it("bounds a stalled lookup and lets the next send recover without a late stale write", async () => {
    vi.useFakeTimers();
    try {
      let release: (routes: EgressRoute[]) => void = () => {};
      const stalled = new Promise<EgressRoute[]>((resolve) => {
        release = resolve;
      });
      const resolve = vi.fn().mockReturnValueOnce(stalled).mockResolvedValue(table);
      const recorder = recordingFetch();
      const client = createComputerControlClient({
        baseUrl: BASE_URL,
        token: TOKEN,
        fetchImpl: recorder.fetchImpl,
      });
      const sender = createEgressSender(egress, resolve);
      const failed = expect(sender.send(screen, "desktop-1", () => client)).rejects.toThrow(
        "The computer connection could not be configured. Try again.",
      );
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      await failed;
      expect(recorder.sent).toEqual([]);
      await sender.send(screen, "desktop-1", () => client);
      release([]);
      await Promise.resolve();
      expect(recorder.sent.map((request) => new URL(request.url).pathname)).toEqual([
        "/v1/egress/routes",
        "/v1/egress",
      ]);
      expect(recorder.sent[0]?.body).toMatchObject({ routes: [{ screen: "bot-1" }] });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("incremental computer frames", () => {
  const meta = {
    revision: "boot_2",
    width: 960,
    height: 600,
    screen: { width: 1920, height: 1200 },
    patch: { base: "boot_1", x: 8, y: 16, width: 40, height: 50 },
  };
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const headers = { "content-type": "image/jpeg", "x-hush-frame": JSON.stringify(meta) };
  const response = () => new Response(bytes, { headers });

  it("preserves binary bytes, authenticates and encodes its bound screen and revision", async () => {
    const { sent, fetchImpl } = recordingFetch(response);
    const client = createComputerControlClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      screenId: "a b&c=d/e",
      fetchImpl,
    });
    expect(
      await client.frame({ after: "boot_1", maxWidth: 960 }, new AbortController().signal),
    ).toEqual({ frame: { meta, contentType: "image/jpeg", bytes }, waited: false });
    const request = sent[0];
    expect(request).toMatchObject({ authorization: `Bearer ${TOKEN}`, method: "GET" });
    const query = new URL(request?.url ?? "").searchParams;
    expect([...query.entries()]).toEqual([
      ["screen", "a b&c=d/e"],
      ["after", "boot_1"],
      ["maxWidth", "960"],
    ]);
  });

  it("does not add a screen or optional query for the machine's default screen", async () => {
    const { sent, fetchImpl } = recordingFetch(response);
    const { client } = clientFor({ fetchImpl });
    await client.frame({}, new AbortController().signal);
    expect(sent[0]?.url).toBe(`${BASE_URL}/v1/frame`);
  });

  it("returns unchanged without a frame and identifies old images for legacy fallback", async () => {
    const unchanged = clientFor({
      fetchImpl: recordingFetch(() => new Response(null, { status: 204 })).fetchImpl,
    });
    expect(await unchanged.client.frame({}, new AbortController().signal)).toEqual({
      frame: null,
      waited: false,
    });
    const legacy = clientFor({
      fetchImpl: recordingFetch(() => new Response("missing", { status: 404 })).fetchImpl,
    });
    await expect(legacy.client.frame({}, new AbortController().signal)).rejects.toBeInstanceOf(
      ComputerFrameUnsupportedError,
    );
  });

  it.each([
    { "content-type": "image/svg+xml" },
    { "x-hush-frame": "invalid JSON" },
    { "x-hush-frame": JSON.stringify({ ...meta, width: 1921 }) },
    { "x-hush-frame": JSON.stringify({ ...meta, patch: { ...meta.patch, x: 950 } }) },
  ])("refuses unsafe metadata or image types before reading the body: %j", async (override) => {
    const cancel = vi.fn();
    const { client } = clientFor({
      fetchImpl: recordingFetch(
        () =>
          new Response(new ReadableStream({ cancel }), {
            headers: { ...headers, ...override },
          }),
      ).fetchImpl,
    });
    await expect(client.frame({}, new AbortController().signal)).rejects.toThrow(
      "unexpected response shape",
    );
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([true, false])("bounds image bytes with advertised length=%s", async (advertised) => {
    const cancel = vi.fn();
    const { client } = clientFor({
      fetchImpl: recordingFetch(
        () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.enqueue(new Uint8Array(1024 * 1024));
              },
              cancel,
            }),
            {
              headers: {
                ...headers,
                ...(advertised ? { "content-length": String(COMPUTER_FRAME_MAX_BYTES + 1) } : {}),
              },
            },
          ),
      ).fetchImpl,
    });
    await expect(client.frame({}, new AbortController().signal)).rejects.toThrow("exceeded");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("redacts non-404 failures and does not confuse them with unsupported images", async () => {
    const { client } = clientFor({
      fetchImpl: recordingFetch(() => new Response(`denied ${TOKEN}`, { status: 403 })).fetchImpl,
    });
    await expect(client.frame({}, new AbortController().signal)).rejects.toThrow(
      "Computer control /v1/frame failed (403): denied [redacted]",
    );
  });

  it("propagates cancellation and disallows redirects", async () => {
    const controller = new AbortController();
    const failure = vi.fn();
    const { client } = clientFor({
      onConnectionFailure: failure,
      fetchImpl: (async (_input, init) => {
        expect(init?.redirect).toBe("error");
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        });
      }) as typeof fetch,
    });
    const frame = client.frame({}, controller.signal);
    controller.abort();
    await expect(frame).rejects.toMatchObject({ name: "AbortError" });
    expect(failure).not.toHaveBeenCalled();
  });

  it("rejects invalid options and already-aborted requests before opening a connection", async () => {
    const fetchImpl = vi.fn();
    const { client } = clientFor({ fetchImpl });
    await expect(client.frame({ maxWidth: 9999 }, new AbortController().signal)).rejects.toThrow(
      "Invalid computer frame request",
    );
    await expect(client.frame({}, AbortSignal.abort())).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("frame holds and screenshots", () => {
  const meta = {
    revision: "boot_2",
    width: 960,
    height: 600,
    screen: { width: 1920, height: 1200 },
  };

  function holdingFetch(reply: () => Response) {
    const sent: { url: string; wait: string | null }[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      sent.push({ url: String(input), wait: new Headers(init?.headers).get("x-hush-frame-wait") });
      return reply();
    }) as typeof fetch;
    return { sent, fetchImpl };
  }

  it("sends the hold as a header, never a query key, and reads whether it was honoured", async () => {
    const { sent, fetchImpl } = holdingFetch(
      () => new Response(null, { status: 204, headers: { "x-hush-frame-waited": "1" } }),
    );
    const client = createComputerControlClient({ baseUrl: BASE_URL, token: TOKEN, fetchImpl });
    expect(
      await client.frame(
        { after: "boot_1", maxWidth: 960, waitMs: 10_000 },
        new AbortController().signal,
      ),
    ).toEqual({ frame: null, waited: true });
    expect(sent[0]?.wait).toBe("10000");
    expect([...new URL(sent[0]?.url ?? "").searchParams.keys()]).toEqual(["after", "maxWidth"]);
    await client.frame({ after: "boot_1" }, new AbortController().signal);
    expect(sent[1]?.wait).toBeNull();
  });

  it("marks a held full frame as held, and an unmarked one as not", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const headers = { "content-type": "image/jpeg", "x-hush-frame": JSON.stringify(meta) };
    const held = holdingFetch(
      () => new Response(bytes, { headers: { ...headers, "x-hush-frame-waited": "1" } }),
    );
    const client = createComputerControlClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl: held.fetchImpl,
    });
    expect(await client.frame({ waitMs: 10_000 }, new AbortController().signal)).toEqual({
      frame: { meta, contentType: "image/jpeg", bytes },
      waited: true,
    });
    const plain = createComputerControlClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl: holdingFetch(() => new Response(bytes, { headers })).fetchImpl,
    });
    expect((await plain.frame({}, new AbortController().signal)).waited).toBe(false);
  });

  it("gives a held request its hold on top of the capture's deadline", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { fetchImpl } = holdingFetch(() => new Response(null, { status: 204 }));
    const client = createComputerControlClient({ baseUrl: BASE_URL, token: TOKEN, fetchImpl });
    await client.frame({ waitMs: 10_000 }, new AbortController().signal);
    expect(timeout).toHaveBeenLastCalledWith(REQUEST_TIMEOUT_MS + 10_000);
    await client.frame({}, new AbortController().signal);
    expect(timeout).toHaveBeenLastCalledWith(REQUEST_TIMEOUT_MS);
    timeout.mockRestore();
  });

  it("maps the control server's screenshot to one image and its type", () => {
    const geometry = { width: 2, height: 1, screen: { width: 4, height: 2 } };
    expect(
      screenshotOf(
        ObserveResponseSchema.parse({ ...geometry, jpegBase64: "/9j/", mediaType: "image/jpeg" }),
      ),
    ).toEqual({ base64: "/9j/", mediaType: "image/jpeg", ...geometry });
    // An image from before the format option: a PNG, typed by its field.
    expect(screenshotOf(ObserveResponseSchema.parse({ ...geometry, pngBase64: "iVBO" }))).toEqual({
      base64: "iVBO",
      mediaType: "image/png",
      ...geometry,
    });
    // The field that carries the image decides, never a declared type.
    expect(
      screenshotOf(
        ObserveResponseSchema.parse({ ...geometry, pngBase64: "iVBO", mediaType: "image/jpeg" }),
      ).mediaType,
    ).toBe("image/png");
    expect(ObserveResponseSchema.safeParse(geometry).success).toBe(false);
  });

  it("asks for a format and a settle only when the caller does", () => {
    expect(observeRequestBody()).toEqual({});
    expect(observeRequestBody({ format: "png" })).toEqual({});
    expect(observeRequestBody({ maxWidth: 1280, format: "jpeg", settleMs: 300 })).toEqual({
      maxWidth: 1280,
      format: "jpeg",
      settleMs: 300,
    });
  });
});

describe("the fake computer's frames", () => {
  it("answers a new viewer at once, holds a known screen until input, and ends a hold on abort or deadline", async () => {
    const computer = createFakeComputerProvider().computer({ machineId: "m1", screenId: "s1" });
    await computer.ensureRunning();
    const frame = computer.frame?.bind(computer);
    if (!frame) throw new Error("the fake computer serves frames");
    const first = await frame({ maxWidth: 640 }, new AbortController().signal);
    expect(first.waited).toBe(false);
    const revision = first.frame?.meta.revision;
    expect(revision).toBeTruthy();
    // A zero hold is no hold.
    expect(await frame({ after: revision, waitMs: 0 }, new AbortController().signal)).toEqual({
      frame: null,
      waited: false,
    });
    // Input ends a hold with the changed screen.
    const held = frame({ after: revision, waitMs: 10_000 }, new AbortController().signal);
    await computer.act([{ type: "move", x: 1, y: 2 }]);
    const woken = await held;
    expect(woken.waited).toBe(true);
    expect(woken.frame?.meta.revision).not.toBe(revision);
    const next = woken.frame?.meta.revision;
    // The viewer going away ends a hold with nothing, whenever it goes.
    const controller = new AbortController();
    const aborted = frame({ after: next, waitMs: 10_000 }, controller.signal);
    controller.abort();
    expect(await aborted).toEqual({ frame: null, waited: true });
    expect(await frame({ after: next, waitMs: 10_000 }, AbortSignal.abort())).toEqual({
      frame: null,
      waited: true,
    });
    // An unchanged screen answers at the deadline.
    expect(await frame({ after: next, waitMs: 20 }, new AbortController().signal)).toEqual({
      frame: null,
      waited: true,
    });
  });
});
