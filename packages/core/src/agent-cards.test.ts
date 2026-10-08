import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AgentCardProvider, ProviderAgentCard } from "./agent-cards.js";
import {
  AgentCardsError,
  agentCardsStatus,
  assignAgentCard,
  createAgentCard,
  ensureSandboxAgentCard,
  listAgentCards,
  refreshAgentCardsSetup,
  setupAgentCards,
} from "./agent-cards.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";

const now = () => new Date("2026-01-01T00:00:00Z");
const input = {
  botIds: ["bot-a"],
  amountCents: 5000,
  type: "multi_use" as const,
  clientNonce: "intent-1",
};

function gate() {
  let open = () => {};
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { ready, open };
}

async function fixture() {
  const repos = createMemoryRepos();
  for (const [id, userId, parentBotId] of [
    ["bot-a", "owner-a", null],
    ["bot-c", "owner-a", null],
    ["bot-b", "owner-b", null],
    ["task-a", "owner-a", "bot-a"],
  ] as const) {
    await repos.bots.create({
      id,
      userId,
      name: "Sample bot",
      description: "",
      character: "hush",
      computerType: "container",
      createdAt: now(),
      ...(parentBotId ? { parentBotId } : {}),
    });
  }
  const cards = new Map<string, ProviderAgentCard>();
  const sessions = new Map<string, string>();
  const create = vi.fn<AgentCardProvider["create"]>(
    async ({ accountId, amountCents, type, idempotencyKey }) => {
      const id = `card-${idempotencyKey}`;
      cards.set(id, {
        id,
        accountId,
        last4: "4242",
        expiry: "12/30",
        limitCents: amountCents,
        balanceCents: amountCents,
        status: "open",
        type,
      });
      return { cardId: id, gate: null, actionUrl: null, retryAfterSeconds: null };
    },
  );
  const provider: AgentCardProvider = {
    info: vi.fn(async () => ({ organizationId: "test-org", testMode: true })),
    provisionSandboxAccount: vi.fn(async (id) => ({ accountId: `holder-${id}` })),
    setup: vi.fn(async ({ externalUserId }) => {
      const id = `setup-${externalUserId}`;
      sessions.set(id, `holder-${externalUserId}`);
      return { id, url: "https://app.agentcard.sh/setup?token=fake-signed-token" };
    }),
    setupStatus: vi.fn(async (id) => ({
      status: "completed" as const,
      accountId: sessions.get(id) ?? null,
    })),
    continueSetup: vi.fn(async () => ({ url: null, complete: true })),
    list: vi.fn(async () => [...cards.values()]),
    get: vi.fn(async (id) => {
      const card = cards.get(id);
      if (!card) throw new AgentCardsError("not_found");
      return card;
    }),
    create,
  };
  const deps = {
    repos,
    now,
    locks: createBotLocks(),
    cardProvider: provider,
    returnUrl: "https://hush.example.test/cards/return",
  };
  const connect = async (userId: string) => {
    await setupAgentCards(deps, userId);
    await refreshAgentCardsSetup(deps, userId);
  };
  return { deps, provider, create, cards, connect };
}

