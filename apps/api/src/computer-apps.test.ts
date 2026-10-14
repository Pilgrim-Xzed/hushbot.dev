import { createFakeComputerProvider, createFakeHostComputerProvider } from "@hush/adapters";
import type { appContract, ComputerAppId } from "@hush/contracts";
import { BOT_CONTROL, COMPUTER_APPS } from "@hush/contracts";
import type { Computer, ComputerProvider, Repos, ScreenRef } from "@hush/core";
import { botScreen, createMemoryRepos } from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { computerAppCommand } from "./computer-apps.js";

const NOW = new Date("2026-03-01T00:00:00.000Z");
const OWNER_CONTROL = { holder: "owner", request: null } as const;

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
  options: { available?: boolean; beforeBoot?: () => Promise<void>; exec?: Computer["exec"] } = {},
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
          const events = await repos.events.listSince("test-bot", 0);
          expect(
            events.findLast(
              (event) => event.type === "computer.control" && event.surface === "own",
            ),
          ).toMatchObject({
            type: "computer.control",
            surface: "own",
            control: OWNER_CONTROL,
          });
          return optionsForHarness.exec
            ? optionsForHarness.exec(command, options)
            : computer.exec(command, options);
        },
      };
    },
  };
  const optionsForHarness = options;
  const buildApp = () =>
    createApp({
      repos,
      now: () => NOW,
      secureCookies: false,
      computers: options.available === false ? null : provider,
      localComputers: host,
      computerIdleMs: 0,
      scheduleTickMs: 0,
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
