import { createHash } from "node:crypto";
import type { ComputerEgress } from "@hush/adapters";
import {
  createFakeComputerProvider,
  createFakeHostComputerProvider,
  createScriptedRuntime,
  relayDesktopPasswordFor,
} from "@hush/adapters";
import type {
  appContract,
  BootProgress,
  BotEvent,
  ComputerState,
  ComputerStatus,
  Inference,
  ModelOption,
  PlanId,
  StreamFrame,
} from "@hush/contracts";
import {
  BOT_CONTROL,
  BOT_SESSION_LIMIT,
  CMO_PRIOR_KIT_BODIES,
  CMO_ROLES,
  CMO_SECTIONS,
  COMPUTER_RESET_WORD,
  findBotTemplate,
  findSkill,
  INTRO_QUESTION_BLOCK_ID,
  introductionBlocks,
  openTarget,
  PAGE_DEPTH_MAX,
  PAGE_SEARCH_RESULTS_MAX,
  PAGES_PER_SPACE_MAX,
  RULES_PER_ACCOUNT_MAX,
  SCHEDULE_DAYS,
  SCHEDULES_PER_BOT_MAX,
  SPACES_PER_WORKSPACE_MAX,
} from "@hush/contracts";
import type {
  AgentRunRequest,
  AgentRuntime,
  AgentToolResult,
  BillingProvider,
  Computer,
  ComputerFrame,
  ComputerProvider,
  EnsureRunningOptions,
  Repos,
  ScreenRef,
} from "@hush/core";
import {
  ComputerFrameUnsupportedError,
  cmoPageId,
  cmoSectionId,
  createMemoryRepos,
  egressGrantState,
  egressRoutesFor,
  hashSessionToken,
  IDLE_SWEEP_MS,
  planCmoStructure,
  productResearchPrompt,
  SCHEDULED_PROMPT_PREFIX,
  sharedMachineId,
} from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { SCHEDULE_TICK_MS } from "./scheduler.js";

/** Plain-http cookies carry the API port; the harness runs on the default one. */
const SESSION_COOKIE_NAME = "hush_session_3102";
const SESSION_COOKIE_PREFIX = `${SESSION_COOKIE_NAME}=`;
const ACCOUNT_NUMBER_PATTERN = /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){5}$/;
const UNKNOWN_ACCOUNT_NUMBER = "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A bot's browser that leaves through hush, not its owner's Mac. */
const EGRESS_OFF = { on: false, since: null };

/** The owner's one shared machine, which every bot of theirs runs on. */
async function machineOf(client: { auth: { me(): Promise<{ userId: string }> } }): Promise<string> {
  return sharedMachineId((await client.auth.me()).userId);
}

interface CookieJar {
  cookie: string | null;
  lastSetCookie: string | null;
}

function createHarness(
  options: {
    secureCookies?: boolean;
    port?: number;
    allowedOrigins?: readonly string[];
    billing?: BillingProvider;
    sessionRecheckMs?: number;
    accessCode?: string;
    runtime?: AgentRuntime | null;
    computers?: ComputerProvider | null;
    egress?: ComputerEgress | null;
    localComputers?: ComputerProvider | null;
    model?: string | null;
    models?: ModelOption[];
    runtimeFor?: (model: string) => AgentRuntime | undefined;
    repos?: Repos;
    now?: () => Date;
    computerIdleMs?: number;
    /** Off unless a test drives schedules, so timer counts stay the app's own. */
    scheduleTickMs?: number;
    /** Off unless a test drives idle sign-ins, for the same reason. */
    signInSweepMs?: number;
  } = {},
) {
  const repos = options.repos ?? createMemoryRepos();
  const app = createApp({
    repos,
    secureCookies: options.secureCookies ?? false,
    scheduleTickMs: options.scheduleTickMs ?? 0,
    signInSweepMs: options.signInSweepMs ?? 0,
    runtime: options.runtime ?? null,
    computers: options.computers ?? null,
    egress: options.egress ?? null,
    localComputers: options.localComputers ?? null,
    model: options.model ?? null,
    ...(options.models ? { models: options.models } : {}),
    ...(options.runtimeFor ? { runtimeFor: options.runtimeFor } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.computerIdleMs !== undefined ? { computerIdleMs: options.computerIdleMs } : {}),
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(options.allowedOrigins ? { allowedOrigins: options.allowedOrigins } : {}),
    ...(options.billing ? { billing: options.billing } : {}),
    ...(options.accessCode !== undefined ? { accessCode: options.accessCode } : {}),
    ...(options.sessionRecheckMs !== undefined
      ? { sessionRecheckMs: options.sessionRecheckMs }
      : {}),
  });
  return { app, repos, ...connect(app) };
}

/** A client with its own cookie jar, so one app can serve several accounts. */
function connect(app: Hono, headers: Record<string, string> = {}) {
  const jar: CookieJar = { cookie: null, lastSetCookie: null };
  const link = new RPCLink({
    url: "http://hush.test/rpc",
    fetch: async (input, init) => {
      const request = new Request(input, init);
      for (const [name, value] of Object.entries(headers)) request.headers.set(name, value);
      if (jar.cookie) request.headers.set("cookie", jar.cookie);
      const response = await app.request(request);
      const setCookie = response.headers.getSetCookie().at(-1);
      if (setCookie !== undefined) {
        jar.lastSetCookie = setCookie;
        const pair = setCookie.split(";", 1)[0] ?? "";
        const value = pair.slice(pair.indexOf("=") + 1);
        jar.cookie = value.length > 0 ? pair : null;
      }
      return response;
    },
  });
  const client: ContractRouterClient<typeof appContract> = createORPCClient(link);
  return { client, jar };
}

function sessionTokenFrom(jar: CookieJar): string {
  const cookie = jar.cookie;
  if (!cookie?.startsWith(SESSION_COOKIE_PREFIX)) throw new Error("expected a session cookie");
  return cookie.slice(SESSION_COOKIE_PREFIX.length);
}

const TEAM_NAME = "Night Shift";
const TEST_REPLY = "Checked the island map and tidied the files.";

/**
 * Inline scripted runtime: emits a delta, runs one shell tool call through
 * the computer, then streams its closing line and finishes. Defined here to
 * keep the test self-contained.
 */
function createTestRuntime(inference: Inference = "standard"): AgentRuntime {
  return {
    inference,
    async *run({ executeTool, tools }) {
      yield { type: "text", delta: "Looking around. " };
      if (tools.some((tool) => tool.name === "shell")) {
        yield { type: "step.finished" };
        yield { type: "tool.called", name: "shell" };
        const started = Date.now();
        const result = await executeTool("shell", { command: "echo ready" });
        yield {
          type: "tool.completed",
          name: "shell",
          outcome: result.isError ? "error" : "ok",
          durationMs: Date.now() - started,
        };
      }
      yield { type: "text", delta: TEST_REPLY };
      yield { type: "step.finished" };
      yield { type: "done", text: TEST_REPLY };
    },
  };
}

/** The reply's blocks `createTestRuntime` leaves behind with a shell. */
const TEST_REPLY_BLOCKS = [
  { kind: "text", text: "Looking around." },
  { kind: "tool", name: "shell", status: "complete" },
  { kind: "text", text: TEST_REPLY },
];

type AppClient = ContractRouterClient<typeof appContract>;

/** A new account with a team on the largest plan, so every gated action passes. */
async function signIn(
  client: AppClient,
  planId: PlanId = "top_secret",
): Promise<{ accountNumber: string }> {
  const { accountNumber } = await client.auth.onboard();
  await client.auth.confirmBackup();
  await client.teams.create({ name: TEAM_NAME });
  await client.billing.subscribe({ planId, term: "month" });
  return { accountNumber };
}

/** Follows the account stream until `until` says so; returns every frame it saw. */
async function consumeStream(
  client: AppClient,
  cursors: Record<string, number>,
  until: (frame: StreamFrame) => boolean,
): Promise<StreamFrame[]> {
  const controller = new AbortController();
  const collected: StreamFrame[] = [];
  try {
    const stream = await client.events.subscribe({ cursors }, { signal: controller.signal });
    for await (const frame of stream) {
      if (frame.kind === "heartbeat") continue;
      collected.push(frame);
      if (until(frame)) break;
    }
  } finally {
    controller.abort();
  }
  return collected;
}

const settles = (botId: string) => (frame: StreamFrame) =>
  frame.kind === "event" &&
  frame.botId === botId &&
  (frame.event.type === "run.completed" ||
    frame.event.type === "run.failed" ||
    frame.event.type === "run.cancelled");

/** Follows the bot's durable events from seq 0 until the run settles. */
async function consumeRun(client: AppClient, botId: string): Promise<BotEvent[]> {
  const frames = await consumeStream(client, { [botId]: 0 }, settles(botId));
  return frames.flatMap((frame) =>
    frame.kind === "event" && frame.botId === botId ? [frame.event] : [],
  );
}

/** Waits until the bot's chat holds `count` messages and no run is live. */
async function untilSettled(client: AppClient, botId: string, count: number) {
  const settled = async () => {
    const { messages, run } = await client.chat.get({ botId });
    return messages.length >= count && run?.status !== "queued" && run?.status !== "running";
  };
  while (!(await settled())) await sleep(1);
}

/** Waits until the computer reports `state`; new bots boot their computer on their own. */
async function untilComputer(client: AppClient, botId: string, state: ComputerState) {
  while ((await client.computer.status({ botId })).status.state !== state) await sleep(1);
}

/** A live screen's first chunk as text; then lets go of the stream, which never ends on its own. */
async function firstChunk(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("expected a body");
  try {
    const { value } = await reader.read();
    return Buffer.from(value ?? []).toString("latin1");
  } finally {
    await reader.cancel();
  }
}

/** Reads a stream until `needle` shows up (or it ends), then lets go of it. */
async function untilText(response: Response, needle: string): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("expected a body");
  let text = "";
  try {
    while (!text.includes(needle)) {
      const { done, value } = await reader.read();
      if (done) break;
      text += Buffer.from(value ?? []).toString("utf8");
    }
    return text;
  } finally {
    await reader.cancel();
  }
}

/** Every computer.status the bot's stream has carried, oldest first. */
async function computerStatuses(repos: Repos, botId: string): Promise<ComputerStatus[]> {
  return (await repos.events.listSince(botId, 0))
    .filter(
      (event): event is Extract<BotEvent, { type: "computer.status" }> =>
        event.type === "computer.status",
    )
    .map((event) => event.status);
}

/** Holds each ensureRunning call at its gate until released; counts calls. */
function createGatedProvider(
  hold: (call: number, options?: EnsureRunningOptions) => Promise<void>,
) {
  const inner = createFakeComputerProvider();
  const calls = { status: 0, ensureRunning: 0 };
  const provider: ComputerProvider = {
    kind: "fake",
    computer(screen) {
      const computer = inner.computer(screen);
      return {
        ...computer,
        async status() {
          calls.status += 1;
          return computer.status();
        },
        async ensureRunning(options) {
          calls.ensureRunning += 1;
          await hold(calls.ensureRunning, options);
          await computer.ensureRunning(options);
        },
      } satisfies Computer;
    },
  };
  return { provider, inner, calls };
}

function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

function renderLogArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    return String(arg);
  }
}

