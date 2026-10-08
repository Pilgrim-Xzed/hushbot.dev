import type { appContract } from "@hush/contracts";
import type { AgentCardProvider, ProviderAgentCard } from "@hush/core";
import { AgentCardsError, createMemoryRepos } from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

function connect(app: Hono) {
  let cookie: string | undefined;
  let setCookie: string | undefined;
  const link = new RPCLink({
    url: "http://hush.test/rpc",
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (cookie) request.headers.set("cookie", cookie);
      const response = await app.request(request);
      setCookie = response.headers.getSetCookie().at(-1);
      if (setCookie !== undefined) cookie = setCookie.split(";", 1)[0];
      return response;
    },
  });
  const client: ContractRouterClient<typeof appContract> = createORPCClient(link);
  return { client, lastSetCookie: () => setCookie };
}

function fixture(available = true) {
  let at = new Date("2026-01-01T00:00:00Z");
  const cards = new Map<string, ProviderAgentCard>();
  const provider: AgentCardProvider = {
    info: vi.fn(async () => ({ organizationId: "test-org", testMode: true })),
    provisionSandboxAccount: vi.fn(async (id) => ({ accountId: `holder-${id}` })),
    setup: vi.fn(async ({ externalUserId }) => ({
      id: externalUserId,
      url: "https://app.agentcard.sh/setup?token=fake-secret",
    })),
    setupStatus: vi.fn(async (id) => ({ status: "completed" as const, accountId: `holder-${id}` })),
    continueSetup: vi.fn(async () => ({ url: null, complete: true })),
    list: vi.fn(async (accountId) =>
      [...cards.values()].filter((card) => card.accountId === accountId),
    ),
    get: vi.fn(async (id) => {
      const card = cards.get(id);
      if (!card) throw new Error("fake-provider-content");
      return card;
    }),
    create: vi.fn(async ({ accountId, amountCents, type, idempotencyKey }) => {
      const card: ProviderAgentCard = {
        id: idempotencyKey,
        accountId,
        last4: "4242",
        expiry: "12/30",
        limitCents: amountCents,
        balanceCents: amountCents,
        type,
        status: "open",
      };
      cards.set(card.id, card);
      return { cardId: card.id, gate: null, actionUrl: null, retryAfterSeconds: null };
    }),
  };
  const repos = createMemoryRepos();
  const app = createApp({
    repos,
    now: () => at,
    secureCookies: false,
    scheduleTickMs: 0,
    runtime: null,
    computers: null,
    model: null,
    cardProvider: available ? provider : null,
    cardReturnUrl: "https://hush.example.test/cards/return",
  });
  return {
    app,
    repos,
    provider,
    ...connect(app),
    advance: () => {
      at = new Date(at.getTime() + 2 * 24 * 60 * 60 * 1000);
    },
  };
}

describe("agent cards API", () => {
  it("authenticates every card procedure before touching the provider", async () => {
    const { client, provider } = fixture();
    const calls = [
      client.agentCards.status(),
      client.agentCards.ensureSandbox(),
      client.agentCards.setup(),
      client.agentCards.refreshSetup(),
      client.agentCards.continueSetup({ step: "verification" }),
      client.agentCards.list(),
      client.agentCards.create({
        botIds: ["fake"],
        amountCents: 5000,
        type: "multi_use",
        clientNonce: "fake",
      }),
      client.agentCards.assign({ cardId: "fake", botIds: [] }),
    ];
    for (const call of calls) await expect(call).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(provider.info).not.toHaveBeenCalled();
  });

  it("enrolls, creates and assigns masked cards only for the authenticated owner", async () => {
    const { app, client, provider, repos } = fixture();
    await client.auth.onboard();
    await client.teams.create({ name: "Sample workspace" });
    const { bot } = await client.bots.workspaceAssistant();
    expect(await client.agentCards.status()).toMatchObject({ mode: "sandbox", connected: false });
    expect(await client.agentCards.setup()).toEqual({
      url: "https://app.agentcard.sh/setup?token=fake-secret",
    });
    expect(await client.agentCards.refreshSetup()).toMatchObject({ connected: true });
    const input = {
      botIds: [bot.id],
      amountCents: 5000,
      type: "multi_use" as const,
      clientNonce: "sample-intent",
    };
    const root = (await repos.bots.findById(bot.id))!;
    await repos.bots.create({ ...root, id: "second-root" });
    input.botIds = ["second-root", bot.id, "second-root"];
    const result = await client.agentCards.create(input);
    expect(result.card).toMatchObject({
      last4: "4242",
      assignedBotIds: [bot.id, "second-root"].sort(),
      limitCents: 5000,
      testMode: true,
    });
    expect(await client.agentCards.create(input)).toEqual(result);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(await client.agentCards.list()).toEqual({ cards: [result.card] });
    await expect(client.agentCards.create({ ...input, amountCents: 6000 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const other = connect(app).client;
    await other.auth.onboard();
    await other.agentCards.setup();
    await other.agentCards.refreshSetup();
    expect(await other.agentCards.list()).toEqual({ cards: [] });
    await expect(
      other.agentCards.assign({ cardId: result.card!.id, botIds: [] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await client.agentCards.assign({ cardId: result.card!.id, botIds: [] });
    expect((await client.agentCards.list()).cards[0]?.assignedBotIds).toEqual([]);
  });

  it("renews the account cookie and sanitizes provider failures", async () => {
    const { client, advance, lastSetCookie, provider } = fixture();
    await client.auth.onboard();
    advance();
    await client.agentCards.status();
    expect(lastSetCookie()).toContain("HttpOnly");
    vi.mocked(provider.info).mockRejectedValue(new Error("fake-secret fake@example.test"));
    const result = await client.agentCards.status().catch((error: unknown) => error);
    expect(result).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(JSON.stringify(result)).not.toContain("fake-secret");
    expect(JSON.stringify(result)).not.toContain("fake@example.test");
  });

  it("reports the optional provider honestly when unconfigured", async () => {
    const { client } = fixture(false);
    await client.auth.onboard();
    expect(await client.agentCards.status()).toMatchObject({
      available: false,
      connected: false,
      mode: null,
    });
    await expect(client.agentCards.setup()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("creates the default sandbox card through an authenticated idempotent workspace action", async () => {
    const { client, provider } = fixture();
    await client.auth.onboard();
    const first = await client.agentCards.ensureSandbox();
    expect(first.card).toMatchObject({ assignedBotIds: [], limitCents: 10_000, testMode: true });
    expect(await client.agentCards.ensureSandbox()).toEqual(first);
    expect(provider.create).toHaveBeenCalledTimes(1);
    expect(provider.setup).not.toHaveBeenCalled();
  });

  it.each([
    ["sandbox_verification_pending", "SANDBOX_VERIFICATION_PENDING"],
    ["sandbox_payment_pending", "SANDBOX_PAYMENT_PENDING"],
  ] as const)("reports the sandbox %s gate without issuing a card", async (code, expectedCode) => {
    const { client, provider } = fixture();
    await client.auth.onboard();
    vi.mocked(provider.provisionSandboxAccount).mockRejectedValue(new AgentCardsError(code));
    await expect(client.agentCards.ensureSandbox()).rejects.toMatchObject({ code: expectedCode });
    expect(provider.create).not.toHaveBeenCalled();
    expect(await client.agentCards.status()).toMatchObject({ connected: false });
  });
});
