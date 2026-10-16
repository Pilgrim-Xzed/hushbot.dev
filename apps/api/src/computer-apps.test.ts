import { createHash } from "node:crypto";
import { createFakeComputerProvider, createFakeHostComputerProvider } from "@hush/adapters";
import type { appContract, ComputerAppId } from "@hush/contracts";
import { BOT_CONTROL, COMPUTER_APPS, isOpenableTarget, openTarget } from "@hush/contracts";
import type {
  AgentRuntime,
  AgentToolResult,
  BotLocks,
  Computer,
  ComputerProvider,
  LockMode,
  MarketingItem,
  Repos,
  ScreenRef,
} from "@hush/core";
import {
  botScreen,
  browserActivityBlocks,
  computerOwnerLock,
  createBotLocks,
  createMemoryRepos,
  executeBrowserActivityTool,
  IDLE_SWEEP_MS,
  PRIVATE_SIGN_IN_NOTICE,
  SIGN_IN_TOUCH_MS,
} from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { browserLaunchCommand, computerAppCommand } from "./computer-apps.js";

const NOW = new Date("2026-03-01T00:00:00.000Z");
const OWNER_CONTROL = { holder: "owner", request: null } as const;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function connect(app: Hono | (() => Hono)) {
  let cookie = "";
  const client: ContractRouterClient<typeof appContract> = createORPCClient(
    new RPCLink({
      url: "http://hush.test/rpc",
      async fetch(input, init) {
        const request = new Request(input, init);
        if (cookie) request.headers.set("cookie", cookie);
        const response = await (typeof app === "function" ? app() : app).request(request);
        const saved = response.headers.getSetCookie().at(-1);
        if (saved !== undefined) cookie = saved.split(";", 1)[0] ?? "";
        return response;
      },
    }),
  );
  return client;
}