describe("agent cards", () => {
  it("works offline without a provider and never sets up implicitly", async () => {
    const { deps, provider } = await fixture();
    expect(await agentCardsStatus({ ...deps, cardProvider: null }, "owner-a")).toEqual({
      available: false,
      mode: null,
      setupConfigured: false,
      connected: false,
      onboardingStatus: null,
    });
    expect(await agentCardsStatus(deps, "owner-a")).toMatchObject({
      available: true,
      connected: false,
      mode: "sandbox",
    });
    expect(provider.setup).not.toHaveBeenCalled();
    await expect(createAgentCard(deps, "owner-a", input)).rejects.toMatchObject({
      code: "setup_required",
    });
  });

  it("stores opaque hosted enrollment bindings and keeps owners separate", async () => {
    const { deps, provider, connect } = await fixture();
    await connect("owner-a");
    expect(await agentCardsStatus(deps, "owner-a")).toMatchObject({
      connected: true,
      onboardingStatus: "completed",
    });
    expect(await agentCardsStatus(deps, "owner-b")).toMatchObject({ connected: false });
    const args = vi.mocked(provider.setup).mock.calls[0]?.[0];
    expect(args?.externalUserId).not.toContain("owner-a");
    const account = await deps.repos.agentCards.findAccount(args!.externalUserId);
    expect(account).not.toHaveProperty("url");
    expect(account).not.toHaveProperty("email");
    expect(account).not.toHaveProperty("accessToken");
    expect(JSON.stringify(account)).not.toContain("fake-signed-token");
    await expect(setupAgentCards(deps, "owner-a")).rejects.toMatchObject({ code: "conflict" });
  });

  it("creates one assigned card across simultaneous retries and rejects changed intent parameters", async () => {
    const { deps, create, connect } = await fixture();
    await connect("owner-a");
    const results = await Promise.all(
      Array.from({ length: 4 }, () => createAgentCard(deps, "owner-a", input)),
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(results.every((result) => result.card?.id === results[0]?.card?.id)).toBe(true);
    expect(results[0]?.card).toMatchObject({
      assignedBotIds: ["bot-a"],
      limitCents: 5000,
      testMode: true,
      type: "multi_use",
    });
    await expect(
      createAgentCard(deps, "owner-a", { ...input, amountCents: 6000 }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(create).toHaveBeenCalledTimes(1);
    const reconnect = { ...deps, locks: createBotLocks() };
    expect(await createAgentCard(reconnect, "owner-a", input)).toEqual(results[0]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("never calls issuance for a foreign bot or task session", async () => {
    const { deps, create, connect } = await fixture();
    await connect("owner-a");
    await expect(
      createAgentCard(deps, "owner-a", { ...input, botIds: ["bot-b"] }),
    ).rejects.toThrow();
    await expect(
      createAgentCard(deps, "owner-a", { ...input, botIds: ["task-a"] }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(create).not.toHaveBeenCalled();
  });

  it("filters foreign cards and permits only owned root-bot assignments", async () => {
    const { deps, cards, connect } = await fixture();
    await connect("owner-a");
    await connect("owner-b");
    const own = await createAgentCard(deps, "owner-a", input);
    const foreign = await createAgentCard(deps, "owner-b", { ...input, botIds: ["bot-b"] });
    expect(cards.size).toBe(2);
    expect((await listAgentCards(deps, "owner-a")).map((card) => card.id)).toEqual([own.card!.id]);
    await expect(
      assignAgentCard(deps, "owner-a", { cardId: foreign.card!.id, botIds: ["bot-a"] }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      assignAgentCard(deps, "owner-a", { cardId: own.card!.id, botIds: ["bot-b"] }),
    ).rejects.toThrow();
    await assignAgentCard(deps, "owner-a", { cardId: own.card!.id, botIds: [] });
    expect((await listAgentCards(deps, "owner-a"))[0]?.assignedBotIds).toEqual([]);
    // Replaying the creation intent must not silently restore an old assignment.
    expect((await createAgentCard(deps, "owner-a", input)).card?.assignedBotIds).toEqual([]);
  });

  it("keeps an uncertain issuance retry on its durable original idempotency key", async () => {
    const { deps, provider, connect } = await fixture();
    await connect("owner-a");
    const keys: string[] = [];
    const actual = provider.create;
    provider.create = async (args) => {
      keys.push(args.idempotencyKey);
      if (keys.length === 1) throw new AgentCardsError("unavailable");
      return actual(args);
    };
    await expect(createAgentCard(deps, "owner-a", input)).rejects.toThrow();
    await createAgentCard({ ...deps, locks: createBotLocks() }, "owner-a", input);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).not.toContain(input.clientNonce);
  });

  it("persists an issued card before a failed display read so retries never reissue it", async () => {
    const { deps, provider, create, connect } = await fixture();
    await connect("owner-a");
    vi.mocked(provider.get).mockRejectedValueOnce(new AgentCardsError("unavailable"));
    await expect(createAgentCard(deps, "owner-a", input)).rejects.toThrow();
    expect(
      (await createAgentCard({ ...deps, locks: createBotLocks() }, "owner-a", input)).card,
    ).toMatchObject({ last4: "4242" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("rejects a different request fingerprint when two API instances reserve one nonce", async () => {
    const { deps, create, connect } = await fixture();
    await connect("owner-a");
    const results = await Promise.allSettled([
      createAgentCard(deps, "owner-a", input),
      createAgentCard({ ...deps, locks: createBotLocks() }, "owner-a", {
        ...input,
        amountCents: 6000,
      }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" ? rejected.reason : null).toMatchObject({
      code: "conflict",
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("does not carry a sandbox cardholder into production or a different organization", async () => {
    const { deps, provider, connect } = await fixture();
    await connect("owner-a");
    vi.mocked(provider.info).mockResolvedValue({ organizationId: "test-org", testMode: false });
    expect(await agentCardsStatus(deps, "owner-a")).toMatchObject({
      connected: false,
      mode: "production",
    });
    vi.mocked(provider.info).mockResolvedValue({ organizationId: "other-org", testMode: true });
    expect(await agentCardsStatus(deps, "owner-a")).toMatchObject({ connected: false });
  });

  it("does not let a replay on another API instance undo an explicit assignment change", async () => {
    const { deps, connect } = await fixture();
    await connect("owner-a");
    const first = await createAgentCard(deps, "owner-a", input);
    const captured = gate();
    const resume = gate();
    const reserve = deps.repos.agentCards.reserveRecord.bind(deps.repos.agentCards);
    vi.spyOn(deps.repos.agentCards, "reserveRecord").mockImplementationOnce(async (record) => {
      const stale = await reserve(record);
      captured.open();
      await resume.ready;
      return stale;
    });
    const replay = createAgentCard({ ...deps, locks: createBotLocks() }, "owner-a", input);
    await captured.ready;
    await assignAgentCard({ ...deps, locks: createBotLocks() }, "owner-a", {
      cardId: first.card!.id,
      botIds: ["bot-c", "bot-a"],
    });
    resume.open();
    expect((await replay).card?.assignedBotIds).toEqual(["bot-a", "bot-c"]);
    expect((await listAgentCards(deps, "owner-a"))[0]?.assignedBotIds).toEqual(["bot-a", "bot-c"]);
  });

  it("reconciles a card assigned on another replica while its creation response is in flight", async () => {
    const { deps, provider, create, connect } = await fixture();
    await connect("owner-a");
    const visible = gate();
    const resume = gate();
    const actual = provider.create;
    provider.create = async (args) => {
      const result = await actual(args);
      visible.open();
      await resume.ready;
      return result;
    };
    const creating = createAgentCard(deps, "owner-a", input);
    await visible.ready;
    const replica = { ...deps, locks: createBotLocks() };
    const [card] = await listAgentCards(replica, "owner-a");
    await assignAgentCard(replica, "owner-a", { cardId: card!.id, botIds: [] });
    resume.open();
    expect((await creating).card).toMatchObject({ id: card!.id, assignedBotIds: [] });
    expect((await createAgentCard(replica, "owner-a", input)).card?.assignedBotIds).toEqual([]);
    expect(create).toHaveBeenCalledTimes(1);
    const accountId = vi.mocked(provider.setup).mock.calls[0]![0].externalUserId;
    expect(await deps.repos.agentCards.listRecords(accountId)).toHaveLength(1);
  });

  it("keeps completed ownership when an earlier setup poll finishes last on another replica", async () => {
    const { deps, provider } = await fixture();
    await setupAgentCards(deps, "owner-a");
    const captured = gate();
    const resume = gate();
    vi.mocked(provider.setupStatus).mockImplementationOnce(async () => {
      captured.open();
      await resume.ready;
      return { status: "pending", accountId: null };
    });
    const earlier = refreshAgentCardsSetup(deps, "owner-a");
    await captured.ready;
    expect(
      await refreshAgentCardsSetup({ ...deps, locks: createBotLocks() }, "owner-a"),
    ).toMatchObject({ connected: true, onboardingStatus: "completed" });
    resume.open();
    expect(await earlier).toMatchObject({ connected: true, onboardingStatus: "completed" });
  });

  it("shares one budget across normalized root assignments and supports multiple workspace cards", async () => {
    const { deps, create, connect } = await fixture();
    await connect("owner-a");
    const shared = { ...input, botIds: ["bot-c", "bot-a", "bot-c"] };
    const first = await createAgentCard(deps, "owner-a", shared);
    expect(first.card?.assignedBotIds).toEqual(["bot-a", "bot-c"]);
    expect(
      await createAgentCard(deps, "owner-a", { ...shared, botIds: ["bot-a", "bot-c"] }),
    ).toEqual(first);
    expect(create).toHaveBeenCalledTimes(1);
    const workspace = await createAgentCard(deps, "owner-a", {
      ...input,
      botIds: [],
      clientNonce: "workspace-card",
    });
    const another = await createAgentCard(deps, "owner-a", {
      ...input,
      botIds: [],
      clientNonce: "another-card",
    });
    expect(workspace.card?.assignedBotIds).toEqual([]);
    expect(another.card?.id).not.toBe(workspace.card?.id);
    expect(await listAgentCards(deps, "owner-a")).toHaveLength(3);
    await assignAgentCard(deps, "owner-a", {
      cardId: workspace.card!.id,
      botIds: ["bot-c", "bot-a", "bot-a"],
    });
    expect(
      (await listAgentCards(deps, "owner-a")).find((card) => card.id === workspace.card!.id)
        ?.assignedBotIds,
    ).toEqual(["bot-a", "bot-c"]);
  });

  it("validates every root before provider access and caps assignment input", async () => {
    const { deps, provider, connect } = await fixture();
    await connect("owner-a");
    vi.mocked(provider.info).mockClear();
    for (const botIds of [
      ["bot-a", "bot-b"],
      ["bot-c", "task-a"],
      Array.from({ length: 101 }, () => "bot-a"),
    ]) {
      await expect(createAgentCard(deps, "owner-a", { ...input, botIds })).rejects.toThrow();
      await expect(
        assignAgentCard(deps, "owner-a", { cardId: "unknown", botIds }),
      ).rejects.toThrow();
    }
    expect(provider.info).not.toHaveBeenCalled();
    expect(provider.create).not.toHaveBeenCalled();
    expect(provider.get).not.toHaveBeenCalled();
  });

  it("provisions one deterministic sandbox workspace card without hosted setup or bot selection", async () => {
    const { deps, provider, create } = await fixture();
    const sandbox = { ...deps, returnUrl: null };
    const results = await Promise.all(
      Array.from({ length: 4 }, () => ensureSandboxAgentCard(sandbox, "owner-a")),
    );
    expect(results.every((result) => result.card.id === results[0]!.card.id)).toBe(true);
    expect(results[0]!.card).toMatchObject({
      assignedBotIds: [],
      limitCents: 10_000,
      type: "multi_use",
      testMode: true,
    });
    expect(provider.provisionSandboxAccount).toHaveBeenCalledTimes(1);
    expect(provider.setup).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    const opaqueId = vi.mocked(provider.provisionSandboxAccount).mock.calls[0]![0];
    expect(opaqueId).toMatch(/^[a-f0-9]{64}$/);
    expect(await deps.repos.agentCards.findAccount(opaqueId)).toMatchObject({
      setupStatus: "completed",
      providerAccountId: `holder-${opaqueId}`,
    });
    await assignAgentCard(deps, "owner-a", {
      cardId: results[0]!.card.id,
      botIds: ["bot-a", "bot-c"],
    });
    expect(
      (await ensureSandboxAgentCard({ ...sandbox, locks: createBotLocks() }, "owner-a")).card
        .assignedBotIds,
    ).toEqual(["bot-a", "bot-c"]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("never provisions sandbox identity or cards for production or an absent provider", async () => {
    const { deps, provider } = await fixture();
    vi.mocked(provider.info).mockResolvedValue({ organizationId: "test-org", testMode: false });
    await expect(ensureSandboxAgentCard(deps, "owner-a")).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(
      ensureSandboxAgentCard({ ...deps, cardProvider: null }, "owner-a"),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(provider.provisionSandboxAccount).not.toHaveBeenCalled();
    expect(provider.create).not.toHaveBeenCalled();
  });

  it("recovers default issuance after a read failure and never replaces a closed or missing card", async () => {
    const { deps, provider, cards, create } = await fixture();
    vi.mocked(provider.get).mockRejectedValueOnce(new AgentCardsError("unavailable"));
    await expect(ensureSandboxAgentCard(deps, "owner-a")).rejects.toThrow();
    const first = await ensureSandboxAgentCard({ ...deps, locks: createBotLocks() }, "owner-a");
    cards.set(first.card.id, { ...cards.get(first.card.id)!, status: "closed" });
    expect((await ensureSandboxAgentCard(deps, "owner-a")).card.status).toBe("closed");
    cards.delete(first.card.id);
    await expect(ensureSandboxAgentCard(deps, "owner-a")).rejects.toMatchObject({
      code: "not_found",
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("uses one sandbox identity and issuance key across two cold API instances", async () => {
    const { deps, provider, cards, create } = await fixture();
    const results = await Promise.all([
      ensureSandboxAgentCard(deps, "owner-a"),
      ensureSandboxAgentCard({ ...deps, locks: createBotLocks() }, "owner-a"),
    ]);
    expect(results[0]!.card.id).toBe(results[1]!.card.id);
    expect(cards.size).toBe(1);
    expect(
      new Set(vi.mocked(provider.provisionSandboxAccount).mock.calls.map(([id]) => id)).size,
    ).toBe(1);
    expect(new Set(create.mock.calls.map(([args]) => args.idempotencyKey)).size).toBe(1);
    const secondOwner = await ensureSandboxAgentCard(deps, "owner-b");
    expect(secondOwner.card.id).not.toBe(results[0]!.card.id);
    expect((await listAgentCards(deps, "owner-a")).map((card) => card.id)).toEqual([
      results[0]!.card.id,
    ]);
  });

  it("does not report successful sandbox setup when the provider cannot issue a card", async () => {
    const { deps, provider } = await fixture();
    vi.mocked(provider.create).mockResolvedValue({
      cardId: null,
      gate: "kyc_required",
      actionUrl: null,
      retryAfterSeconds: null,
    });
    await expect(ensureSandboxAgentCard(deps, "owner-a")).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(provider.get).not.toHaveBeenCalled();
    vi.mocked(provider.provisionSandboxAccount).mockRejectedValue(
      new AgentCardsError("unavailable"),
    );
    await expect(ensureSandboxAgentCard(deps, "owner-b")).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(await agentCardsStatus(deps, "owner-b")).toMatchObject({ connected: false });
  });

  it("retries a pre-upgrade single-bot issuance using its original fingerprint", async () => {
    const { deps, provider, create, connect } = await fixture();
    await connect("owner-a");
    const accountId = vi.mocked(provider.setup).mock.calls[0]![0].externalUserId;
    const digest = (...parts: string[]) =>
      createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    const intentId = digest("agentcard-intent", accountId, input.clientNonce);
    const legacyHash = digest("bot-a", String(input.amountCents), input.type);
    await deps.repos.agentCards.reserveRecord({
      id: intentId,
      accountId,
      providerCardId: null,
      assignedBotIds: ["bot-a"],
      cardType: input.type,
      requestHash: legacyHash,
      createdAt: now(),
      updatedAt: now(),
    });
    expect((await createAgentCard(deps, "owner-a", input)).card?.assignedBotIds).toEqual(["bot-a"]);
    expect(create.mock.calls[0]![0].idempotencyKey).toBe(intentId);
    expect((await deps.repos.agentCards.findRecord(intentId))?.requestHash).toBe(legacyHash);
    await expect(
      createAgentCard(deps, "owner-a", { ...input, botIds: ["bot-a", "bot-c"] }),
    ).rejects.toMatchObject({ code: "conflict" });
  });
});
