import type { AgentCardAccount, AgentCardRecord } from "@hush/core";
import { createBotLocks, createMemoryRepos } from "@hush/core";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const date = new Date("2026-01-01T00:00:00Z");

function fixture() {
  const accounts = new Map<string, AgentCardAccount>();
  const records = new Map<
    string,
    Omit<AgentCardRecord, "assignedBotIds"> & { assignments: { botId: string }[] }
  >();
  function normalize<T>(data: T): T {
    const fields = data as Record<string, unknown>;
    const assignments = fields.assignments;
    if (assignments && typeof assignments === "object" && "create" in assignments)
      return { ...data, assignments: assignments.create };
    return data;
  }
  function matches(row: unknown, where: Record<string, unknown>): boolean {
    const values = row as Record<string, unknown>;
    return Object.entries(where).every(([key, value]) => {
      if (key === "accountId_providerCardId") return matches(row, value as Record<string, unknown>);
      if (value && typeof value === "object" && "in" in value)
        return (value.in as unknown[]).includes(values[key]);
      return values[key] === value;
    });
  }
  function model<T extends { id: string }>(rows: Map<string, T>) {
    return {
      async findUnique({ where }: { where: Record<string, unknown> }) {
        return structuredClone([...rows.values()].find((row) => matches(row, where)) ?? null);
      },
      async create({ data }: { data: T }) {
        const next = normalize(data);
        rows.set(data.id, structuredClone(next));
        return structuredClone(next);
      },
      async delete({ where }: { where: { id: string } }) {
        rows.delete(where.id);
      },
      async update({ where, data }: { where: { id: string }; data: Partial<T> }) {
        const row = rows.get(where.id);
        if (!row) throw new Error("Missing fake row");
        const next = { ...row, ...normalize(data) };
        rows.set(row.id, next);
        return structuredClone(next);
      },
      async updateMany({ where, data }: { where: Record<string, unknown>; data: Partial<T> }) {
        let count = 0;
        for (const row of rows.values())
          if (matches(row, where)) {
            rows.set(row.id, { ...row, ...data });
            count += 1;
          }
        return { count };
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { id: string };
        create: T;
        update: Partial<T>;
      }) {
        const original = rows.get(where.id);
        const next = original ? { ...original, ...normalize(update) } : normalize(create);
        rows.set(where.id, structuredClone(next));
        return structuredClone(next);
      },
      async findMany({ where }: { where: { accountId: string } }) {
        return [...rows.values()]
          .filter((row) => (row as unknown as AgentCardRecord).accountId === where.accountId)
          .map((row) => structuredClone(row));
      },
    };
  }
  const locks = createBotLocks();
  const prisma = {
    agentCardAccount: model(accounts),
    agentCardRecord: model(records),
    $transaction: async <T>(work: (tx: PrismaClient) => Promise<T>) =>
      locks.withLock("database", () => work(prisma)),
  } as unknown as PrismaClient;
  return createPrismaRepos(prisma).agentCards;
}