function gate() {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

function harness(
  options: {
    available?: boolean;
    beforeBoot?: () => Promise<void>;
    exec?: Computer["exec"];
    runtime?: AgentRuntime;
    computerIdleMs?: number;
    now?: () => Date;
    /** Off unless a test drives idle sign-ins, so timer counts stay the app's own. */
    signInSweepMs?: number;
  } = {},
) {
  const repos = createMemoryRepos();
  const fake = createFakeComputerProvider();
  const host = createFakeHostComputerProvider();
  vi.spyOn(host, "computer");
  const trace: { step: string; screen: ScreenRef }[] = [];
  const provider: ComputerProvider = {
    kind: "fake",
    computer(screen) {
      const computer = fake.computer(screen);
      return {
        ...computer,
        async ensureRunning(options) {
          trace.push({ step: "boot", screen });
          await optionsForHarness.beforeBoot?.();
          await computer.ensureRunning(options);
        },
        async exec(command, options) {
          trace.push({ step: "exec", screen });
          // A browser (an app or a composer) launches only once the owner holds
          // that screen; a bot's own shell runs on its own desktop.
          if (command.includes('["chromium", "--new-window"')) {
            const events = await repos.events.listSince(screen.screenId ?? "test-bot", 0);
            expect(
              events.findLast(
                (event) => event.type === "computer.control" && event.surface === "own",
              ),
            ).toMatchObject({
              type: "computer.control",
              surface: "own",
              control: OWNER_CONTROL,
            });
          }
          return optionsForHarness.exec
            ? optionsForHarness.exec(command, options)
            : computer.exec(command, options);
        },
      };
    },
  };
  const optionsForHarness = options;
  // Every lock request, in order, so a test can tell a queued one from a granted one.
  const lockRequests: { key: string; mode: LockMode }[] = [];
  const inner = createBotLocks();
  const locks: BotLocks = {
    withLock(key, work, lockOptions) {
      lockRequests.push({ key, mode: lockOptions?.mode ?? "exclusive" });
      return inner.withLock(key, work, lockOptions);
    },
  };
  const buildApp = () =>
    createApp({
      repos,
      locks,
      now: options.now ?? (() => NOW),
      secureCookies: false,
      ...(options.runtime ? { runtime: options.runtime } : {}),
      computers: options.available === false ? null : provider,
      localComputers: host,
      computerIdleMs: options.computerIdleMs ?? 0,
      scheduleTickMs: 0,
      signInSweepMs: options.signInSweepMs ?? 0,
    });
  let app = buildApp();
  const client = connect(() => app);
  async function setup(plan = true) {
    await client.auth.onboard();
    const { team } = await client.teams.create({ name: "Example workspace" });
    if (plan) await client.billing.subscribe({ planId: "top_secret", term: "month" });
    const { userId } = await client.auth.me();
    const bot = {
      id: "test-bot",
      userId,
      name: "Example bot",
      description: "",
      character: "hush" as const,
      createdAt: NOW,
    };
    // Seeding avoids the separate bots.create auto-start behavior.
    await repos.bots.create(bot);
    return { bot, team, screen: botScreen(bot) };
  }
  return {
    app,
    repos,
    fake,
    host,
    trace,
    lockRequests,
    client,
    setup,
    restart: () => {
      app = buildApp();
    },
  };
}

async function expire(repos: Repos, teamId: string) {
  const subscription = await repos.subscriptions.findByTeamId(teamId);
  if (!subscription) throw new Error("Missing fixture subscription");
  await repos.subscriptions.save({ ...subscription, currentPeriodEnd: NOW });
}

afterEach(() => vi.restoreAllMocks());

describe("computer.finishSignIn", () => {
  it("lifts the CMO journal's skip on the platform the owner just signed in to, and only that one", async () => {
    const h = harness();
    await h.setup();
    const { bot } = await h.client.bots.create({
      name: "CMO",
      templateId: "cmo",
      clientNonce: "cmo-sign-in",
    });
    const cmo = (await h.repos.bots.findById(bot.id))!;
    const deps = { repos: h.repos, locks: createBotLocks(), now: () => NOW };
    for (const platform of ["x", "reddit"])
      await executeBrowserActivityTool(
        deps,
        { botId: cmo.id, userId: cmo.userId, runId: "sample-run" },
        "browser_activity_block",
        { platform, reason: "signed_out" },
      );
    const blocked = async () =>
      (await browserActivityBlocks(deps, cmo.id, NOW)).map((block) => block.platform).sort();
    expect(await blocked()).toEqual(["reddit", "x"]);
    const opened = await h.client.computer.openApp({ botId: cmo.id, appId: "x" });
    await h.client.computer.finishSignIn({ botId: cmo.id, signInId: opened.control.signIn!.id });
    expect(await blocked()).toEqual(["reddit"]);
  });
});

describe("computer.openApp", () => {
  it("boots the selected bot's screen, takes control, then opens only the chosen app", async () => {
    const h = harness();
    const { bot, screen } = await h.setup();
    for (const app of COMPUTER_APPS) {
      const opened = await h.client.computer.openApp({ botId: bot.id, appId: app.id });
      expect(opened).toMatchObject({
        status: { state: "running" },
        control: OWNER_CONTROL,
      });
      expect(h.fake.inspect(screen.machineId).screens.get(bot.id)?.execs.at(-1)).toBe(
        computerAppCommand(app.id),
      );
      expect(opened.control.signIn).toMatchObject({ botId: bot.id, appId: app.id });
      await h.client.computer.finishSignIn({ botId: bot.id, signInId: opened.control.signIn!.id });
    }
    expect(h.trace.map((entry) => entry.step)).toEqual([
      "boot",
      ...COMPUTER_APPS.map(() => "exec"),
    ]);
    expect(h.trace.every((entry) => entry.screen.machineId === screen.machineId)).toBe(true);
    expect(h.trace.every((entry) => entry.screen.screenId === bot.id)).toBe(true);
    expect(h.host.computer).not.toHaveBeenCalled();
    expect(await h.repos.messages.listByBot(bot.id)).toEqual([]);
    expect(await h.repos.runs.findLatestByBot(bot.id)).toBeNull();
  });

  it("refuses unauthenticated callers, unknown apps, custom URLs and host surfaces before boot", async () => {
    const h = harness();
    await expect(
      h.client.computer.openApp({ botId: "test-bot", appId: "gmail" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await h.setup();
    const invalid: unknown[] = [
      { botId: "test-bot", appId: "unknown" },
      { botId: "test-bot", appId: "gmail", url: "https://example.test/" },
      { botId: "test-bot", appId: "gmail", surface: "local" },
    ];
    for (const input of invalid) {
      await expect(
        h.client.computer.openApp(input as { botId: string; appId: ComputerAppId }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(h.trace).toEqual([]);
  });

  it("hides another account's bot before checking that caller's plan", async () => {
    const h = harness();
    await h.setup();
    const other = connect(h.app);
    await other.auth.onboard();
    await expect(
      other.computer.openApp({ botId: "test-bot", appId: "gmail" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.trace).toEqual([]);
  });

  it.each(["no_subscription", "expired"] as const)(
    "requires current computer access: %s",
    async (reason) => {
      const h = harness();
      const { team } = await h.setup(reason !== "no_subscription");
      if (reason === "expired") await expire(h.repos, team.id);
      await expect(
        h.client.computer.openApp({ botId: "test-bot", appId: "gmail" }),
      ).rejects.toMatchObject({ code: "SUBSCRIPTION_REQUIRED", data: { reason } });
      expect(h.trace).toEqual([]);
    },
  );

  it("reports an unavailable provider without reaching the host computer", async () => {
    const h = harness({ available: false });
    await h.setup();
    await expect(
      h.client.computer.openApp({ botId: "test-bot", appId: "gmail" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.trace).toEqual([]);
    expect(h.host.computer).not.toHaveBeenCalled();
  });

  it("reports boot failure generically without taking control or launching", async () => {
    const h = harness({
      beforeBoot: async () => {
        throw new Error("fixture-provider-private-detail");
      },
    });
    await h.setup();
    const error = await h.client.computer
      .openApp({ botId: "test-bot", appId: "gmail" })
      .catch((error: unknown) => error);
    expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(String(error)).not.toContain("fixture-provider-private-detail");
    expect(h.trace.map((entry) => entry.step)).toEqual(["boot"]);
    expect((await h.client.computer.status({ botId: "test-bot" })).control).toEqual(BOT_CONTROL);
  });

  it.each(["logout", "expired", "ownership"] as const)(
    "rechecks %s after a slow boot, before control or browser access",
    async (change) => {
      const started = gate();
      const boot = gate();
      const h = harness({
        beforeBoot: async () => {
          started.release();
          await boot.waiting;
        },
      });
      const { team } = await h.setup();
      const pending = h.client.computer.openApp({ botId: "test-bot", appId: "gmail" });
      await started.waiting;
      if (change === "logout") await h.client.auth.logout();
      if (change === "expired") await expire(h.repos, team.id);
      if (change === "ownership") vi.spyOn(h.repos.bots, "findById").mockResolvedValue(null);
      boot.release();
      await expect(pending).rejects.toMatchObject({
        code:
          change === "logout"
            ? "UNAUTHORIZED"
            : change === "expired"
              ? "SUBSCRIPTION_REQUIRED"
              : "NOT_FOUND",
      });
      expect(h.trace.map((entry) => entry.step)).toEqual(["boot"]);
      const events = await h.repos.events.listSince("test-bot", 0);
      expect(events.some((event) => event.type === "computer.control")).toBe(false);
    },
  );

  it("rechecks a session revoked while the takeover event is being saved", async () => {
    const h = harness();
    await h.setup();
    const append = h.repos.events.append.bind(h.repos.events);
    vi.spyOn(h.repos.events, "append").mockImplementation(async (botId, build) => {
      const event = await append(botId, build);
      if (event.type === "computer.control") await h.client.auth.logout();
      return event;
    });
    await expect(
      h.client.computer.openApp({ botId: "test-bot", appId: "gmail" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(h.trace.map((entry) => entry.step)).toEqual(["boot"]);
  });

  it.each(["exit", "throw", "gone"] as const)(
    "keeps owner control and hides browser/provider output after %s failure",
    async (failure) => {
      const logs = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
      ];
      const h = harness({
        exec: async () => {
          if (failure === "throw") throw new Error("fixture-private-browser-detail");
          if (failure === "gone")
            throw new Error("Computer is off; fixture-private-browser-detail");
          return {
            exitCode: 1,
            stdout: "fixture-private-browser-detail",
            stderr: "fixture-private-browser-detail",
          };
        },
      });
      await h.setup();
      const error = await h.client.computer
        .openApp({ botId: "test-bot", appId: "gmail" })
        .catch((error: unknown) => error);
      expect(error).toMatchObject({
        code: failure === "gone" ? "CONFLICT" : "INTERNAL_SERVER_ERROR",
      });
      expect(String(error)).not.toContain("fixture-private-browser-detail");
      expect((await h.client.computer.status({ botId: "test-bot" })).control).toMatchObject({
        ...OWNER_CONTROL,
        signIn: { botId: "test-bot", appId: "gmail" },
      });
      for (const log of logs) expect(log).not.toHaveBeenCalled();
    },
  );
});

async function seedRequest(repos: Repos) {
  return repos.messages.append("test-bot", (seq) => ({
    id: "request-message",
    botId: "test-bot",
    seq,
    role: "bot",
    blocks: [
      {
        kind: "app",
        id: "exact-app-request",
        appId: "linkedin",
        reason: "Check the launch destination",
      },
    ],
    createdAt: NOW,
  }));
}

describe("computer.openRequestedApp", () => {
  const target = { botId: "test-bot", blockId: "exact-app-request" };

  it("resolves the exact owned request, opens its allowlisted app, and leaves it unanswered", async () => {
    const h = harness();
    const { screen } = await h.setup();
    const message = await seedRequest(h.repos);
    expect(await h.client.computer.openRequestedApp(target)).toMatchObject({
      status: { state: "running" },
      control: OWNER_CONTROL,
    });
    expect(h.fake.inspect(screen.machineId).screens.get("test-bot")?.execs).toEqual([
      computerAppCommand("linkedin"),
    ]);
    expect(await h.repos.messages.listByBot("test-bot")).toEqual([message]);
    expect(await h.repos.runs.findLatestByBot("test-bot")).toBeNull();
    expect(h.host.computer).not.toHaveBeenCalled();
  });

  it("refuses foreign, answered, superseded and fabricated requests before boot", async () => {
    const h = harness();
    await h.setup();
    const message = await seedRequest(h.repos);
    const other = connect(h.app);
    await other.auth.onboard();
    await expect(other.computer.openRequestedApp(target)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      h.client.computer.openRequestedApp({ ...target, blockId: "invented" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      h.client.computer.openRequestedApp({ ...target, appId: "x" } as typeof target),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    message.blocks = [
      {
        kind: "app",
        id: target.blockId,
        appId: "linkedin",
        reason: "Done",
        response: { action: "skip" },
      },
    ];
    await h.repos.messages.update(message);
    await expect(h.client.computer.openRequestedApp(target)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await h.repos.messages.append("test-bot", (seq) => ({
      id: "newer",
      botId: "test-bot",
      seq,
      role: "user",
      blocks: [{ kind: "text", text: "Stop" }],
      createdAt: NOW,
    }));
    await expect(h.client.computer.openRequestedApp(target)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(h.trace).toEqual([]);
  });

  it.each(["new-message", "answer", "logout", "expired"] as const)(
    "rechecks %s after a slow boot before takeover or app access",
    async (change) => {
      const started = gate();
      const boot = gate();
      const h = harness({
        beforeBoot: async () => {
          started.release();
          await boot.waiting;
        },
      });
      const { team } = await h.setup();
      const message = await seedRequest(h.repos);
      const pending = h.client.computer.openRequestedApp(target);
      await started.waiting;
      if (change === "logout") await h.client.auth.logout();
      else if (change === "expired") await expire(h.repos, team.id);
      else if (change === "answer") {
        message.blocks = [
          {
            kind: "app",
            id: target.blockId,
            appId: "linkedin",
            reason: "Done",
            response: { action: "skip" },
          },
        ];
        await h.repos.messages.update(message);
      } else
        await h.repos.messages.append("test-bot", (seq) => ({
          id: "newer",
          botId: "test-bot",
          seq,
          role: "user",
          blocks: [{ kind: "text", text: "Stop" }],
          createdAt: NOW,
        }));
      boot.release();
      await expect(pending).rejects.toMatchObject({
        code:
          change === "logout"
            ? "UNAUTHORIZED"
            : change === "expired"
              ? "SUBSCRIPTION_REQUIRED"
              : "CONFLICT",
      });
      expect(h.trace.map((entry) => entry.step)).toEqual(["boot"]);
      expect(
        (await h.repos.events.listSince("test-bot", 0)).some(
          (event) => event.type === "computer.control",
        ),
      ).toBe(false);
    },
  );

  it("revalidates the exact request after the takeover event is saved", async () => {
    const h = harness();
    await h.setup();
    const message = await seedRequest(h.repos);
    const append = h.repos.events.append.bind(h.repos.events);
    vi.spyOn(h.repos.events, "append").mockImplementation(async (botId, build) => {
      const event = await append(botId, build);
      if (event.type === "computer.control") {
        message.blocks = [{ kind: "app", id: target.blockId, appId: "x", reason: "Altered app" }];
        await h.repos.messages.update(message);
      }
      return event;
    });
    await expect(h.client.computer.openRequestedApp(target)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(h.trace.map((entry) => entry.step)).toEqual(["boot"]);
    expect((await h.client.computer.status({ botId: "test-bot" })).control).toMatchObject(
      OWNER_CONTROL,
    );
  });
});

/** The owner-approved copy; the X page carries it, so no response or log may. */
const ITEM_BODY = "It's a fixture-gull-rock post (not a drill)!";

/** A waiting X handoff on the seeded bot, the row the Feed's button opens. */
function item(overrides: Partial<MarketingItem> = {}): MarketingItem {
  return {
    id: "handoff-x-post",
    botId: "test-bot",
    kind: "post",
    channel: "x",
    status: "waiting",
    path: "handoff",
    title: "Fixture beacon note",
    body: ITEM_BODY,
    bodyHash: createHash("sha256").update(ITEM_BODY).digest("hex"),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** The python launcher as shipped; the catalog's commands must not drift from it. */
const LAUNCHER = [
  "import subprocess, sys",
  "try:",
  '    browser = subprocess.Popen(["chromium", "--new-window", sys.argv[1]], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)',
  "except OSError:",
  "    sys.exit(127)",
  "try:",
  "    sys.exit(browser.wait(timeout=0.3))",
  "except subprocess.TimeoutExpired:",
  "    sys.exit(0)",
].join("\n");

describe("computer.openPost", () => {
  const seeded = item();
  const open = { botId: "test-bot", id: seeded.id, version: 1 };
  const composer = () => browserLaunchCommand(openTarget(seeded)!.url, isOpenableTarget);

  it("boots the bot's screen, takes plain control and opens exactly the server-built composer", async () => {
    const h = harness();
    const { bot, screen } = await h.setup();
    await h.repos.marketingItems.create(item());
    const ownerKey = computerOwnerLock(bot.userId);
    const before = h.lockRequests.length;
    expect(await h.client.computer.openPost(open)).toEqual({
      status: { state: "running" },
      control: OWNER_CONTROL,
    });
    expect(h.fake.inspect(screen.machineId).screens.get(bot.id)?.execs).toEqual([composer()]);
    expect(composer()).toContain("https://x.com/intent/post?text=It%27s%20a%20fixture-gull-rock");
    expect(h.trace.map((entry) => entry.step)).toEqual(["boot", "exec"]);
    expect(h.trace.every((entry) => entry.screen.screenId === bot.id)).toBe(true);
    expect(h.host.computer).not.toHaveBeenCalled();
    expect(await h.repos.messages.listByBot(bot.id)).toEqual([]);
    expect(await h.repos.runs.findLatestByBot(bot.id)).toBeNull();
    expect(await h.repos.marketingItems.findById(seeded.id)).toEqual(seeded);
    expect(await h.repos.computerSignIns.findByUserId(bot.userId)).toBeNull();
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(OWNER_CONTROL);
    // The bot key, then the owner key's exclusive side, once, inside it.
    const requests = h.lockRequests.slice(before);
    const botAt = requests.findIndex((request) => request.key === bot.id);
    expect(botAt).toBeGreaterThanOrEqual(0);
    expect(requests.filter((request) => request.key === ownerKey)).toEqual([
      { key: ownerKey, mode: "exclusive" },
    ]);
    expect(requests.findIndex((request) => request.key === ownerKey)).toBeGreaterThan(botAt);
  });

  it("refuses unauthenticated callers, foreign bots, rows with no composer, stale versions and client URLs before boot", async () => {
    const h = harness();
    await expect(h.client.computer.openPost(open)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await h.setup();
    await h.repos.marketingItems.create(item());
    await h.repos.marketingItems.create(
      item({ id: "api-post", status: "proposed", path: "api", destinationId: "conn-1:target" }),
    );
    await h.repos.marketingItems.create(
      item({
        id: "cms-article",
        channel: "cms",
        kind: "article",
        status: "authorized",
        path: "browser",
      }),
    );
    await h.repos.marketingItems.create(item({ id: "hn-post", channel: "hacker_news" }));
    const other = connect(h.app);
    await other.auth.onboard();
    await expect(other.computer.openPost(open)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(h.client.computer.openPost({ ...open, id: "missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const id of ["api-post", "cms-article", "hn-post"]) {
      await expect(h.client.computer.openPost({ ...open, id })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    await expect(h.client.computer.openPost({ ...open, version: 2 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      h.client.computer.openPost({ ...open, url: "https://example.test/" } as typeof open),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.trace).toEqual([]);
    expect(
      (await h.repos.events.listSince("test-bot", 0)).some(
        (event) => event.type === "computer.control",
      ),
    ).toBe(false);
  });

  it("refuses while a private sign-in stands and leaves the hold's control", async () => {
    const h = harness();
    const { bot } = await h.setup();
    await h.repos.marketingItems.create(item());
    const opened = await h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    await expect(h.client.computer.openPost(open)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Finish private sign-in first.",
    });
    expect(h.trace.map((entry) => entry.step)).toEqual(["boot", "exec"]);
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(opened.control);
    expect(await h.repos.marketingItems.findById(seeded.id)).toEqual(seeded);
  });

  it.each(["exit", "throw", "gone"] as const)(
    "keeps owner control and hides browser/provider output and the post after %s failure",
    async (failure) => {
      const logs = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
      ];
      const h = harness({
        exec: async () => {
          if (failure === "throw") throw new Error("fixture-private-browser-detail");
          if (failure === "gone")
            throw new Error("Computer is off; fixture-private-browser-detail");
          return {
            exitCode: 1,
            stdout: "fixture-private-browser-detail",
            stderr: "fixture-private-browser-detail",
          };
        },
      });
      const { bot } = await h.setup();
      await h.repos.marketingItems.create(item());
      const error = await h.client.computer.openPost(open).catch((error: unknown) => error);
      expect(error).toMatchObject({
        code: failure === "gone" ? "CONFLICT" : "INTERNAL_SERVER_ERROR",
      });
      expect(String(error)).not.toContain("fixture-private-browser-detail");
      expect(String(error)).not.toContain(ITEM_BODY);
      // The page encodes the body; its unreserved words survive encoding.
      expect(String(error)).not.toContain("fixture-gull-rock");
      expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(OWNER_CONTROL);
      for (const log of logs) expect(log).not.toHaveBeenCalled();
    },
  );

  it.each(["session", "item"] as const)(
    "rechecks the %s after the takeover event is saved",
    async (change) => {
      const h = harness();
      const { bot } = await h.setup();
      await h.repos.marketingItems.create(item());
      const append = h.repos.events.append.bind(h.repos.events);
      vi.spyOn(h.repos.events, "append").mockImplementation(async (botId, build) => {
        const event = await append(botId, build);
        if (event.type === "computer.control") {
          if (change === "session") await h.client.auth.logout();
          else
            await h.repos.marketingItems.update(
              item({ body: "Edited since.", bodyHash: "0".repeat(64) }),
            );
        }
        return event;
      });
      await expect(h.client.computer.openPost(open)).rejects.toMatchObject({
        code: change === "session" ? "UNAUTHORIZED" : "CONFLICT",
      });
      expect(h.trace.map((entry) => entry.step)).toEqual(["boot"]);
      expect(h.fake.inspect(botScreen(bot).machineId).screens.get(bot.id)?.execs ?? []).toEqual([]);
    },
  );

  it("launches only allowlisted, shell-safe pages; the catalog's commands are unchanged", () => {
    const unopenable = [
      ["https://example.test/", isOpenableTarget],
      ["http://x.com/intent/post?text=plain", isOpenableTarget],
      ["https://x.com/intent/post?text=it's", isOpenableTarget],
      ["https://x.com/intent/post?text=it's", () => true],
      ["https://x.com/intent/post?text=a b", isOpenableTarget],
      ["https://x.com/intent/post?text=$(id)", isOpenableTarget],
    ] as const;
    for (const [url, allowed] of unopenable) {
      expect(() => browserLaunchCommand(url, allowed)).toThrow(/^Unopenable page$/);
    }
    expect(browserLaunchCommand("https://x.com/intent/post?text=It%27s", isOpenableTarget)).toBe(
      `python3 -c '${LAUNCHER}' 'https://x.com/intent/post?text=It%27s'`,
    );
    for (const app of COMPUTER_APPS) {
      expect(computerAppCommand(app.id)).toBe(`python3 -c '${LAUNCHER}' '${app.url}'`);
    }
    expect(() => computerAppCommand("unknown" as ComputerAppId)).toThrow(/^Unknown app$/);
  });
});

describe("durable private sign-in", () => {
  it("allows the owner to finish private sign-in after computer entitlement expires", async () => {
    const h = harness();
    const { bot, team } = await h.setup();
    const opened = await h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    await expire(h.repos, team.id);
    expect(
      (await h.client.computer.finishSignIn({ botId: bot.id, signInId: opened.control.signIn!.id }))
        .control,
    ).toEqual(BOT_CONTROL);
    expect(await h.repos.computerSignIns.findByUserId(bot.userId)).toBeNull();
  });

  it("survives restart and stopped machines, blocks generic return, and only ends on exact Done", async () => {
    const h = harness();
    const { bot, screen } = await h.setup();
    const opened = await h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    const signInId = opened.control.signIn!.id;
    expect(
      (await h.client.computer.openApp({ botId: bot.id, appId: "gmail" })).control.signIn?.id,
    ).toBe(signInId);
    h.restart();
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(opened.control);
    expect(
      (await h.client.chat.previews()).previews.find((preview) => preview.botId === bot.id)
        ?.control,
    ).toEqual(opened.control);
    await expect(h.client.computer.returnControl({ botId: bot.id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      h.client.computer.finishSignIn({ botId: bot.id, signInId: "old-hold" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const other = connect(h.app);
    await other.auth.onboard();
    await expect(other.computer.finishSignIn({ botId: bot.id, signInId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await h.fake.computer(screen).stop();
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(opened.control);
    expect((await h.client.computer.finishSignIn({ botId: bot.id, signInId })).control).toEqual(
      BOT_CONTROL,
    );
    const newer = await h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    expect(newer.control.signIn?.id).not.toBe(signInId);
    await expect(h.client.computer.finishSignIn({ botId: bot.id, signInId })).rejects.toMatchObject(
      { code: "CONFLICT" },
    );
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(newer.control);
  });

  it("projects the hold onto every owner bot and surface without allowing another bot to end it", async () => {
    const h = harness();
    const { bot } = await h.setup();
    await h.repos.bots.create({ ...bot, id: "second-bot" });
    const opened = await h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    for (const surface of ["own", "local"] as const) {
      expect((await h.client.computer.status({ botId: "second-bot", surface })).control).toEqual(
        opened.control,
      );
      await expect(
        h.client.computer.returnControl({ botId: "second-bot", surface }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    await expect(
      h.client.computer.openApp({ botId: "second-bot", appId: "gmail" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      h.client.computer.finishSignIn({ botId: "second-bot", signInId: opened.control.signIn!.id }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      h.client.computer.input({ botId: "second-bot", actions: [{ type: "key", keys: "ESC" }] }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(opened.control);
  });
});

describe("the expiring private sign-in", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A harness whose sweep timer and clock the test drives. */
  function idleHarness() {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const clock = { ms: NOW.getTime() };
    const h = harness({ now: () => new Date(clock.ms), signInSweepMs: IDLE_SWEEP_MS });
    const sweepAfter = async (ms: number) => {
      clock.ms += ms;
      vi.advanceTimersByTime(IDLE_SWEEP_MS);
      await sleep(5);
    };
    /** Every control a bot's own screen has announced, in order. */
    const ownControls = async (botId: string) =>
      (await h.repos.events.listSince(botId, 0)).flatMap((event) =>
        event.type === "computer.control" && event.surface === "own" ? [event.control] : [],
      );
    const type = (botId: string) =>
      h.client.computer.input({ botId, actions: [{ type: "key", keys: "ESC" }] });
    return { ...h, clock, sweepAfter, ownControls, type };
  }

  it("reminds, then ends an idle private sign-in and tells the owner why", async () => {
    const h = idleHarness();
    const { bot } = await h.setup();
    await h.repos.bots.create({ ...bot, id: "second-bot" });
    const opened = await h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    const signInId = opened.control.signIn!.id;
    const hold = opened.control;
    const reminded = { ...hold, notice: "sign-in-idle" as const };
    const ended = { holder: "bot" as const, request: null, notice: "sign-in-ended" as const };

    await h.sweepAfter(16 * 60_000);
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(reminded);
    for (const botId of [bot.id, "second-bot"]) {
      expect(await h.ownControls(botId)).toEqual([hold, reminded]);
    }

    await h.sweepAfter(45 * 60_000);
    expect(await h.repos.computerSignIns.findByUserId(bot.userId)).toBeNull();
    for (const botId of [bot.id, "second-bot"]) {
      expect(await h.ownControls(botId)).toEqual([hold, reminded, ended]);
    }
    expect((await h.client.computer.finishSignIn({ botId: bot.id, signInId })).control).toEqual(
      ended,
    );
    await expect(h.type(bot.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await h.client.computer.takeOver({ botId: bot.id })).control).toEqual(OWNER_CONTROL);
  });

  it("owner input postpones the end and clears the reminder, one repository statement per 30 s", async () => {
    const h = idleHarness();
    const { bot } = await h.setup();
    const opened = await h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    const touch = vi.spyOn(h.repos.computerSignIns, "touch");
    // Thirty batches inside one window reach the repository once, with the first.
    for (let i = 0; i < 30; i += 1) {
      h.clock.ms += 1_000;
      await h.type(bot.id);
    }
    expect(touch).toHaveBeenCalledTimes(1);
    h.clock.ms += SIGN_IN_TOUCH_MS;
    await h.type(bot.id);
    expect(touch).toHaveBeenCalledTimes(2);

    // The first keystroke after a reminder clears it with one plain event.
    await h.sweepAfter(16 * 60_000);
    expect((await h.client.computer.status({ botId: bot.id })).control.notice).toBe("sign-in-idle");
    await h.type(bot.id);
    expect(touch).toHaveBeenCalledTimes(3);
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(opened.control);
    expect(await h.ownControls(bot.id)).toEqual([
      opened.control,
      { ...opened.control, notice: "sign-in-idle" },
      opened.control,
    ]);

    // The hour counts from that keystroke, not from the start.
    await h.sweepAfter(50 * 60_000);
    expect((await h.repos.computerSignIns.findByUserId(bot.userId))?.id).toBe(
      opened.control.signIn!.id,
    );
  });

  it("a Done for an ended hold is 200, for another standing hold CONFLICT", async () => {
    const h = harness();
    const { bot } = await h.setup();
    const first = (await h.client.computer.openApp({ botId: bot.id, appId: "gmail" })).control
      .signIn!.id;
    expect(
      (await h.client.computer.finishSignIn({ botId: bot.id, signInId: first })).control,
    ).toEqual(BOT_CONTROL);
    // A stale Done from another tab answers with what stands now.
    expect(
      (await h.client.computer.finishSignIn({ botId: bot.id, signInId: first })).control,
    ).toEqual(BOT_CONTROL);
    const second = await h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    await expect(
      h.client.computer.finishSignIn({ botId: bot.id, signInId: first }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(second.control);
  });
});

/** One shell call per reply, its command the message text, its result kept under that text. */
function shellRuntime(results: Map<string, AgentToolResult>): AgentRuntime {
  return {
    inference: "standard",
    async *run({ prompt, executeTool }) {
      yield { type: "step.finished" };
      yield { type: "tool.called", name: "shell" };
      const result = await executeTool("shell", { command: prompt });
      results.set(prompt, result);
      yield {
        type: "tool.completed",
        name: "shell",
        outcome: result.isError ? "error" : "ok",
        durationMs: 0,
      };
      yield { type: "step.finished" };
      yield { type: "done", text: "Done." };
    },
  };
}

const DESKTOP_CHANGED = "Your owner used the desktop. Observe the screen before continuing.";

/**
 * Bot A's shell `hold` blocks on the machine until released, so the owner's
 * routes and other bots can be exercised in the middle of it; every other
 * command, an app launch included, exits at once.
 */
function parallelHarness() {
  const results = new Map<string, AgentToolResult>();
  const entered = gate();
  const held = gate();
  // The held shell's end and the hold row's creation, in the order they happened.
  const order: string[] = [];
  const h = harness({
    runtime: shellRuntime(results),
    computerIdleMs: 60_000,
    exec: async (command) => {
      if (command === "hold") {
        entered.release();
        await held.waiting;
        order.push("shell:hold:done");
      }
      return { exitCode: 0, stdout: command, stderr: "" };
    },
  });
  const createHold = h.repos.computerSignIns.create.bind(h.repos.computerSignIns);
  vi.spyOn(h.repos.computerSignIns, "create").mockImplementation(async (hold) => {
    order.push("hold:created");
    return createHold(hold);
  });
  const send = (botId: string, command: string) =>
    h.client.chat.send({ botId, text: command, clientNonce: `${botId}:${command}` });
  const settled = (botId: string) =>
    vi.waitFor(async () =>
      expect((await h.repos.runs.findLatestByBot(botId))?.status).toBe("done"),
    );
  return { ...h, results, entered, held, order, send, settled };
}

describe("bots in parallel on the shared computer", () => {
  it("serves the owner's takeOver and input on bot B while bot A's shell runs", async () => {
    const h = parallelHarness();
    const { bot, screen } = await h.setup();
    await h.repos.bots.create({ ...bot, id: "second-bot" });
    await h.send(bot.id, "hold");
    await h.entered.waiting;
    expect((await h.client.computer.takeOver({ botId: "second-bot" })).control).toEqual(
      OWNER_CONTROL,
    );
    expect(
      await h.client.computer.input({
        botId: "second-bot",
        actions: [{ type: "key", keys: "ESC" }],
      }),
    ).toEqual({ ok: true });
    // Both answered with A's shell still running: nothing came back from it yet.
    expect(h.results.has("hold")).toBe(false);
    expect((await h.repos.runs.findLatestByBot(bot.id))?.status).toBe("running");
    expect(h.fake.inspect(screen.machineId).screens.get("second-bot")?.actions).toEqual([
      [{ type: "key", keys: "ESC" }],
    ]);
    h.held.release();
    await h.settled(bot.id);
    expect(h.results.get("hold")).toEqual({
      parts: [{ type: "text", text: "exit code: 0\nstdout:\nhold" }],
    });
    expect((await h.client.computer.status({ botId: bot.id })).control).toEqual(BOT_CONTROL);
  });

  it("lets the owner take and return bot A's desktop while its shell runs, which then fails as changed", async () => {
    const h = parallelHarness();
    const { bot } = await h.setup();
    await h.send(bot.id, "hold");
    await h.entered.waiting;
    expect((await h.client.computer.takeOver({ botId: bot.id })).control).toEqual(OWNER_CONTROL);
    expect((await h.client.computer.returnControl({ botId: bot.id })).control).toEqual(BOT_CONTROL);
    expect(h.results.has("hold")).toBe(false);
    h.held.release();
    await h.settled(bot.id);
    expect(h.results.get("hold")).toEqual({
      parts: [{ type: "text", text: DESKTOP_CHANGED }],
      isError: true,
    });
  });

  it("starts a private sign-in only after bot A's shell ends, and bars bot B until it is finished", async () => {
    const h = parallelHarness();
    const { bot } = await h.setup();
    await h.repos.bots.create({ ...bot, id: "second-bot" });
    await h.send(bot.id, "hold");
    await h.entered.waiting;
    const ownerKey = computerOwnerLock(bot.userId);
    const pending = h.client.computer.openApp({ botId: bot.id, appId: "gmail" });
    // The sign-in's exclusive request is queued behind A's shared hold: no
    // hold row, no launch, A's shell still running.
    await vi.waitFor(() =>
      expect(h.lockRequests).toContainEqual({ key: ownerKey, mode: "exclusive" }),
    );
    expect(await h.repos.computerSignIns.findByUserId(bot.userId)).toBeNull();
    expect(h.trace.filter((entry) => entry.step === "exec")).toHaveLength(1);
    expect(h.results.has("hold")).toBe(false);
    h.held.release();
    const opened = await pending;
    // The drain, by order rather than by a glance mid-flight: the hold row
    // exists only once A's shell has returned.
    expect(h.order).toEqual(["shell:hold:done", "hold:created"]);
    expect(opened.control).toMatchObject({
      ...OWNER_CONTROL,
      signIn: { botId: bot.id, appId: "gmail" },
    });
    await h.settled(bot.id);
    expect(h.results.get("hold")).toEqual({
      parts: [{ type: "text", text: "exit code: 0\nstdout:\nhold" }],
    });
    // The hold bars every bot's computer work until the owner ends it.
    await h.send("second-bot", "echo blocked");
    await h.settled("second-bot");
    expect(h.results.get("echo blocked")).toEqual({
      parts: [{ type: "text", text: PRIVATE_SIGN_IN_NOTICE }],
      isError: true,
    });
    expect(h.trace.filter((entry) => entry.step === "exec")).toHaveLength(2);
    expect(
      (await h.client.computer.finishSignIn({ botId: bot.id, signInId: opened.control.signIn!.id }))
        .control,
    ).toEqual(BOT_CONTROL);
    await h.send("second-bot", "echo free");
    await h.settled("second-bot");
    expect(h.results.get("echo free")).toEqual({
      parts: [{ type: "text", text: "exit code: 0\nstdout:\necho free" }],
    });
  });
});