describe("healthz", () => {
  it("responds without auth", async () => {
    const { app } = createHarness();
    const response = await app.request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});

describe("rpc", () => {
  it("pings", async () => {
    const { client } = createHarness();
    expect(await client.health.ping()).toEqual({ ok: true });
  });

  it("runs onboard, login, me, team, plan, bot create and bot list end to end", async () => {
    const { client, jar } = createHarness();
    const { accountNumber } = await client.auth.onboard();
    expect(accountNumber).toMatch(ACCOUNT_NUMBER_PATTERN);
    // Onboarding signs the new account in at once.
    expect(jar.cookie).toMatch(new RegExp(`^${SESSION_COOKIE_NAME}=.+`));
    expect(jar.lastSetCookie).toContain("HttpOnly");
    expect(jar.lastSetCookie).toContain("SameSite=Lax");
    expect(jar.lastSetCookie).toContain("Path=/");
    // The session's own 30 days, less the moment the request took.
    expect(jar.lastSetCookie).toMatch(/Max-Age=259(?:2000|1999)(?:;|$)/);
    expect(jar.lastSetCookie).toMatch(/Expires=\w{3}, /);
    expect(jar.lastSetCookie).not.toContain("Secure");
    expect(await client.auth.me()).toMatchObject({
      backupConfirmed: false,
      team: null,
      subscription: null,
    });

    expect(await client.auth.login({ accountNumber })).toEqual({ ok: true });
    expect(jar.cookie).toMatch(new RegExp(`^${SESSION_COOKIE_NAME}=.+`));

    const me = await client.auth.me();
    expect(me.userId).toBeTruthy();
    expect(Number.isNaN(Date.parse(me.createdAt))).toBe(false);
    // Logging in proves the number was saved.
    expect(me.backupConfirmed).toBe(true);

    await client.teams.create({ name: "Night Shift" });
    await client.billing.subscribe({ planId: "top_secret", term: "month" });

    const { bot } = await client.bots.create({ name: "Scout" });
    expect(bot).toMatchObject({
      name: "Scout",
      description: "",
      character: "hush",
    });
    expect(Number.isNaN(Date.parse(bot.createdAt))).toBe(false);

    const { bots } = await client.bots.list();
    expect(bots).toEqual([bot]);
  });

  it("preserves the chosen character and computer type and trims bot text", async () => {
    const { client } = createHarness();
    await signIn(client);

    const { bot } = await client.bots.create({
      name: "  Navigator  ",
      description: "  Organize a collection of fictional maps.  ",
      character: "lens",
    });

    expect(bot).toMatchObject({
      name: "Navigator",
      description: "Organize a collection of fictional maps.",
      character: "lens",
    });
    expect(await client.bots.list()).toEqual({ bots: [bot] });
  });

  it("stores a new bot's introduction, and the option its first message picks", async () => {
    const requests: AgentRunRequest[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        requests.push(request);
        yield { type: "done", text: "On it." };
      },
    };
    const { client } = createHarness({ runtime });
    await signIn(client);

    const { bot } = await client.bots.create({
      name: "Scout",
      character: "scout",
      introduce: true,
    });
    const intro = introductionBlocks({ name: "Scout", character: "scout" });
    expect((await client.chat.get({ botId: bot.id })).messages).toEqual([
      { id: expect.any(String), seq: 1, role: "bot", blocks: intro, createdAt: expect.any(String) },
    ]);

    await client.chat.send({
      botId: bot.id,
      text: "Documents and notes",
      clientNonce: "intro-pick",
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [2] },
    });
    await untilSettled(client, bot.id, 3);
    const { messages } = await client.chat.get({ botId: bot.id });
    expect(messages.map((message) => [message.seq, message.role])).toEqual([
      [1, "bot"],
      [2, "user"],
      [3, "bot"],
    ]);
    expect(messages[0]?.blocks).toEqual([intro[0], { ...intro[1], answer: { selected: [2] } }]);
    expect(messages[1]?.blocks).toEqual([{ kind: "text", text: "Documents and notes" }]);
    // The model is told the introduction, question and all, as its own opening:
    // the conversation it reads starts with the owner, as every model accepts.
    expect(requests[0]?.history).toEqual([]);
    expect(requests[0]?.prompt).toBe("Documents and notes");
    expect(requests[0]?.system).toContain(
      "You opened this chat, before your owner said anything, with:\n\nHi, I'm Scout! Ready to explore.",
    );
    expect(requests[0]?.system).toContain(
      "What would you most like help with?\n1. Research and summaries",
    );

    // Without it, a new bot's chat starts empty.
    const { bot: plain } = await client.bots.create({ name: "Plain" });
    expect((await client.chat.get({ botId: plain.id })).messages).toEqual([]);
  });

  it("creates a CMO kit once with its specialized intro and refuses foreign setup retries", async () => {
    const repos = createMemoryRepos();
    const { client, app } = createHarness({ repos });
    await signIn(client, "classified");
    const input = { name: "CMO", templateId: "cmo", clientNonce: "fake-template-create" } as const;
    const { bot } = await client.bots.create(input);
    expect(bot).toMatchObject({
      templateId: "cmo",
      templateSetup: "ready",
      templateSpaceId: expect.any(String),
    });
    expect(await client.bots.create(input)).toEqual({ bot });
    const chat = await client.chat.get({ botId: bot.id });
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0]?.blocks).toEqual(introductionBlocks(bot));
    const stored = (await repos.bots.findById(bot.id))!;
    const team = (await repos.teams.findByOwnerId(stored.userId))!;
    // The template's own pages inside its four sections; slots arrive only with a confirmed plan.
    expect(
      (await repos.pages.listBySpace(team.id, bot.templateSpaceId!))
        .map((page) => page.title)
        .sort(),
    ).toEqual(
      [
        ...CMO_SECTIONS.map((section) => section.title),
        ...(findBotTemplate("cmo")?.pages.map((page) => page.title) ?? []),
      ].sort(),
    );
    expect(await repos.schedules.listByBot(bot.id)).toEqual([]);
    const { client: other } = connect(app);
    await signIn(other);
    await expect(other.bots.retryTemplateSetup({ botId: bot.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("keeps a failed CMO setup and intro available, then retries its existing workspace", async () => {
    const repos = createMemoryRepos();
    const complete = vi
      .spyOn(repos.bots, "completeTemplateSetup")
      .mockRejectedValueOnce(new Error("fake storage failure"));
    const { client } = createHarness({ repos });
    await signIn(client);
    const { bot } = await client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "fake-pending-template",
    });
    expect(bot.templateSetup).toBe("pending");
    expect((await client.chat.get({ botId: bot.id })).messages[0]?.blocks).toEqual(
      introductionBlocks(bot),
    );
    const { bot: ready } = await client.bots.retryTemplateSetup({ botId: bot.id });
    expect(ready).toMatchObject({
      id: bot.id,
      templateSpaceId: bot.templateSpaceId,
      templateSetup: "ready",
    });
    expect((await client.chat.get({ botId: bot.id })).messages).toHaveLength(1);
    expect((await client.bots.retryTemplateSetup({ botId: bot.id })).bot).toEqual(ready);
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("allows URL-first CMO creation to suppress the intro while omitted introduce keeps the default", async () => {
    const { client } = createHarness();
    await signIn(client, "classified");
    const input = {
      name: "CMO",
      templateId: "cmo",
      clientNonce: "url-first-template",
      introduce: false,
    } as const;
    const { bot } = await client.bots.create(input);
    expect(bot.templateSetup).toBe("ready");
    expect((await client.chat.get({ botId: bot.id })).messages).toEqual([]);
    expect(await client.bots.create(input)).toEqual({ bot });
    expect((await client.chat.get({ botId: bot.id })).messages).toEqual([]);
    const { bot: standard } = await client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "standard-template",
    });
    expect((await client.chat.get({ botId: standard.id })).messages[0]?.blocks).toEqual(
      introductionBlocks(standard),
    );
  });

  it("the offline runtime asks when told to, and the pick reaches its next turn", async () => {
    const scripted = createScriptedRuntime();
    const requests: AgentRunRequest[] = [];
    const runtime: AgentRuntime = {
      inference: scripted.inference,
      run(request) {
        requests.push(request);
        return scripted.run(request);
      },
    };
    const { client } = createHarness({ runtime });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });

    // A client from before questions is never asked one: it couldn't show it.
    await client.chat.send({ botId: bot.id, text: "Ask me first.", clientNonce: "ask-0" });
    await untilSettled(client, bot.id, 2);
    const unasked = (await client.chat.get({ botId: bot.id })).messages[1];
    expect(unasked?.blocks.some((block) => block.kind === "question")).toBe(false);
    expect(requests[0]?.tools.some((tool) => tool.name === "ask")).toBe(false);

    await client.chat.send({
      botId: bot.id,
      text: "Ask me first.",
      clientNonce: "ask-1",
      questions: true,
    });
    await untilSettled(client, bot.id, 4);
    const asked = (await client.chat.get({ botId: bot.id })).messages[3];
    // The reply ends on its question, open until the owner answers.
    const question = asked?.blocks.at(-1);
    expect(asked?.blocks[0]).toMatchObject({ kind: "text", text: "Happy to help." });
    expect(question).toMatchObject({
      kind: "question",
      question: "Where should we start?",
      recommended: 0,
    });
    expect(question).not.toHaveProperty("answer");
    if (question?.kind !== "question") throw new Error("expected a question");

    await client.chat.send({
      botId: bot.id,
      text: "Deep dive",
      clientNonce: "ask-2",
      answering: { blockId: question.id, selected: [1] },
      questions: true,
    });
    await untilSettled(client, bot.id, 6);
    const { messages } = await client.chat.get({ botId: bot.id });
    expect(messages[3]?.blocks.at(-1)).toMatchObject({ answer: { selected: [1] } });
    expect(requests[2]?.prompt).toBe("Deep dive");
    expect(requests[2]?.history.at(-1)).toEqual({
      role: "assistant",
      text: expect.stringContaining("Where should we start?\n1. Quick summary (recommended)"),
    });
  });

  it("renames only the owner's bot", async () => {
    const { app, client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "My bot" });
    const { bot: renamed } = await client.bots.rename({ botId: bot.id, name: "  Scout  " });
    expect(renamed).toEqual({ ...bot, name: "Scout" });
    expect((await client.bots.list()).bots).toEqual([renamed]);
    await expect(client.bots.rename({ botId: bot.id, name: "   " })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    const other = connect(app).client;
    await signIn(other);
    await expect(other.bots.rename({ botId: bot.id, name: "Mine" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await client.bots.list()).bots[0]?.name).toBe("Scout");
  });

  it("rejects invalid bot configuration without creating bots", async () => {
    const { client } = createHarness();
    await signIn(client);

    await expect(
      // @ts-expect-error Exercise runtime validation of an unsupported character.
      client.bots.create({ name: "Scout", character: "unknown" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    await expect(
      client.bots.create({ name: "Scout", description: "a".repeat(281) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    expect(await client.bots.list()).toEqual({ bots: [] });
  });

  it("creates owned task sessions that inherit settings and survive app reconstruction", async () => {
    // A clock that never repeats a millisecond, so the parent always lists first.
    let tick = Date.now();
    const { client, repos } = createHarness({ now: () => new Date(tick++) });
    const { accountNumber } = await signIn(client);
    const { bot: parent } = await client.bots.create({
      name: "Sample assistant",
      description: "Keep fictional campaign plans organized.",
      character: "lens",
    });
    const { bot: session } = await client.bots.createSession({
      botId: parent.id,
      name: "  Sample campaign  ",
      task: "  Draft a fictional campaign without publishing.  ",
    });
    expect(session).toMatchObject({
      parentBotId: parent.id,
      name: "Sample campaign",
      task: "Draft a fictional campaign without publishing.",
      description: parent.description,
      character: parent.character,
    });
    expect(parent).not.toHaveProperty("parentBotId");
    expect(session).not.toHaveProperty("userId");
    expect(await client.bots.list()).toEqual({ bots: [parent, session] });
    expect((await client.chat.get({ botId: session.id })).messages).toEqual([]);

    const restarted = createHarness({ repos }).client;
    await restarted.auth.login({ accountNumber });
    expect(await restarted.bots.list()).toEqual({ bots: [parent, session] });
  });

  it("opens a retry-safe blank sub task and returns its first-message title on send", async () => {
    const { client } = createHarness();
    await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Parent helper" });
    const open = { botId: parent.id, clientNonce: "open-sub-task" };
    const { bot: child } = await client.bots.createSession(open);
    expect(child.name).toBe("Sub task");
    expect(child).not.toHaveProperty("task");
    expect(child).not.toHaveProperty("userId");
    expect((await client.chat.get({ botId: child.id })).messages).toEqual([]);
    expect(await client.bots.createSession(open)).toEqual({ bot: child });
    const sent = await client.chat.send({
      botId: child.id,
      text: "Manage my Instagram account",
      clientNonce: "first-message",
    });
    expect(sent.bot).toMatchObject({
      id: child.id,
      parentBotId: parent.id,
      name: "Manage my Instagram account",
      task: "Manage my Instagram account",
    });
    expect(sent.bot).not.toHaveProperty("userId");
    expect((await client.bots.createSession(open)).bot).toEqual(sent.bot);
    // Other words under the first message's nonce are refused, never a retitle.
    await expect(
      client.chat.send({ botId: child.id, text: "Changed retry", clientNonce: "first-message" }),
    ).rejects.toMatchObject({ code: "SEND_MISMATCH", status: 409 });
    const replay = await client.chat.send({
      botId: child.id,
      text: "Manage my Instagram account",
      clientNonce: "first-message",
    });
    expect(replay.runId).toBe(sent.runId);
    expect(replay.replayed).toBe(true);
    expect(replay.bot).toEqual(sent.bot);
    expect((await client.bots.list()).bots).toHaveLength(2);
  });

  it("opens an owned reply thread once and preserves its source across app reconstruction", async () => {
    const { app, client, repos } = createHarness();
    const { accountNumber } = await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Sample helper" });
    await repos.messages.append(parent.id, (seq) => ({
      id: "thread-source",
      botId: parent.id,
      seq,
      role: "bot",
      blocks: [{ kind: "text", text: "A fictional planning reply." }],
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
    }));
    const input = { botId: parent.id, sourceMessageId: "thread-source" };
    const anonymous = connect(app).client;
    await expect(anonymous.bots.createSession(input)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await signIn(anonymous);
    await expect(anonymous.bots.createSession(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { bot: thread } = await client.bots.createSession(input);
    expect(thread).toMatchObject({
      parentBotId: parent.id,
      threadSourceBotId: parent.id,
      threadSourceMessageId: "thread-source",
      name: "A fictional planning reply.",
    });
    expect(thread).not.toHaveProperty("userId");
    expect((await client.chat.get({ botId: thread.id })).messages).toEqual([]);
    expect(await client.bots.createSession(input)).toEqual({ bot: thread });
    await expect(
      client.bots.createSession({ ...input, sourceMessageId: "missing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const restarted = createHarness({ repos }).client;
    await restarted.auth.login({ accountNumber });
    expect(await restarted.bots.createSession(input)).toEqual({ bot: thread });
    expect((await restarted.bots.list()).bots).toHaveLength(2);
  });

  it("gates task session creation by authentication, parent ownership and subscription", async () => {
    const { app, client } = createHarness();
    const input = { botId: "missing", name: "Sample task", task: "Draft a fictional plan." };
    await expect(client.bots.createSession(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Sample bot" });
    const other = connect(app).client;
    await signIn(other);
    await expect(other.bots.createSession({ ...input, botId: parent.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
    const { bot: session } = await client.bots.createSession({ ...input, botId: parent.id });
    await expect(client.bots.createSession({ ...input, botId: session.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      defined: true,
    });
    await expect(
      client.bots.createSession({ ...input, botId: parent.id, task: " " }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      client.bots.createSession({ ...input, botId: parent.id, task: "x".repeat(4001) }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await other.bots.list()).toEqual({ bots: [] });
    const free = connect(app).client;
    await free.auth.onboard();
    await free.teams.create({ name: "Sample workspace" });
    const { bot: assistant } = await free.bots.workspaceAssistant();
    await expect(free.bots.createSession({ ...input, botId: assistant.id })).rejects.toMatchObject(
      subscriptionRequired("no_subscription"),
    );
  });

  it("caps sessions per parent atomically without spending another bot allowance", async () => {
    const { client } = createHarness();
    await signIn(client, "restricted");
    const { bot: parent } = await client.bots.create({ name: "Sample bot" });
    const results = await Promise.allSettled(
      Array.from({ length: BOT_SESSION_LIMIT + 1 }, (_, index) =>
        client.bots.createSession({
          botId: parent.id,
          name: `Task ${index}`,
          task: "Draft a fictional plan.",
        }),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      BOT_SESSION_LIMIT,
    );
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" ? rejected.reason : null).toMatchObject(
      limitReached("sessions"),
    );
    expect((await client.bots.list()).bots).toHaveLength(BOT_SESSION_LIMIT + 1);
  });

  it("archives and restores a task session over RPC, publishes bot frames, and refuses sends, roots and working tasks", async () => {
    const started = gate();
    const finish = gate();
    let runs = 0;
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run() {
        runs += 1;
        if (runs === 1) {
          started.open();
          await finish.opened;
        }
        yield { type: "text", delta: "Drafted the fictional plan." };
        yield { type: "done", text: "Drafted the fictional plan." };
      },
    };
    const { app, client, repos } = createHarness({ runtime });
    await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Sample bot" });
    const { bot: task } = await client.bots.createSession({
      botId: parent.id,
      name: "Sample task",
      task: "Draft a fictional plan.",
    });
    const { schedule } = await client.schedules.create({
      botId: task.id,
      instruction: "Check the fictional plan.",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: false,
    });
    try {
      // Roots, missing bots, other accounts and signed-out callers: nothing to shelve.
      for (const botId of [parent.id, "missing"]) {
        for (const call of [
          () => client.bots.archive({ botId }),
          () => client.bots.restore({ botId }),
        ])
          await expect(call()).rejects.toMatchObject({
            code: "NOT_FOUND",
            status: 404,
            defined: true,
          });
      }
      const other = connect(app).client;
      await signIn(other);
      await expect(other.bots.archive({ botId: task.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(connect(app).client.bots.archive({ botId: task.id })).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });

      // A working task is refused, never stopped for the owner.
      const { runId } = await client.chat.send({
        botId: task.id,
        text: "Draft it.",
        clientNonce: "work",
      });
      await started.opened;
      const busy = await client.bots.archive({ botId: task.id }).catch((error: unknown) => error);
      expect(busy).toMatchObject({
        code: "RUN_ACTIVE",
        status: 409,
        message: "A run is active",
        defined: true,
      });
      const working = (await client.chat.get({ botId: task.id })).run;
      expect(working).toMatchObject({ id: runId, status: "running" });
      expect(working).not.toHaveProperty("stopRequestedAt");
      finish.open();
      expect((await consumeRun(client, task.id)).at(-1)).toMatchObject({
        type: "run.completed",
        runId,
      });

      const connected = gate();
      const frames: (typeof task)[] = [];
      const reading = consumeStream(client, {}, (frame) => {
        if (frame.kind === "connected") connected.open();
        if (frame.kind === "bot" && frame.bot.id === task.id) frames.push(frame.bot);
        return frames.some((bot) => bot.archivedAt) && frames.at(-1)?.archivedAt === undefined;
      });
      await connected.opened;

      const { bot: archived } = await client.bots.archive({ botId: task.id });
      expect(archived).toEqual({ ...task, archivedAt: expect.any(String) });
      expect(archived).not.toHaveProperty("userId");
      expect(await client.bots.archive({ botId: task.id })).toEqual({ bot: archived });
      // Shelved: listed with its history, out of the previews, and closed to new work.
      expect((await client.bots.list()).bots).toContainEqual(archived);
      expect((await client.chat.previews()).previews.map((preview) => preview.botId)).not.toContain(
        task.id,
      );
      const history = (await client.chat.get({ botId: task.id })).messages;
      expect(history.map((message) => message.role)).toEqual(["user", "bot"]);
      const refused = await client.chat
        .send({ botId: task.id, text: "A private follow-up.", clientNonce: "after" })
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({
        code: "ARCHIVED",
        status: 409,
        message: "Task archived",
        defined: true,
      });
      expect(JSON.stringify(refused)).not.toContain("A private follow-up");
      await expect(
        client.schedules.runNow({ botId: task.id, scheduleId: schedule.id }),
      ).rejects.toMatchObject({ code: "ARCHIVED", status: 409, defined: true });
      expect(await repos.messages.findByClientNonce(task.id, "after")).toBeNull();
      expect((await client.chat.get({ botId: task.id })).messages).toEqual(history);

      const { bot: restored } = await client.bots.restore({ botId: task.id });
      expect(restored).toEqual(task);
      expect(await client.bots.restore({ botId: task.id })).toEqual({ bot: task });
      expect(
        (await reading).filter((frame) => frame.kind === "bot" && frame.bot.id === task.id),
      ).toEqual([
        { kind: "bot", bot: archived },
        { kind: "bot", bot: archived },
        { kind: "bot", bot: task },
      ]);
      expect((await client.chat.previews()).previews.map((preview) => preview.botId)).toContain(
        task.id,
      );
    } finally {
      finish.open();
    }
  });

  it("a stray queued run on an archived task is ended by Stop, and restore leaves the task sendable", async () => {
    const { client, repos } = createHarness({ runtime: createTestRuntime() });
    await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Sample bot" });
    const { bot: task } = await client.bots.createSession({
      botId: parent.id,
      name: "Sample task",
      task: "Draft a fictional plan.",
    });
    const { schedule } = await client.schedules.create({
      botId: task.id,
      instruction: "Check the fictional plan.",
      days: ["mon"],
      time: "09:00",
      timeZone: "UTC",
      enabled: false,
    });
    await client.bots.archive({ botId: task.id });
    // A run that slipped in before the archive: queued, and nobody may drive it.
    const stray = "00000000-0000-4000-8000-0000000000b1";
    await repos.messages.append(task.id, (seq) => ({
      id: "00000000-0000-4000-8000-0000000000b2",
      botId: task.id,
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "Draft it." }],
      runId: stray,
      clientNonce: "stray",
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
    }));
    await repos.runs.create({
      id: stray,
      botId: task.id,
      status: "queued",
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
    });
    // Visible, and no send, replay or read gets it claimed while the task is shelved.
    for (const clientNonce of ["stray", "fresh"])
      await expect(
        client.chat.send({ botId: task.id, text: "Draft it.", clientNonce }),
      ).rejects.toMatchObject({ code: "ARCHIVED", status: 409 });
    // Run now reads the shelf, not the stray run: archived, never busy.
    await expect(
      client.schedules.runNow({ botId: task.id, scheduleId: schedule.id }),
    ).rejects.toMatchObject({ code: "ARCHIVED", status: 409 });
    const shelved = await client.chat.get({ botId: task.id });
    expect(shelved.run).toMatchObject({ id: stray, status: "queued" });
    expect(shelved.messages.map((message) => message.role)).toEqual(["user"]);

    // Stop ends it as the owner's choice, never as a restart.
    expect(await client.chat.stop({ botId: task.id })).toEqual({
      ok: true,
      state: "stopped",
      runId: stray,
    });
    const { run, cursor } = await client.chat.get({ botId: task.id });
    expect(run).toMatchObject({
      id: stray,
      status: "cancelled",
      outcome: "stopped",
      reason: "owner_stop",
    });
    expect(await client.chat.stop({ botId: task.id })).toEqual({ ok: true, state: "idle" });

    // Restored, it takes new work as any open task does.
    expect((await client.bots.restore({ botId: task.id })).bot).toEqual(task);
    const { runId } = await client.chat.send({
      botId: task.id,
      text: "Draft it again.",
      clientNonce: "fresh",
    });
    const events = await consumeStream(client, { [task.id]: cursor }, settles(task.id));
    expect(events.at(-1)).toMatchObject({
      kind: "event",
      botId: task.id,
      event: { type: "run.completed", runId },
    });
  });

  it("runs sibling tasks concurrently with separate histories, screens, streams and cancellation", async () => {
    const ready = gate();
    const finish = gate();
    const requests: AgentRunRequest[] = [];
    const computers = createFakeComputerProvider();
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        await request.executeTool("shell", { command: `echo ${request.prompt}` });
        requests.push(request);
        if (requests.length === 2) ready.open();
        await Promise.race([
          finish.opened,
          new Promise<void>((resolve) =>
            request.signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
        ]);
        request.signal.throwIfAborted();
        yield { type: "done", text: `Finished ${request.prompt}.` };
      },
    };
    const { client } = createHarness({
      runtime,
      computers,
      computerIdleMs: 0,
    });
    await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Sample bot" });
    const { bot: first } = await client.bots.createSession({
      botId: parent.id,
      name: "First task",
      task: "Draft the first fictional plan.",
    });
    const { bot: second } = await client.bots.createSession({
      botId: parent.id,
      name: "Second task",
      task: "Draft the second fictional plan.",
    });
    try {
      const [firstRun, secondRun] = await Promise.all([
        client.chat.send({ botId: first.id, text: "first", clientNonce: "same-nonce" }),
        client.chat.send({ botId: second.id, text: "second", clientNonce: "same-nonce" }),
      ]);
      await ready.opened;
      expect(firstRun.runId).not.toBe(secondRun.runId);
      expect(requests.map((request) => request.history)).toEqual([[], []]);
      expect(requests.find((request) => request.prompt === "first")?.system).toContain(first.task);
      expect(requests.find((request) => request.prompt === "second")?.system).toContain(
        second.task,
      );
      expect(computers.inspect(await machineOf(client)).screens.get(first.id)?.execs).toEqual([
        "echo first",
      ]);
      expect(computers.inspect(await machineOf(client)).screens.get(second.id)?.execs).toEqual([
        "echo second",
      ]);
      expect((await client.chat.get({ botId: parent.id })).messages).toEqual([]);
      expect(
        (await client.chat.previews()).previews.filter(
          (preview) => preview.run?.status === "running",
        ),
      ).toHaveLength(2);

      expect(await client.chat.stop({ botId: first.id })).toEqual({
        ok: true,
        state: "stopped",
        runId: firstRun.runId,
      });
      expect((await consumeRun(client, first.id)).at(-1)?.type).toBe("run.cancelled");
      expect((await client.chat.get({ botId: second.id })).run?.status).toBe("running");
      finish.open();
      const events = await consumeRun(client, second.id);
      expect(events.at(-1)?.type).toBe("run.completed");
      expect(
        events
          .filter((event) => "runId" in event)
          .every((event) => event.runId === secondRun.runId),
      ).toBe(true);
      // The stopped task said nothing: its reply, claimed with the run, stays empty.
      expect(
        (await client.chat.get({ botId: first.id })).messages.map((m) => [m.role, m.blocks]),
      ).toEqual([
        ["user", [{ kind: "text", text: "first" }]],
        ["bot", []],
      ]);
      expect((await client.chat.get({ botId: second.id })).messages.at(-1)?.blocks).toEqual([
        { kind: "text", id: expect.any(String), text: "Finished second.", status: "done" },
      ]);
    } finally {
      finish.open();
    }
  });

  it("chat.stop on another account's bot is NOT_FOUND and stops nothing", async () => {
    const started = gate();
    const finish = gate();
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run(request) {
        started.open();
        await Promise.race([
          finish.opened,
          new Promise<void>((resolve) =>
            request.signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
        ]);
        yield { type: "text", delta: "Finished." };
        yield { type: "done", text: "Finished." };
      },
    };
    const { app, client, repos } = createHarness({ runtime });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Sample bot" });
    try {
      const { runId } = await client.chat.send({ botId: bot.id, text: "go", clientNonce: "n1" });
      await started.opened;
      const stranger = connect(app).client;
      await signIn(stranger);

      await expect(stranger.chat.stop({ botId: bot.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
        status: 404,
      });
      // Nothing of the owner's run moved: no abort, no mark.
      const run = await repos.runs.findById(runId);
      expect(run).toMatchObject({ status: "running" });
      expect(run).not.toHaveProperty("stopRequestedAt");
      expect((await repos.events.listSince(bot.id, 0)).map((event) => event.type)).not.toContain(
        "run.stopping",
      );
      finish.open();
      expect((await consumeRun(client, bot.id)).at(-1)).toMatchObject({
        type: "run.completed",
        runId,
      });
    } finally {
      finish.open();
    }
  });

  it("a stop mid-tool reads stopping, and chat.get carries the mark until run.cancelled", async () => {
    const entered = gate();
    const release = gate();
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run() {
        yield { type: "tool.called", name: "shell", callId: "c1" };
        entered.open();
        // The call ignores the abort and returns on its own, as the model adapter reports it.
        await release.opened;
        yield { type: "tool.completed", name: "shell", callId: "c1", outcome: "ok", durationMs: 7 };
      },
    };
    const { client, repos } = createHarness({ runtime });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Sample bot" });
    try {
      const { runId } = await client.chat.send({ botId: bot.id, text: "go", clientNonce: "n1" });
      await entered.opened;

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const stopping = client.chat.stop({ botId: bot.id });
        // The mark lands before the bounded wait starts.
        while (
          !(await repos.events.listSince(bot.id, 0)).some((event) => event.type === "run.stopping")
        )
          await new Promise((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(5_000);
        expect(await stopping).toEqual({ ok: true, state: "stopping", runId });
      } finally {
        vi.useRealTimers();
      }
      const marked = (await client.chat.get({ botId: bot.id })).run;
      expect(marked).toMatchObject({
        id: runId,
        status: "running",
        stopRequestedAt: expect.any(String),
      });

      release.open();
      const events = await consumeRun(client, bot.id);
      expect(events.slice(-3).map((event) => event.type)).toEqual([
        "run.stopping",
        "message.updated",
        "run.cancelled",
      ]);
      expect(events.at(-1)).toMatchObject({ runId, outcome: "stopped", reason: "owner_stop" });
      const { run, messages } = await client.chat.get({ botId: bot.id });
      expect(run).toMatchObject({
        id: runId,
        status: "cancelled",
        outcome: "stopped",
        reason: "owner_stop",
        stopRequestedAt: marked?.stopRequestedAt,
      });
      // The call returned after the stop: its result stands.
      expect(messages.at(-1)?.blocks).toMatchObject([
        { kind: "tool", name: "shell", status: "complete", durationMs: 7 },
      ]);
      expect(await client.chat.stop({ botId: bot.id })).toEqual({ ok: true, state: "idle" });
    } finally {
      release.open();
    }
  });

  it("provisions a persistent workspace assistant explicitly without a subscription", async () => {
    const { client } = createHarness();
    await client.auth.onboard();
    await client.teams.create({ name: "Sample workspace" });
    expect(await client.bots.list()).toEqual({ bots: [] });
    const { bot } = await client.bots.workspaceAssistant();
    expect(bot).toMatchObject({
      name: "Hush",
      description: "Your workspace assistant.",
      character: "hush",
      isWorkspaceAssistant: true,
    });
    expect(bot).not.toHaveProperty("userId");
    expect(await client.bots.workspaceAssistant()).toEqual({ bot });
    expect(await client.bots.list()).toEqual({ bots: [bot] });
    await expect(client.bots.create({ name: "Hush" })).rejects.toMatchObject({
      code: "SUBSCRIPTION_REQUIRED",
      data: { reason: "no_subscription" },
    });
    await client.billing.subscribe({ planId: "restricted", term: "month" });
    const { bot: ordinary } = await client.bots.create({ name: "Hush" });
    expect(ordinary.id).not.toBe(bot.id);
    expect(ordinary).not.toHaveProperty("isWorkspaceAssistant");
    const { bots } = await client.bots.list();
    expect(bots.filter((item) => item.isWorkspaceAssistant)).toEqual([bot]);
    expect(bots).toContainEqual(ordinary);
  });

  it("protects workspace assistant creation and conversations with the existing owner boundary", async () => {
    const { app, client } = createHarness();
    await expect(client.bots.workspaceAssistant()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      status: 401,
    });
    await client.auth.onboard();
    await expect(client.bots.workspaceAssistant()).rejects.toMatchObject({
      code: "SUBSCRIPTION_REQUIRED",
      data: { reason: "no_team" },
    });
    await client.teams.create({ name: "First workspace" });
    const { bot: first } = await client.bots.workspaceAssistant();
    const other = connect(app).client;
    await other.auth.onboard();
    await other.teams.create({ name: "Second workspace" });
    const { bot: second } = await other.bots.workspaceAssistant();
    expect(second.id).not.toBe(first.id);
    expect(await other.bots.list()).toEqual({ bots: [second] });
    expect((await client.chat.get({ botId: first.id })).messages).toEqual([]);
    await expect(other.chat.get({ botId: first.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
    await expect(
      other.chat.send({
        botId: first.id,
        text: "A sample request.",
        clientNonce: "foreign-parent",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });

  it("does not start a computer or a run when provisioning the workspace assistant", async () => {
    const { provider, calls } = createGatedProvider(async () => {});
    const { client, repos } = createHarness({
      computers: provider,
      runtime: createTestRuntime(),
    });
    await client.auth.onboard();
    await client.teams.create({ name: "Sample workspace" });
    const { bot } = await client.bots.workspaceAssistant();
    await client.bots.workspaceAssistant();
    expect(calls.ensureRunning).toBe(0);
    expect(await repos.messages.listByBot(bot.id)).toEqual([]);
    expect(await repos.events.listSince(bot.id, 0)).toEqual([]);
  });

  it("blocks all compute after skipping setup, including the canonical assistant, without queue writes", async () => {
    const { provider, calls } = createGatedProvider(async () => {});
    const { client, repos } = createHarness({
      computers: provider,
      runtime: createTestRuntime(),
    });
    await client.auth.onboard();
    await client.teams.create({ name: "Sample workspace" });
    const { bot } = await client.bots.workspaceAssistant();
    for (const request of [
      () =>
        client.chat.send({ botId: bot.id, text: "A sample request.", clientNonce: "skip-no-run" }),
      () => client.computer.start({ botId: bot.id }),
      () => client.computer.start({ botId: bot.id, surface: "local" }),
      () =>
        client.schedules.create({
          botId: bot.id,
          instruction: "Sample task.",
          days: ["mon"],
          time: "09:00",
          timeZone: "UTC",
        }),
      () => client.bots.create({ name: "Regular" }),
    ]) {
      await expect(request()).rejects.toMatchObject(subscriptionRequired("no_subscription"));
    }
    expect(calls.ensureRunning).toBe(0);
    expect(await repos.messages.listByBot(bot.id)).toEqual([]);
    expect(await repos.runs.findLatestByBot(bot.id)).toBeNull();
    expect(await repos.schedules.listByBot(bot.id)).toEqual([]);
    expect((await client.chat.get({ botId: bot.id })).messages).toEqual([]);
    expect((await client.computer.status({ botId: bot.id })).status.state).toBe("off");
    expect(await client.chat.stop({ botId: bot.id })).toEqual({ ok: true, state: "idle" });
  });

  it("never provisions the workspace assistant through a GET request", async () => {
    const { app, client, jar } = createHarness();
    await client.auth.onboard();
    await client.teams.create({ name: "Sample workspace" });
    const response = await app.request("/rpc/bots/workspaceAssistant", {
      method: "GET",
      headers: { cookie: jar.cookie ?? "" },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await client.bots.list()).toEqual({ bots: [] });
  });

  it("requires authentication to create and list bots", async () => {
    const { client } = createHarness();
    await expect(
      client.bots.create({
        name: "Scout",
        description: "Organize fictional maps.",
        character: "scout",
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    await expect(client.bots.list()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      status: 401,
    });
  });

  it("marks the session cookie Secure and host-only when configured", async () => {
    const { client, jar } = createHarness({ secureCookies: true });
    await signIn(client);
    expect(jar.lastSetCookie).toMatch(/^__Host-hush_session=.+/);
    expect(jar.lastSetCookie).toContain("Secure");
    expect(jar.lastSetCookie).toContain("Path=/");
    expect(jar.lastSetCookie).not.toContain("Domain");
    expect((await client.auth.me()).userId).toBeTruthy();
  });

  it("names the plain-http session cookie after the API port", async () => {
    const { app, client, jar } = createHarness({ port: 3202 });
    await client.auth.onboard();
    expect(jar.cookie).toMatch(/^hush_session_3202=.+/);
    expect((await client.auth.me()).userId).toBeTruthy();
    // Another local stack's cookie is someone else's session.
    const token = (jar.cookie ?? "").slice("hush_session_3202=".length);
    const response = await app.request("/rpc/auth/me", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    expect(response.status).toBe(401);
  });

  it("rejects a wrong account number", async () => {
    const { client, jar } = createHarness();
    await client.auth.onboard();
    const session = jar.cookie;
    await expect(
      client.auth.login({ accountNumber: UNKNOWN_ACCOUNT_NUMBER }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    await expect(client.auth.login({ accountNumber: "not a number" })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      status: 401,
    });
    // A failed login leaves the presented session alone.
    expect(jar.cookie).toBe(session);
    expect((await client.auth.me()).userId).toBeTruthy();
  });

  it("accepts lowercase and O/I/L-confused account numbers", async () => {
    const { client } = createHarness();
    const { accountNumber } = await client.auth.onboard();
    const lowercase = accountNumber.toLowerCase().replaceAll("0", "o").replaceAll("1", "l");
    expect(await client.auth.login({ accountNumber: lowercase })).toEqual({ ok: true });
    const spaced = accountNumber.replaceAll("-", " ").replaceAll("0", "O").replaceAll("1", "I");
    expect(await client.auth.login({ accountNumber: spaced })).toEqual({ ok: true });
    expect((await client.auth.me()).userId).toBeTruthy();
  });

  it("rejects me without a cookie", async () => {
    const { client } = createHarness();
    await expect(client.auth.me()).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
  });

  it("ends the session on logout", async () => {
    const { client, jar } = createHarness();
    await signIn(client);
    await client.auth.me();
    expect(await client.auth.logout()).toEqual({ ok: true });
    expect(jar.cookie).toBeNull();
    await expect(client.auth.me()).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
  });

  it("streams a reply live, block by block, and settles it once in the durable log", async () => {
    const ready = gate();
    const finish = gate();
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run() {
        yield { type: "text", delta: "Partial " };
        yield { type: "text", delta: "reply" };
        yield { type: "step.finished" };
        yield { type: "tool.called", name: "spaces_list", callId: "activity-1" };
        yield {
          type: "tool.completed",
          name: "spaces_list",
          callId: "activity-1",
          outcome: "ok",
          durationMs: 1,
        };
        ready.open();
        await finish.opened;
        yield { type: "text", delta: "Final reply" };
        yield { type: "step.finished" };
        yield { type: "done", text: "Final reply" };
      },
    };
    const { client } = createHarness({ runtime, computerIdleMs: 0 });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { cursor } = await client.chat.get({ botId: bot.id });
    // Open before sending, and send only once the stream is tailing. The
    // subscription exists before `connected`, and a `bot` frame reaches the
    // stream from the tail alone: after one, the replay (whose `run.live`
    // snapshot would absorb the first blocks) is behind us.
    const connected = gate();
    const tailing = gate();
    const reading = consumeStream(client, { [bot.id]: cursor }, (frame) => {
      if (frame.kind === "connected") connected.open();
      if (frame.kind === "bot" && frame.bot.name === "Marker") tailing.open();
      return settles(bot.id)(frame);
    });
    await connected.opened;
    await client.bots.create({ name: "Marker" });
    await tailing.opened;
    await client.chat.send({ botId: bot.id, text: "Look around.", clientNonce: "atomic-reply" });
    await ready.opened;

    // Mid-run, chat.get hands out the running reply and the cursor to resume from.
    const during = await client.chat.get({ botId: bot.id });
    expect(during.run?.status).toBe("running");
    expect(during.live).toMatchObject({
      message: {
        role: "bot",
        blocks: [
          { kind: "text", text: "Partial reply", status: "done" },
          { kind: "tool", name: "spaces_list", callId: "activity-1", status: "complete" },
        ],
      },
    });
    expect(during.messages.at(-1)?.id).toBe(during.live?.message.id);
    expect(during.cursor).toBeGreaterThan(cursor);
    // A subscriber arriving now is handed the whole reply so far.
    const joined = await consumeStream(client, {}, (frame) => frame.kind === "live");
    expect(joined.at(-1)).toMatchObject({
      kind: "live",
      botId: bot.id,
      event: { type: "run.live", message: { id: during.live?.message.id } },
    });

    finish.open();
    const frames = await reading;
    const own = frames.filter((frame) => frame.kind !== "connected" && frame.kind !== "bot");
    // The owner's message, the reply shell, the run; then the reply live; then it settles.
    const kinds = own.map((frame) => (frame.kind === "event" ? frame.event.type : frame.kind));
    expect(kinds.slice(0, 3)).toEqual(["message.created", "message.created", "run.started"]);
    expect(kinds.slice(3, -2).every((kind) => kind === "live")).toBe(true);
    expect(kinds.slice(-2)).toEqual(["message.updated", "run.completed"]);
    // Every block as it opened and closed: a text block opens empty and its
    // words go out whole when it closes, never a fragment in between.
    const live = own.flatMap((frame) => (frame.kind === "live" ? [frame.event] : []));
    expect(live.flatMap((event) => (event.type === "block.updated" ? [event.block] : []))).toEqual([
      { kind: "text", id: expect.any(String), text: "", status: "streaming" },
      { kind: "text", id: expect.any(String), text: "Partial reply", status: "done" },
      expect.objectContaining({ kind: "tool", name: "spaces_list", status: "running" }),
      expect.objectContaining({ kind: "tool", name: "spaces_list", status: "complete" }),
      { kind: "text", id: expect.any(String), text: "", status: "streaming" },
      { kind: "text", id: expect.any(String), text: "Final reply", status: "done" },
    ]);
    expect(live.some((event) => event.type === "block.delta")).toBe(false);
    const durable = own.flatMap((frame) => (frame.kind === "event" ? [frame.event] : []));
    expect(durable.map((event) => event.type)).toEqual([
      "message.created",
      "message.created",
      "run.started",
      "message.updated",
      "run.completed",
    ]);
    expect(JSON.stringify(durable)).not.toContain("delta");
    const settled = durable.find((event) => event.type === "message.updated");
    expect(settled).toMatchObject({
      message: {
        blocks: [
          { kind: "text", text: "Partial reply" },
          { kind: "tool", name: "spaces_list", callId: "activity-1", status: "complete" },
          { kind: "text", text: "Final reply" },
        ],
      },
    });
    const after = await client.chat.get({ botId: bot.id });
    expect(after.live).toBeNull();
    expect(after.messages.filter((message) => message.role === "bot")).toHaveLength(1);
    expect(after.messages.at(-1)?.blocks).toEqual(
      settled?.type === "message.updated" ? settled.message.blocks : undefined,
    );
    // Resuming from the cursor replays only what came after it, nothing live.
    const resumed = await consumeStream(client, { [bot.id]: during.cursor }, settles(bot.id));
    expect(
      resumed.map((frame) => (frame.kind === "event" ? frame.event.type : frame.kind)),
    ).toEqual(["connected", "message.updated", "run.completed"]);
    expect(await consumeRun(client, bot.id)).toEqual(durable);
  });

  it("runs chat with a computer end to end", async () => {
    const { app, client, jar } = createHarness({
      runtime: createTestRuntime(),
      computers: createFakeComputerProvider(),
      model: "scripted",
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    // The new bot's computer boots on its own: "starting", then "running".
    await untilComputer(client, bot.id, "running");

    expect(await client.chat.get({ botId: bot.id })).toEqual({
      messages: [],
      cursor: 2,
      run: null,
      live: null,
    });

    const { runId } = await client.chat.send({
      botId: bot.id,
      text: "Tidy the home directory.",
      clientNonce: "nonce-1",
    });
    expect(runId).toBeTruthy();

    const events = await consumeRun(client, bot.id);
    const types = events.map((event) => event.type);
    expect(types).toContain("run.started");
    expect(types).toContain("message.updated");
    expect(types.at(-1)).toBe("run.completed");
    expect(types).not.toContain("run.failed");
    expect(events.filter((event) => event.type === "message.created")).toHaveLength(2);

    const after = await client.chat.get({ botId: bot.id });
    expect(after.run).toMatchObject({ id: runId, status: "done" });
    expect(after.messages).toHaveLength(2);
    expect(after.messages[0]).toMatchObject({
      role: "user",
      blocks: [{ kind: "text", text: "Tidy the home directory." }],
    });
    expect(after.messages[1]?.role).toBe("bot");
    expect(after.messages[1]?.inference).toBe("standard");
    expect(after.messages[1]?.blocks).toMatchObject(TEST_REPLY_BLOCKS);

    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "running" },
      control: BOT_CONTROL,
      egress: EGRESS_OFF,
    });

    const screen = await app.request(`/computers/${bot.id}/screen.png`, {
      headers: { cookie: jar.cookie ?? "" },
    });
    expect(screen.status).toBe(200);
    expect(screen.headers.get("content-type")).toBe("image/png");
    expect(screen.headers.get("cache-control")).toBe("no-store");
    expect((await screen.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect((await app.request(`/computers/${bot.id}/screen.png`)).status).toBe(401);

    expect(await client.system.status()).toEqual({
      modelConnected: true,
      model: "scripted",
      models: [],
      computers: { cloud: "e2b", host: "none", egress: false },
      connections: { providers: [] },
    });
  });

  it("puts a bot message's recorded inference on the wire, never a user message's", async () => {
    const { client } = createHarness({
      runtime: createTestRuntime("confidential"),
      model: "scripted",
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await client.chat.send({ botId: bot.id, text: "Look around.", clientNonce: "nonce-1" });

    const created = (await consumeRun(client, bot.id)).filter(
      (event): event is Extract<BotEvent, { type: "message.created" }> =>
        event.type === "message.created",
    );
    expect(created.map((event) => [event.message.role, event.message.inference])).toEqual([
      ["user", undefined],
      ["bot", "confidential"],
    ]);
    expect(created[0]?.message).not.toHaveProperty("inference");

    const [prompt, reply] = (await client.chat.get({ botId: bot.id })).messages;
    expect(prompt).toMatchObject({ role: "user" });
    expect(prompt).not.toHaveProperty("inference");
    expect(reply).toMatchObject({ role: "bot", inference: "confidential" });

    const { previews } = await client.chat.previews();
    expect(previews).toEqual([
      expect.objectContaining({
        botId: bot.id,
        message: expect.objectContaining({ role: "bot", inference: "confidential" }),
      }),
    ]);
  });

  it("runs every bot on the private model and records its inference", async () => {
    const privateModel = createTestRuntime("confidential");
    const privateRuns = vi.spyOn(privateModel, "run");
    const { client } = createHarness({ runtime: privateModel, model: "scripted" });
    await signIn(client);
    expect(await client.system.status()).toMatchObject({ modelConnected: true });
    const { bot } = await client.bots.create({ name: "Scout" });
    await client.chat.send({ botId: bot.id, text: "Go.", clientNonce: "nonce-private" });
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    expect(privateRuns).toHaveBeenCalledOnce();
    expect((await client.chat.get({ botId: bot.id })).messages.at(-1)).toMatchObject({
      role: "bot",
      inference: "confidential",
    });
  });

  it("offers the configured models and runs a reply on the owner's pick, effort and approval", async () => {
    const MODELS: ModelOption[] = [
      { id: "example/default", name: "Default Model", contextWindow: 1048576 },
      { id: "example/picked", name: "Picked Model", contextWindow: null },
    ];
    const requests: { model: string; request: AgentRunRequest }[] = [];
    const runtimeOf = (model: string, inference: Inference): AgentRuntime => ({
      inference,
      async *run(request) {
        requests.push({ model, request });
        yield { type: "text", delta: "Done." };
        yield { type: "usage", contextTokens: 4321 };
        yield { type: "step.finished" };
        yield { type: "done", text: "Done." };
      },
    });
    const picked = runtimeOf("example/picked", "confidential");
    const { client } = createHarness({
      runtime: runtimeOf("example/default", "standard"),
      model: "example/default",
      models: MODELS,
      runtimeFor: (model) => (model === "example/picked" ? picked : undefined),
    });
    await signIn(client);
    expect(await client.system.status()).toEqual({
      modelConnected: true,
      model: "example/default",
      models: MODELS,
      computers: { cloud: "none", host: "none", egress: false },
      connections: { providers: [] },
    });
    const { bot } = await client.bots.create({ name: "Scout" });

    await client.chat.send({
      botId: bot.id,
      text: "Plan the launch.",
      clientNonce: "nonce-picked",
      questions: true,
      model: "example/picked",
      effort: "high",
      autoApprove: true,
    });
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    await client.chat.send({ botId: bot.id, text: "Again.", clientNonce: "nonce-default" });
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");

    expect(requests.map(({ model }) => model)).toEqual(["example/picked", "example/default"]);
    const [first, second] = requests.map(({ request }) => request);
    expect([first?.maxSteps, first?.reasoning]).toEqual([80, "high"]);
    // Approved automatically: no question to stop on, and the bot is told to decide.
    expect(first?.tools.some((tool) => tool.name === "ask")).toBe(false);
    expect(first?.system).toContain("decide with the option you would recommend");
    expect(second).not.toHaveProperty("maxSteps");
    expect(second).not.toHaveProperty("reasoning");
    expect(second?.system).not.toContain("chose not to wait");
    const replies = (await client.chat.get({ botId: bot.id })).messages.filter(
      (message) => message.role === "bot",
    );
    expect(replies.map((reply) => [reply.inference, reply.contextTokens])).toEqual([
      ["confidential", 4321],
      ["standard", 4321],
    ]);
  });

  it("refuses a model that isn't offered before storing anything, never repeating it", async () => {
    const runtime = createTestRuntime();
    const runs = vi.spyOn(runtime, "run");
    const { client, repos } = createHarness({
      runtime,
      model: "example/default",
      models: [{ id: "example/default", name: "Default Model", contextWindow: null }],
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const before = (await repos.messages.listByBot(bot.id)).length;

    for (const model of ["example/not-offered", "private-model-fixture/x"]) {
      const error = await client.chat
        .send({ botId: bot.id, text: "Go.", clientNonce: `nonce-${model}`, model })
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(error).toMatchObject({ code: "BAD_REQUEST", message: "That model isn't available." });
      expect(JSON.stringify(error)).not.toContain(model);
    }
    expect(await repos.messages.listByBot(bot.id)).toHaveLength(before);
    expect(runs).not.toHaveBeenCalled();

    // The default named outright is offered like any other.
    await client.chat.send({
      botId: bot.id,
      text: "Go.",
      clientNonce: "nonce-default",
      model: "example/default",
    });
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    expect(runs).toHaveBeenCalledOnce();
  });

  it("offers no model to pick, and refuses every one, without a connected model", async () => {
    const { client } = createHarness({
      models: [{ id: "example/default", name: "Default Model", contextWindow: null }],
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    expect((await client.system.status()).models).toEqual([]);
    await expect(
      client.chat.send({
        botId: bot.id,
        text: "Go.",
        clientNonce: "nonce-offline",
        model: "example/default",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("puts an owner's bots on one shared machine, a screen each", async () => {
    const provider = createFakeComputerProvider();
    const { client } = createHarness({
      runtime: createTestRuntime(),
      computers: provider,
      model: "scripted",
    });
    await signIn(client);
    const { userId } = await client.auth.me();
    const bots = [
      (await client.bots.create({ name: "Scout" })).bot,
      (await client.bots.create({ name: "Lens" })).bot,
    ];
    const machineId = sharedMachineId(userId);

    for (const bot of bots) await client.computer.start({ botId: bot.id });
    expect(provider.inspect(machineId).state).toBe("running");
    for (const [index, bot] of bots.entries()) {
      await client.chat.send({ botId: bot.id, text: "Go.", clientNonce: `nonce-${index}` });
      await consumeRun(client, bot.id);
    }
    for (const bot of bots) {
      expect(provider.inspect(machineId).screens.get(bot.id)?.execs).toEqual(["echo ready"]);
    }
    // Never a machine of a bot's own.
    for (const bot of bots) expect(provider.inspect(bot.id).boots).toEqual([]);

    expect(await client.system.status()).toEqual({
      modelConnected: true,
      model: "scripted",
      models: [],
      computers: { cloud: "e2b", host: "none", egress: false },
      connections: { providers: [] },
    });
  });

  it("hands the desktop between the owner and a working bot", async () => {
    let toolStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      toolStarted = resolve;
    });
    const observingRuntime: AgentRuntime = {
      inference: "standard",
      async *run({ executeTool }) {
        yield { type: "tool.called", name: "computer_observe" };
        toolStarted?.();
        const result = await executeTool("computer_observe", {});
        yield {
          type: "tool.completed",
          name: "computer_observe",
          outcome: result.isError ? "error" : "ok",
          durationMs: 1,
        };
        yield { type: "done", text: result.isError ? "Could not look." : "Looked around." };
      },
    };
    const computers = createFakeComputerProvider();
    const { client } = createHarness({
      runtime: observingRuntime,
      computers,
      model: "scripted",
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const escapeKey = { botId: bot.id, actions: [{ type: "key" as const, keys: "Escape" }] };
    await untilComputer(client, bot.id, "running");
    computers.inspect(await machineOf(client)).state = "off";

    // Nothing to take over or drive while the computer is off.
    await expect(client.computer.takeOver({ botId: bot.id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(client.computer.input(escapeKey)).rejects.toMatchObject({ code: "CONFLICT" });

    await client.computer.start({ botId: bot.id });
    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "running" },
      control: BOT_CONTROL,
      egress: EGRESS_OFF,
    });
    const events = await client.chat.get({ botId: bot.id });
    expect(events.cursor).toBeGreaterThan(0);

    // The bot holds the desktop until the owner takes over explicitly.
    await expect(client.computer.input(escapeKey)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await client.computer.takeOver({ botId: bot.id })).toEqual({
      control: { holder: "owner", request: null },
    });
    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "running" },
      control: { holder: "owner", request: null },
      egress: EGRESS_OFF,
    });
    await client.computer.input({
      botId: bot.id,
      actions: [
        { type: "click", x: 120, y: 80 },
        { type: "type", text: "ls" },
        { type: "key", keys: "Return" },
      ],
    });
    expect(computers.inspect(await machineOf(client)).actions).toEqual([
      [
        { type: "click", x: 120, y: 80, button: "left", double: false },
        { type: "type", text: "ls" },
        { type: "key", keys: "Return" },
      ],
    ]);

    // A run that starts meanwhile waits at its first computer tool; the
    // owner keeps driving until they hand the desktop back.
    await client.chat.send({ botId: bot.id, text: "Carry on.", clientNonce: "nonce-1" });
    await started;
    await client.computer.input(escapeKey);
    expect(computers.inspect(await machineOf(client)).actions).toHaveLength(2);
    expect((await client.chat.get({ botId: bot.id })).run?.status).toBe("running");

    expect(await client.computer.returnControl({ botId: bot.id })).toEqual({
      control: BOT_CONTROL,
    });
    const run = await consumeRun(client, bot.id);
    expect(run.at(-1)?.type).toBe("run.completed");
    expect(
      run
        .filter(
          (event): event is Extract<BotEvent, { type: "computer.control" }> =>
            event.type === "computer.control",
        )
        .map((event) => event.control),
    ).toEqual([
      { holder: "owner", request: null },
      { holder: "bot", request: null },
    ]);
    const after = await client.chat.get({ botId: bot.id });
    expect(after.messages.at(-1)?.blocks).toContainEqual(
      expect.objectContaining({ kind: "text", text: "Looked around." }),
    );

    // Back with the bot: the owner's input is refused again.
    await expect(client.computer.input(escapeKey)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(computers.inspect(await machineOf(client)).actions).toHaveLength(2);
  });

  it("keeps the owner's hold across transient status probes", async () => {
    const computers = createFakeComputerProvider();
    const { client } = createHarness({ computers: computers });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await client.computer.start({ botId: bot.id });
    await client.computer.takeOver({ botId: bot.id });

    // Transient probe results never revoke the owner's hold.
    computers.inspect(await machineOf(client)).state = "error";
    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "error" },
      control: { holder: "owner", request: null },
      egress: EGRESS_OFF,
    });
    // A provider still booting is carried on to its end, hold intact.
    computers.inspect(await machineOf(client)).state = "starting";
    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "starting" },
      control: { holder: "owner", request: null },
      egress: EGRESS_OFF,
    });
    await untilComputer(client, bot.id, "running");
    expect((await client.computer.status({ botId: bot.id })).control).toEqual({
      holder: "owner",
      request: null,
    });

    // Authoritatively stopped: the desktop is gone and the bot takes it back.
    computers.inspect(await machineOf(client)).state = "off";
    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "off" },
      control: BOT_CONTROL,
      egress: EGRESS_OFF,
    });
  });

  it("previews each bot's desktop control without asking its provider", async () => {
    const reason = "Sign in to the store.";
    const askingRuntime: AgentRuntime = {
      inference: "standard",
      async *run({ executeTool }) {
        yield { type: "tool.called", name: "ask_owner" };
        const result = await executeTool("ask_owner", { reason });
        yield {
          type: "tool.completed",
          name: "ask_owner",
          outcome: result.isError ? "error" : "ok",
          durationMs: 1,
        };
        yield { type: "done", text: "Signed in." };
      },
    };
    const { provider, inner, calls } = createGatedProvider(async () => {});
    const { client } = createHarness({
      runtime: askingRuntime,
      computers: provider,
      model: "scripted",
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { bot: other } = await client.bots.create({ name: "Lens" });
    await untilComputer(client, bot.id, "running");
    await untilComputer(client, other.id, "running");
    /** Each bot's previewed control; asserts the read never reached the provider. */
    const controls = async () => {
      const probes = calls.status;
      const { previews } = await client.chat.previews();
      expect(calls.status).toBe(probes);
      return Object.fromEntries(previews.map((preview) => [preview.botId, preview.control]));
    };

    expect(await controls()).toEqual({ [bot.id]: BOT_CONTROL, [other.id]: BOT_CONTROL });

    // The bot asks for its owner: only its preview carries the request.
    await client.chat.send({ botId: bot.id, text: "Buy the book.", clientNonce: "nonce-1" });
    const pending = async () =>
      (await client.chat.previews()).previews.some((preview) => preview.control.request);
    while (!(await pending())) await sleep(1);
    expect(await controls()).toEqual({
      [bot.id]: { holder: "bot", request: { reason } },
      [other.id]: BOT_CONTROL,
    });

    // Taking over answers the request. A preview never resets the hold, even
    // with the provider reporting the desktop stopped.
    await client.computer.takeOver({ botId: bot.id });
    inner.inspect(await machineOf(client)).state = "off";
    expect(await controls()).toEqual({
      [bot.id]: { holder: "owner", request: null },
      [other.id]: BOT_CONTROL,
    });
    inner.inspect(await machineOf(client)).state = "running";

    await client.computer.returnControl({ botId: bot.id });
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    expect(await controls()).toEqual({ [bot.id]: BOT_CONTROL, [other.id]: BOT_CONTROL });
  });

  it("keeps chat responsive during a slow boot and shares one boot across starts", async () => {
    const inner = createFakeComputerProvider();
    let ensureCalls = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const computers: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        const computer = inner.computer(screen);
        return {
          ...computer,
          async ensureRunning() {
            ensureCalls += 1;
            await gate;
            await computer.ensureRunning();
          },
        };
      },
    };
    const { client } = createHarness({ computers: computers });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });

    const firstStart = client.computer.start({ botId: bot.id });
    while (ensureCalls === 0) await sleep(1);

    // The boot holds no bot lock: a send lands while it is still in flight.
    await client.chat.send({ botId: bot.id, text: "Hello.", clientNonce: "nonce-boot" });
    expect((await client.chat.get({ botId: bot.id })).messages[0]).toMatchObject({
      role: "user",
      blocks: [{ kind: "text", text: "Hello." }],
    });

    // A second start joins the in-flight boot instead of booting again.
    const secondStart = client.computer.start({ botId: bot.id });
    await sleep(5);
    expect(ensureCalls).toBe(1);

    release?.();
    expect(await firstStart).toEqual({ status: { state: "running" } });
    expect(await secondStart).toEqual({ status: { state: "running" } });
    expect(ensureCalls).toBe(1);
  });

  it("streams the live screen to its owner while the computer runs", async () => {
    const computers = createFakeComputerProvider();
    const { app, client, jar } = createHarness({ computers: computers });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const url = `/computers/${bot.id}/stream`;
    const cookie = jar.cookie ?? "";
    await untilComputer(client, bot.id, "running");
    computers.inspect(await machineOf(client)).state = "off";

    expect((await app.request(url)).status).toBe(401);
    expect(
      (await app.request(url, { headers: { cookie: `${SESSION_COOKIE_NAME}=bogus` } })).status,
    ).toBe(401);
    const off = await app.request(url, { headers: { cookie } });
    expect(off.status).toBe(404);
    expect(await off.json()).toEqual({ error: "off" });
    expect(off.headers.get("cache-control")).toBe("no-store");

    // A booting computer is worth retrying; looking at it never boots anything.
    computers.inspect(await machineOf(client)).state = "starting";
    const boots = computers.inspect(await machineOf(client)).boots.length;
    for (const path of [url, `/computers/${bot.id}/screen.png`]) {
      const starting = await app.request(path, { headers: { cookie } });
      expect(starting.status).toBe(409);
      expect(await starting.json()).toEqual({ error: "starting" });
      expect(starting.headers.get("cache-control")).toBe("no-store");
    }
    expect(computers.inspect(await machineOf(client))).toMatchObject({
      state: "starting",
      streams: 0,
    });
    expect(computers.inspect(await machineOf(client)).boots).toHaveLength(boots);

    await client.computer.start({ botId: bot.id });
    const live = await app.request(url, { headers: { cookie } });
    expect(live.status).toBe(200);
    expect(live.headers.get("content-type")).toBe("multipart/x-mixed-replace; boundary=hushframe");
    expect(live.headers.get("cache-control")).toBe("no-store");
    expect(await firstChunk(live)).toContain("--hushframe");
  });

  it("paces frames through owner auth without a provider status round trip", async () => {
    const fake = createFakeComputerProvider();
    const pixels: ComputerFrame = {
      meta: { revision: "test_1", width: 640, height: 400, screen: { width: 1280, height: 800 } },
      contentType: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    };
    const frame = vi
      .fn<NonNullable<Computer["frame"]>>()
      .mockResolvedValue({ frame: pixels, waited: false });
    const status = vi.fn(async () => "running" as const);
    const provider: ComputerProvider = {
      kind: "fake",
      computer: (screen) => ({ ...fake.computer(screen), status, frame }),
    };
    const { app, client, jar } = createHarness({
      computers: provider,
      computerIdleMs: 0,
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");
    status.mockClear();
    const url = `/computers/${bot.id}/frame?maxWidth=640`;
    const headers = { cookie: jar.cookie ?? "" };
    expect((await app.request(url)).status).toBe(401);
    expect(
      (await app.request(url, { headers: { ...headers, origin: "https://untrusted.test" } }))
        .status,
    ).toBe(403);
    const other = connect(app);
    await signIn(other.client);
    expect((await app.request(url, { headers: { cookie: other.jar.cookie ?? "" } })).status).toBe(
      404,
    );
    expect((await app.request(`${url}&after=invalid!`, { headers })).status).toBe(400);
    expect((await app.request(`${url}0`, { headers })).status).toBe(400);
    expect(frame).not.toHaveBeenCalled();

    const first = await app.request(url, { headers });
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("x-hush-frame")).toBe(JSON.stringify(pixels.meta));
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(pixels.bytes);
    expect(frame).toHaveBeenLastCalledWith({ maxWidth: 640 }, expect.any(AbortSignal));
    frame.mockResolvedValueOnce({ frame: null, waited: false });
    const unchanged = await app.request(`${url}&after=test_1`, { headers });
    expect(unchanged.status).toBe(204);
    expect(unchanged.headers.get("x-hush-frame-waited")).toBeNull();
    expect(await unchanged.text()).toBe("");
    expect(frame).toHaveBeenLastCalledWith(
      { after: "test_1", maxWidth: 640 },
      expect.any(AbortSignal),
    );
    // A hold passes through, and the answer says when the computer honoured it.
    expect((await app.request(`${url}&waitMs=10001`, { headers })).status).toBe(400);
    frame.mockResolvedValueOnce({ frame: null, waited: true });
    const held = await app.request(`${url}&after=test_1&waitMs=10000`, { headers });
    expect(held.status).toBe(204);
    expect(held.headers.get("x-hush-frame-waited")).toBe("1");
    expect(frame).toHaveBeenLastCalledWith(
      { after: "test_1", maxWidth: 640, waitMs: 10_000 },
      expect.any(AbortSignal),
    );
    frame.mockResolvedValueOnce({ frame: pixels, waited: true });
    const woken = await app.request(`${url}&after=test_0&waitMs=10000`, { headers });
    expect(woken.status).toBe(200);
    expect(woken.headers.get("x-hush-frame-waited")).toBe("1");
    // The expanded view's tier is the screen's own width, and no wider.
    const wide: ComputerFrame = {
      meta: {
        revision: "test_2",
        width: 1920,
        height: 1200,
        screen: { width: 1920, height: 1200 },
      },
      contentType: "image/jpeg",
      bytes: new Uint8Array([4, 5, 6]),
    };
    frame.mockResolvedValueOnce({ frame: wide, waited: true });
    const full = await app.request(`/computers/${bot.id}/frame?maxWidth=1920&waitMs=10000`, {
      headers,
    });
    expect(full.status).toBe(200);
    expect(full.headers.get("x-hush-frame")).toBe(JSON.stringify(wide.meta));
    expect(
      (await app.request(`/computers/${bot.id}/frame?maxWidth=1921`, { headers })).status,
    ).toBe(400);
    expect(status).not.toHaveBeenCalled();
  });

  it("re-reads the bot's owner after a hold, before any pixels leave", async () => {
    const fake = createFakeComputerProvider();
    const pixels: ComputerFrame = {
      meta: { revision: "test_1", width: 640, height: 400, screen: { width: 1280, height: 800 } },
      contentType: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    };
    let during: () => void = () => {};
    const frame = vi.fn<NonNullable<Computer["frame"]>>(async () => {
      during();
      return { frame: pixels, waited: true };
    });
    const provider: ComputerProvider = {
      kind: "fake",
      computer: (screen) => ({ ...fake.computer(screen), frame }),
    };
    const { app, client, jar, repos } = createHarness({ computers: provider, computerIdleMs: 0 });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const headers = { cookie: jar.cookie ?? "" };
    // The bot is gone by the time the held request answers.
    during = () => {
      vi.spyOn(repos.bots, "findById").mockResolvedValueOnce(null);
    };
    const held = await app.request(`/computers/${bot.id}/frame?waitMs=10000`, { headers });
    expect(held.status).toBe(404);
    expect(held.headers.get("x-hush-frame")).toBeNull();
    during = () => {};
    expect((await app.request(`/computers/${bot.id}/frame?waitMs=10000`, { headers })).status).toBe(
      200,
    );
  });

  it("falls back for older frame providers and rejects invalid frame metadata", async () => {
    const fake = createFakeComputerProvider();
    const frame = vi
      .fn<NonNullable<Computer["frame"]>>()
      .mockRejectedValueOnce(new ComputerFrameUnsupportedError())
      .mockResolvedValueOnce({
        frame: {
          meta: { revision: "test_1", width: 0, height: 400, screen: { width: 1280, height: 800 } },
          contentType: "image/png",
          bytes: new Uint8Array([1]),
        },
        waited: false,
      });
    const provider: ComputerProvider = {
      kind: "fake",
      computer: (screen) => ({ ...fake.computer(screen), frame }),
    };
    const { app, client, jar } = createHarness({
      computers: provider,
      computerIdleMs: 0,
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const url = `/computers/${bot.id}/frame`;
    const headers = { cookie: jar.cookie ?? "" };
    expect((await app.request(url, { headers })).status).toBe(501);
    expect((await app.request(url, { headers })).status).toBe(502);
  });

  it("discards a captured frame if the session ends before it can be returned", async () => {
    const fake = createFakeComputerProvider();
    let logout: () => Promise<unknown> = async () => {};
    const frame = vi.fn<NonNullable<Computer["frame"]>>(async () => {
      await logout();
      return { frame: null, waited: false };
    });
    const provider: ComputerProvider = {
      kind: "fake",
      computer: (screen) => ({ ...fake.computer(screen), frame }),
    };
    const { app, client, jar } = createHarness({
      computers: provider,
      computerIdleMs: 0,
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    logout = () => client.auth.logout();
    const answer = await app.request(`/computers/${bot.id}/frame`, {
      headers: { cookie: jar.cookie ?? "" },
    });
    expect(answer.status).toBe(401);
    expect(answer.headers.get("x-hush-frame")).toBeNull();
  });

  it("checks the local grant both before capture and before returning its frame", async () => {
    const fake = createFakeHostComputerProvider();
    let revoke: () => Promise<unknown> = async () => {};
    const frame = vi.fn<NonNullable<Computer["frame"]>>(async () => {
      await revoke();
      return { frame: null, waited: false };
    });
    const provider: ComputerProvider = {
      kind: "host",
      computer: (screen) => ({ ...fake.computer(screen), frame }),
    };
    const { app, client, jar } = createHarness({ localComputers: provider, computerIdleMs: 0 });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const url = `/computers/${bot.id}/frame?surface=local`;
    const headers = { cookie: jar.cookie ?? "" };
    expect((await app.request(url, { headers })).status).toBe(404);
    expect(frame).not.toHaveBeenCalled();
    await client.computer.allowLocal({ botId: bot.id, deviceId: "device-test" });
    revoke = () => client.computer.revokeLocal({ botId: bot.id });
    expect((await app.request(url, { headers })).status).toBe(404);
    expect(frame).toHaveBeenCalledOnce();
  });

  it("keeps a live screen open until its viewer leaves", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const computers = createFakeComputerProvider();
      const { app, client, jar } = createHarness({
        computers,
        computerIdleMs: 0,
      });
      await signIn(client);
      const { bot } = await client.bots.create({ name: "Scout" });
      await untilComputer(client, bot.id, "running");
      const timers = vi.getTimerCount();
      const viewer = new AbortController();
      const live = await app.request(`/computers/${bot.id}/stream`, {
        headers: { cookie: jar.cookie ?? "" },
        signal: viewer.signal,
      });
      const reader = live.body?.getReader();
      if (!reader) throw new Error("expected a body");

      // A frame at once, then keepalives on a static screen: never a dead stream.
      const frames = [await reader.read()];
      while (frames.length < 3) {
        const next = reader.read();
        vi.advanceTimersByTime(2_000);
        frames.push(await next);
      }
      for (const { done, value } of frames) {
        expect(done).toBe(false);
        expect(Buffer.from(value ?? []).toString("latin1")).toContain("--hushframe");
      }

      // The viewer leaving ends the upstream capture with it.
      viewer.abort();
      expect(vi.getTimerCount()).toBe(timers);
      expect((await reader.read()).done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("replays a retried send and rejects chat on unknown bots", async () => {
    const { client, repos } = createHarness({
      runtime: createTestRuntime(),
      computers: createFakeComputerProvider(),
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });

    const send = { botId: bot.id, text: "Hello there.", clientNonce: "nonce-retry" };
    const first = await client.chat.send(send);
    expect(first).toEqual({
      runId: expect.any(String),
      messageId: expect.any(String),
      replayed: false,
    });
    await consumeRun(client, bot.id);
    const run = await repos.runs.findById(first.runId);
    expect(await client.chat.send(send)).toEqual({ ...first, replayed: true });
    // The stored events, not a stream that stops at the first terminal event:
    // the replay never drives the finished run again.
    await untilSettled(client, bot.id, 2);
    const events = await repos.events.listSince(bot.id, 0);
    expect(events.filter((event) => event.type === "run.started")).toHaveLength(1);
    expect(await repos.runs.findById(first.runId)).toEqual(run);
    const { messages } = await client.chat.get({ botId: bot.id });
    expect(messages).toHaveLength(2);
    expect(messages.filter((message) => message.role === "user")).toEqual([
      expect.objectContaining({ id: first.messageId }),
    ]);

    const unknownBot = "00000000-0000-4000-8000-000000000000";
    await expect(client.chat.get({ botId: unknownBot })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "running" },
      control: BOT_CONTROL,
      egress: EGRESS_OFF,
    });
  });

  it("refuses a retried nonce with other words as SEND_MISMATCH, storing and echoing neither", async () => {
    const { client, repos } = createHarness({ runtime: createTestRuntime() });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const send = { botId: bot.id, text: "First sample words.", clientNonce: "nonce-mismatch" };
    const first = await client.chat.send(send);
    await consumeRun(client, bot.id);
    const messages = await repos.messages.listByBot(bot.id);
    const events = await repos.events.listSince(bot.id, 0);

    const error = await client.chat.send({ ...send, text: "Second sample words." }).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      code: "SEND_MISMATCH",
      status: 409,
      message: "That retry doesn't match the message it repeats",
    });
    const said = JSON.stringify(error);
    expect(said).not.toContain("First sample words");
    expect(said).not.toContain("Second sample words");
    expect(said).not.toContain("nonce-mismatch");
    // The stored message stands, and nothing else was written or announced.
    expect(await repos.messages.listByBot(bot.id)).toEqual(messages);
    expect(await repos.events.listSince(bot.id, 0)).toEqual(events);
    expect(messages.filter((message) => message.role === "user")).toEqual([
      expect.objectContaining({
        id: first.messageId,
        blocks: [{ kind: "text", text: "First sample words." }],
      }),
    ]);
  });

  it("refuses a send while the bot works as RUN_ACTIVE, storing nothing", async () => {
    const { client, repos } = createHarness({ runtime: createTestRuntime() });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    // A run another window started, still at work.
    const busy = "00000000-0000-4000-8000-0000000000a1";
    await repos.runs.create({
      id: busy,
      botId: bot.id,
      status: "running",
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
    });
    const messages = await repos.messages.listByBot(bot.id);
    const events = await repos.events.listSince(bot.id, 0);

    const error = await client.chat
      .send({ botId: bot.id, text: "A sample request.", clientNonce: "nonce-busy" })
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    expect(error).toMatchObject({ code: "RUN_ACTIVE", status: 409, message: "A run is active" });
    expect(JSON.stringify(error)).not.toContain("A sample request");
    expect(await repos.messages.listByBot(bot.id)).toEqual(messages);
    expect(await repos.messages.findByClientNonce(bot.id, "nonce-busy")).toBeNull();
    expect(await repos.events.listSince(bot.id, 0)).toEqual(events);
    expect(await repos.runs.findLatestByBot(bot.id)).toMatchObject({ id: busy, status: "running" });
  });

  it("a replay of a queued run whose driver never claimed starts it once", async () => {
    const { client, repos } = createHarness({ runtime: createTestRuntime() });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    // What a send left when its process ended before any driver claimed the run.
    const runId = "00000000-0000-4000-8000-0000000000b1";
    const messageId = "00000000-0000-4000-8000-0000000000b2";
    const createdAt = new Date("2026-01-02T03:04:05.000Z");
    await repos.messages.append(bot.id, (seq) => ({
      id: messageId,
      botId: bot.id,
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "A sample request." }],
      runId,
      clientNonce: "nonce-unclaimed",
      createdAt,
    }));
    await repos.runs.create({ id: runId, botId: bot.id, status: "queued", createdAt });
    const send = { botId: bot.id, text: "A sample request.", clientNonce: "nonce-unclaimed" };

    expect(await client.chat.send(send)).toEqual({ runId, messageId, replayed: true });
    const events = await consumeRun(client, bot.id);
    expect(events.at(-1)).toMatchObject({ type: "run.completed", runId });
    expect((await repos.runs.findById(runId))?.status).toBe("done");
    // A later retry replays the finished run without driving it again: read from
    // the stored events, since a stream from seq 0 stops at the first terminal one.
    const finished = await repos.runs.findById(runId);
    expect(await client.chat.send(send)).toEqual({ runId, messageId, replayed: true });
    await untilSettled(client, bot.id, 2);
    const after = await repos.events.listSince(bot.id, 0);
    expect(after.filter((event) => event.type === "run.started")).toEqual([
      expect.objectContaining({ runId }),
    ]);
    expect(after.filter((event) => event.type === "run.completed")).toHaveLength(1);
    expect(await repos.runs.findById(runId)).toEqual(finished);
    const stored = await repos.messages.listByBot(bot.id);
    expect(stored.filter((message) => message.role === "user")).toHaveLength(1);
    expect(
      stored.filter((message) => message.runId === runId && message.role === "bot"),
    ).toHaveLength(1);
  });

  it("a retry of an accepted send replays after its model is retired, and a new send with that model is still refused", async () => {
    const m1: ModelOption = { id: "example/m1", name: "Model One", contextWindow: null };
    const m2: ModelOption = { id: "example/m2", name: "Model Two", contextWindow: null };
    const repos = createMemoryRepos();
    const offering = createHarness({
      repos,
      runtime: createTestRuntime(),
      model: m1.id,
      models: [m1, m2],
    });
    await signIn(offering.client);
    const { bot } = await offering.client.bots.create({ name: "Scout" });
    const input = {
      botId: bot.id,
      text: "Plan the launch.",
      clientNonce: "nonce-retired",
      model: m2.id,
    };
    const first = await offering.client.chat.send(input);
    expect(first.replayed).toBe(false);
    expect((await consumeRun(offering.client, bot.id)).at(-1)?.type).toBe("run.completed");

    // The same store behind a server that no longer offers the model.
    const retired = createHarness({
      repos,
      runtime: createTestRuntime(),
      model: m1.id,
      models: [m1],
    });
    retired.jar.cookie = offering.jar.cookie;
    expect(await retired.client.chat.send(input)).toEqual({ ...first, replayed: true });
    const messages = await repos.messages.listByBot(bot.id);
    expect(messages.filter((message) => message.role === "user")).toHaveLength(1);

    const error = await retired.client.chat.send({ ...input, clientNonce: "nonce-fresh" }).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ code: "BAD_REQUEST", message: "That model isn't available." });
    expect(JSON.stringify(error)).not.toContain(m2.id);
    expect(JSON.stringify(error)).not.toContain("Plan the launch");
    expect(await repos.messages.listByBot(bot.id)).toEqual(messages);
    expect(await repos.messages.findByClientNonce(bot.id, "nonce-fresh")).toBeNull();
  });

  it("refuses another account's bot before the model check, alike whether it holds the nonce or not", async () => {
    const m1: ModelOption = { id: "example/m1", name: "Model One", contextWindow: null };
    const { app, client, repos } = createHarness({
      runtime: createTestRuntime(),
      model: m1.id,
      models: [m1],
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const held = {
      botId: bot.id,
      text: "Plan the launch.",
      clientNonce: "nonce-held",
      model: m1.id,
    };
    await client.chat.send(held);
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    const messages = await repos.messages.listByBot(bot.id);
    const events = await repos.events.listSince(bot.id, 0);

    const stranger = connect(app).client;
    await signIn(stranger);
    const unoffered = "example/not-offered";
    const refusals: unknown[] = [];
    for (const clientNonce of ["nonce-held", "nonce-unheld"]) {
      refusals.push(
        await stranger.chat.send({ ...held, clientNonce, model: unoffered }).then(
          () => null,
          (caught: unknown) => caught,
        ),
      );
    }
    for (const error of refusals) {
      expect(error).toMatchObject({ code: "NOT_FOUND", status: 404 });
      const said = JSON.stringify(error);
      expect(said).not.toContain(unoffered);
      expect(said).not.toContain("Plan the launch");
    }
    // One answer either way: nothing tells the stranger which nonces the bot holds.
    expect(JSON.stringify(refusals[0])).toBe(JSON.stringify(refusals[1]));
    expect(await repos.messages.listByBot(bot.id)).toEqual(messages);
    expect(await repos.events.listSince(bot.id, 0)).toEqual(events);
  });

  it.each(["e2b", "daytona"] as const)(
    "reports %s as the cloud backend from the provider's kind",
    async (kind) => {
      const computers: ComputerProvider = { ...createFakeComputerProvider(), kind };
      const { client } = createHarness({ computers });
      await signIn(client);

      expect(await client.system.status()).toEqual({
        modelConnected: false,
        model: null,
        models: [],
        computers: { cloud: kind, host: "none", egress: false },
        connections: { providers: [] },
      });
    },
  );

  it("reports a disconnected model and unavailable computers", async () => {
    const { client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });

    expect(await client.system.status()).toEqual({
      modelConnected: false,
      model: null,
      models: [],
      computers: { cloud: "none", host: "none", egress: false },
      connections: { providers: [] },
    });
    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "unavailable" },
      control: BOT_CONTROL,
      egress: EGRESS_OFF,
    });
    await expect(client.computer.takeOver({ botId: bot.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // Sends still land; the run fails fast with a clear error instead.
    await client.chat.send({ botId: bot.id, text: "Hello?", clientNonce: "nonce-offline" });
    const events = await consumeRun(client, bot.id);
    expect(events.at(-1)).toMatchObject({
      type: "run.failed",
      error: "No model connected.",
      outcome: "failed",
      reason: "provider",
    });
  });

  it("terminal frames on the account stream carry the outcome", async () => {
    const { app, client, jar } = createHarness({ runtime: createScriptedRuntime() });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { runId } = await client.chat.send({
      botId: bot.id,
      text: "Say hello.",
      clientNonce: "outcome-1",
    });
    const frames = await consumeStream(client, { [bot.id]: 0 }, settles(bot.id));
    expect(frames.at(-1)).toMatchObject({
      kind: "event",
      botId: bot.id,
      event: { type: "run.completed", runId, outcome: "achieved", reason: "reply" },
    });

    // A reload reads the same conclusion from the run itself.
    const reloaded = connect(app);
    reloaded.jar.cookie = jar.cookie;
    expect((await reloaded.client.chat.get({ botId: bot.id })).run).toMatchObject({
      id: runId,
      status: "done",
      outcome: "achieved",
      reason: "reply",
    });
  });

  it("keeps a site handed over without a model through reload, and reads it as the instruction once one is configured", async () => {
    const { client, repos, app, jar } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "offline-website-bot",
    });
    const site = "https://example.com/product";
    const input = {
      botId: bot.id,
      text: site,
      site,
      clientNonce: `cmo-site:${INTRO_QUESTION_BLOCK_ID}`,
      answering: { blockId: INTRO_QUESTION_BLOCK_ID, selected: [] },
      questions: true,
      marketingCards: true,
      appRequests: true,
    };
    const accepted = await client.chat.send(input);
    const events = await consumeRun(client, bot.id);
    expect(events.at(-1)).toMatchObject({
      type: "run.failed",
      runId: accepted.runId,
      error: "No model connected.",
      outcome: "failed",
      reason: "provider",
    });

    const reloaded = connect(app);
    reloaded.jar.cookie = jar.cookie;
    const snapshot = await reloaded.client.chat.get({ botId: bot.id });
    expect(snapshot.run).toMatchObject({
      id: accepted.runId,
      status: "failed",
      error: "No model connected.",
      outcome: "failed",
      reason: "provider",
    });
    // The introduction's question is answered, the address stands as the
    // owner's message, and the reply holds the failed workflow and nothing else.
    expect(snapshot.messages[0]?.blocks.at(-1)).toMatchObject({
      kind: "question",
      id: INTRO_QUESTION_BLOCK_ID,
      answer: { selected: [] },
    });
    expect(snapshot.messages[1]).toMatchObject({
      role: "user",
      blocks: [{ kind: "site", id: "site", url: site }],
    });
    expect(snapshot.messages[2]?.blocks).toEqual([
      {
        kind: "workflow",
        id: expect.any(String),
        title: "example.com/product",
        status: "failed",
        durationMs: expect.any(Number),
        phases: [
          {
            id: "brief",
            title: "Brief",
            status: "failed",
            durationMs: expect.any(Number),
            steps: [],
          },
        ],
      },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("Research my product website");
    // An uncertain transport retry returns its original failed run; it never
    // duplicates or silently retries the request just because a page reloaded.
    expect(await reloaded.client.chat.send(input)).toEqual({ ...accepted, replayed: true });
    expect(
      (await repos.messages.listByBot(bot.id)).filter((message) => message.role === "user"),
    ).toHaveLength(1);

    const requests: AgentRunRequest[] = [];
    const configured = createHarness({
      repos,
      runtime: {
        inference: "standard",
        async *run(request) {
          requests.push(request);
          yield { type: "done", text: "Ready to work from the site." };
        },
      },
      model: "fixture-model",
    });
    configured.jar.cookie = jar.cookie;
    await configured.client.chat.send({
      botId: bot.id,
      text: "Continue with the site.",
      clientNonce: "configured-research",
    });
    await untilSettled(configured.client, bot.id, 5);
    expect(requests).toHaveLength(1);
    // The transcript holds the address; the model reads the instruction built from it.
    expect(requests[0]?.history).toContainEqual({
      role: "user",
      text: productResearchPrompt(site),
    });
  });

  it("grants, serves and revokes the owner's own machine, additive to the Confidential one", async () => {
    const { client, repos } = createHarness({
      computers: createFakeComputerProvider(),
      localComputers: createFakeHostComputerProvider(),
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });

    // The host backend is reported, additive to the sandbox slots.
    expect((await client.system.status()).computers.host).toBe("macos");

    // Before any grant: not connected, and no device id is ever stored.
    expect(await client.computer.status({ botId: bot.id, surface: "local" })).toEqual({
      status: { state: "unavailable" },
      control: { holder: "owner", request: null },
      grant: { connected: false, since: null },
    });

    // Granting connects the owner's machine; the grant is keyed on an opaque id.
    const allowed = await client.computer.allowLocal({ botId: bot.id, deviceId: "device-xyz" });
    expect(allowed.grant.connected).toBe(true);
    const local = await client.computer.status({ botId: bot.id, surface: "local" });
    expect(local.status.state).toBe("running");
    expect(local.grant?.connected).toBe(true);
    // The bot's own (confidential) computer is independent: its own control,
    // and no local grant leaks onto the own surface.
    const own = await client.computer.status({ botId: bot.id });
    expect(own.control).toEqual(BOT_CONTROL);
    expect(own.grant).toBeUndefined();

    // The bot can be handed the machine, then the owner takes it back.
    expect(await client.computer.returnControl({ botId: bot.id, surface: "local" })).toEqual({
      control: { holder: "bot", request: null },
    });
    expect(await client.computer.takeOver({ botId: bot.id, surface: "local" })).toEqual({
      control: { holder: "owner", request: null },
    });

    // Revoking disconnects at once and hands the machine back to the owner.
    const revoked = await client.computer.revokeLocal({ botId: bot.id });
    expect(revoked.grant).toEqual({ connected: false, since: null });
    expect(await client.computer.status({ botId: bot.id, surface: "local" })).toMatchObject({
      status: { state: "unavailable" },
      grant: { connected: false, since: null },
    });

    // The stored grant carries an opaque device id and never a hostname.
    const stored = await repos.localGrants.findByBot(bot.id);
    expect(stored?.deviceId).toBe("device-xyz");
    expect(stored?.revokedAt).not.toBeNull();
  });

  it("serves the local screen stream only while the machine is granted", async () => {
    const { client, app, jar } = createHarness({
      localComputers: createFakeHostComputerProvider(),
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const cookie = jar.cookie ?? "";

    // No grant: the local stream route is 404 (the surface is not connected).
    const before = await app.request(`/computers/${bot.id}/stream?surface=local`, {
      headers: { cookie },
    });
    expect(before.status).toBe(404);
    await before.body?.cancel();

    await client.computer.allowLocal({ botId: bot.id, deviceId: "device-1" });
    const after = await app.request(`/computers/${bot.id}/stream?surface=local`, {
      headers: { cookie },
    });
    expect(after.status).toBe(200);
    expect(after.headers.get("content-type")).toContain("multipart/x-mixed-replace");
    await after.body?.cancel();
  });

  it("never logs credentials or bot content", async () => {
    const spies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ].map((spy) => spy.mockImplementation(() => undefined));
    try {
      const egressSecret = "test-egress-secret-for-the-log-check-0001";
      const { app, client, jar, repos } = createHarness({
        runtime: createTestRuntime(),
        computers: createFakeComputerProvider(),
        egress: {
          host: "203.0.113.10",
          port: 443,
          fingerprint: "0123456789abcdef".repeat(4),
          secret: egressSecret,
        },
      });
      const { accountNumber } = await signIn(client);
      await client.auth.login({ accountNumber });
      const token = sessionTokenFrom(jar);
      const deviceId = "device-for-the-log-check";
      const botName = "Fictional map collection";
      const description = "Keep these imaginary island maps together.";
      const messageText = "Sort the island maps by archipelago.";
      const instruction = "Count the fictional lighthouses at dawn.";
      const timeZone = "Pacific/Chatham";
      const spaceName = "Lighthouse ledger";
      const pageTitle = "Northern beacons";
      const pageBody = "The beacon on Gull Rock blinks twice.";
      const itemTitle = "Fictional beacon note";
      const itemBody = "A fictional post about the Gull Rock beacon.";
      const itemUrl = "https://x.com/fictional_handle/status/4242424242";
      await client.auth.me();
      const { bot } = await client.bots.create({ name: botName, description });
      await client.bots.list();
      await client.chat.send({ botId: bot.id, text: messageText, clientNonce: "nonce-log" });
      await consumeRun(client, bot.id);
      await client.chat.get({ botId: bot.id });
      await client.computer.status({ botId: bot.id });
      await app.request(`/computers/${bot.id}/screen.png`, {
        headers: { cookie: jar.cookie ?? "" },
      });
      await client.computer.takeOver({ botId: bot.id });
      await client.computer.returnControl({ botId: bot.id });
      await client.computer.allowEgress({ botId: bot.id, deviceId });
      const { links } = await client.computer.egressLink({ deviceId });
      const linkId = (await repos.egressGrants.findByBot(bot.id))?.linkId ?? "";
      const stream = await app.request(`/computers/${bot.id}/stream`, {
        headers: { cookie: jar.cookie ?? "" },
      });
      await firstChunk(stream);
      const { schedule } = await client.schedules.create({
        botId: bot.id,
        instruction,
        days: ["mon"],
        time: "06:00",
        timeZone,
      });
      await client.schedules.update({ botId: bot.id, scheduleId: schedule.id, enabled: false });
      await client.schedules.list({ botId: bot.id });
      await client.schedules.runNow({ botId: bot.id, scheduleId: schedule.id });
      await untilSettled(client, bot.id, 4);
      const at = new Date();
      await repos.marketingItems.create({
        id: "item-for-the-log-check",
        botId: bot.id,
        kind: "post",
        channel: "x",
        status: "waiting",
        path: "handoff",
        title: itemTitle,
        body: itemBody,
        bodyHash: createHash("sha256").update(itemBody).digest("hex"),
        checks: [],
        metrics: [],
        version: 1,
        createdAt: at,
        updatedAt: at,
      });
      await client.items.list({ botId: bot.id });
      await client.feed.get({ botId: bot.id });
      // The composer opened on the bot's screen carries the body in its page.
      const composerUrl = openTarget({
        channel: "x",
        kind: "post",
        body: itemBody,
        title: itemTitle,
      })!.url;
      expect(
        await client.computer.openPost({ botId: bot.id, id: "item-for-the-log-check", version: 1 }),
      ).toMatchObject({ status: { state: "running" } });
      // A refused receipt is as quiet as an accepted one.
      await expect(
        client.items.markPosted({
          botId: bot.id,
          id: "item-for-the-log-check",
          url: "https://example.com/not-the-channel",
          version: 1,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await client.items.markPosted({
        botId: bot.id,
        id: "item-for-the-log-check",
        url: itemUrl,
        version: 1,
      });
      // Autopilot's owner actions, and refused Going out moves, are as quiet.
      await client.autopilot.get({ botId: bot.id });
      await client.autopilot.set({ botId: bot.id, version: 0, discloseAi: true });
      await client.autopilot.pause({ botId: bot.id });
      await client.autopilot.resume({ botId: bot.id });
      for (const move of [client.items.stop, client.items.postNow, client.items.takeDown]) {
        await expect(
          move({ botId: bot.id, id: "item-for-the-log-check", version: 2 }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }
      await expect(client.marketingSpace.get({ botId: bot.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const { space } = await client.spaces.create({ name: spaceName });
      await client.spaces.list({});
      const target = { spaceId: space.id };
      const { page } = await client.pages.create({ ...target, title: pageTitle, body: pageBody });
      await client.pages.list(target);
      await client.pages.all({});
      await client.pages.search({ query: pageTitle });
      await client.pages.search({ query: pageBody });
      await client.pages.get({ ...target, pageId: page.id });
      await client.pages.update({ ...target, pageId: page.id, revision: 1, body: pageBody });
      // A refused save is as quiet as an accepted one.
      await expect(
        client.pages.update({ ...target, pageId: page.id, revision: 1, title: pageTitle }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        client.spaces.create({ name: `${spaceName}${"!".repeat(48)}` }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        client.auth.login({ accountNumber: UNKNOWN_ACCOUNT_NUMBER }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await client.computer.revokeEgress({ botId: bot.id });
      await client.auth.logout();

      const normalized = accountNumber.replaceAll("-", "");
      const egressValues = [egressSecret, deviceId, linkId, ...links.map((link) => link.password)];
      expect(links).toHaveLength(1);
      const lines = spies.flatMap((spy) =>
        spy.mock.calls.map((args) => args.map(renderLogArg).join(" ")),
      );
      for (const line of lines) {
        expect(line).not.toContain(accountNumber);
        expect(line).not.toContain(normalized);
        expect(line).not.toContain(token);
        expect(line).not.toContain(TEAM_NAME);
        expect(line).not.toContain(botName);
        expect(line).not.toContain(description);
        expect(line).not.toContain(messageText);
        expect(line).not.toContain(TEST_REPLY);
        expect(line).not.toContain(instruction);
        expect(line).not.toContain(timeZone);
        expect(line).not.toContain(spaceName);
        expect(line).not.toContain(pageTitle);
        expect(line).not.toContain(pageBody);
        expect(line).not.toContain(itemTitle);
        expect(line).not.toContain(itemBody);
        expect(line).not.toContain(composerUrl);
        expect(line).not.toContain(itemUrl);
        for (const value of egressValues) expect(line).not.toContain(value);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

const PROGRESS: BootProgress = {
  steps: [
    { id: "reserve", weight: 10, expectedMs: 1_000 },
    { id: "boot", weight: 90, expectedMs: 20_000 },
  ],
  active: 1,
  stepStartedAt: "2026-01-01T00:00:02.000Z",
  startedAt: "2026-01-01T00:00:00.000Z",
};

/** A fake cloud whose machines record each egress refresh, by the screen that asked. */
function createRefreshingProvider() {
  const inner = createFakeComputerProvider();
  const refreshed: ScreenRef[] = [];
  const provider: ComputerProvider = {
    kind: "fake",
    computer(screen) {
      const computer = inner.computer(screen);
      return {
        ...computer,
        async refreshEgress() {
          refreshed.push(screen);
        },
      } satisfies Computer;
    },
  };
  return { provider, refreshed };
}

describe("through your Mac", () => {
  const EGRESS: ComputerEgress = {
    host: "203.0.113.10",
    port: 443,
    fingerprint: "0123456789abcdef".repeat(4),
    secret: "test-egress-secret-0123456789abcdef",
  };
  const DEVICE = "device-mac-1";
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  /** The egress events the bot's stream carries, in order. */
  async function egressEvents(repos: Repos, botId: string) {
    return (await repos.events.listSince(botId, 0)).flatMap((event) =>
      event.type === "computer.egress" ? [event.egress] : [],
    );
  }

  it("initializes before any bot or subscription and has routes ready at the first boot", async () => {
    const repos = createMemoryRepos();
    const inner = createFakeComputerProvider();
    const bootRoutes: string[][] = [];
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        const computer = inner.computer(screen);
        return {
          ...computer,
          async ensureRunning(options) {
            bootRoutes.push((await egressRoutesFor(repos, screen)).map((route) => route.screenId));
            await computer.ensureRunning(options);
          },
        } satisfies Computer;
      },
    };
    const { client } = createHarness({ repos, computers: provider, egress: EGRESS });
    await client.auth.onboard();
    const { userId } = await client.auth.me();
    expect(await client.computer.initializeEgress({ deviceId: DEVICE })).toEqual({ ok: true });
    expect(await repos.egressGrants.findByWorkspace(userId)).toMatchObject({
      userId,
      deviceId: DEVICE,
      revokedAt: null,
    });
    expect((await client.bots.list()).bots).toEqual([]);
    expect(bootRoutes).toEqual([]);
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);

    await client.auth.confirmBackup();
    await client.teams.create({ name: TEAM_NAME });
    await client.billing.subscribe({ planId: "top_secret", term: "month" });
    const { bot } = await client.bots.create({ name: "First" });
    await vi.waitFor(() => expect(bootRoutes.length).toBeGreaterThan(0));
    expect(bootRoutes.every((routes) => routes.includes(bot.id))).toBe(true);
    expect((await client.computer.status({ botId: bot.id })).egress).toMatchObject({
      on: true,
      scope: "workspace",
    });
  });

  it("initializes existing bots once and never replaces workspace off or another device", async () => {
    const { provider, refreshed } = createRefreshingProvider();
    const { client, repos } = createHarness({ computers: provider, egress: EGRESS });
    await signIn(client);
    const { userId } = await client.auth.me();
    const { bot: first } = await client.bots.create({ name: "First" });
    const { bot: second } = await client.bots.create({ name: "Second" });
    await client.computer.initializeEgress({ deviceId: DEVICE });
    const created = await repos.egressGrants.findByWorkspace(userId);
    const eventsBefore = await egressEvents(repos, second.id);
    expect(eventsBefore).toHaveLength(1);
    expect(eventsBefore[0]).toMatchObject({ on: true, scope: "workspace" });
    for (const deviceId of [DEVICE, "another-device"]) {
      expect(await client.computer.initializeEgress({ deviceId })).toEqual({ ok: true });
      expect(await repos.egressGrants.findByWorkspace(userId)).toEqual(created);
      expect(await egressEvents(repos, second.id)).toEqual(eventsBefore);
    }
    expect(refreshed).toHaveLength(3);
    expect((await client.computer.egressLink({ deviceId: "another-device" })).links).toEqual([]);
    await client.computer.revokeEgress({ botId: first.id, scope: "workspace" });
    const revoked = await repos.egressGrants.findByWorkspace(userId);
    await client.computer.initializeEgress({ deviceId: DEVICE });
    expect(await repos.egressGrants.findByWorkspace(userId)).toEqual(revoked);
    expect(refreshed).toHaveLength(5);
    expect((await client.computer.status({ botId: second.id })).egress).toEqual({
      ...EGRESS_OFF,
      scope: "workspace",
    });
  });

  it.each(["same-device", "other-device", "revoked"] as const)(
    "preserves a legacy %s choice instead of silently expanding its scope",
    async (choice) => {
      const { provider, refreshed } = createRefreshingProvider();
      const { client, repos } = createHarness({ computers: provider, egress: EGRESS });
      await signIn(client);
      const { userId } = await client.auth.me();
      const { bot: first } = await client.bots.create({ name: "First" });
      const { bot: second } = await client.bots.create({ name: "Second" });
      await client.computer.allowEgress({
        botId: first.id,
        deviceId: choice === "other-device" ? "another-device" : DEVICE,
      });
      if (choice === "revoked") await client.computer.revokeEgress({ botId: first.id });
      const before = await repos.egressGrants.findByBot(first.id);
      const refreshCount = refreshed.length;
      const eventsBefore = await egressEvents(repos, first.id);
      expect(await client.computer.initializeEgress({ deviceId: DEVICE })).toEqual({ ok: true });
      expect(await repos.egressGrants.findByWorkspace(userId)).toBeNull();
      expect(await repos.egressGrants.findByBot(first.id)).toEqual(before);
      expect(await egressEvents(repos, first.id)).toEqual(eventsBefore);
      expect(refreshed).toHaveLength(refreshCount);
      expect((await client.computer.status({ botId: second.id })).egress).toEqual(EGRESS_OFF);
    },
  );

  it("retries failed route application without replacing the saved workspace choice", async () => {
    const repos = createMemoryRepos();
    const inner = createFakeComputerProvider();
    let unreachable = true;
    let attempts = 0;
    const applied: string[][] = [];
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        return {
          ...inner.computer(screen),
          async refreshEgress() {
            attempts += 1;
            if (unreachable) throw new Error("Computer unavailable");
            applied.push((await egressRoutesFor(repos, screen)).map((route) => route.linkId));
          },
        } satisfies Computer;
      },
    };
    const { client } = createHarness({ repos, computers: provider, egress: EGRESS });
    await signIn(client);
    const { userId } = await client.auth.me();
    const { bot } = await client.bots.create({ name: "First" });
    await expect(client.computer.initializeEgress({ deviceId: DEVICE })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    const saved = await repos.egressGrants.findByWorkspace(userId);
    const eventsBefore = await egressEvents(repos, bot.id);
    // A second device may retry applying the choice, but never take it over.
    await expect(
      client.computer.initializeEgress({ deviceId: "another-device" }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(attempts).toBe(2);
    expect(await repos.egressGrants.findByWorkspace(userId)).toEqual(saved);
    expect(applied).toEqual([]);
    unreachable = false;
    expect(await client.computer.initializeEgress({ deviceId: "another-device" })).toEqual({
      ok: true,
    });
    expect(applied).toEqual([[saved?.linkId]]);
    expect(await egressEvents(repos, bot.id)).toEqual(eventsBefore);
    expect((await client.computer.egressLink({ deviceId: "another-device" })).links).toEqual([]);

    // A failed revoke is also reapplied on initialization, without re-enabling it.
    unreachable = true;
    await expect(
      client.computer.revokeEgress({ botId: bot.id, scope: "workspace" }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    const revoked = await repos.egressGrants.findByWorkspace(userId);
    unreachable = false;
    await client.computer.initializeEgress({ deviceId: DEVICE });
    expect(applied.at(-1)).toEqual([]);
    expect(await repos.egressGrants.findByWorkspace(userId)).toEqual(revoked);
  });

  it("lets only the first concurrent initializer choose the workspace device", async () => {
    const { client, repos } = createHarness({
      computers: createFakeComputerProvider(),
      egress: EGRESS,
    });
    await client.auth.onboard();
    const { userId } = await client.auth.me();
    await Promise.all([
      client.computer.initializeEgress({ deviceId: DEVICE }),
      client.computer.initializeEgress({ deviceId: "another-device" }),
    ]);
    const first = await repos.egressGrants.findByWorkspace(userId);
    expect([DEVICE, "another-device"]).toContain(first?.deviceId);
    expect(first?.revokedAt).toBeNull();
    await client.computer.initializeEgress({ deviceId: "third-device" });
    expect(await repos.egressGrants.findByWorkspace(userId)).toEqual(first);
  });

  it("requires authentication and a configured relay for workspace initialization", async () => {
    const { client } = createHarness({ computers: createFakeComputerProvider(), egress: EGRESS });
    await expect(client.computer.initializeEgress({ deviceId: DEVICE })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    const disabled = createHarness({ computers: createFakeComputerProvider() });
    await disabled.client.auth.onboard();
    await expect(
      disabled.client.computer.initializeEgress({ deviceId: DEVICE }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("routes a bot through the consenting Mac until revoked, and hands only that Mac its link", async () => {
    const { provider, refreshed } = createRefreshingProvider();
    const { client, repos, app, clock } = clockedHarness({ computers: provider, egress: EGRESS });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const machineId = await machineOf(client);
    expect((await client.system.status()).computers.egress).toBe(true);
    expect((await client.computer.status({ botId: bot.id })).egress).toEqual(EGRESS_OFF);
    // A Mac with nothing granted gets the relay and no link.
    expect(await client.computer.egressLink({ deviceId: DEVICE })).toEqual({
      relay: { host: EGRESS.host, port: EGRESS.port, fingerprint: EGRESS.fingerprint },
      links: [],
    });

    const since = new Date(clock.ms).toISOString();
    expect(await client.computer.allowEgress({ botId: bot.id, deviceId: DEVICE })).toEqual({
      egress: { on: true, since },
    });
    const stored = await repos.egressGrants.findByBot(bot.id);
    expect(stored).toMatchObject({ botId: bot.id, deviceId: DEVICE, revokedAt: null });
    const linkId = stored?.linkId ?? "";
    expect(linkId).toMatch(UUID);
    // The running machine was handed its routes, and the owner's clients told.
    expect(refreshed).toEqual([{ machineId, screenId: bot.id }]);
    expect(await egressEvents(repos, bot.id)).toEqual([{ on: true, since }]);
    expect((await client.computer.status({ botId: bot.id })).egress).toEqual({ on: true, since });
    // Nothing on the wire names the device or the link.
    const wire = JSON.stringify([
      await client.computer.status({ botId: bot.id }),
      await repos.events.listSince(bot.id, 0),
      await client.bots.list(),
    ]);
    expect(wire).not.toContain(DEVICE);
    expect(wire).not.toContain(linkId);

    // Only the consenting Mac gets a link login, short-lived and signed for it.
    const exp = Math.floor(clock.ms / 1000) + 30 * 60;
    expect(await client.computer.egressLink({ deviceId: DEVICE })).toEqual({
      relay: { host: EGRESS.host, port: EGRESS.port, fingerprint: EGRESS.fingerprint },
      links: [
        {
          botId: bot.id,
          link: linkId,
          exp,
          password: relayDesktopPasswordFor(EGRESS.secret, linkId, exp),
        },
      ],
    });
    expect((await client.computer.egressLink({ deviceId: "device-other" })).links).toEqual([]);

    // Allowing again from the same Mac keeps its link and its time.
    clock.ms += 60_000;
    await client.computer.allowEgress({ botId: bot.id, deviceId: DEVICE });
    expect((await repos.egressGrants.findByBot(bot.id))?.linkId).toBe(linkId);
    expect((await client.computer.status({ botId: bot.id })).egress).toEqual({ on: true, since });

    // Revoking ends it at once: routes refreshed, clients told, no link for anyone.
    expect(await client.computer.revokeEgress({ botId: bot.id })).toEqual({ egress: EGRESS_OFF });
    expect(refreshed).toHaveLength(3);
    expect((await egressEvents(repos, bot.id)).at(-1)).toEqual(EGRESS_OFF);
    expect((await client.computer.status({ botId: bot.id })).egress).toEqual(EGRESS_OFF);
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);
    expect((await repos.egressGrants.findByBot(bot.id))?.revokedAt).not.toBeNull();
    // Revoking again is harmless.
    expect(await client.computer.revokeEgress({ botId: bot.id })).toEqual({ egress: EGRESS_OFF });

    // A new consent never reuses the revoked link.
    await client.computer.allowEgress({ botId: bot.id, deviceId: DEVICE });
    const renewed = (await repos.egressGrants.findByBot(bot.id))?.linkId;
    expect(renewed).toMatch(UUID);
    expect(renewed).not.toBe(linkId);
    // Another Mac taking over gets a new link; the first Mac's is gone.
    await client.computer.allowEgress({ botId: bot.id, deviceId: "device-mac-2" });
    const moved = (await repos.egressGrants.findByBot(bot.id))?.linkId;
    expect(moved).not.toBe(renewed);
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);
    expect(
      (await client.computer.egressLink({ deviceId: "device-mac-2" })).links.map(
        (link) => link.link,
      ),
    ).toEqual([moved]);

    // Another account sees none of it: its bot calls are NOT_FOUND, its Mac gets nothing.
    const other = connect(app);
    await signIn(other.client);
    for (const call of [
      other.client.computer.allowEgress({ botId: bot.id, deviceId: "device-mac-2" }),
      other.client.computer.revokeEgress({ botId: bot.id }),
      other.client.computer.status({ botId: bot.id }),
    ]) {
      await expect(call).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect((await other.client.computer.egressLink({ deviceId: "device-mac-2" })).links).toEqual(
      [],
    );
    expect((await client.computer.status({ botId: bot.id })).egress?.on).toBe(true);
  });

  it("puts a bot's task sessions through the same Mac, whichever of them is switched", async () => {
    const { provider, refreshed } = createRefreshingProvider();
    const { client, repos } = createHarness({ computers: provider, egress: EGRESS });
    await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Scout" });
    const { bot: session } = await client.bots.createSession({ botId: parent.id });

    const allowed = await client.computer.allowEgress({ botId: session.id, deviceId: DEVICE });
    expect(allowed.egress.on).toBe(true);
    // The grant is the parent's: one link carries every session of it.
    expect(await repos.egressGrants.findByBot(session.id)).toBeNull();
    const grant = await repos.egressGrants.findByBot(parent.id);
    expect(grant?.deviceId).toBe(DEVICE);
    expect(refreshed.map((screen) => screen.screenId)).toEqual([parent.id]);
    for (const botId of [parent.id, session.id]) {
      expect((await client.computer.status({ botId })).egress).toEqual(allowed.egress);
      expect(await egressEvents(repos, botId)).toEqual([allowed.egress]);
    }
    // The link names the bot it carries: the parent, whose sessions ride on it.
    expect(
      (await client.computer.egressLink({ deviceId: DEVICE })).links.map((link) => link.botId),
    ).toEqual([parent.id]);

    await client.computer.revokeEgress({ botId: parent.id });
    for (const botId of [parent.id, session.id]) {
      expect((await client.computer.status({ botId })).egress).toEqual(EGRESS_OFF);
      expect((await egressEvents(repos, botId)).at(-1)).toEqual(EGRESS_OFF);
    }
  });

  it("persists a workspace default for existing and future bots with only one device link", async () => {
    const { provider, refreshed } = createRefreshingProvider();
    const { client, repos, app } = createHarness({ computers: provider, egress: EGRESS });
    const { accountNumber } = await signIn(client);
    const { userId } = await client.auth.me();
    const { bot: first } = await client.bots.create({ name: "First" });
    const { bot: second } = await client.bots.create({ name: "Second" });
    const { bot: session } = await client.bots.createSession({ botId: first.id });
    await client.computer.allowEgress({ botId: second.id, deviceId: "older-mac" });
    const { egress: allowed } = await client.computer.allowEgress({
      botId: session.id,
      deviceId: DEVICE,
      scope: "workspace",
    });
    expect(allowed).toMatchObject({ on: true, scope: "workspace" });
    for (const botId of [first.id, second.id, session.id]) {
      expect((await client.computer.status({ botId })).egress).toEqual(allowed);
      expect((await egressEvents(repos, botId)).at(-1)).toEqual(allowed);
    }
    expect(refreshed.at(-1)?.screenId).toBe(first.id);
    const grant = await repos.egressGrants.findByWorkspace(userId);
    expect(grant).toMatchObject({ userId, deviceId: DEVICE, revokedAt: null });
    expect((await client.computer.egressLink({ deviceId: "older-mac" })).links).toEqual([]);
    expect((await client.computer.egressLink({ deviceId: "other-mac" })).links).toEqual([]);

    const { bot: future } = await client.bots.create({ name: "Future" });
    const { bot: futureSession } = await client.bots.createSession({ botId: future.id });
    const ids = [first.id, second.id, session.id, future.id, futureSession.id];
    for (const botId of ids) {
      expect((await client.computer.status({ botId })).egress).toEqual(allowed);
    }
    const { links } = await client.computer.egressLink({ deviceId: DEVICE });
    expect(links).toHaveLength(1);
    expect(links[0]?.link).toBe(grant?.linkId);
    expect(new Set(links[0]?.botIds)).toEqual(new Set(ids));
    expect(
      await egressRoutesFor(repos, {
        machineId: sharedMachineId(userId),
        screenId: future.id,
      }),
    ).toEqual(expect.arrayContaining(ids.map((screenId) => ({ screenId, linkId: grant?.linkId }))));

    // A new API process reads the default; no client-side re-grant is needed.
    const restarted = createHarness({ repos, computers: provider, egress: EGRESS }).client;
    await restarted.auth.login({ accountNumber });
    expect((await restarted.computer.status({ botId: future.id })).egress).toEqual(allowed);
    await restarted.computer.allowEgress({
      botId: future.id,
      deviceId: DEVICE,
      scope: "workspace",
    });
    expect((await repos.egressGrants.findByWorkspace(userId))?.linkId).toBe(grant?.linkId);

    const other = connect(app).client;
    await signIn(other);
    await expect(
      other.computer.allowEgress({
        botId: second.id,
        deviceId: DEVICE,
        scope: "workspace",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      other.computer.revokeEgress({
        botId: second.id,
        scope: "workspace",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await other.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);

    // Revoking the default never revives second's older per-bot grant.
    const disabled = { ...EGRESS_OFF, scope: "workspace" };
    expect(await client.computer.revokeEgress({ botId: second.id, scope: "workspace" })).toEqual({
      egress: disabled,
    });
    for (const botId of [second.id, future.id, futureSession.id]) {
      expect((await client.computer.status({ botId })).egress).toEqual(disabled);
      expect((await egressEvents(repos, botId)).at(-1)).toEqual(disabled);
    }
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);
    expect((await client.computer.egressLink({ deviceId: "older-mac" })).links).toEqual([]);
    await client.computer.allowEgress({
      botId: second.id,
      deviceId: "replacement-mac",
      scope: "workspace",
    });
    expect((await repos.egressGrants.findByWorkspace(userId))?.linkId).not.toBe(grant?.linkId);
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);
    expect((await client.computer.egressLink({ deviceId: "replacement-mac" })).links).toHaveLength(
      1,
    );
  });

  it("remembers off for the whole workspace before any grant and applies it to future bots", async () => {
    const { client } = createHarness({ computers: createFakeComputerProvider(), egress: EGRESS });
    await signIn(client);
    const { bot: first } = await client.bots.create({ name: "First" });
    const disabled = { ...EGRESS_OFF, scope: "workspace" };
    expect(await client.computer.revokeEgress({ botId: first.id, scope: "workspace" })).toEqual({
      egress: disabled,
    });
    const { bot: later } = await client.bots.create({ name: "Later" });
    expect((await client.computer.status({ botId: later.id })).egress).toEqual(disabled);
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);
  });

  it("never broadens a legacy per-bot request into a workspace change", async () => {
    const { provider, refreshed } = createRefreshingProvider();
    const { client, repos } = createHarness({ computers: provider, egress: EGRESS });
    await signIn(client);
    const { userId } = await client.auth.me();
    const { bot: first } = await client.bots.create({ name: "First" });
    const { bot: second } = await client.bots.create({ name: "Second" });
    await client.computer.allowEgress({ botId: first.id, deviceId: DEVICE, scope: "workspace" });
    const original = await repos.egressGrants.findByWorkspace(userId);
    const existingEvents = await egressEvents(repos, second.id);
    for (const scope of [undefined, "bot"] as const) {
      for (const deviceId of [DEVICE, "different-device"]) {
        await expect(
          client.computer.allowEgress({ botId: second.id, deviceId, scope }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
      }
      await expect(client.computer.revokeEgress({ botId: second.id, scope })).rejects.toMatchObject(
        { code: "CONFLICT" },
      );
    }
    expect(await repos.egressGrants.findByWorkspace(userId)).toEqual(original);
    expect(await repos.egressGrants.findByBot(second.id)).toBeNull();
    expect(await egressEvents(repos, second.id)).toEqual(existingEvents);
    expect(refreshed).toHaveLength(1);
    expect((await client.computer.egressLink({ deviceId: "different-device" })).links).toEqual([]);

    // An explicit workspace revoke also cannot be undone by an older client.
    await client.computer.revokeEgress({ botId: first.id, scope: "workspace" });
    const revoked = await repos.egressGrants.findByWorkspace(userId);
    await expect(
      client.computer.allowEgress({ botId: first.id, deviceId: DEVICE }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await repos.egressGrants.findByWorkspace(userId)).toEqual(revoked);
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);
  });

  it("keeps workspace consent authoritative but reports a failed route synchronization", async () => {
    const inner = createFakeComputerProvider();
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        return {
          ...inner.computer(screen),
          async refreshEgress() {
            throw new Error("Route update unavailable");
          },
        } satisfies Computer;
      },
    };
    const { client, repos } = createHarness({ computers: provider, egress: EGRESS });
    await signIn(client);
    const { bot: first } = await client.bots.create({ name: "First" });
    const { bot: second } = await client.bots.create({ name: "Second" });
    await expect(
      client.computer.allowEgress({
        botId: first.id,
        deviceId: DEVICE,
        scope: "workspace",
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    for (const botId of [first.id, second.id]) {
      expect((await client.computer.status({ botId })).egress).toMatchObject({
        on: true,
        scope: "workspace",
      });
      expect((await egressEvents(repos, botId)).at(-1)).toMatchObject({
        on: true,
        scope: "workspace",
      });
    }
    await expect(
      client.computer.revokeEgress({
        botId: second.id,
        scope: "workspace",
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toEqual([]);
  });

  it("announces workspace consent before a slow refresh and serializes changes from different bots", async () => {
    const inner = createFakeComputerProvider();
    const held = gate();
    let refreshes = 0;
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        return {
          ...inner.computer(screen),
          async refreshEgress() {
            refreshes += 1;
            if (refreshes === 1) await held.opened;
          },
        } satisfies Computer;
      },
    };
    const { client, repos } = createHarness({ computers: provider, egress: EGRESS });
    await signIn(client);
    const { bot: first } = await client.bots.create({ name: "First" });
    const { bot: second } = await client.bots.create({ name: "Second" });
    const allowing = client.computer.allowEgress({
      botId: first.id,
      deviceId: DEVICE,
      scope: "workspace",
    });
    await vi.waitFor(() => expect(refreshes).toBe(1));
    // The desktop can establish the shared link before the machine refresh resolves.
    expect((await client.computer.egressLink({ deviceId: DEVICE })).links).toHaveLength(1);
    for (const botId of [first.id, second.id]) {
      expect((await egressEvents(repos, botId)).at(-1)).toMatchObject({
        on: true,
        scope: "workspace",
      });
    }
    const revoking = client.computer.revokeEgress({ botId: second.id, scope: "workspace" });
    held.open();
    expect((await allowing).egress.on).toBe(true);
    expect((await revoking).egress.on).toBe(false);
    for (const botId of [first.id, second.id]) {
      expect((await egressEvents(repos, botId)).map((state) => state.on)).toEqual([true, false]);
      expect((await client.computer.status({ botId })).egress?.on).toBe(false);
    }
  });

  it("settles every client on the stored grant when switches cross a slow refresh", async () => {
    const inner = createFakeComputerProvider();
    // The second refresh (the revoke's) hangs until released, as a slow machine would.
    const held = gate();
    let refreshes = 0;
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        return {
          ...inner.computer(screen),
          async refreshEgress() {
            refreshes += 1;
            if (refreshes === 2) await held.opened;
          },
        } satisfies Computer;
      },
    };
    const { client, repos } = createHarness({ computers: provider, egress: EGRESS });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await client.computer.allowEgress({ botId: bot.id, deviceId: DEVICE });

    // Another Mac switches it off; this one switches it back on meanwhile.
    const revoking = client.computer.revokeEgress({ botId: bot.id });
    await vi.waitFor(() => expect(refreshes).toBe(2));
    const allowing = client.computer.allowEgress({ botId: bot.id, deviceId: DEVICE });
    await sleep(20);
    held.open();
    const [revoked, allowed] = await Promise.all([revoking, allowing]);
    expect(revoked.egress.on).toBe(false);
    expect(allowed.egress.on).toBe(true);

    // The grant is on, and so is the last thing every client was told.
    const stored = egressGrantState(await repos.egressGrants.findByBot(bot.id));
    expect(stored.on).toBe(true);
    expect((await egressEvents(repos, bot.id)).at(-1)).toEqual(stored);
    expect((await client.computer.status({ botId: bot.id })).egress).toEqual(stored);
  });

  it("records the switch even when the machine cannot take its routes right now", async () => {
    const inner = createFakeComputerProvider();
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        return {
          ...inner.computer(screen),
          async refreshEgress() {
            throw new Error("Computer control /v1/egress/routes is unreachable.");
          },
        } satisfies Computer;
      },
    };
    const { client, repos } = createHarness({ computers: provider, egress: EGRESS });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    expect((await client.computer.allowEgress({ botId: bot.id, deviceId: DEVICE })).egress.on).toBe(
      true,
    );
    expect((await egressEvents(repos, bot.id)).map((state) => state.on)).toEqual([true]);
    expect(await client.computer.revokeEgress({ botId: bot.id })).toEqual({ egress: EGRESS_OFF });
    expect((await egressEvents(repos, bot.id)).map((state) => state.on)).toEqual([true, false]);
  });

  it("offers nothing without a relay, while a revoke still works", async () => {
    const { client, repos } = createHarness({ computers: createFakeComputerProvider() });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    expect((await client.system.status()).computers.egress).toBe(false);
    await expect(
      client.computer.allowEgress({ botId: bot.id, deviceId: DEVICE }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await repos.egressGrants.findByBot(bot.id)).toBeNull();
    expect(await client.computer.egressLink({ deviceId: DEVICE })).toEqual({
      relay: null,
      links: [],
    });
    expect(await client.computer.revokeEgress({ botId: bot.id })).toEqual({ egress: EGRESS_OFF });

    // A relay with no cloud to route is no relay at all.
    const bare = createHarness({ egress: EGRESS });
    await signIn(bare.client);
    expect((await bare.client.system.status()).computers.egress).toBe(false);
    expect(await bare.client.computer.egressLink({ deviceId: DEVICE })).toEqual({
      relay: null,
      links: [],
    });
  });

  it("refuses the link to a signed-out caller", async () => {
    const { client } = createHarness({ computers: createFakeComputerProvider(), egress: EGRESS });
    await expect(client.computer.egressLink({ deviceId: DEVICE })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
});

describe("computer lifecycle", () => {
  it("boots a new bot's computer once, shared with Start and the first run", async () => {
    const held = gate();
    const { provider, calls } = createGatedProvider(() => held.opened);
    const { client, repos } = createHarness({
      runtime: createTestRuntime(),
      computers: provider,
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    while (calls.ensureRunning === 0) await sleep(1);

    const start = client.computer.start({ botId: bot.id });
    await client.chat.send({ botId: bot.id, text: "Look around.", clientNonce: "nonce-1" });
    await sleep(5);
    expect(calls.ensureRunning).toBe(1);

    held.open();
    expect(await start).toEqual({ status: { state: "running" } });
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    expect(calls.ensureRunning).toBe(1);
    expect(await computerStatuses(repos, bot.id)).toEqual([
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("a task session joins its parent's boot instead of starting one", async () => {
    const held = gate();
    const { provider, calls } = createGatedProvider(() => held.opened);
    const { client, repos } = createHarness({ computers: provider });
    await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Scout" });
    await vi.waitFor(() => expect(calls.ensureRunning).toBe(1));

    const { bot: session } = await client.bots.createSession({
      botId: parent.id,
      name: "Sub",
      task: "Look.",
    });
    // Answered from the parent's boot in flight, without asking the provider.
    const asked = calls.status;
    expect((await client.computer.status({ botId: session.id })).status).toEqual({
      state: "starting",
    });
    expect(calls.status).toBe(asked);

    held.open();
    await untilComputer(client, session.id, "running");
    expect(calls.ensureRunning).toBe(1);
    // The status read joined the session to the machine, so it heard the boot's end.
    expect(await computerStatuses(repos, session.id)).toEqual([{ state: "running" }]);
    expect(await computerStatuses(repos, parent.id)).toEqual([
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("a task session on a stopped machine stays off until its run", async () => {
    const computers = createFakeComputerProvider();
    const { client } = createHarness({ computers, runtime: createTestRuntime() });
    await signIn(client);
    const { bot: parent } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, parent.id, "running");
    const machine = computers.inspect(await machineOf(client));
    machine.state = "off";

    const { bot: session } = await client.bots.createSession({
      botId: parent.id,
      name: "Sub",
      task: "Look.",
    });
    expect((await client.computer.status({ botId: session.id })).status).toEqual({
      state: "off",
    });
    expect(machine.boots).toHaveLength(1);

    // The run's first tool call boots it; the session's creation did not.
    await client.chat.send({ botId: session.id, text: "Look around.", clientNonce: "nonce-1" });
    expect((await consumeRun(client, session.id)).at(-1)?.type).toBe("run.completed");
    await untilComputer(client, session.id, "running");
    expect(machine.boots).toHaveLength(2);
  });

  it("creates the bot even when its computer fails to boot", async () => {
    const { provider } = createGatedProvider(async () => {
      throw new Error("No capacity at fictional-region.example.test.");
    });
    const { client, repos } = createHarness({ computers: provider });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    expect(await client.bots.list()).toEqual({ bots: [bot] });

    while ((await computerStatuses(repos, bot.id)).length < 2) await sleep(1);
    expect(await computerStatuses(repos, bot.id)).toEqual([
      { state: "starting" },
      { state: "error" },
    ]);
    expect((await client.computer.status({ botId: bot.id })).status).toEqual({ state: "off" });
  });

  it("answers status from the boot in flight, with its progress, without asking the provider", async () => {
    const held = gate();
    let reported = false;
    const { provider, calls } = createGatedProvider(async (_call, options) => {
      options?.onProgress?.(PROGRESS);
      reported = true;
      await held.opened;
    });
    const { client, repos } = createHarness({ computers: provider });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    while (!reported) await sleep(1);

    const asked = calls.status;
    expect(await client.computer.status({ botId: bot.id })).toEqual({
      status: { state: "starting", progress: PROGRESS },
      control: BOT_CONTROL,
      egress: EGRESS_OFF,
    });
    expect(calls.status).toBe(asked);

    held.open();
    await untilComputer(client, bot.id, "running");
    expect(await computerStatuses(repos, bot.id)).toEqual([
      { state: "starting" },
      { state: "starting", progress: PROGRESS },
      { state: "running" },
    ]);
  });

  it("carries on a boot a previous process began and announces its end", async () => {
    // The first process's boot never finishes: it died mid-boot.
    const resumed = gate();
    const { provider, inner, calls } = createGatedProvider((call) =>
      call === 1 ? new Promise<void>(() => {}) : resumed.opened,
    );
    const repos = createMemoryRepos();
    const before = createHarness({ repos, computers: provider });
    await signIn(before.client);
    const { bot } = await before.client.bots.create({ name: "Scout" });
    while (calls.ensureRunning === 0) await sleep(1);
    // Meanwhile the provider kept booting the computer on its own.
    inner.inspect(await machineOf(before.client)).state = "starting";

    // The new process carries the boot on as it starts, before anyone asks.
    const after = connect(createApp({ repos, computers: provider }));
    after.jar.cookie = before.jar.cookie;
    while (calls.ensureRunning < 2) await sleep(1);
    expect((await after.client.computer.status({ botId: bot.id })).status).toEqual({
      state: "starting",
    });
    resumed.open();
    await untilComputer(after.client, bot.id, "running");

    expect(calls.ensureRunning).toBe(2);
    expect(await computerStatuses(repos, bot.id)).toEqual([
      { state: "starting" },
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("does not resume a previous starting computer during startup or status reads without a plan", async () => {
    const { provider, inner, calls } = createGatedProvider(async () => {});
    const before = createHarness({ computers: provider });
    await before.client.auth.onboard();
    await before.client.teams.create({ name: "Sample workspace" });
    const { bot } = await before.client.bots.workspaceAssistant();
    const userId = (await before.client.auth.me()).userId;
    inner.inspect(sharedMachineId(userId)).state = "starting";
    const after = connect(createApp({ repos: before.repos, computers: provider }));
    after.jar.cookie = before.jar.cookie;
    expect((await after.client.computer.status({ botId: bot.id })).status.state).toBe("starting");
    await sleep(5);
    expect(calls.ensureRunning).toBe(0);
    expect(await before.repos.messages.listByBot(bot.id)).toEqual([]);
    expect(await before.repos.runs.findLatestByBot(bot.id)).toBeNull();
  });

  it("joins a new bot to its owner's running machine without booting it again", async () => {
    const { provider, inner, calls } = createGatedProvider(async () => {});
    const { client, repos } = createHarness({ computers: provider });
    await signIn(client);
    const machineId = sharedMachineId((await client.auth.me()).userId);
    const { bot: scout } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, scout.id, "running");
    expect(calls.ensureRunning).toBe(1);

    // The next bot joins the machine already up without a boot.
    const { bot: lens } = await client.bots.create({ name: "Lens" });
    await sleep(5);
    expect(calls.ensureRunning).toBe(1);
    // Known on the machine from its creation, it hears the next boot Scout begins.
    inner.inspect(machineId).state = "off";
    await client.computer.start({ botId: scout.id });
    expect(await computerStatuses(repos, lens.id)).toEqual([
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("carries on a previous process's boot from a status read when idle stop is off", async () => {
    const { provider, inner, calls } = createGatedProvider((call) =>
      call === 1 ? new Promise<void>(() => {}) : Promise.resolve(),
    );
    const repos = createMemoryRepos();
    const before = createHarness({ repos, computers: provider });
    await signIn(before.client);
    const { bot } = await before.client.bots.create({ name: "Scout" });
    while (calls.ensureRunning === 0) await sleep(1);
    inner.inspect(await machineOf(before.client)).state = "starting";

    // Nothing is adopted at startup; the first status read carries the boot on.
    const after = connect(createApp({ repos, computers: provider, computerIdleMs: 0 }));
    after.jar.cookie = before.jar.cookie;
    await sleep(5);
    expect(calls.ensureRunning).toBe(1);
    expect((await after.client.computer.status({ botId: bot.id })).status).toEqual({
      state: "starting",
    });
    await untilComputer(after.client, bot.id, "running");
    expect(calls.ensureRunning).toBe(2);
  });

  it("drives the desktop without asking the provider, and resyncs a computer gone off", async () => {
    const { provider, inner, calls } = createGatedProvider(async () => {});
    const { client } = createHarness({ computers: provider });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");
    await client.computer.takeOver({ botId: bot.id });
    const escapeKey = { botId: bot.id, actions: [{ type: "key" as const, keys: "Escape" }] };

    const asked = calls.status;
    await client.computer.input(escapeKey);
    await client.computer.input(escapeKey);
    expect(calls.status).toBe(asked);
    expect(inner.inspect(await machineOf(client)).actions).toHaveLength(2);

    inner.inspect(await machineOf(client)).state = "off";
    await expect(client.computer.input(escapeKey)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

const NOTE = "Meet at the fictional lighthouse at dawn.";
const NOTE_PATH = "notes/plan.txt";

/** Writes the note into its home when told "Write.", else replies with the note it reads back. */
const notesRuntime: AgentRuntime = {
  inference: "standard",
  async *run({ prompt, executeTool }) {
    if (prompt === "Write.") {
      const wrote = await executeTool("write_file", { path: NOTE_PATH, content: NOTE });
      yield { type: "done", text: wrote.isError ? "Could not write." : "Wrote." };
      return;
    }
    const read = await executeTool("read_file", { path: NOTE_PATH });
    const [part] = read.parts;
    yield { type: "done", text: !read.isError && part?.type === "text" ? part.text : "Missing." };
  },
};

/** Sends one prompt and returns the bot's reply text once the run settles. */
async function reply(client: AppClient, botId: string, text: string): Promise<string | undefined> {
  await client.chat.send({ botId, text, clientNonce: `nonce-${botId}-${text}` });
  expect((await consumeRun(client, botId)).at(-1)?.type).toBe("run.completed");
  const blocks = (await client.chat.get({ botId })).messages.at(-1)?.blocks ?? [];
  return blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).at(-1);
}

describe("shared machines", () => {
  it("puts an owner's bots on one machine, with a screen each", async () => {
    const held = gate();
    const { provider, inner, calls } = createGatedProvider(() => held.opened);
    const { app, client, jar, repos } = createHarness({
      runtime: notesRuntime,
      computers: provider,
    });
    await signIn(client);
    const { userId } = await client.auth.me();
    const machineId = sharedMachineId(userId);
    // Opaque: the machine's name never carries its owner's id.
    expect(machineId).not.toContain(userId);
    const { bot: scout } = await client.bots.create({ name: "Scout" });
    while (calls.ensureRunning === 0) await sleep(1);

    // A second bot joins the boot in flight rather than booting a machine of its own.
    const { bot: lens } = await client.bots.create({ name: "Lens" });
    expect((await client.computer.status({ botId: lens.id })).status).toEqual({
      state: "starting",
    });
    held.open();
    await untilComputer(client, scout.id, "running");
    await untilComputer(client, lens.id, "running");
    expect(calls.ensureRunning).toBe(1);
    const machine = inner.inspect(machineId);
    expect(machine.boots).toHaveLength(1);
    expect(inner.inspect(scout.id).boots).toEqual([]);
    expect(inner.inspect(lens.id).boots).toEqual([]);

    // One home: what one bot writes, the other reads.
    expect(await reply(client, scout.id, "Write.")).toBe("Wrote.");
    expect(await reply(client, lens.id, "Read.")).toBe(NOTE);
    expect(machine.files.get(NOTE_PATH)).toBe(NOTE);

    // Screens are not shared: the owner drives Scout's while Lens keeps its own.
    const escapeKey = [{ type: "key" as const, keys: "Escape" }];
    await client.computer.takeOver({ botId: scout.id });
    await client.computer.input({ botId: scout.id, actions: escapeKey });
    expect((await client.computer.status({ botId: lens.id })).control).toEqual(BOT_CONTROL);
    await expect(
      client.computer.input({ botId: lens.id, actions: escapeKey }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const live = await app.request(`/computers/${lens.id}/stream`, {
      headers: { cookie: jar.cookie ?? "" },
    });
    expect(await firstChunk(live)).toContain("--hushframe");
    expect(machine.screens.get(scout.id)).toMatchObject({ actions: [escapeKey], streams: 0 });
    expect(machine.screens.get(lens.id)).toMatchObject({ actions: [], streams: 1 });
    // A shared machine's default screen belongs to no bot.
    expect(machine.screens.has(null)).toBe(false);

    // Stopped from outside (say, the vendor's own auto-stop): a boot either
    // bot begins is heard on both bots' streams.
    machine.state = "off";
    await client.computer.start({ botId: lens.id });
    expect(calls.ensureRunning).toBe(2);
    expect(await computerStatuses(repos, scout.id)).toEqual([
      { state: "starting" },
      { state: "running" },
      { state: "starting" },
      { state: "running" },
    ]);
    expect(await computerStatuses(repos, lens.id)).toEqual([
      { state: "running" },
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("never shares a machine between owners", async () => {
    const computers = createFakeComputerProvider();
    const { app, client } = createHarness({
      runtime: notesRuntime,
      computers,
    });
    /** An owner with a cloud bot whose computer runs, and the machine it is on. */
    const owner = async (owned: AppClient) => {
      await signIn(owned);
      const { bot } = await owned.bots.create({ name: "Scout" });
      await untilComputer(owned, bot.id, "running");
      const machineId = sharedMachineId((await owned.auth.me()).userId);
      return { client: owned, bot, machineId, machine: computers.inspect(machineId) };
    };
    const mine = await owner(client);
    const theirs = await owner(connect(app).client);

    expect(mine.machineId).not.toBe(theirs.machineId);
    for (const { bot, machine } of [mine, theirs]) {
      expect(machine.boots).toHaveLength(1);
      expect([...machine.screens.keys()]).toEqual([bot.id]);
    }
    expect(await reply(mine.client, mine.bot.id, "Write.")).toBe("Wrote.");
    expect(await reply(theirs.client, theirs.bot.id, "Read.")).toBe("Missing.");
    expect(theirs.machine.files.size).toBe(0);
  });
});

describe("computer idle stop", () => {
  const IDLE_MS = 30 * 60_000;

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A harness whose sweep timer and clock the test drives. */
  function idleHarness(options: { computerIdleMs: number; runtime?: AgentRuntime }) {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const clock = { ms: Date.parse("2026-01-01T00:00:00.000Z") };
    const computers = createFakeComputerProvider();
    const harness = createHarness({
      computers,
      now: () => new Date(clock.ms),
      computerIdleMs: options.computerIdleMs,
      ...(options.runtime ? { runtime: options.runtime } : {}),
    });
    const sweep = async () => {
      vi.advanceTimersByTime(IDLE_SWEEP_MS);
      await sleep(5);
    };
    return { ...harness, computers, clock, sweep };
  }

  it("stops a computer nobody uses, never while its owner holds it", async () => {
    const { app, client, jar, repos, computers, clock, sweep } = idleHarness({
      computerIdleMs: IDLE_MS,
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");

    // Opening a stream and closing it each count as use.
    clock.ms += IDLE_MS - 1;
    const stream = await app.request(`/computers/${bot.id}/stream`, {
      headers: { cookie: jar.cookie ?? "" },
    });
    clock.ms += IDLE_MS - 1;
    await sweep();
    expect(computers.inspect(await machineOf(client)).state).toBe("running");
    await stream.body?.cancel();
    clock.ms += IDLE_MS - 1;
    await sweep();
    expect(computers.inspect(await machineOf(client)).state).toBe("running");

    // So is an owner holding the desktop.
    await client.computer.takeOver({ botId: bot.id });
    clock.ms += IDLE_MS;
    await sweep();
    expect(computers.inspect(await machineOf(client)).state).toBe("running");

    await client.computer.returnControl({ botId: bot.id });
    await sweep();
    expect(computers.inspect(await machineOf(client)).state).toBe("off");
    expect((await computerStatuses(repos, bot.id)).at(-1)).toEqual({ state: "off" });
    expect((await client.computer.status({ botId: bot.id })).status).toEqual({ state: "off" });
  });

  it("stops a computer whose open screen nobody acts on", async () => {
    const { app, client, jar, computers, clock, sweep } = idleHarness({ computerIdleMs: IDLE_MS });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");

    // A panel left visible and unattended must not keep the computer billed.
    const stream = await app.request(`/computers/${bot.id}/stream`, {
      headers: { cookie: jar.cookie ?? "" },
    });
    clock.ms += IDLE_MS;
    await sweep();
    expect(computers.inspect(await machineOf(client)).state).toBe("off");
    await stream.body?.cancel();
  });

  it("stops a computer an earlier process left running", async () => {
    const repos = createMemoryRepos();
    const computers = createFakeComputerProvider();
    const before = createHarness({
      repos,
      computers,
      computerIdleMs: 0,
    });
    await signIn(before.client);
    const { bot } = await before.client.bots.create({ name: "Scout" });
    await untilComputer(before.client, bot.id, "running");
    const machineId = await machineOf(before.client);

    // A restarted process adopts the running computer with a fresh window.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const clock = { ms: Date.parse("2026-01-01T00:00:00.000Z") };
    createHarness({
      repos,
      computers,
      now: () => new Date(clock.ms),
      computerIdleMs: IDLE_MS,
    });
    await sleep(5);
    clock.ms += IDLE_MS - 1;
    vi.advanceTimersByTime(IDLE_SWEEP_MS);
    await sleep(5);
    expect(computers.inspect(machineId).state).toBe("running");
    clock.ms += 1;
    vi.advanceTimersByTime(IDLE_SWEEP_MS);
    await sleep(5);
    expect(computers.inspect(machineId).state).toBe("off");
  });

  it("never stops a computer while its bot works", async () => {
    const working = gate();
    const done = gate();
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run({ executeTool }) {
        await executeTool("shell", { command: "echo ready" });
        working.open();
        await done.opened;
        yield { type: "done", text: "Done." };
      },
    };
    const { client, computers, clock, sweep } = idleHarness({ computerIdleMs: IDLE_MS, runtime });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await client.chat.send({ botId: bot.id, text: "Work a while.", clientNonce: "nonce-1" });
    await working.opened;

    clock.ms += IDLE_MS * 2;
    await sweep();
    expect(computers.inspect(await machineOf(client)).state).toBe("running");

    done.open();
    await consumeRun(client, bot.id);
    clock.ms += IDLE_MS;
    await sweep();
    expect(computers.inspect(await machineOf(client)).state).toBe("off");
  });

  it("keeps a shared machine up while its owner holds any bot's screen", async () => {
    const { client, repos, computers, clock, sweep } = idleHarness({
      computerIdleMs: IDLE_MS,
    });
    await signIn(client);
    const machineId = sharedMachineId((await client.auth.me()).userId);
    const { bot: scout } = await client.bots.create({ name: "Scout" });
    const { bot: lens } = await client.bots.create({ name: "Lens" });
    await untilComputer(client, scout.id, "running");
    await untilComputer(client, lens.id, "running");

    // Holding Lens's screen keeps up the machine Scout shares, too.
    await client.computer.takeOver({ botId: lens.id });
    clock.ms += IDLE_MS;
    await sweep();
    expect(computers.inspect(machineId).state).toBe("running");

    await client.computer.returnControl({ botId: lens.id });
    await sweep();
    expect(computers.inspect(machineId).state).toBe("off");
    // Every bot on the machine hears it stop.
    for (const bot of [scout, lens]) {
      expect((await computerStatuses(repos, bot.id)).at(-1)).toEqual({ state: "off" });
    }
  });

  it("stops a shared machine an earlier process left running, telling each of its bots", async () => {
    const repos = createMemoryRepos();
    const computers = createFakeComputerProvider();
    const before = createHarness({
      repos,
      computers,
      computerIdleMs: 0,
    });
    await signIn(before.client);
    const machineId = sharedMachineId((await before.client.auth.me()).userId);
    const bots = [];
    for (const name of ["Scout", "Lens"]) {
      const { bot } = await before.client.bots.create({ name });
      await untilComputer(before.client, bot.id, "running");
      bots.push(bot);
    }

    // A restarted process adopts the running machine once, for every bot on it.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const clock = { ms: Date.parse("2026-01-01T00:00:00.000Z") };
    createHarness({
      repos,
      computers,
      now: () => new Date(clock.ms),
      computerIdleMs: IDLE_MS,
    });
    await sleep(5);
    clock.ms += IDLE_MS;
    vi.advanceTimersByTime(IDLE_SWEEP_MS);
    await sleep(5);
    expect(computers.inspect(machineId)).toMatchObject({ state: "off", boots: [{}] });
    for (const bot of bots) {
      expect((await computerStatuses(repos, bot.id)).at(-1)).toEqual({ state: "off" });
    }
  });

  it("never stops a computer when the idle stop is off", async () => {
    const { client, computers, clock, sweep } = idleHarness({ computerIdleMs: 0 });
    expect(vi.getTimerCount()).toBe(0);
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");

    clock.ms += IDLE_MS * 100;
    await sweep();
    expect(computers.inspect(await machineOf(client)).state).toBe("running");
  });

  it("signInSweepMs 0 never ticks", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    createHarness({ computerIdleMs: 0 });
    expect(vi.getTimerCount()).toBe(0);
    createHarness({ computerIdleMs: 0, signInSweepMs: IDLE_SWEEP_MS });
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe("computer maintenance", () => {
  const WRONG_WORD = "RESET" as typeof COMPUTER_RESET_WORD;
  /** A bot that looks, waits at `held`, then acts, looks and acts again; results by order. */
  function lookThenActRuntime(held: Promise<void>, results: AgentToolResult[]): AgentRuntime {
    return {
      inference: "standard",
      async *run({ executeTool }) {
        const act = { actions: [{ type: "click", x: 10, y: 20 }] };
        results.push(await executeTool("computer_observe", {}));
        await held;
        results.push(await executeTool("computer_act", act));
        results.push(await executeTool("computer_observe", {}));
        results.push(await executeTool("computer_act", act));
        yield { type: "done", text: "Done." };
      },
    };
  }
  /** One shell call per reply, its command the message text; results kept under that text. */
  function shellRuntime(results: Map<string, AgentToolResult>): AgentRuntime {
    return {
      inference: "standard",
      async *run({ prompt, executeTool }) {
        yield { type: "tool.called", name: "shell" };
        const result = await executeTool("shell", { command: prompt });
        results.set(prompt, result);
        yield {
          type: "tool.completed",
          name: "shell",
          outcome: result.isError ? "error" : "ok",
          durationMs: 0,
        };
        yield { type: "done", text: "Done." };
      },
    };
  }
  /** A bot that asks for its owner and finishes once they hand the desktop back. */
  const askingRuntime: AgentRuntime = {
    inference: "standard",
    async *run({ executeTool }) {
      const result = await executeTool("ask_owner", { reason: "Sign in to the store." });
      yield { type: "done", text: result.isError ? "Not signed in." : "Signed in." };
    },
  };
  /** The fake provider with the shell `hold` blocked on the machine until `held` opens. */
  function execGatedProvider(entered: () => void, held: Promise<void>, onExit: () => void) {
    const inner = createFakeComputerProvider();
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        const computer = inner.computer(screen);
        return {
          ...computer,
          async exec(command, options) {
            if (command === "hold") {
              entered();
              await held;
              onExit();
            }
            return computer.exec(command, options);
          },
        } satisfies Computer;
      },
    };
    return { provider, inner };
  }
  /** The fake provider with its desktop restart blocked until `held` opens. */
  function restartGatedProvider(entered: () => void, held: Promise<void>) {
    const inner = createFakeComputerProvider();
    const provider: ComputerProvider = {
      kind: "fake",
      computer(screen) {
        const computer = inner.computer(screen);
        return {
          ...computer,
          async restartDesktop() {
            entered();
            await held;
            await computer.restartDesktop?.();
          },
        } satisfies Computer;
      },
    };
    return { provider, inner };
  }
  /** How many computer.status events each bot's stream holds now. */
  async function statusCounts(repos: Repos, bots: readonly { id: string }[]) {
    const counts = new Map<string, number>();
    for (const bot of bots) counts.set(bot.id, (await computerStatuses(repos, bot.id)).length);
    return counts;
  }
  const RESET = { confirm: COMPUTER_RESET_WORD } as const;
  /** Each route in turn; a refusal is asserted before the next is called. */
  const all = (client: AppClient) => [
    () => client.computer.restart({}),
    () => client.computer.signOutAll({}),
    () => client.computer.reset(RESET),
  ];

  it("restarts the desktop for every bot of the owner, keeping its files", async () => {
    const computers = createFakeComputerProvider();
    const { client, repos } = createHarness({ computers });
    await signIn(client);
    const { bot: scout } = await client.bots.create({ name: "Scout" });
    const { bot: lens } = await client.bots.create({ name: "Lens" });
    await untilComputer(client, scout.id, "running");
    await untilComputer(client, lens.id, "running");
    const machine = computers.inspect(await machineOf(client));
    machine.files.set("notes/plan.txt", NOTE);
    const before = await statusCounts(repos, [scout, lens]);

    expect(await client.computer.restart({})).toEqual({ status: { state: "running" } });
    expect(machine).toMatchObject({ state: "running", restarts: 1, signOuts: 0, generation: 1 });
    expect(machine.files.get("notes/plan.txt")).toBe(NOTE);
    expect(machine.boots).toHaveLength(1);
    // The restart's own transitions, on every bot's stream, after whatever its boot left.
    for (const bot of [scout, lens]) {
      expect((await computerStatuses(repos, bot.id)).slice(before.get(bot.id))).toEqual([
        { state: "starting" },
        { state: "running" },
      ]);
    }
    expect((await client.computer.status({ botId: lens.id })).status).toEqual({ state: "running" });
  });

  it("boots a machine that is off before signing out, then keeps its files", async () => {
    const computers = createFakeComputerProvider();
    const { client, repos } = createHarness({ computers });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");
    const machine = computers.inspect(await machineOf(client));
    machine.files.set("notes/plan.txt", NOTE);
    machine.state = "off";

    expect(await client.computer.signOutAll({})).toEqual({ status: { state: "running" } });
    expect(machine).toMatchObject({ state: "running", signOuts: 1, restarts: 0, generation: 1 });
    expect(machine.boots).toHaveLength(2);
    expect(machine.files.get("notes/plan.txt")).toBe(NOTE);
    // The boot's own transitions; a sign-out announces nothing of its own.
    expect(await computerStatuses(repos, bot.id)).toEqual([
      { state: "starting" },
      { state: "running" },
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("never holds the owner key through the boot a restart needs", async () => {
    const held = gate();
    const { provider, inner, calls } = createGatedProvider((call) =>
      call === 1 ? Promise.resolve() : held.opened,
    );
    const { client } = createHarness({ computers: provider });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");
    const machine = inner.inspect(await machineOf(client));
    machine.state = "off";

    const restart = client.computer.restart({});
    await vi.waitFor(() => expect(calls.ensureRunning).toBe(2));
    // The owner's routes take the shared key: one answers while the boot is held.
    expect(await client.computer.returnControl({ botId: bot.id })).toEqual({
      control: BOT_CONTROL,
    });
    expect(machine.restarts).toBe(0);

    held.open();
    expect(await restart).toEqual({ status: { state: "running" } });
    expect(machine).toMatchObject({ state: "running", restarts: 1 });
    expect(machine.boots).toHaveLength(2);
  });

  it("resets to a fresh machine only with the typed word, announcing off then a new boot", async () => {
    const computers = createFakeComputerProvider();
    const { client, repos } = createHarness({ computers });
    await signIn(client);
    const { bot: scout } = await client.bots.create({ name: "Scout" });
    const { bot: lens } = await client.bots.create({ name: "Lens" });
    await untilComputer(client, scout.id, "running");
    await untilComputer(client, lens.id, "running");
    const machine = computers.inspect(await machineOf(client));
    machine.files.set("notes/plan.txt", NOTE);
    const before = await statusCounts(repos, [scout, lens]);

    // The wrong word fails at the contract: no lock, no provider call, no event.
    await expect(client.computer.reset({ confirm: WRONG_WORD })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(machine.generation).toBe(1);
    expect(machine.files.get("notes/plan.txt")).toBe(NOTE);
    expect(await statusCounts(repos, [scout, lens])).toEqual(before);

    expect(await client.computer.reset(RESET)).toEqual({ status: { state: "running" } });
    expect(machine).toMatchObject({ state: "running", generation: 2, restarts: 0, signOuts: 0 });
    expect(machine.files.size).toBe(0);
    expect(machine.boots).toHaveLength(1);
    // Exactly one off, then the fresh boot, on every bot's stream.
    for (const bot of [scout, lens]) {
      expect((await computerStatuses(repos, bot.id)).slice(before.get(bot.id))).toEqual([
        { state: "off" },
        { state: "starting" },
        { state: "running" },
      ]);
    }
    // Known running again without asking the provider.
    expect((await client.computer.status({ botId: lens.id })).status).toEqual({ state: "running" });
  });

  it("waits out a boot in flight before a reset without holding the owner key", async () => {
    const held = gate();
    const { provider, inner, calls } = createGatedProvider((call) =>
      call === 2 ? held.opened : Promise.resolve(),
    );
    const { client, repos } = createHarness({ computers: provider });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");
    const machine = inner.inspect(await machineOf(client));
    machine.state = "off";
    const before = await statusCounts(repos, [bot]);
    const start = client.computer.start({ botId: bot.id });
    await vi.waitFor(() => expect(calls.ensureRunning).toBe(2));

    const reset = client.computer.reset(RESET);
    // The owner's routes take the shared key: one answers while the boot is held.
    expect(await client.computer.returnControl({ botId: bot.id })).toEqual({
      control: BOT_CONTROL,
    });
    expect(machine.generation).toBe(1);

    held.open();
    expect(await start).toEqual({ status: { state: "running" } });
    expect(await reset).toEqual({ status: { state: "running" } });
    expect(machine).toMatchObject({ state: "running", generation: 2 });
    expect(calls.ensureRunning).toBe(3);
    expect((await computerStatuses(repos, bot.id)).slice(before.get(bot.id))).toEqual([
      { state: "starting" },
      { state: "running" },
      { state: "off" },
      { state: "starting" },
      { state: "running" },
    ]);
  });

  it("refuses restart, sign-out and reset while a private sign-in stands", async () => {
    const computers = createFakeComputerProvider();
    const { client } = createHarness({ computers });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");
    const machine = computers.inspect(await machineOf(client));

    const opened = await client.computer.openApp({ botId: bot.id, appId: "gmail" });
    const signInId = opened.control.signIn?.id ?? "";
    for (const call of all(client)) {
      await expect(call()).rejects.toMatchObject({ code: "PRIVATE_SIGN_IN", status: 409 });
    }
    expect(machine).toMatchObject({ restarts: 0, signOuts: 0, generation: 1 });
    // The hold is untouched by the refusals.
    expect((await client.computer.status({ botId: bot.id })).control).toEqual(opened.control);

    await client.computer.finishSignIn({ botId: bot.id, signInId });
    expect(await client.computer.restart({})).toEqual({ status: { state: "running" } });
    expect(await client.computer.signOutAll({})).toEqual({ status: { state: "running" } });
    expect(await client.computer.reset(RESET)).toEqual({ status: { state: "running" } });
    expect(machine).toMatchObject({ restarts: 1, signOuts: 1, generation: 2 });
  });

  it("refuses all three while the owner holds any bot's screen, and while a bot waits in ask_owner", async () => {
    const computers = createFakeComputerProvider();
    const { client } = createHarness({ computers, runtime: askingRuntime, model: "scripted" });
    await signIn(client);
    const { bot: scout } = await client.bots.create({ name: "Scout" });
    const { bot: lens } = await client.bots.create({ name: "Lens" });
    await untilComputer(client, scout.id, "running");
    await untilComputer(client, lens.id, "running");
    const machine = computers.inspect(await machineOf(client));

    // Lens's screen is the owner's: the machine Scout shares is left alone.
    await client.computer.takeOver({ botId: lens.id });
    for (const call of all(client)) {
      await expect(call()).rejects.toMatchObject({ code: "DESKTOP_IN_USE", status: 409 });
    }
    expect((await client.computer.status({ botId: lens.id })).control).toEqual({
      holder: "owner",
      request: null,
    });
    await client.computer.returnControl({ botId: lens.id });

    // Scout waits for its owner: the request stays pending, never answered by a refusal.
    await client.chat.send({ botId: scout.id, text: "Buy the book.", clientNonce: "nonce-1" });
    const request = async () => (await client.computer.status({ botId: scout.id })).control.request;
    await vi.waitFor(async () => expect(await request()).not.toBeNull());
    for (const call of all(client)) {
      await expect(call()).rejects.toMatchObject({ code: "DESKTOP_IN_USE", status: 409 });
    }
    expect(await request()).toEqual({ reason: "Sign in to the store." });
    expect((await client.chat.get({ botId: scout.id })).run?.status).toBe("running");
    expect(machine).toMatchObject({ restarts: 0, signOuts: 0, generation: 1 });

    await client.computer.takeOver({ botId: scout.id });
    await client.computer.returnControl({ botId: scout.id });
    expect((await consumeRun(client, scout.id)).at(-1)?.type).toBe("run.completed");
    expect((await client.chat.get({ botId: scout.id })).messages.at(-1)?.blocks).toContainEqual(
      expect.objectContaining({ kind: "text", text: "Signed in." }),
    );
    expect(await client.computer.restart({})).toEqual({ status: { state: "running" } });
    expect(machine.restarts).toBe(1);
  });

  it("leaves a bot that asks for its owner during the restart waiting for them", async () => {
    const ready = gate();
    const ask = gate();
    const entered = gate();
    const held = gate();
    // One computer call first, so the ask joins no boot and lands mid-step.
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run({ executeTool }) {
        await executeTool("shell", { command: "echo ready" });
        ready.open();
        await ask.opened;
        const result = await executeTool("ask_owner", { reason: "Sign in to the store." });
        yield { type: "done", text: result.isError ? "Not signed in." : "Signed in." };
      },
    };
    const { provider, inner } = restartGatedProvider(entered.open, held.opened);
    const { client } = createHarness({ computers: provider, runtime, model: "scripted" });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await client.chat.send({ botId: bot.id, text: "Buy the book.", clientNonce: "nonce-1" });
    await ready.opened;
    const machine = inner.inspect(await machineOf(client));
    const request = async () => (await client.computer.status({ botId: bot.id })).control.request;

    const restart = client.computer.restart({});
    await entered.opened;
    ask.open();
    await vi.waitFor(async () => expect(await request()).not.toBeNull());

    held.open();
    expect(await restart).toEqual({ status: { state: "running" } });
    expect(machine.restarts).toBe(1);
    // The restart's hand-back is not an answer: the owner still has to step in.
    expect(await request()).toEqual({ reason: "Sign in to the store." });
    expect((await client.chat.get({ botId: bot.id })).run?.status).toBe("running");

    await client.computer.takeOver({ botId: bot.id });
    await client.computer.returnControl({ botId: bot.id });
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    expect((await client.chat.get({ botId: bot.id })).messages.at(-1)?.blocks).toContainEqual(
      expect.objectContaining({ kind: "text", text: "Signed in." }),
    );
  });

  it("refuses a reset, and only a reset, while a bot works", async () => {
    const working = gate();
    const done = gate();
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run({ executeTool }) {
        await executeTool("shell", { command: "echo ready" });
        working.open();
        await done.opened;
        yield { type: "done", text: "Done." };
      },
    };
    const computers = createFakeComputerProvider();
    const { client } = createHarness({ computers, runtime, model: "scripted" });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await client.chat.send({ botId: bot.id, text: "Work a while.", clientNonce: "nonce-1" });
    await working.opened;
    const machine = computers.inspect(await machineOf(client));

    await expect(client.computer.reset(RESET)).rejects.toMatchObject({
      code: "COMPUTER_BUSY",
      status: 409,
    });
    expect(machine.generation).toBe(1);
    expect(await client.computer.restart({})).toEqual({ status: { state: "running" } });
    expect(await client.computer.signOutAll({})).toEqual({ status: { state: "running" } });
    expect(machine).toMatchObject({ restarts: 1, signOuts: 1, generation: 1 });

    done.open();
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    expect(await client.computer.reset(RESET)).toEqual({ status: { state: "running" } });
    expect(machine.generation).toBe(2);
  });

  it("drains a bot's computer call before restarting", async () => {
    const entered = gate();
    const held = gate();
    const results = new Map<string, AgentToolResult>();
    const restartsAtExit: number[] = [];
    let machine: ReturnType<typeof inner.inspect> | undefined;
    const { provider, inner } = execGatedProvider(entered.open, held.opened, () => {
      restartsAtExit.push(machine?.restarts ?? -1);
    });
    const { client } = createHarness({
      computers: provider,
      runtime: shellRuntime(results),
      model: "scripted",
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");
    machine = inner.inspect(await machineOf(client));

    await client.chat.send({ botId: bot.id, text: "hold", clientNonce: "nonce-hold" });
    await entered.opened;
    const restart = client.computer.restart({});
    // A read round trip later the restart still waits on the shell's shared hold.
    expect((await client.computer.status({ botId: bot.id })).status).toEqual({ state: "running" });
    expect(machine).toMatchObject({ restarts: 0, boots: [{}] });
    expect(results.has("hold")).toBe(false);

    held.open();
    expect(await restart).toEqual({ status: { state: "running" } });
    expect(machine.restarts).toBe(1);
    expect(restartsAtExit).toEqual([0]);
    expect((await consumeRun(client, bot.id)).at(-1)?.type).toBe("run.completed");
    // The shell's own result reached the bot, not "the desktop changed".
    expect(results.get("hold")).toMatchObject({
      parts: [{ type: "text", text: expect.stringContaining("exit code: 0") }],
    });
    expect(results.get("hold")?.isError).toBeFalsy();
  });

  it("answers NOT_FOUND without a computer backend or without bots", async () => {
    const offline = createHarness();
    await signIn(offline.client);
    await offline.client.bots.create({ name: "Scout" });
    for (const call of all(offline.client)) {
      await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
    }

    const botless = createHarness({ computers: createFakeComputerProvider() });
    await signIn(botless.client);
    for (const call of all(botless.client)) {
      await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("tells another API process's bot to look again after a restart", async () => {
    const held = gate();
    const results: AgentToolResult[] = [];
    const repos = createMemoryRepos();
    const computers = createFakeComputerProvider();
    const owner = createHarness({ repos, computers });
    await signIn(owner.client);
    const { bot: scout } = await owner.client.bots.create({ name: "Scout" });
    const { bot: lens } = await owner.client.bots.create({ name: "Lens" });
    await untilComputer(owner.client, scout.id, "running");
    await untilComputer(owner.client, lens.id, "running");
    const machine = computers.inspect(await machineOf(owner.client));

    // Lens works in a second API process over the same repositories and machine.
    const other = createHarness({
      repos,
      computers,
      runtime: lookThenActRuntime(held.opened, results),
      model: "scripted",
    });
    other.jar.cookie = owner.jar.cookie;
    await other.client.chat.send({ botId: lens.id, text: "Click.", clientNonce: "nonce-1" });
    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(results[0]?.isError).toBeFalsy();
    const before = await statusCounts(repos, [lens]);

    // Its run keeps a reset off (COMPUTER_BUSY, read from the shared repositories);
    // a restart drains this process's key and reaches the other bot through its stream.
    await expect(owner.client.computer.reset(RESET)).rejects.toMatchObject({
      code: "COMPUTER_BUSY",
    });
    expect(await owner.client.computer.restart({})).toEqual({ status: { state: "running" } });
    expect(machine).toMatchObject({ state: "running", restarts: 1, generation: 1 });
    expect((await computerStatuses(repos, lens.id)).slice(before.get(lens.id))).toEqual([
      { state: "starting" },
      { state: "running" },
    ]);

    held.open();
    expect((await consumeRun(other.client, lens.id)).at(-1)?.type).toBe("run.completed");
    expect(results).toHaveLength(4);
    expect(results[1]?.isError).toBe(true);
    expect(results[1]?.parts[0]).toMatchObject({
      text: expect.stringContaining("Observe the screen before acting"),
    });
    expect(results[2]?.isError).toBeFalsy();
    expect(results[3]?.isError).toBeFalsy();
    // The machine was found running: no boot from the other process.
    expect(machine.boots).toHaveLength(1);
    expect(machine.actions).toHaveLength(1);
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** A harness whose clock the test moves by hand. */
function clockedHarness(options: Parameters<typeof createHarness>[0] = {}) {
  const clock = { ms: Date.parse("2026-03-01T00:00:00.000Z") };
  const harness = createHarness({ ...options, now: () => new Date(clock.ms) });
  return { ...harness, clock };
}

/** The wire error a rejected call carries, for matching. */
async function failure(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => {
      throw new Error("expected the call to fail");
    },
    (error: unknown) => error,
  );
}

function subscriptionRequired(reason: string) {
  return { code: "SUBSCRIPTION_REQUIRED", status: 402, defined: true, data: { reason } };
}

function limitReached(limit: string) {
  return { code: "LIMIT_REACHED", status: 409, defined: true, data: { limit } };
}

describe("sessions", () => {
  it("revokes the presented session when onboarding and when logging in", async () => {
    const { app, client, jar } = createHarness();
    const { accountNumber } = await client.auth.onboard();
    const first = jar.cookie ?? "";

    await client.auth.onboard();
    const second = jar.cookie ?? "";
    expect(second).not.toBe(first);
    const me = (cookie: string) =>
      app.request("/rpc/auth/me", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
      });
    expect((await me(first)).status).toBe(401);
    expect((await me(second)).status).toBe(200);

    await client.auth.login({ accountNumber });
    expect(jar.cookie).not.toBe(second);
    expect((await me(second)).status).toBe(401);
    expect((await me(jar.cookie ?? "")).status).toBe(200);
  });

  it("re-sets the cookie when a session renews, at most once a day", async () => {
    const { client, jar, clock } = clockedHarness();
    await client.auth.onboard();
    const issued = jar.lastSetCookie;
    const token = jar.cookie;

    clock.ms += DAY_MS;
    jar.lastSetCookie = null;
    await client.auth.me();
    expect(jar.lastSetCookie).toBeNull();

    clock.ms += 1;
    await client.auth.me();
    expect(jar.lastSetCookie).not.toBe(issued);
    expect(jar.lastSetCookie).toContain("Max-Age=2592000");
    expect(jar.lastSetCookie).toContain(
      `Expires=${new Date(clock.ms + 30 * DAY_MS).toUTCString()}`,
    );
    // Same session, slid forward.
    expect(jar.cookie).toBe(token);

    jar.lastSetCookie = null;
    clock.ms += 60_000;
    await client.auth.me();
    expect(jar.lastSetCookie).toBeNull();

    // Kept in use, a session outlives its first 30 days.
    for (let day = 0; day < 40; day += 1) {
      clock.ms += DAY_MS;
      await client.auth.me();
    }
    expect(jar.cookie).toBe(token);
  });

  it("leaves renewal to calls that can re-set the cookie while a stream stays open", async () => {
    const { client, jar, clock, repos } = clockedHarness({ sessionRecheckMs: 5 });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const stored = async () =>
      (await repos.sessions.findByTokenHash(hashSessionToken(sessionTokenFrom(jar))))?.expiresAt;
    const issued = await stored();
    const controller = new AbortController();
    const stream = await client.events.subscribe(
      { cursors: { [bot.id]: 0 } },
      { signal: controller.signal },
    );
    const drained = (async () => {
      for await (const _frame of stream) {
        // Keep the stream open while its session is re-checked.
      }
    })().catch(() => {});
    try {
      clock.ms += DAY_MS + 1;
      await sleep(40);
      // The stream's re-checks saw renewal due but left it alone.
      expect(await stored()).toEqual(issued);

      jar.lastSetCookie = null;
      await client.auth.me();
      expect(jar.lastSetCookie).toContain(
        `Expires=${new Date(clock.ms + 30 * DAY_MS).toUTCString()}`,
      );
    } finally {
      controller.abort();
      await drained;
    }
  });

  it("clears a cookie whose session is unknown or expired", async () => {
    const { client, jar, clock } = clockedHarness();
    jar.cookie = `${SESSION_COOKIE_NAME}=bogus`;
    await expect(client.auth.me()).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    expect(jar.lastSetCookie).toContain("Max-Age=0");
    expect(jar.cookie).toBeNull();

    await client.auth.onboard();
    clock.ms += 31 * DAY_MS;
    await expect(client.bots.list()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(jar.lastSetCookie).toContain("Max-Age=0");
    expect(jar.cookie).toBeNull();

    // No cookie presented: nothing to clear.
    jar.lastSetCookie = null;
    await expect(client.auth.me()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(jar.lastSetCookie).toBeNull();
  });

  it("ends an open event stream once its session is gone", async () => {
    const { client } = createHarness({ sessionRecheckMs: 5 });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const stream = await client.events.subscribe({ cursors: { [bot.id]: 0 } });
    const drained = (async () => {
      for await (const _frame of stream) {
        // Keep reading until the server ends the stream.
      }
    })();
    await client.auth.logout();
    await expect(drained).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("closes an open screen once its session is gone", async () => {
    const computers = createFakeComputerProvider();
    const { app, client, jar } = createHarness({
      computers,
      sessionRecheckMs: 5,
    });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");
    const live = await app.request(`/computers/${bot.id}/stream`, {
      headers: { cookie: jar.cookie ?? "" },
    });
    expect(live.status).toBe(200);
    const reader = live.body?.getReader();
    if (!reader) throw new Error("expected a body");
    expect((await reader.read()).done).toBe(false);

    await client.auth.logout();
    // Frames may still be in flight; the stream then ends on its own.
    let done = false;
    while (!done) done = (await reader.read()).done;
    expect(done).toBe(true);
  });
});

describe("accounts, teams and plans", () => {
  it("confirms the backup", async () => {
    const { client } = createHarness();
    await client.auth.onboard();
    expect((await client.auth.me()).backupConfirmed).toBe(false);
    expect(await client.auth.confirmBackup()).toEqual({ ok: true });
    expect((await client.auth.me()).backupConfirmed).toBe(true);
    await expect(connect(createHarness().app).client.auth.confirmBackup()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("creates one team per account", async () => {
    const { client, clock } = clockedHarness();
    await client.auth.onboard();
    const { team } = await client.teams.create({ name: "  Paper Lantern  " });
    expect(team).toEqual({
      id: expect.any(String),
      name: "Paper Lantern",
      createdAt: new Date(clock.ms).toISOString(),
    });
    expect(team).not.toHaveProperty("ownerId");
    expect((await client.auth.me()).team).toEqual(team);

    await expect(client.teams.create({ name: "Blind Spot" })).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    });
    await expect(client.teams.create({ name: "   " })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect((await client.auth.me()).team).toEqual(team);
  });

  it("subscribes a team, extends the same plan and replaces on a change", async () => {
    const { client, clock } = clockedHarness();
    const { accountNumber } = await client.auth.onboard();
    await expect(
      client.billing.subscribe({ planId: "classified", term: "month" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", status: 412 });
    await client.teams.create({ name: "Night Shift" });

    const start = clock.ms;
    expect(await client.billing.subscribe({ planId: "classified", term: "month" })).toEqual({
      subscription: {
        planId: "classified",
        term: "month",
        status: "active",
        currentPeriodEnd: new Date(start + 30 * DAY_MS).toISOString(),
      },
      checkout: { status: "complete" },
    });

    clock.ms += DAY_MS;
    const extended = await client.billing.subscribe({ planId: "classified", term: "year" });
    expect(extended.subscription).toMatchObject({
      term: "year",
      currentPeriodEnd: new Date(start + (30 + 365) * DAY_MS).toISOString(),
    });

    const changed = await client.billing.subscribe({ planId: "restricted", term: "month" });
    expect(changed.subscription).toMatchObject({
      planId: "restricted",
      currentPeriodEnd: new Date(clock.ms + 30 * DAY_MS).toISOString(),
    });
    expect((await client.auth.me()).subscription).toEqual(changed.subscription);

    clock.ms += 30 * DAY_MS;
    // The session lapsed too; signing in again shows the plan ran out.
    await client.auth.login({ accountNumber });
    expect((await client.auth.me()).subscription).toMatchObject({ status: "expired" });
  });

  it("hands a hosted checkout back without changing the subscription", async () => {
    const billing: BillingProvider = {
      id: "hosted",
      async checkout() {
        return { status: "redirect", url: "https://pay.example.test/checkout/abc" };
      },
    };
    const { client } = createHarness({ billing });
    await client.auth.onboard();
    await client.teams.create({ name: "Night Shift" });
    expect(await client.billing.subscribe({ planId: "top_secret", term: "year" })).toEqual({
      subscription: null,
      checkout: { status: "redirect", url: "https://pay.example.test/checkout/abc" },
    });
    expect((await client.auth.me()).subscription).toBeNull();
  });

  it("answers gated actions with typed 402s and reads stay open", async () => {
    const computers = createFakeComputerProvider();
    const { client, clock } = clockedHarness({ computers: computers });
    const { accountNumber } = await client.auth.onboard();
    expect(await failure(client.bots.create({ name: "Scout" }))).toMatchObject(
      subscriptionRequired("no_team"),
    );
    await client.teams.create({ name: "Night Shift" });
    expect(await failure(client.bots.create({ name: "Scout" }))).toMatchObject(
      subscriptionRequired("no_subscription"),
    );
    expect(await client.bots.list()).toEqual({ bots: [] });

    await client.billing.subscribe({ planId: "top_secret", term: "month" });
    const { bot } = await client.bots.create({ name: "Scout" });
    await untilComputer(client, bot.id, "running");

    clock.ms += 30 * DAY_MS;
    await client.auth.login({ accountNumber });
    const send = { botId: bot.id, text: "Hello there.", clientNonce: "nonce-1" };
    expect(await failure(client.chat.send(send))).toMatchObject(subscriptionRequired("expired"));
    expect(await failure(client.computer.start({ botId: bot.id }))).toMatchObject(
      subscriptionRequired("expired"),
    );
    expect(await failure(client.computer.start({ botId: bot.id, surface: "local" }))).toMatchObject(
      subscriptionRequired("expired"),
    );
    expect(await failure(client.bots.create({ name: "Lens" }))).toMatchObject(
      subscriptionRequired("expired"),
    );
    // Nothing was written, and reads stay open.
    expect((await client.chat.get({ botId: bot.id })).messages).toEqual([]);
    expect(await client.bots.list()).toMatchObject({ bots: [{ id: bot.id }] });
    expect((await client.computer.status({ botId: bot.id })).status.state).toBe("running");
  });

  it("gates the owner's own machine like the bot's computer", async () => {
    const { app, client } = createHarness({ localComputers: createFakeHostComputerProvider() });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    await client.computer.allowLocal({ botId: bot.id, deviceId: "device-1" });
    expect(await client.computer.start({ botId: bot.id, surface: "local" })).toEqual({
      status: { state: "running" },
    });

    const other = connect(app);
    await other.client.auth.onboard();
    // Someone else's bot stays indistinguishable from a missing one, plan or not.
    await expect(
      other.client.computer.start({ botId: bot.id, surface: "local" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("enforces the plan's bot limit", async () => {
    const { client } = createHarness();
    await signIn(client, "restricted");
    await client.bots.create({ name: "Scout" });
    expect(await failure(client.bots.create({ name: "Lens" }))).toMatchObject(
      subscriptionRequired("bot_limit"),
    );
    expect((await client.bots.list()).bots).toHaveLength(1);
  });
});

describe("bot limit under concurrency", () => {
  it("holds the plan's bot limit when creates race", async () => {
    const { client } = createHarness();
    await signIn(client, "restricted");
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) => client.bots.create({ name: `Scout ${index}` })),
    );
    const refused = results.filter((result) => result.status === "rejected");
    expect(refused).toHaveLength(4);
    for (const result of refused) {
      expect(result.reason).toMatchObject(subscriptionRequired("bot_limit"));
    }
    expect((await client.bots.list()).bots).toHaveLength(1);
  });
});

/** Every day at 09:00 UTC. */
const DAILY = { days: [...SCHEDULE_DAYS], time: "09:00", timeZone: "UTC" };

describe("schedules", () => {
  it("creates, lists, edits and deletes a bot's schedules", async () => {
    // The clock starts on Sunday 2026-03-01 at midnight UTC.
    const { client, clock } = clockedHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { schedule } = await client.schedules.create({
      botId: bot.id,
      instruction: "  Summarize the fictional island news.  ",
      days: ["fri", "mon", "wed"],
      time: "07:30",
      timeZone: "europe/london",
    });
    // Trimmed, in week order, in the zone's own spelling, and due Monday at
    // 07:30 GMT. The bot id never goes on the wire.
    expect(schedule).toEqual({
      id: expect.any(String),
      instruction: "Summarize the fictional island news.",
      days: ["mon", "wed", "fri"],
      time: "07:30",
      timeZone: "Europe/London",
      enabled: true,
      nextRunAt: "2026-03-02T07:30:00.000Z",
      lastRunAt: null,
      lastOutcome: null,
      useComputer: true,
      freshStart: false,
      effort: "medium",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
    });
    expect(await client.schedules.list({ botId: bot.id })).toEqual({ schedules: [schedule] });

    const target = { botId: bot.id, scheduleId: schedule.id };
    // Rewording keeps the occurrence; switching off clears it.
    clock.ms += 60_000;
    const reworded = await client.schedules.update({
      ...target,
      instruction: "Summarize the fictional harbour news.",
    });
    expect(reworded.schedule).toEqual({
      ...schedule,
      instruction: "Summarize the fictional harbour news.",
      updatedAt: "2026-03-01T00:01:00.000Z",
    });
    // Run options change only as given, and keep the occurrence too.
    const tuned = await client.schedules.update({ ...target, useComputer: false, effort: "high" });
    expect(tuned.schedule).toEqual({ ...reworded.schedule, useComputer: false, effort: "high" });
    const fresh = await client.schedules.update({ ...target, freshStart: true });
    expect(fresh.schedule).toEqual({ ...tuned.schedule, freshStart: true });
    expect(await client.schedules.list({ botId: bot.id })).toEqual({
      schedules: [fresh.schedule],
    });
    expect((await client.schedules.update({ ...target, enabled: false })).schedule).toMatchObject({
      enabled: false,
      nextRunAt: null,
    });
    // Back on, the next occurrence counts from now: Monday's has passed.
    clock.ms = Date.parse("2026-03-02T08:00:00.000Z");
    expect((await client.schedules.update({ ...target, enabled: true })).schedule).toMatchObject({
      enabled: true,
      nextRunAt: "2026-03-04T07:30:00.000Z",
    });
    // Saturday 18:00 in New York, still on standard time there.
    expect(
      (
        await client.schedules.update({
          ...target,
          days: ["sun", "sat"],
          time: "18:00",
          timeZone: "America/New_York",
        })
      ).schedule,
    ).toMatchObject({
      days: ["sat", "sun"],
      time: "18:00",
      timeZone: "America/New_York",
      nextRunAt: "2026-03-07T23:00:00.000Z",
    });

    expect(await client.schedules.delete(target)).toEqual({ ok: true });
    expect(await client.schedules.list({ botId: bot.id })).toEqual({ schedules: [] });
    // Deleting again is a no-op; editing what is gone is not.
    expect(await client.schedules.delete(target)).toEqual({ ok: true });
    await expect(client.schedules.update({ ...target, enabled: false })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
  });

  it("rejects malformed schedules without storing them", async () => {
    const { client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const valid = { botId: bot.id, instruction: "Water the fictional garden.", ...DAILY };
    const malformed = [
      { ...valid, instruction: "   " },
      { ...valid, instruction: "a".repeat(4001) },
      { ...valid, days: [] },
      { ...valid, days: ["mon" as const, "mon" as const] },
      { ...valid, time: "9:00" },
      { ...valid, time: "24:00" },
      { ...valid, timeZone: "Mars/Olympus_Mons" },
      { ...valid, timeZone: "" },
    ];
    for (const input of malformed) {
      await expect(client.schedules.create(input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
        status: 400,
      });
    }
    await expect(
      // @ts-expect-error Exercise runtime validation of an unknown day.
      client.schedules.create({ ...valid, days: ["funday"] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    await expect(
      // @ts-expect-error Exercise runtime validation of an unknown effort.
      client.schedules.create({ ...valid, effort: "extreme" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    expect(await client.schedules.list({ botId: bot.id })).toEqual({ schedules: [] });

    const { schedule } = await client.schedules.create(valid);
    await expect(
      client.schedules.update({ botId: bot.id, scheduleId: schedule.id, time: "12:60" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    await expect(
      // @ts-expect-error Exercise runtime validation of a non-boolean switch.
      client.schedules.update({ botId: bot.id, scheduleId: schedule.id, useComputer: "no" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    expect((await client.schedules.list({ botId: bot.id })).schedules).toEqual([schedule]);
  });

  it("round-trips each schedule's run options from creation", async () => {
    const { client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { schedule } = await client.schedules.create({
      botId: bot.id,
      instruction: "Tidy the fictional notes.",
      ...DAILY,
      useComputer: false,
      freshStart: true,
      effort: "low",
    });
    expect(schedule).toMatchObject({ useComputer: false, freshStart: true, effort: "low" });
    expect((await client.schedules.list({ botId: bot.id })).schedules).toEqual([schedule]);
  });

  it("holds each bot to its schedule limit, even when creates race", async () => {
    const { client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const create = (botId: string) =>
      client.schedules.create({ botId, instruction: "Water the fictional garden.", ...DAILY });
    const results = await Promise.allSettled(
      Array.from({ length: SCHEDULES_PER_BOT_MAX + 2 }, () => create(bot.id)),
    );
    const refused = results.filter((result) => result.status === "rejected");
    expect(refused).toHaveLength(2);
    for (const result of refused) expect(result.reason).toMatchObject(limitReached("schedules"));
    expect((await client.schedules.list({ botId: bot.id })).schedules).toHaveLength(
      SCHEDULES_PER_BOT_MAX,
    );

    // The limit is per bot.
    const { bot: other } = await client.bots.create({ name: "Lens" });
    expect((await create(other.id)).schedule.enabled).toBe(true);
  });

  it("gates schedules for every computer type while keeping pause and deletion available", async () => {
    const { client, clock } = clockedHarness();
    const { accountNumber } = await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { bot: free } = await client.bots.create({ name: "Lens" });
    const { schedule } = await client.schedules.create({
      botId: bot.id,
      instruction: "Water the fictional garden.",
      ...DAILY,
    });

    clock.ms += 30 * DAY_MS;
    await client.auth.login({ accountNumber });
    const target = { botId: bot.id, scheduleId: schedule.id };
    expect(
      await failure(client.schedules.create({ botId: bot.id, instruction: "Rake.", ...DAILY })),
    ).toMatchObject(subscriptionRequired("expired"));
    // Turning one off, or editing one that is off, needs no plan; turning it on does.
    expect((await client.schedules.update({ ...target, enabled: false })).schedule.enabled).toBe(
      false,
    );
    expect(
      (await client.schedules.update({ ...target, instruction: "Rake the leaves." })).schedule,
    ).toMatchObject({ instruction: "Rake the leaves.", enabled: false });
    expect(await failure(client.schedules.update({ ...target, enabled: true }))).toMatchObject(
      subscriptionRequired("expired"),
    );
    // Reads and deletes stay open.
    expect((await client.schedules.list({ botId: bot.id })).schedules).toHaveLength(1);
    expect(await client.schedules.delete(target)).toEqual({ ok: true });

    expect(
      await failure(client.schedules.create({ botId: free.id, instruction: "Water.", ...DAILY })),
    ).toMatchObject(subscriptionRequired("expired"));
    expect((await client.schedules.list({ botId: free.id })).schedules).toEqual([]);
  });
});

describe("spaces and pages", () => {
  it("opens workspace documents without a bot or subscription after team setup", async () => {
    const { client } = createHarness();
    await client.auth.onboard();
    await expect(client.spaces.list({})).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(client.pages.all({})).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await client.teams.create({ name: "Example workspace" });
    expect((await client.auth.me()).subscription).toBeNull();
    expect(await client.bots.list()).toEqual({ bots: [] });
    const { space } = await client.spaces.create({ name: "First notes" });
    const { page } = await client.pages.create({ spaceId: space.id, title: "Start here" });
    expect((await client.pages.all({})).pages.map((row) => row.id)).toEqual([page.id]);
    expect(await client.bots.list()).toEqual({ bots: [] });
  });

  it("keeps workspace spaces and nested pages without requiring a bot", async () => {
    const { client, clock } = clockedHarness();
    await signIn(client);
    expect(await client.spaces.list({})).toEqual({ spaces: [] });

    const { space } = await client.spaces.create({ name: "  Field notes  " });
    expect(space).toEqual({
      id: expect.any(String),
      name: "Field notes",
      pageCount: 0,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
    });
    const target = { spaceId: space.id };
    const { page: islands } = await client.pages.create({
      ...target,
      title: " Islands ",
      body: "# Islands\n\nFictional ones only.",
    });
    expect(islands).toEqual({
      id: expect.any(String),
      spaceId: space.id,
      parentId: null,
      title: "Islands",
      body: "# Islands\n\nFictional ones only.",
      position: 0,
      revision: 1,
      updatedBy: "owner",
      updatedAt: "2026-03-01T00:00:00.000Z",
    });
    const { page: harbours } = await client.pages.create({
      ...target,
      parentId: islands.id,
      title: "Harbours",
      body: "- Gull Rock",
    });
    const { page: tides } = await client.pages.create({ ...target, title: "Tides" });
    expect(harbours).toMatchObject({ parentId: islands.id, position: 0 });
    expect(tides).toMatchObject({ parentId: null, position: 1, body: "" });

    // Listings carry no bodies: root pages first, then each parent's in order.
    const summary = ({ body: _body, ...rest }: typeof islands) => rest;
    expect(await client.pages.list(target)).toEqual({
      pages: [summary(islands), summary(tides), summary(harbours)],
    });
    expect(await client.pages.get({ ...target, pageId: harbours.id })).toEqual({
      page: harbours,
    });
    expect((await client.spaces.list({})).spaces).toEqual([{ ...space, pageCount: 3 }]);

    clock.ms += 60_000;
    expect((await client.spaces.rename({ ...target, name: "Atlas" })).space).toEqual({
      ...space,
      name: "Atlas",
      pageCount: 3,
      updatedAt: "2026-03-01T00:01:00.000Z",
    });
    // A save bumps the revision and keeps whatever it leaves out.
    expect(
      await client.pages.update({
        ...target,
        pageId: islands.id,
        revision: 1,
        body: "# Islands",
      }),
    ).toEqual({
      page: {
        ...islands,
        body: "# Islands",
        revision: 2,
        updatedAt: "2026-03-01T00:01:00.000Z",
      },
    });

    // A page goes with its subpages.
    expect(await client.pages.delete({ ...target, pageId: islands.id })).toEqual({ ok: true });
    expect((await client.pages.list(target)).pages.map((page) => page.id)).toEqual([tides.id]);
    expect(await client.pages.delete({ ...target, pageId: islands.id })).toEqual({ ok: true });
    await expect(client.pages.get({ ...target, pageId: harbours.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });

    // And a space with all of its pages.
    expect(await client.spaces.delete(target)).toEqual({ ok: true });
    expect(await client.spaces.list({})).toEqual({ spaces: [] });
    await expect(client.pages.list(target)).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
    await expect(client.pages.get({ ...target, pageId: tides.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("lists and searches every page of a workspace across its spaces, without bodies", async () => {
    const { client, clock } = clockedHarness();
    await signIn(client);
    expect(await client.pages.all({})).toEqual({ pages: [] });
    const { space: notes } = await client.spaces.create({ name: "Notes" });
    const { space: atlas } = await client.spaces.create({ name: "Atlas" });
    const { page: tides } = await client.pages.create({
      spaceId: notes.id,
      title: "Tides",
      body: "High water near Gull Rock.",
    });
    clock.ms += 60_000;
    const { page: rock } = await client.pages.create({
      spaceId: atlas.id,
      title: "Gull Rock",
    });
    clock.ms += 60_000;
    const { page: harbours } = await client.pages.create({
      spaceId: notes.id,
      parentId: tides.id,
      title: "Harbours",
      body: "Fictional ones only.",
    });
    const summary = ({ body: _body, ...rest }: typeof tides) => rest;

    // Most recently edited first, subpages as their own rows, never a body.
    const all = await client.pages.all({});
    expect(all).toEqual({ pages: [summary(harbours), summary(rock), summary(tides)] });
    for (const page of all.pages) expect(page).not.toHaveProperty("body");

    // Titles and bodies, ignoring case; the query is trimmed.
    const found = await client.pages.search({ query: "  gull ROCK " });
    expect(found).toEqual({ pages: [summary(rock), summary(tides)] });
    for (const page of found.pages) expect(page).not.toHaveProperty("body");
    expect(await client.pages.search({ query: "Lighthouse" })).toEqual({
      pages: [],
    });
    for (const query of ["   ", "a".repeat(201)]) {
      await expect(client.pages.search({ query })).rejects.toMatchObject({
        code: "BAD_REQUEST",
        status: 400,
      });
    }

    // At most PAGE_SEARCH_RESULTS_MAX matches.
    for (let index = 0; index < PAGE_SEARCH_RESULTS_MAX; index += 1) {
      await client.pages.create({ spaceId: atlas.id, title: `Gull ${index}` });
    }
    expect((await client.pages.search({ query: "gull" })).pages).toHaveLength(
      PAGE_SEARCH_RESULTS_MAX,
    );
    expect((await client.pages.all({})).pages).toHaveLength(PAGE_SEARCH_RESULTS_MAX + 3);
  });

  it("rejects malformed spaces and pages without storing them", async () => {
    const { client } = createHarness();
    await signIn(client);
    for (const name of ["   ", "a".repeat(49)]) {
      await expect(client.spaces.create({ name })).rejects.toMatchObject({
        code: "BAD_REQUEST",
        status: 400,
      });
    }
    expect(await client.spaces.list({})).toEqual({ spaces: [] });

    const { space } = await client.spaces.create({ name: "Notes" });
    const target = { spaceId: space.id };
    const { page } = await client.pages.create({ ...target, title: "Islands" });
    const pageTarget = { ...target, pageId: page.id };
    const malformed = [
      client.spaces.rename({ ...target, name: "" }),
      client.pages.create({ ...target, title: "  " }),
      client.pages.create({ ...target, title: "a".repeat(121) }),
      client.pages.create({ ...target, title: "Tides", body: "a".repeat(100_001) }),
      client.pages.update({ ...pageTarget, revision: 0, body: "Edited." }),
      client.pages.update({ ...pageTarget, revision: 1, title: "" }),
      client.pages.move({ ...pageTarget, parentId: null, index: -1 }),
    ];
    for (const call of malformed) {
      await expect(call).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    }
    expect((await client.pages.list(target)).pages).toEqual([
      expect.objectContaining({ id: page.id, title: "Islands", revision: 1 }),
    ]);
    expect((await client.spaces.list({})).spaces).toMatchObject([{ name: "Notes", pageCount: 1 }]);
  });

  it("never lets an owner's stale save overwrite the bot's edit", async () => {
    const BOT_BODY = "Gull Rock: two blinks, then one.";
    let pageId = "";
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run({ executeTool }) {
        yield { type: "tool.called", name: "page_write" };
        const result = await executeTool("page_write", { pageId, body: BOT_BODY });
        yield {
          type: "tool.completed",
          name: "page_write",
          outcome: result.isError ? "error" : "ok",
          durationMs: 1,
        };
        yield { type: "done", text: TEST_REPLY };
      },
    };
    const { client, repos } = createHarness({ runtime });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { space } = await client.spaces.create({ name: "Notes" });
    const target = { spaceId: space.id };
    const { page } = await client.pages.create({
      ...target,
      title: "Beacons",
      body: "Gull Rock blinks.",
    });
    pageId = page.id;

    // The owner has the page open at revision 1 while the bot rewrites it.
    await client.chat.send({ botId: bot.id, text: "Note the beacons.", clientNonce: "nonce-1" });
    const events = await consumeRun(client, bot.id);
    expect(events).toContainEqual({
      type: "space.changed",
      seq: expect.any(Number),
      spaceId: space.id,
    });
    const stored = JSON.stringify(await repos.events.listSince(bot.id, 0));
    expect(stored).not.toContain(BOT_BODY);
    expect(stored).not.toContain("Beacons");

    const pageTarget = { ...target, pageId: page.id };
    expect(
      await failure(client.pages.update({ ...pageTarget, revision: 1, body: "Mine." })),
    ).toMatchObject({ code: "CONFLICT", status: 409 });
    const { page: theirs } = await client.pages.get(pageTarget);
    expect(theirs).toMatchObject({ body: BOT_BODY, revision: 2, updatedBy: "bot" });

    // Keeping theirs in view, the owner saves again on the newer revision.
    expect(
      (await client.pages.update({ ...pageTarget, revision: theirs.revision, body: "Mine." })).page,
    ).toMatchObject({ body: "Mine.", revision: 3, updatedBy: "owner" });
  });

  it("moves pages among siblings and parents, never under themselves", async () => {
    const { client } = createHarness();
    await signIn(client);
    const { space } = await client.spaces.create({ name: "Notes" });
    const target = { spaceId: space.id };
    const create = async (title: string, parentId: string | null = null) =>
      (await client.pages.create({ ...target, title, parentId })).page;
    const a = await create("A");
    const b = await create("B");
    const c = await create("C", a.id);
    const tree = (pages: { id: string; parentId: string | null; position: number }[]) =>
      pages.map((page) => [page.id, page.parentId, page.position]);

    for (const parentId of [a.id, c.id]) {
      expect(
        await failure(client.pages.move({ ...target, pageId: a.id, parentId, index: 0 })),
      ).toMatchObject({ code: "BAD_REQUEST", status: 400 });
    }

    const under = await client.pages.move({ ...target, pageId: b.id, parentId: a.id, index: 0 });
    expect(tree(under.pages)).toEqual([
      [a.id, null, 0],
      [b.id, a.id, 0],
      [c.id, a.id, 1],
    ]);
    // An index past the end means last; a move is not an edit.
    const out = await client.pages.move({ ...target, pageId: c.id, parentId: null, index: 9 });
    expect(tree(out.pages)).toEqual([
      [a.id, null, 0],
      [c.id, null, 1],
      [b.id, a.id, 0],
    ]);
    expect(out.pages.map((page) => page.revision)).toEqual([1, 1, 1]);
    expect(await client.pages.list(target)).toEqual(out);

    await expect(
      client.pages.move({ ...target, pageId: "missing", parentId: null, index: 0 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    await expect(
      client.pages.move({ ...target, pageId: c.id, parentId: "missing", index: 0 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });

  it("caps spaces per workspace, pages per space and nesting depth", async () => {
    const { client } = createHarness();
    await signIn(client);

    const results = await Promise.allSettled(
      Array.from({ length: SPACES_PER_WORKSPACE_MAX + 2 }, (_, index) =>
        client.spaces.create({ name: `Space ${index}` }),
      ),
    );
    const refused = results.filter((result) => result.status === "rejected");
    expect(refused).toHaveLength(2);
    for (const result of refused) expect(result.reason).toMatchObject(limitReached("spaces"));
    const { spaces } = await client.spaces.list({});
    expect(spaces).toHaveLength(SPACES_PER_WORKSPACE_MAX);

    // Nesting stops at PAGE_DEPTH_MAX, whether by creating or by moving.
    const deep = { spaceId: spaces[0]?.id ?? "" };
    let parentId: string | null = null;
    for (let depth = 1; depth <= PAGE_DEPTH_MAX; depth += 1) {
      parentId = (await client.pages.create({ ...deep, parentId, title: `Level ${depth}` })).page
        .id;
    }
    expect(
      await failure(client.pages.create({ ...deep, parentId, title: "Too deep" })),
    ).toMatchObject(limitReached("depth"));
    const { page: root } = await client.pages.create({ ...deep, title: "Root" });
    await client.pages.create({ ...deep, parentId: root.id, title: "Child" });
    const { pages } = await client.pages.list(deep);
    const third = pages.find((page) => page.title === `Level ${PAGE_DEPTH_MAX - 1}`);
    expect(
      await failure(
        client.pages.move({ ...deep, pageId: root.id, parentId: third?.id ?? null, index: 0 }),
      ),
    ).toMatchObject(limitReached("depth"));

    const full = { spaceId: spaces[1]?.id ?? "" };
    for (let index = 0; index < PAGES_PER_SPACE_MAX; index += 1) {
      await client.pages.create({ ...full, title: `Page ${index}` });
    }
    expect(await failure(client.pages.create({ ...full, title: "One more" }))).toMatchObject(
      limitReached("pages"),
    );
    expect((await client.spaces.list({})).spaces[1]?.pageCount).toBe(PAGES_PER_SPACE_MAX);
  });
});

describe("a CMO's product Space", () => {
  async function product(repos = createMemoryRepos()) {
    const { app, client } = createHarness({ repos });
    await signIn(client);
    const { bot } = await client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "example-product-space",
    });
    const spaceId = bot.templateSpaceId!;
    const stored = (await repos.bots.findById(bot.id))!;
    const team = (await repos.teams.findByOwnerId(stored.userId))!;
    /** Puts the Space back the way 41174ec left it: thirteen pages at the top, nothing else. */
    const flatten = async () => {
      for (const [slot, role] of CMO_ROLES.slice(0, 13).entries()) {
        const page = (await repos.pages.findById(team.id, cmoPageId(spaceId, role)))!;
        await repos.pages.update({ ...page, parentId: null, position: slot }, page.revision);
      }
      await repos.pages.deleteMany(team.id, [
        ...CMO_SECTIONS.map((section) => cmoSectionId(spaceId, section.key)),
        cmoPageId(spaceId, "experiments"),
      ]);
    };
    return { app, client, repos, bot, spaceId, team, flatten };
  }

  it("marks only sections and fixed pages with their role", async () => {
    const f = await product();
    const media = cmoPageId(f.spaceId, "media");
    const { page: article } = await f.client.pages.create({
      spaceId: f.spaceId,
      parentId: media,
      title: "Articles/Example guide",
    });
    const { space: notes } = await f.client.spaces.create({ name: "Notes" });
    await f.client.pages.create({ spaceId: notes.id, title: "Example note" });
    const { pages } = await f.client.pages.all({});
    const roles = Object.fromEntries(pages.map((page) => [page.title, page.role ?? null]));
    expect(roles).toMatchObject({
      Strategy: "strategy",
      Media: "media",
      "AI visibility": "geo",
      Experiments: "experiments",
      "Articles/Example guide": null,
      "Example note": null,
    });
    expect(pages.filter((page) => page.role)).toHaveLength(18);
    expect(article).not.toHaveProperty("role");
    expect((await f.client.pages.get({ spaceId: f.spaceId, pageId: media })).page.role).toBe(
      "media",
    );
    expect(
      (await f.client.pages.list({ spaceId: f.spaceId })).pages.find(
        (page) => page.id === cmoSectionId(f.spaceId, "measure"),
      )?.role,
    ).toBe("measure");
  });

  it("refuses renaming, moving or deleting a fixed page, and deleting the Space, saying nothing", async () => {
    const f = await product();
    const target = { spaceId: f.spaceId, pageId: cmoPageId(f.spaceId, "voice") };
    for (const call of [
      f.client.pages.update({ ...target, revision: 1, title: "Example tone" }),
      f.client.pages.move({ ...target, parentId: null, index: 0 }),
      f.client.pages.delete({ spaceId: f.spaceId, pageId: cmoSectionId(f.spaceId, "content") }),
    ]) {
      const error = await call.then(
        () => null,
        (reason: unknown) => reason as { code: string; message: string },
      );
      expect(error).toMatchObject({ code: "BAD_REQUEST", status: 400 });
      expect(error?.message).not.toMatch(/Voice|Content|tone|fixed/i);
    }
    const refused = await f.client.spaces.delete({ spaceId: f.spaceId }).then(
      () => null,
      (reason: unknown) => reason as { code: string; message: string },
    );
    expect(refused).toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(refused?.message).not.toMatch(/Marketing|CMO|space/i);
    // Its text stays the owner's to edit.
    const { page } = await f.client.pages.update({ ...target, revision: 1, body: "Example." });
    expect(page).toMatchObject({ title: "Voice", body: "Example.", role: "voice" });
  });

  it("upgrades a flat Space on its first read, and still answers when the upgrade fails", async () => {
    const f = await product();
    await f.flatten();
    const create = vi.spyOn(f.repos.pages, "create").mockRejectedValueOnce(new Error("offline"));
    const flat = (await f.client.pages.all({})).pages;
    expect(flat).toHaveLength(13);
    expect(flat.every((page) => page.parentId === null)).toBe(true);
    create.mockRestore();
    const { pages } = await f.client.pages.all({});
    expect(pages).toHaveLength(18);
    const voice = pages.find((page) => page.id === cmoPageId(f.spaceId, "voice"));
    expect(voice).toMatchObject({ parentId: cmoSectionId(f.spaceId, "strategy"), revision: 1 });
    expect((await f.client.spaces.list({})).spaces).toMatchObject([{ pageCount: 18 }]);
  });

  it("gives a first-kit Space its structure before the spaces list answers, keeping its pages as written", async () => {
    const f = await product();
    // Back to what 330d55f left: the Product brief, Campaign and Results at the top, nothing else.
    const kept = (["brief", "campaign", "results"] as const).map((role) =>
      cmoPageId(f.spaceId, role),
    );
    await f.repos.pages.deleteMany(f.team.id, [
      ...CMO_SECTIONS.map((section) => cmoSectionId(f.spaceId, section.key)),
      ...CMO_ROLES.map((role) => cmoPageId(f.spaceId, role)).filter((id) => !kept.includes(id)),
    ]);
    for (const [slot, id] of kept.entries()) {
      const page = (await f.repos.pages.findById(f.team.id, id))!;
      await f.repos.pages.update(
        { ...page, parentId: null, position: slot, body: CMO_PRIOR_KIT_BODIES[slot]!, revision: 4 },
        page.revision,
      );
    }
    expect((await f.client.spaces.list({})).spaces).toMatchObject([{ pageCount: 18 }]);
    const stored = await f.repos.pages.listBySpace(f.team.id, f.spaceId);
    for (const [slot, id] of kept.entries()) {
      expect(stored.find((page) => page.id === id)).toMatchObject({
        body: CMO_PRIOR_KIT_BODIES[slot],
        revision: 4,
      });
    }
    // Structured: a second plan has nothing to do.
    expect(
      planCmoStructure({
        teamId: f.team.id,
        spaceId: f.spaceId,
        spaceCreatedAt: new Date(0),
        pages: stored,
        boundPageIds: new Set(),
      }),
    ).toEqual({ create: [], move: [], retitle: [] });
  });

  it("structures a flat Space before one Space's pages are listed", async () => {
    const f = await product();
    await f.flatten();
    const { pages } = await f.client.pages.list({ spaceId: f.spaceId });
    expect(pages).toHaveLength(18);
    expect(pages.find((page) => page.id === cmoPageId(f.spaceId, "media"))).toMatchObject({
      parentId: cmoSectionId(f.spaceId, "content"),
      role: "media",
    });
  });

  it("answers a listing even when the owner's bots cannot be read for the upgrade", async () => {
    const f = await product();
    await f.flatten();
    vi.spyOn(f.repos.bots, "listByUserId").mockRejectedValueOnce(new Error("offline"));
    const { pages } = await f.client.pages.all({});
    expect(pages).toHaveLength(13);
  });

  it("reads the Library's drafts, articles, archive and runs, for the owner alone", async () => {
    const f = await product();
    const campaign = cmoPageId(f.spaceId, "campaign");
    const { page: current } = await f.client.pages.get({ spaceId: f.spaceId, pageId: campaign });
    const fence = '```post channel="x" title="Example launch"\nA fictional launch post.\n```';
    await f.client.pages.update({
      spaceId: f.spaceId,
      pageId: campaign,
      revision: current.revision,
      body: `${current.body}\n## Drafts and review\n\n${fence}\n`,
    });
    const { page: article } = await f.client.pages.create({
      spaceId: f.spaceId,
      parentId: cmoPageId(f.spaceId, "media"),
      title: "Articles/Example guide",
      body: "# Example guide\n\nA fictional guide.",
    });
    const at = new Date();
    await f.repos.marketingItems.create({
      id: "item-skipped",
      botId: f.bot.id,
      kind: "post",
      channel: "x",
      status: "skipped",
      path: "api",
      title: "Example skipped",
      body: "A fictional skipped post.",
      bodyHash: createHash("sha256").update("A fictional skipped post.").digest("hex"),
      checks: [],
      metrics: [],
      version: 2,
      createdAt: at,
      updatedAt: at,
    });
    await f.repos.schedules.create({
      id: "slot-social",
      botId: f.bot.id,
      instruction: "Slot Social.",
      days: [...SCHEDULE_DAYS],
      time: "08:30",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: "needs_plan",
      useComputer: false,
      freshStart: true,
      effort: "medium",
      slot: "social",
      createdAt: at,
      updatedAt: at,
    });

    const space = await f.client.marketingSpace.get({ botId: f.bot.id });
    expect(Object.keys(space).sort()).toEqual([
      "archived",
      "articles",
      "drafts",
      "runs",
      "runsBlocked",
      "spaceId",
    ]);
    expect(space.spaceId).toBe(f.spaceId);
    expect(space.drafts).toMatchObject([
      {
        id: `${campaign}:0`,
        pageId: campaign,
        pageTitle: "Campaign",
        channel: "x",
        title: "Example launch",
        body: "A fictional launch post.",
        approved: false,
      },
    ]);
    expect(space.articles).toMatchObject([
      { pageId: article.id, kind: "article", title: "Example guide" },
    ]);
    // Archived items are wire items: dates as ISO strings.
    expect(space.archived).toMatchObject([
      { id: "item-skipped", status: "skipped", createdAt: at.toISOString() },
    ]);
    expect(space.runs).toHaveLength(14);
    expect(space.runs[0]).toMatchObject({ slot: "social", name: "Social" });
    expect(space.runsBlocked).toBe("needs_plan");

    // Another owner, a bot that is not a CMO, and no session read nothing.
    const stranger = connect(f.app).client;
    await signIn(stranger);
    const refusals = [
      stranger.marketingSpace.get({ botId: f.bot.id }),
      f.client.bots
        .create({ name: "Scout" })
        .then(({ bot }) => f.client.marketingSpace.get({ botId: bot.id })),
      connect(f.app).client.marketingSpace.get({ botId: f.bot.id }),
    ];
    const codes = await Promise.all(
      refusals.map((call) =>
        call.then(
          () => null,
          (error: { code: string }) => error.code,
        ),
      ),
    );
    expect(codes).toEqual(["NOT_FOUND", "NOT_FOUND", "UNAUTHORIZED"]);
  });
});

describe("schedule and workspace ownership", () => {
  it("keeps schedules bot-specific and documents within the owner's workspace, even after joining a team", async () => {
    const { app, client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { bot: sibling } = await client.bots.create({ name: "Lens" });
    const { schedule } = await client.schedules.create({
      botId: bot.id,
      instruction: "Water the fictional garden.",
      ...DAILY,
    });
    const { space } = await client.spaces.create({ name: "Notes" });
    const { page } = await client.pages.create({
      spaceId: space.id,
      title: "Islands",
      body: "Private workspace notes.",
    });
    const target = { spaceId: space.id, pageId: page.id };
    const calls = (caller: AppClient) => ({
      lookups: [
        () => caller.spaces.rename({ spaceId: space.id, name: "Mine" }),
        () => caller.pages.list({ spaceId: space.id }),
        () => caller.pages.get(target),
        () => caller.pages.create({ spaceId: space.id, title: "Mine" }),
        () => caller.pages.update({ ...target, revision: 1, body: "Mine." }),
        () => caller.pages.move({ ...target, parentId: null, index: 0 }),
      ],
      deletes: [
        () => caller.spaces.delete({ spaceId: space.id }),
        () => caller.pages.delete(target),
      ],
      workspace: [
        () => caller.spaces.list({}),
        () => caller.spaces.create({ name: "Mine" }),
        () => caller.pages.all({}),
        () => caller.pages.search({ query: "Islands" }),
      ],
    });
    const other = connect(app);
    await signIn(other.client);
    const teamId = (await client.auth.me()).team!.id;
    const { token } = await client.teams.createInvite({ teamId });
    await other.client.teams.join({ token });
    for (const call of calls(other.client).lookups)
      await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    for (const call of calls(other.client).deletes) expect(await call()).toEqual({ ok: true });
    expect(await other.client.spaces.list({})).toEqual({ spaces: [] });
    expect(await other.client.pages.all({})).toEqual({ pages: [] });
    expect(await other.client.pages.search({ query: "Islands" })).toEqual({ pages: [] });
    await other.client.spaces.create({ name: "Other workspace" });
    await expect(other.client.schedules.list({ botId: bot.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    const anonymous = connect(app);
    const protectedCalls = calls(anonymous.client);
    for (const call of [
      ...protectedCalls.lookups,
      ...protectedCalls.deletes,
      ...protectedCalls.workspace,
    ])
      await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });

    // Changing the selected bot cannot change the workspace library; schedules remain per bot.
    await expect(
      client.schedules.update({ botId: sibling.id, scheduleId: schedule.id, enabled: false }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await client.schedules.delete({ botId: sibling.id, scheduleId: schedule.id })).toEqual({
      ok: true,
    });
    expect((await client.pages.all({})).pages.map((row) => row.id)).toEqual([page.id]);
    expect((await client.pages.search({ query: "Islands" })).pages.map((row) => row.id)).toEqual([
      page.id,
    ]);
    const { space: elsewhere } = await client.spaces.create({ name: "Elsewhere" });
    await expect(
      client.pages.get({ spaceId: elsewhere.id, pageId: page.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await client.schedules.list({ botId: bot.id })).schedules).toEqual([schedule]);
    expect((await client.spaces.list({})).spaces).toMatchObject([
      { id: space.id, name: "Notes", pageCount: 1 },
      { id: elsewhere.id },
    ]);
    expect(await client.pages.get(target)).toEqual({ page });
  });
});

/** A library skill, which every test here expects to exist. */
function librarySkill(id: string) {
  const skill = findSkill(id);
  if (!skill) throw new Error(`no skill ${id}`);
  return skill;
}

/**
 * Records each run's request and, when the bot is offered skill_read, reads
 * the researcher playbook first.
 */
function skillReadingRuntime(requests: AgentRunRequest[], results: AgentToolResult[]) {
  const runtime: AgentRuntime = {
    inference: "standard",
    async *run(request) {
      requests.push(request);
      if (request.tools.some((tool) => tool.name === "skill_read")) {
        yield { type: "tool.called", name: "skill_read" };
        const result = await request.executeTool("skill_read", { skillId: "researcher" });
        results.push(result);
        yield {
          type: "tool.completed",
          name: "skill_read",
          outcome: result.isError ? "error" : "ok",
          durationMs: 1,
        };
      }
      yield { type: "done", text: TEST_REPLY };
    },
  };
  return runtime;
}

describe("skills", () => {
  it("adds a library skill with its starter kit, then turns it off and removes it", async () => {
    const { client, clock } = clockedHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    expect(await client.skills.list({ botId: bot.id })).toEqual({ skills: [] });
    const chief = librarySkill("chief_of_staff");
    const input = {
      botId: bot.id,
      skillId: "chief_of_staff" as const,
      starter: { tasks: [0], space: true },
      timeZone: "europe/lisbon",
    };

    const added = await client.skills.add(input);
    // The bot id never goes on the wire.
    const skill = { skillId: "chief_of_staff", enabled: true, addedAt: "2026-03-01T00:00:00.000Z" };
    expect(added).toEqual({ skill, created: { tasks: 1, pages: 2 }, skipped: null });
    expect(await client.skills.list({ botId: bot.id })).toEqual({ skills: [skill] });
    const { schedules } = await client.schedules.list({ botId: bot.id });
    expect(schedules).toMatchObject([
      {
        instruction: chief.starter.tasks[0]?.instruction,
        days: ["mon", "tue", "wed", "thu", "fri"],
        time: "08:00",
        timeZone: "Europe/Lisbon",
        enabled: true,
        // Monday 2026-03-02 at 08:00 in Lisbon, on GMT in March.
        nextRunAt: "2026-03-02T08:00:00.000Z",
        // The skill never uses the computer, so its task leaves it alone.
        useComputer: false,
      },
    ]);
    const { spaces } = await client.spaces.list({});
    expect(spaces).toMatchObject([{ name: chief.starter.space?.name, pageCount: 2 }]);
    const space = spaces[0];
    if (!space) throw new Error("expected the starter space");
    const { pages } = await client.pages.list({ spaceId: space.id });
    expect(pages.map((page) => [page.title, page.updatedBy])).toEqual(
      chief.starter.space?.pages.map((page) => [page.title, "owner"]),
    );

    // Adding it again changes nothing and creates nothing.
    clock.ms += 60_000;
    expect(await client.skills.add(input)).toEqual({
      skill,
      created: { tasks: 0, pages: 0 },
      skipped: null,
    });
    expect((await client.schedules.list({ botId: bot.id })).schedules).toHaveLength(1);
    expect((await client.spaces.list({})).spaces).toHaveLength(1);

    const target = { botId: bot.id, skillId: "chief_of_staff" as const };
    expect(await client.skills.update({ ...target, enabled: false })).toEqual({
      skill: { ...skill, enabled: false },
    });
    expect(await client.skills.list({ botId: bot.id })).toEqual({
      skills: [{ ...skill, enabled: false }],
    });
    // Removing it keeps what its kit made: those are the owner's now.
    expect(await client.skills.remove(target)).toEqual({ ok: true });
    expect(await client.skills.remove(target)).toEqual({ ok: true });
    expect(await client.skills.list({ botId: bot.id })).toEqual({ skills: [] });
    expect((await client.schedules.list({ botId: bot.id })).schedules).toEqual(schedules);
    expect((await client.spaces.list({})).spaces).toEqual(spaces);
    expect(await failure(client.skills.update({ ...target, enabled: true }))).toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
  });

  it("rejects malformed skill input without adding anything", async () => {
    const { client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const malformed = [
      { botId: bot.id, skillId: "mystery_skill" },
      // Starter tasks need the owner's time zone.
      { botId: bot.id, skillId: "note_keeper", starter: { tasks: [0], space: false } },
      { botId: bot.id, skillId: "note_keeper", starter: { tasks: [0, 0] }, timeZone: "UTC" },
      { botId: bot.id, skillId: "note_keeper", starter: { tasks: [10] }, timeZone: "UTC" },
      { botId: bot.id, skillId: "note_keeper", timeZone: "Mars/Olympus" },
    ];
    for (const input of malformed) {
      await expect(
        client.skills.add(input as Parameters<typeof client.skills.add>[0]),
      ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    }
    await expect(
      client.skills.update({
        botId: bot.id,
        skillId: "mystery_skill" as "researcher",
        enabled: true,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await client.skills.list({ botId: bot.id })).toEqual({ skills: [] });
    expect((await client.schedules.list({ botId: bot.id })).schedules).toEqual([]);
  });

  it("adds skills and pages without runnable tasks on expired or missing subscriptions", async () => {
    const { app, client, clock } = clockedHarness();
    const { accountNumber } = await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    clock.ms += 30 * DAY_MS;
    await client.auth.login({ accountNumber });
    const starter = { starter: { tasks: [0], space: true }, timeZone: "UTC" };
    expect(await client.skills.add({ botId: bot.id, skillId: "bug_triage", ...starter })).toEqual({
      skill: { skillId: "bug_triage", enabled: true, addedAt: expect.any(String) },
      // Spaces cost no compute, so the space is still created.
      created: { tasks: 0, pages: 2 },
      skipped: "needs_plan",
    });
    expect((await client.schedules.list({ botId: bot.id })).schedules).toEqual([]);
    expect((await client.spaces.list({})).spaces).toHaveLength(1);
    expect(await client.skills.list({ botId: bot.id })).toMatchObject({
      skills: [{ skillId: "bug_triage", enabled: true }],
    });

    // An account with a team and no plan at all.
    const free = connect(app);
    await free.client.auth.onboard();
    await free.client.teams.create({ name: TEAM_NAME });
    const { bot: container } = await free.client.bots.workspaceAssistant();
    expect(
      await free.client.skills.add({ botId: container.id, skillId: "bug_triage", ...starter }),
    ).toMatchObject({ created: { tasks: 0, pages: 2 }, skipped: "needs_plan" });
    expect((await free.client.schedules.list({ botId: container.id })).schedules).toEqual([]);
  });

  it("reports a bot without room for the starter kit, still adding the skill", async () => {
    const { client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    for (let index = 0; index < SPACES_PER_WORKSPACE_MAX; index += 1) {
      await client.spaces.create({ name: `Fake space ${index}` });
    }
    expect(
      await client.skills.add({
        botId: bot.id,
        skillId: "talent_scout",
        starter: { tasks: [], space: true },
      }),
    ).toMatchObject({ created: { tasks: 0, pages: 0 }, skipped: "limit" });
    expect(await client.skills.list({ botId: bot.id })).toMatchObject({
      skills: [{ skillId: "talent_scout" }],
    });
  });

  it("keeps skills to their own bot and account", async () => {
    const { app, client } = createHarness();
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const { bot: sibling } = await client.bots.create({ name: "Lens" });
    await client.skills.add({ botId: bot.id, skillId: "researcher" });
    const calls = (caller: AppClient, botId: string) => [
      () => caller.skills.list({ botId }),
      () => caller.skills.add({ botId, skillId: "researcher" }),
      () => caller.skills.update({ botId, skillId: "researcher", enabled: false }),
      () => caller.skills.remove({ botId, skillId: "researcher" }),
    ];

    // Another account's bot is indistinguishable from a missing one.
    const other = connect(app);
    await signIn(other.client);
    for (const call of calls(other.client, bot.id)) {
      await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    }
    const anonymous = connect(app);
    for (const call of calls(anonymous.client, bot.id)) {
      await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    }
    // The owner's other bot doesn't have it: a toggle misses, a remove does nothing.
    await expect(
      client.skills.update({ botId: sibling.id, skillId: "researcher", enabled: false }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(await client.skills.remove({ botId: sibling.id, skillId: "researcher" })).toEqual({
      ok: true,
    });
    expect(await client.skills.list({ botId: sibling.id })).toEqual({ skills: [] });
    expect(await client.skills.list({ botId: bot.id })).toMatchObject({
      skills: [{ skillId: "researcher", enabled: true }],
    });
  });

  it("shows a bot its enabled skills from its next run", async () => {
    const requests: AgentRunRequest[] = [];
    const results: AgentToolResult[] = [];
    const { client } = createHarness({ runtime: skillReadingRuntime(requests, results) });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    let nonce = 0;
    const run = async () => {
      nonce += 1;
      await client.chat.send({ botId: bot.id, text: "Look into it.", clientNonce: `n${nonce}` });
      const events = await consumeRun(client, bot.id);
      expect(events.at(-1)?.type).toBe("run.completed");
      return requests.at(-1);
    };
    const offered = (request: AgentRunRequest | undefined) =>
      request?.tools.some((tool) => tool.name === "skill_read");
    const researcher = librarySkill("researcher");
    const listed = `- ${researcher.name} (researcher): ${researcher.description}`;

    const before = await run();
    expect(offered(before)).toBe(false);
    expect(before?.system).not.toContain(listed);

    await client.skills.add({ botId: bot.id, skillId: "researcher" });
    const withSkill = await run();
    expect(offered(withSkill)).toBe(true);
    expect(withSkill?.system).toContain(listed);
    expect(results.map((result) => [result.isError ?? false, result.parts])).toEqual([
      [false, [{ type: "text", text: researcher.playbook }]],
    ]);
    const { messages } = await client.chat.get({ botId: bot.id });
    expect(messages.at(-1)?.blocks[0]).toMatchObject({
      kind: "tool",
      name: "skill_read",
      status: "complete",
    });

    await client.skills.update({ botId: bot.id, skillId: "researcher", enabled: false });
    const turnedOff = await run();
    expect(offered(turnedOff)).toBe(false);
    expect(turnedOff?.system).toBe(before?.system);
    expect(results).toHaveLength(1);
  });

  it("never logs playbooks or what a starter kit creates", async () => {
    const spies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ].map((spy) => spy.mockImplementation(() => undefined));
    try {
      const requests: AgentRunRequest[] = [];
      const results: AgentToolResult[] = [];
      const { client } = createHarness({ runtime: skillReadingRuntime(requests, results) });
      await signIn(client);
      const { bot } = await client.bots.create({ name: "Scout" });
      const timeZone = "Pacific/Chatham";
      for (const skillId of ["researcher", "expense_manager"] as const) {
        await client.skills.add({
          botId: bot.id,
          skillId,
          starter: { tasks: [0], space: true },
          timeZone,
        });
      }
      await client.skills.list({ botId: bot.id });
      await client.skills.update({ botId: bot.id, skillId: "expense_manager", enabled: false });
      await client.chat.send({ botId: bot.id, text: "Look into it.", clientNonce: "n1" });
      await consumeRun(client, bot.id);
      expect(results).toHaveLength(1);
      await client.skills.remove({ botId: bot.id, skillId: "expense_manager" });
      await expect(
        client.skills.add({ botId: bot.id, skillId: "note_keeper", timeZone: "Mars/Olympus" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      const content = [timeZone, "Mars/Olympus"];
      for (const skill of [librarySkill("researcher"), librarySkill("expense_manager")]) {
        content.push(
          ...skill.playbook.split("\n").filter((line) => line.length > 24),
          ...skill.starter.tasks.map((task) => task.instruction),
          ...(skill.starter.space?.pages.flatMap((page) => [page.title, page.body]) ?? []),
        );
      }
      const lines = spies.flatMap((spy) =>
        spy.mock.calls.map((args) => args.map(renderLogArg).join(" ")),
      );
      for (const line of lines) {
        for (const text of content.filter((entry) => entry.trim().length > 0)) {
          expect(line).not.toContain(text);
        }
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("owner rules", () => {
  it("creates, lists in order and deletes the account's rules without a bot", async () => {
    const { client, clock } = clockedHarness();
    await client.auth.onboard();
    expect(await client.rules.list({})).toEqual({ rules: [] });
    const { rule: ask } = await client.rules.create({ action: "  send an email ", policy: "ask" });
    expect(ask).toEqual({
      id: expect.any(String),
      action: "send an email",
      policy: "ask",
      createdAt: "2026-03-01T00:00:00.000Z",
    });
    clock.ms += 60_000;
    const { rule: allow } = await client.rules.create({ action: "read the news", policy: "allow" });
    expect((await client.rules.list({})).rules).toEqual([ask, allow]);
    expect(await client.rules.delete({ ruleId: ask.id })).toEqual({ ok: true });
    expect(await client.rules.delete({ ruleId: ask.id })).toEqual({ ok: true });
    expect((await client.rules.list({})).rules).toEqual([allow]);
    await expect(client.rules.create({ action: "   ", policy: "ask" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      client.rules.create({ action: "spend money", policy: "deny" as "ask" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("caps rules per account", async () => {
    const { client } = createHarness();
    await client.auth.onboard();
    const results = await Promise.allSettled(
      Array.from({ length: RULES_PER_ACCOUNT_MAX + 2 }, (_, index) =>
        client.rules.create({ action: `rule ${index}`, policy: "allow" }),
      ),
    );
    const refused = results.filter((result) => result.status === "rejected");
    expect(refused).toHaveLength(2);
    for (const result of refused) expect(result.reason).toMatchObject(limitReached("rules"));
    expect((await client.rules.list({})).rules).toHaveLength(RULES_PER_ACCOUNT_MAX);
  });

  it("keeps rules to their account, even within a shared team", async () => {
    const { app, client } = createHarness();
    await signIn(client);
    const { rule } = await client.rules.create({ action: "spend money", policy: "ask" });
    const other = connect(app);
    await signIn(other.client);
    const teamId = (await client.auth.me()).team!.id;
    const { token } = await client.teams.createInvite({ teamId });
    await other.client.teams.join({ token });
    expect(await other.client.rules.list({})).toEqual({ rules: [] });
    expect(await other.client.rules.delete({ ruleId: rule.id })).toEqual({ ok: true });
    expect((await client.rules.list({})).rules).toEqual([rule]);
    const anonymous = connect(app);
    await expect(anonymous.client.rules.list({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      status: 401,
    });
  });

  it("tells every bot of the account its rules from their next run", async () => {
    const requests: AgentRunRequest[] = [];
    const { client } = createHarness({ runtime: skillReadingRuntime(requests, []) });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    let nonce = 0;
    const run = async (botId: string) => {
      nonce += 1;
      await client.chat.send({ botId, text: "Look into it.", clientNonce: `n${nonce}` });
      const events = await consumeRun(client, botId);
      expect(events.at(-1)?.type).toBe("run.completed");
      return requests.at(-1);
    };
    const askLine = "- When you want to send an email: ask first";
    const allowLine = "- When you want to read the news: do it without asking.";

    const before = await run(bot.id);
    expect(before?.system).not.toContain("Your owner set these rules");

    const { rule } = await client.rules.create({ action: "send an email", policy: "ask" });
    await client.rules.create({ action: "read the news", policy: "allow" });
    const withRules = await run(bot.id);
    expect(withRules?.system).toContain(askLine);
    expect(withRules?.system).toContain(allowLine);
    expect(withRules?.system).toContain("ask_owner is still required");

    // A task session of the bot, and a bot created later, follow them too.
    const { bot: session } = await client.bots.createSession({
      botId: bot.id,
      task: "Sort the fictional inbox.",
    });
    expect((await run(session.id))?.system).toContain(askLine);
    const { bot: later } = await client.bots.create({ name: "Lens" });
    expect((await run(later.id))?.system).toContain(askLine);

    await client.rules.delete({ ruleId: rule.id });
    const afterDelete = await run(bot.id);
    expect(afterDelete?.system).not.toContain(askLine);
    expect(afterDelete?.system).toContain(allowLine);
  });

  it("never logs rule text", async () => {
    const spies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ].map((spy) => spy.mockImplementation(() => undefined));
    try {
      const requests: AgentRunRequest[] = [];
      const { client } = createHarness({ runtime: skillReadingRuntime(requests, []) });
      await signIn(client);
      const action = "wire the fictional ransom to the island bank";
      const { rule } = await client.rules.create({ action, policy: "ask" });
      await client.rules.list({});
      const { bot } = await client.bots.create({ name: "Scout" });
      await client.chat.send({ botId: bot.id, text: "Look into it.", clientNonce: "n1" });
      await consumeRun(client, bot.id);
      await client.rules.delete({ ruleId: rule.id });
      await expect(
        client.rules.create({ action: "x".repeat(1_000), policy: "ask" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const lines = spies.flatMap((spy) =>
        spy.mock.calls.map((args) => args.map(renderLogArg).join(" ")),
      );
      for (const line of lines) {
        expect(line).not.toContain(action);
        expect(line).not.toContain("xxxxxxxx");
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("schedule firing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires a due schedule once, as a scheduled message, then waits for its next day", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const prompts: string[] = [];
    const runtime: AgentRuntime = {
      inference: "standard",
      async *run({ prompt }) {
        prompts.push(prompt);
        yield { type: "done", text: TEST_REPLY };
      },
    };
    const { client, clock } = clockedHarness({ runtime, scheduleTickMs: SCHEDULE_TICK_MS });
    await signIn(client);
    const { bot } = await client.bots.create({ name: "Scout" });
    const instruction = "Water the fictional garden.";
    const { schedule } = await client.schedules.create({ botId: bot.id, instruction, ...DAILY });
    expect(schedule.nextRunAt).toBe("2026-03-01T09:00:00.000Z");
    const tick = async () => {
      vi.advanceTimersByTime(SCHEDULE_TICK_MS);
      await sleep(5);
    };

    clock.ms = Date.parse("2026-03-01T08:59:59.000Z");
    await tick();
    expect((await client.chat.get({ botId: bot.id })).messages).toEqual([]);

    clock.ms = Date.parse("2026-03-01T09:00:10.000Z");
    await tick();
    const events = await consumeRun(client, bot.id);
    expect(events.at(-1)?.type).toBe("run.completed");
    const created = events.filter(
      (event): event is Extract<BotEvent, { type: "message.created" }> =>
        event.type === "message.created",
    );
    expect(created[0]?.message).toMatchObject({ role: "user", scheduleId: schedule.id });
    const { messages } = await client.chat.get({ botId: bot.id });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      role: "user",
      scheduleId: schedule.id,
      blocks: [{ kind: "text", text: instruction }],
    });
    expect(messages[1]).toMatchObject({
      role: "bot",
      blocks: [{ kind: "text", text: TEST_REPLY }],
    });
    expect(messages[1]).not.toHaveProperty("scheduleId");
    // The bot hears that nobody is watching; the chat keeps the bare instruction.
    expect(prompts).toEqual([`${SCHEDULED_PROMPT_PREFIX}${instruction}`]);

    // Later ticks leave the fired occurrence alone.
    await tick();
    clock.ms += 5 * 60_000;
    await tick();
    expect((await client.chat.get({ botId: bot.id })).messages).toHaveLength(2);
    expect((await client.schedules.list({ botId: bot.id })).schedules).toEqual([
      {
        ...schedule,
        nextRunAt: "2026-03-02T09:00:00.000Z",
        lastRunAt: "2026-03-01T09:00:10.000Z",
        lastOutcome: "ran",
        updatedAt: "2026-03-01T09:00:10.000Z",
      },
    ]);

    clock.ms = Date.parse("2026-03-02T09:00:00.000Z");
    await tick();
    await untilSettled(client, bot.id, 4);
    expect((await client.chat.get({ botId: bot.id })).messages).toHaveLength(4);
    expect(prompts).toHaveLength(2);
  });

  it("catches up once after a restart, after closing out the stranded run", async () => {
    const repos = createMemoryRepos();
    const clock = { ms: Date.parse("2026-03-01T00:00:00.000Z") };
    const now = () => new Date(clock.ms);
    const before = createHarness({ repos, now });
    const { accountNumber } = await signIn(before.client);
    const { bot } = await before.client.bots.create({ name: "Scout" });
    await before.client.schedules.create({
      botId: bot.id,
      instruction: "Water the fictional garden.",
      ...DAILY,
    });
    // The process dies mid-run, before the 09:00 occurrence.
    await repos.runs.create({
      id: "stranded-run",
      botId: bot.id,
      status: "running",
      createdAt: now(),
    });

    // Back twenty minutes late: past the wait for a busy bot, within the grace.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    clock.ms = Date.parse("2026-03-01T09:20:00.000Z");
    const after = createHarness({
      repos,
      now,
      runtime: createTestRuntime(),
      scheduleTickMs: SCHEDULE_TICK_MS,
    });
    await after.client.auth.login({ accountNumber });
    await untilSettled(after.client, bot.id, 2);
    expect((await repos.runs.findById("stranded-run"))?.status).toBe("cancelled");
    expect((await after.client.schedules.list({ botId: bot.id })).schedules).toMatchObject([
      { lastOutcome: "ran", nextRunAt: "2026-03-02T09:00:00.000Z" },
    ]);

    // Another restart at the same moment finds nothing left to fire.
    createHarness({ repos, now, runtime: createTestRuntime(), scheduleTickMs: SCHEDULE_TICK_MS });
    await sleep(5);
    await untilSettled(after.client, bot.id, 2);
    expect((await after.client.chat.get({ botId: bot.id })).messages).toHaveLength(2);
  });

  it("answers no request until the runs a previous process stranded are closed out", async () => {
    const repos = createMemoryRepos();
    const before = createHarness({ repos });
    const { accountNumber } = await signIn(before.client);
    const { bot } = await before.client.bots.create({ name: "Scout" });
    // The process died with a send stored and its run still queued; its answer was lost.
    const text = "Water the fictional garden.";
    await repos.runs.create({
      id: "stranded-run",
      botId: bot.id,
      status: "queued",
      createdAt: new Date(),
    });
    await repos.messages.append(bot.id, (seq) => ({
      id: "stranded-message",
      botId: bot.id,
      seq,
      role: "user",
      blocks: [{ kind: "text", text }],
      runId: "stranded-run",
      clientNonce: "stranded-send",
      createdAt: new Date(),
    }));
    // The new process's close-out is still on its way.
    const listActive = repos.runs.listActive.bind(repos.runs);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    repos.runs.listActive = async () => {
      await held;
      return listActive();
    };
    const after = createHarness({ repos, runtime: createTestRuntime() });
    let answered = false;
    const login = after.client.auth.login({ accountNumber }).then(() => {
      answered = true;
    });
    await sleep(20);
    expect(answered).toBe(false);

    release();
    await login;
    // The tab's retry replays the stored send: its run was closed out first, never driven here
    // and then marked interrupted underneath its driver.
    expect(
      await after.client.chat.send({ botId: bot.id, text, clientNonce: "stranded-send" }),
    ).toMatchObject({ runId: "stranded-run", messageId: "stranded-message", replayed: true });
    await sleep(20);
    expect(await repos.runs.findById("stranded-run")).toMatchObject({
      status: "cancelled",
      outcome: "incomplete",
      reason: "process_restart",
    });
    const types = (await repos.events.listSince(bot.id, 0)).map((event) => event.type);
    expect(types).not.toContain("run.started");
    expect(types.filter((type) => type === "run.cancelled")).toHaveLength(1);
  });
});

describe("plain route failures", () => {
  it("answers a failing repository with a quiet JSON 500", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const repos = createMemoryRepos();
      const { app } = createHarness({
        repos: {
          ...repos,
          sessions: {
            ...repos.sessions,
            async findByTokenHash() {
              throw new Error("database unavailable");
            },
          },
        },
      });
      const response = await app.request("/computers/bot-1/screen.png", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=token` },
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "internal" });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("rate limits", () => {
  it("limits onboarding per client and lets the next window through", async () => {
    const { client, clock } = clockedHarness();
    for (let i = 0; i < 10; i += 1) await client.auth.onboard();
    await expect(client.auth.onboard()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      status: 429,
    });
    clock.ms += 60_000;
    expect((await client.auth.onboard()).accountNumber).toMatch(ACCOUNT_NUMBER_PATTERN);
  });

  it("limits login attempts per client", async () => {
    const { client } = clockedHarness();
    const { accountNumber } = await client.auth.onboard();
    for (let i = 0; i < 19; i += 1) {
      await expect(
        client.auth.login({ accountNumber: UNKNOWN_ACCOUNT_NUMBER }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
    expect(await client.auth.login({ accountNumber })).toEqual({ ok: true });
    await expect(client.auth.login({ accountNumber })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      status: 429,
    });
  });
});

describe("access code", () => {
  it("leaves sign-up open when the operator sets no code", async () => {
    const { client } = createHarness();
    expect((await client.auth.onboard()).accountNumber).toMatch(ACCOUNT_NUMBER_PATTERN);
  });

  it("creates an account only with the operator's code", async () => {
    const { client } = createHarness({ accessCode: "quiet-harbor-7" });
    await expect(client.auth.onboard()).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(client.auth.onboard({ accessCode: "quiet-harbor" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    // A refusal signs nobody in.
    await expect(client.auth.me()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const { accountNumber } = await client.auth.onboard({ accessCode: " quiet-harbor-7 " });
    expect(accountNumber).toMatch(ACCOUNT_NUMBER_PATTERN);
    expect((await client.auth.me()).backupConfirmed).toBe(false);
  });

  it("counts wrong codes against the onboarding limit", async () => {
    const { client } = clockedHarness({ accessCode: "quiet-harbor-7" });
    for (let i = 0; i < 10; i += 1) {
      await expect(client.auth.onboard({ accessCode: "guess" })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    await expect(client.auth.onboard({ accessCode: "quiet-harbor-7" })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
  });
});

describe("request guard", () => {
  const WEB_ORIGIN = "http://127.0.0.1:5175";
  const post = (app: Hono, path: string, headers: Record<string, string>) =>
    app.request(path, { method: "POST", headers, body: "{}" });

  it("refuses foreign origins and cross-site requests", async () => {
    const { app } = createHarness();
    const json = { "content-type": "application/json" };
    expect(
      (await post(app, "/rpc/health/ping", { ...json, origin: "https://evil.example.test" }))
        .status,
    ).toBe(403);
    expect((await post(app, "/rpc/health/ping", { ...json, origin: "null" })).status).toBe(403);
    expect(
      (await post(app, "/rpc/health/ping", { ...json, origin: "http://localhost:9999" })).status,
    ).toBe(403);
    expect(
      (await post(app, "/rpc/health/ping", { ...json, "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);
    const screen = await app.request("/computers/some-bot/stream", {
      headers: { origin: "https://evil.example.test" },
    });
    expect(screen.status).toBe(403);
    // Health stays open to anything.
    expect(
      (await app.request("/healthz", { headers: { origin: "https://evil.example.test" } })).status,
    ).toBe(200);
  });

  it("refuses non-JSON bodies", async () => {
    const { app } = createHarness();
    for (const type of [
      "text/plain",
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=x",
    ]) {
      expect((await post(app, "/rpc/auth/onboard", { "content-type": type })).status).toBe(415);
    }
    expect(
      (await post(app, "/rpc/health/ping", { "content-type": "Application/JSON; charset=utf-8" }))
        .status,
    ).toBe(200);
  });

  it("serves the web app's own calls: no input, input and event streams", async () => {
    for (const origin of [WEB_ORIGIN, "http://localhost:5175"]) {
      const { app } = createHarness();
      const { client } = connect(app, { origin, "sec-fetch-site": "same-origin" });
      expect(await client.health.ping()).toEqual({ ok: true });
      await signIn(client);
      const { bot } = await client.bots.create({ name: "Scout" });
      const controller = new AbortController();
      const stream = await client.events.subscribe(
        { cursors: { [bot.id]: 0 } },
        { signal: controller.signal },
      );
      await client.chat.send({ botId: bot.id, text: "Hello there.", clientNonce: "nonce-1" });
      for await (const frame of stream) {
        if (frame.kind === "event" && frame.event.type === "message.created") break;
      }
      controller.abort();
    }
  });

  it("keeps the event stream unbuffered and untransformed on the way to the browser", async () => {
    const { app, client, jar } = createHarness();
    await signIn(client);
    const response = await app.request("/rpc/events/subscribe", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: jar.cookie ?? "" },
      body: JSON.stringify({ json: { cursors: {} } }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    expect(await untilText(response, "connected")).toContain("connected");
    // A plain call gets neither.
    const plain = await app.request("/rpc/health/ping", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(plain.headers.get("x-accel-buffering")).toBeNull();
  });

  it("follows the configured origins", async () => {
    const { app } = createHarness({ allowedOrigins: ["https://hush.example.test"] });
    const allowed = connect(app, { origin: "https://hush.example.test" });
    expect(await allowed.client.health.ping()).toEqual({ ok: true });
    const local = connect(app, { origin: WEB_ORIGIN });
    await expect(local.client.health.ping()).rejects.toMatchObject({ status: 403 });
  });
});