describe.each([
  ["memory", () => createMemoryRepos().agentCards],
  ["Prisma", fixture],
] as const)("Agentcard repositories (%s)", (_name, createRepo) => {
  it("round-trips opaque account bindings and immutable reserved issuance intent", async () => {
    const repo = createRepo();
    const account: AgentCardAccount = {
      id: "account-a",
      userId: "owner-a",
      organizationId: "org-a",
      testMode: true,
      providerAccountId: "holder-a",
      setupSessionId: "session-a",
      setupStatus: "completed",
      createdAt: date,
      updatedAt: date,
    };
    await repo.saveAccount(account);
    expect(await repo.findAccount(account.id)).toEqual(account);
    expect(await repo.findAccount("missing")).toBeNull();
    const record: AgentCardRecord = {
      id: "intent-a",
      accountId: account.id,
      providerCardId: null,
      assignedBotIds: ["bot-a"],
      cardType: "multi_use",
      requestHash: "fake-request-hash",
      createdAt: date,
      updatedAt: date,
    };
    expect(await repo.reserveRecord({ ...record, assignedBotIds: ["bot-a", "bot-a"] })).toEqual(
      record,
    );
    expect(await repo.reserveRecord({ ...record, requestHash: "different-request-hash" })).toEqual(
      record,
    );
    const issued = { ...record, providerCardId: "card-a" };
    await repo.finalizeRecord(record.id, account.id, "card-a", date);
    expect(await repo.findRecord(record.id)).toEqual(issued);
    expect(await repo.listRecords(account.id)).toEqual([issued]);
    expect(await repo.listRecords("another-account")).toEqual([]);
  });

  it("reconciles a visible card assigned before issuance finalization without losing its intent", async () => {
    const repo = createRepo();
    const account: AgentCardAccount = {
      id: "account-a",
      userId: "owner-a",
      organizationId: "org-a",
      testMode: true,
      providerAccountId: "holder-a",
      setupSessionId: "setup-a",
      setupStatus: "completed",
      createdAt: date,
      updatedAt: date,
    };
    await repo.saveAccount(account);
    const intent: AgentCardRecord = {
      id: "intent-a",
      accountId: account.id,
      providerCardId: null,
      assignedBotIds: ["bot-a"],
      cardType: "multi_use",
      requestHash: "request-a",
      createdAt: date,
      updatedAt: date,
    };
    await repo.reserveRecord(intent);
    await repo.assignRecord({
      ...intent,
      id: "assignment-a",
      providerCardId: "card-a",
      assignedBotIds: [],
      requestHash: null,
    });
    const finalized = await repo.finalizeRecord(intent.id, account.id, "card-a", date);
    expect(finalized).toMatchObject({
      id: intent.id,
      providerCardId: "card-a",
      assignedBotIds: [],
      requestHash: "request-a",
    });
    expect(await repo.listRecords(account.id)).toEqual([finalized]);
    expect(await repo.finalizeRecord(intent.id, account.id, "card-a", date)).toEqual(finalized);
    await repo.assignRecord({
      ...finalized,
      id: "assignment-a",
      providerCardId: "card-a",
      assignedBotIds: ["bot-c", "bot-b", "bot-c"],
    });
    expect(await repo.finalizeRecord(intent.id, account.id, "card-a", date)).toMatchObject({
      assignedBotIds: ["bot-b", "bot-c"],
      requestHash: "request-a",
    });
  });

  it("does not regress completed onboarding or apply a response for an older session", async () => {
    const repo = createRepo();
    const account: AgentCardAccount = {
      id: "account-a",
      userId: "owner-a",
      organizationId: "org-a",
      testMode: true,
      providerAccountId: null,
      setupSessionId: "setup-new",
      setupStatus: "pending",
      createdAt: date,
      updatedAt: date,
    };
    await repo.saveAccount(account);
    await repo.updateSetup(account.id, "setup-old", "completed", "wrong-holder", date);
    expect((await repo.findAccount(account.id))?.providerAccountId).toBeNull();
    await repo.updateSetup(account.id, "setup-new", "completed", "right-holder", date);
    await repo.updateSetup(account.id, "setup-new", "pending", null, date);
    await repo.saveAccount(account);
    expect(await repo.findAccount(account.id)).toMatchObject({
      setupStatus: "completed",
      providerAccountId: "right-holder",
    });
  });

  it("atomically connects only a sandbox account once and preserves the first binding", async () => {
    const repo = createRepo();
    const pending: AgentCardAccount = {
      id: "account-a",
      userId: "owner-a",
      organizationId: "test-org",
      testMode: true,
      providerAccountId: null,
      setupSessionId: "pending-session",
      setupStatus: "pending",
      createdAt: date,
      updatedAt: date,
    };
    await repo.saveAccount(pending);
    const results = await Promise.all([
      repo.connectSandboxAccount({
        ...pending,
        providerAccountId: "holder-a",
        setupStatus: "completed",
        setupSessionId: null,
      }),
      repo.connectSandboxAccount({
        ...pending,
        providerAccountId: "holder-b",
        setupStatus: "completed",
        setupSessionId: null,
      }),
    ]);
    expect(results.map((account) => account.providerAccountId)).toEqual(["holder-a", "holder-a"]);
    await repo.saveAccount(pending);
    expect(await repo.findAccount(pending.id)).toMatchObject({
      providerAccountId: "holder-a",
      setupStatus: "completed",
    });
    await expect(
      repo.connectSandboxAccount({
        ...pending,
        id: "production",
        testMode: false,
        providerAccountId: "holder-live",
      }),
    ).rejects.toThrow();
  });
});
