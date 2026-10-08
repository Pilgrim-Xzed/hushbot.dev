import { createHash, randomUUID } from "node:crypto";
import type {
  AgentCard,
  AgentCardGate,
  AgentCardsStatus,
  AgentCardType,
  CreateAgentCardResult,
} from "@hush/contracts";
import { AssignAgentCardInput, CreateAgentCardInput } from "@hush/contracts";
import { requireBot } from "./chat.js";
import type { BotLocks } from "./locks.js";
import type { Repos } from "./repos.js";

/** Opaque bindings only. Personal information and reusable credentials stay with the provider. */
export interface AgentCardAccount {
  id: string;
  userId: string;
  organizationId: string;
  testMode: boolean;
  providerAccountId: string | null;
  setupSessionId: string | null;
  setupStatus: AgentCardsStatus["onboardingStatus"];
  createdAt: Date;
  updatedAt: Date;
}

/** A durable issuance intent; its hash binds retries to one exact request. */
export interface AgentCardRecord {
  id: string;
  accountId: string;
  providerCardId: string | null;
  assignedBotIds: string[];
  cardType: AgentCardType | null;
  requestHash: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentCardsRepo {
  findAccount(id: string): Promise<AgentCardAccount | null>;
  saveAccount(account: AgentCardAccount): Promise<void>;
  /** Binds an idempotently provisioned sandbox account once; never replaces an existing owner. */
  connectSandboxAccount(
    account: AgentCardAccount & { providerAccountId: string },
  ): Promise<AgentCardAccount>;
  /** Applies only to the current hosted session; completed ownership never regresses. */
  updateSetup(
    id: string,
    sessionId: string,
    status: NonNullable<AgentCardAccount["setupStatus"]>,
    providerAccountId: string | null,
    at: Date,
  ): Promise<void>;
  findRecord(id: string): Promise<AgentCardRecord | null>;
  /** Atomic insert-if-absent; returns the original intent on a retry. */
  reserveRecord(record: AgentCardRecord): Promise<AgentCardRecord>;
  /** Finalizes an intent without overwriting a newer assignment; absorbs an early assignment-only row. */
  finalizeRecord(
    id: string,
    accountId: string,
    providerCardId: string,
    at: Date,
  ): Promise<AgentCardRecord>;
  /** Atomically sets only the assignment, creating an assignment-only row when needed. */
  assignRecord(record: AgentCardRecord & { providerCardId: string }): Promise<void>;
  listRecords(accountId: string): Promise<AgentCardRecord[]>;
}

export interface ProviderAgentCard {
  id: string;
  accountId: string;
  last4: string;
  expiry: string | null;
  limitCents: number;
  balanceCents: number;
  status: AgentCard["status"];
  type: AgentCardType | null;
}

/** Optional provider boundary. Implementations must return only these allowlisted fields. */
export interface AgentCardProvider {
  info(): Promise<{ organizationId: string; testMode: boolean }>;
  provisionSandboxAccount(externalUserId: string): Promise<{ accountId: string }>;
  setup(input: {
    returnUrl: string;
    externalUserId: string;
    state: string;
  }): Promise<{ id: string; url: string }>;
  setupStatus(sessionId: string): Promise<{
    status: NonNullable<AgentCardsStatus["onboardingStatus"]>;
    accountId: string | null;
  }>;
  continueSetup(
    accountId: string,
    step: "verification" | "funding",
  ): Promise<{ url: string | null; complete: boolean }>;
  list(accountId: string): Promise<ProviderAgentCard[]>;
  get(cardId: string): Promise<ProviderAgentCard>;
  create(input: {
    accountId: string;
    amountCents: number;
    type: AgentCardType;
    idempotencyKey: string;
  }): Promise<{
    cardId: string | null;
    gate: AgentCardGate | null;
    actionUrl: string | null;
    retryAfterSeconds: number | null;
  }>;
}

export class AgentCardsError extends Error {
  constructor(
    readonly code:
      | "unavailable"
      | "not_found"
      | "conflict"
      | "setup_required"
      | "sandbox_verification_pending"
      | "sandbox_payment_pending",
  ) {
    super("Card operation unavailable");
    this.name = "AgentCardsError";
  }
}

export interface AgentCardsDeps {
  repos: Repos;
  now(): Date;
  locks: BotLocks;
  cardProvider: AgentCardProvider | null;
  returnUrl: string | null;
}

function opaque(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

async function context(deps: AgentCardsDeps, userId: string) {
  const provider = deps.cardProvider;
  if (!provider) throw new AgentCardsError("unavailable");
  const info = await provider.info();
  const id = opaque("agentcard-account", userId, info.organizationId, String(info.testMode));
  const account = await deps.repos.agentCards.findAccount(id);
  return { provider, info, account, id };
}

async function connected(deps: AgentCardsDeps, userId: string) {
  const current = await context(deps, userId);
  if (!current.account?.providerAccountId) throw new AgentCardsError("setup_required");
  return { ...current, account: current.account, accountId: current.account.providerAccountId };
}

function summary(
  card: ProviderAgentCard,
  record: AgentCardRecord | undefined,
  testMode: boolean,
): AgentCard {
  return {
    id: card.id,
    last4: card.last4,
    expiry: card.expiry,
    limitCents: card.limitCents,
    balanceCents: card.balanceCents,
    status: card.status,
    type: record?.cardType ?? card.type,
    assignedBotIds: [...(record?.assignedBotIds ?? [])],
    testMode,
  };
}

export async function agentCardsStatus(
  deps: AgentCardsDeps,
  userId: string,
): Promise<AgentCardsStatus> {
  if (!deps.cardProvider)
    return {
      available: false,
      mode: null,
      setupConfigured: false,
      connected: false,
      onboardingStatus: null,
    };
  const { info, account } = await context(deps, userId);
  return {
    available: true,
    mode: info.testMode ? "sandbox" : "production",
    setupConfigured: Boolean(deps.returnUrl),
    connected: Boolean(account?.providerAccountId),
    onboardingStatus: account?.setupStatus ?? null,
  };
}

export async function setupAgentCards(
  deps: AgentCardsDeps,
  userId: string,
): Promise<{ url: string }> {
  return deps.locks.withLock(`agentcards:${userId}`, async () => {
    if (!deps.returnUrl) throw new AgentCardsError("setup_required");
    const { provider, info, account, id } = await context(deps, userId);
    if (account?.providerAccountId) throw new AgentCardsError("conflict");
    const session = await provider.setup({
      returnUrl: deps.returnUrl,
      externalUserId: id,
      state: randomUUID(),
    });
    await deps.repos.agentCards.saveAccount({
      id,
      userId,
      organizationId: info.organizationId,
      testMode: info.testMode,
      providerAccountId: null,
      setupSessionId: session.id,
      setupStatus: "pending",
      createdAt: account?.createdAt ?? deps.now(),
      updatedAt: deps.now(),
    });
    return { url: session.url };
  });
}

export async function refreshAgentCardsSetup(
  deps: AgentCardsDeps,
  userId: string,
): Promise<AgentCardsStatus> {
  await deps.locks.withLock(`agentcards:${userId}`, async () => {
    const { provider, account } = await context(deps, userId);
    if (!account?.setupSessionId || account.setupStatus === "completed") return;
    const session = await provider.setupStatus(account.setupSessionId);
    if (session.status === "completed" && !session.accountId)
      throw new AgentCardsError("unavailable");
    await deps.repos.agentCards.updateSetup(
      account.id,
      account.setupSessionId,
      session.status,
      session.status === "completed" ? session.accountId : null,
      deps.now(),
    );
  });
  return agentCardsStatus(deps, userId);
}

export async function continueAgentCardsSetup(
  deps: AgentCardsDeps,
  userId: string,
  step: "verification" | "funding",
) {
  const { provider, accountId } = await connected(deps, userId);
  return provider.continueSetup(accountId, step);
}

export async function listAgentCards(deps: AgentCardsDeps, userId: string): Promise<AgentCard[]> {
  const { provider, account, info, accountId } = await connected(deps, userId);
  const [cards, records] = await Promise.all([
    provider.list(accountId),
    deps.repos.agentCards.listRecords(account.id),
  ]);
  return cards
    .filter((card) => card.accountId === accountId)
    .map((card) =>
      summary(
        card,
        records.find((record) => record.providerCardId === card.id),
        info.testMode,
      ),
    );
}

async function ownedRoot(deps: AgentCardsDeps, userId: string, botId: string) {
  const bot = await requireBot(deps, userId, botId);
  if (bot.parentBotId) throw new AgentCardsError("not_found");
  return bot;
}

interface CardIssueInput {
  botIds: string[];
  amountCents: number;
  type: AgentCardType;
}

/** Caller owns the local lock; durable intent + provider idempotency cover other API instances. */
async function issueCard(
  deps: AgentCardsDeps,
  current: Awaited<ReturnType<typeof connected>>,
  input: CardIssueInput,
  id: string,
): Promise<CreateAgentCardResult> {
  const { provider, info, account, accountId } = current;
  const requestHash = opaque(JSON.stringify(input.botIds), String(input.amountCents), input.type);
  const record = await deps.repos.agentCards.reserveRecord({
    id,
    accountId: account.id,
    providerCardId: null,
    assignedBotIds: input.botIds,
    cardType: input.type,
    requestHash,
    createdAt: deps.now(),
    updatedAt: deps.now(),
  });
  // Preserve retries reserved before multi-bot assignments shipped; the old fingerprint
  // covered exactly one bot plus the same amount/type and is never rewritten.
  const legacyHash =
    input.botIds.length === 1
      ? opaque(input.botIds[0]!, String(input.amountCents), input.type)
      : null;
  if (
    record.accountId !== account.id ||
    (record.requestHash !== requestHash &&
      (legacyHash === null || record.requestHash !== legacyHash))
  )
    throw new AgentCardsError("conflict");
  const result = record.providerCardId
    ? { cardId: record.providerCardId, gate: null, actionUrl: null, retryAfterSeconds: null }
    : await provider.create({
        accountId,
        amountCents: input.amountCents,
        type: input.type,
        idempotencyKey: record.id,
      });
  if (!result.cardId)
    return {
      card: null,
      gate: result.gate,
      actionUrl: result.actionUrl,
      retryAfterSeconds: result.retryAfterSeconds,
    };
  // Save the issuance before fetching display fields. A failed read never reissues a card.
  const issued = await deps.repos.agentCards.finalizeRecord(
    record.id,
    account.id,
    result.cardId,
    deps.now(),
  );
  const card = await provider.get(result.cardId);
  if (card.accountId !== accountId) throw new AgentCardsError("not_found");
  return {
    card: summary(card, issued, info.testMode),
    gate: null,
    actionUrl: null,
    retryAfterSeconds: null,
  };
}

export async function createAgentCard(
  deps: AgentCardsDeps,
  userId: string,
  input: CardIssueInput & { clientNonce: string },
): Promise<CreateAgentCardResult> {
  const parsed = CreateAgentCardInput.safeParse(input);
  if (!parsed.success) throw new AgentCardsError("conflict");
  for (const botId of parsed.data.botIds) await ownedRoot(deps, userId, botId);
  return deps.locks.withLock(`agentcards:${userId}`, async () => {
    const current = await connected(deps, userId);
    return issueCard(
      deps,
      current,
      parsed.data,
      opaque("agentcard-intent", current.account.id, parsed.data.clientNonce),
    );
  });
}

/** Development convenience: only synthetic sandbox identity and one deterministic test card. */
export async function ensureSandboxAgentCard(
  deps: AgentCardsDeps,
  userId: string,
): Promise<{ card: AgentCard }> {
  return deps.locks.withLock(`agentcards:${userId}`, async () => {
    const current = await context(deps, userId);
    const { provider, info, id } = current;
    if (!info.testMode || !provider.provisionSandboxAccount)
      throw new AgentCardsError("unavailable");
    let account = current.account;
    if (!account?.providerAccountId) {
      const provisioned = await provider.provisionSandboxAccount(id);
      if (!provisioned.accountId) throw new AgentCardsError("unavailable");
      account = await deps.repos.agentCards.connectSandboxAccount({
        id,
        userId,
        organizationId: info.organizationId,
        testMode: true,
        providerAccountId: provisioned.accountId,
        setupSessionId: null,
        setupStatus: "completed",
        createdAt: account?.createdAt ?? deps.now(),
        updatedAt: deps.now(),
      });
    }
    if (!account.providerAccountId) throw new AgentCardsError("unavailable");
    const result = await issueCard(
      deps,
      { ...current, account, accountId: account.providerAccountId },
      { botIds: [], amountCents: 10_000, type: "multi_use" },
      opaque("agentcard-default", account.id, "v1"),
    );
    if (!result.card) throw new AgentCardsError("unavailable");
    return { card: result.card };
  });
}

export async function assignAgentCard(
  deps: AgentCardsDeps,
  userId: string,
  input: { cardId: string; botIds: string[] },
): Promise<void> {
  const parsed = AssignAgentCardInput.safeParse(input);
  if (!parsed.success) throw new AgentCardsError("conflict");
  for (const botId of parsed.data.botIds) await ownedRoot(deps, userId, botId);
  await deps.locks.withLock(`agentcards:${userId}`, async () => {
    const { provider, account, accountId } = await connected(deps, userId);
    const card = await provider.get(input.cardId);
    if (card.accountId !== accountId) throw new AgentCardsError("not_found");
    await deps.repos.agentCards.assignRecord({
      id: opaque("agentcard-assignment", account.id, card.id),
      accountId: account.id,
      providerCardId: card.id,
      assignedBotIds: parsed.data.botIds,
      cardType: card.type,
      requestHash: null,
      createdAt: deps.now(),
      updatedAt: deps.now(),
    });
  });
}
