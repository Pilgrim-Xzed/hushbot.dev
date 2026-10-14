import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { CodingConfig } from "@hush/contracts";
import type { CodingRepo, CodingTaskRecord } from "@hush/core";
import { CodingConflictError, createMemoryCodingRepo } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaCodingRepo } from "./coding.js";

const databases: PGlite[] = [];
afterEach(async () => { await Promise.all(databases.splice(0).map((db) => db.close())); });
const AT = "2026-10-13T12:00:00.000Z";
const config: CodingConfig = {
  botId: "bot", connectionId: "connection", repoId: "1", fullName: "example/project", baseBranch: "main", workingDirectory: "", allowedPaths: ["src"],
  verificationCommands: ["pnpm test"], maxDurationMinutes: 10, maxSteps: 10,
  autopilot: { enabled: true, modes: ["fix"], autoDraftPr: true, dailyRunCap: 1 },
  version: 1, createdAt: AT, updatedAt: AT,
};
const record: CodingTaskRecord = {
  userId: "owner", clientNonce: "request", instruction: "Fix addition.", pullRequestNumber: null, authority: "scheduled", config,
  source: { sourceSha: "a".repeat(40), files: [{ path: "src/sum.ts", content: "export const sum = (a, b) => a - b;", mode: "100644" }], review: null, reviewFiles: [], limitations: [] },
  handle: { workspaceId: "workspace", sessionId: "session" }, submissionId: "submission", submittedAt: AT, deadlineAt: "2026-10-13T12:10:00.000Z", cancelRequestedAt: null,
  cleanupPending: true, attempts: 0, deliveryAttempts: 0, approval: null, response: null, leaseId: null, leaseUntil: null, nextAttemptAt: AT,
  data: { id: "task", botId: "bot", title: "Fix addition", mode: "fix", state: "running", version: 1, repository: { id: "1", fullName: "example/project", defaultBranch: "main" }, sourceSha: "a".repeat(40), review: null, progress: "Working", pendingInput: null, result: null, delivery: { status: "none", pullRequest: null }, error: null, createdAt: AT, updatedAt: AT },
};
async function database() {
  const db = new PGlite(); databases.push(db);
  const migrations = new URL("../prisma/migrations/", import.meta.url);
  for (const directory of readdirSync(migrations, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort())
    await db.exec(readFileSync(new URL(`${directory}/migration.sql`, migrations), "utf8"));
  await db.exec(`INSERT INTO "User" ("id","accountHash","createdAt") VALUES ('owner','hash',now()); INSERT INTO "Bot" ("id","userId","name","createdAt") VALUES ('bot','owner','Coder',now());`);
  return db;
}
const json = (value: unknown) => typeof value === "object" && value !== null && !(value instanceof Date) ? JSON.stringify(value) : value;
/** Run the repository's Prisma query shapes against an actual offline PostgreSQL engine. */
function bridge(db: PGlite): PrismaClient {
  const model = (table: "CodingConfig" | "CodingTask") => ({
    async findUnique({ where }: { where: Record<string, unknown> }) {
      if (where.botId_clientNonce) where = where.botId_clientNonce as Record<string, unknown>;
      return this.findFirst({ where });
    },
    async findFirst({ where }: { where: Record<string, unknown> }) {
      const keys = Object.keys(where);
      return (await db.query(`SELECT * FROM "${table}" WHERE ${keys.map((key, index) => `"${key}"=$${index + 1}`).join(" AND ")}`, Object.values(where))).rows[0] ?? null;
    },
    async create({ data }: { data: Record<string, unknown> }) {
      const keys = Object.keys(data);
      try { return (await db.query(`INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(",")}) VALUES (${keys.map((_key, index) => `$${index + 1}`).join(",")}) RETURNING *`, Object.values(data).map(json))).rows[0]; }
      catch (error) { if (error && typeof error === "object" && "code" in error && error.code === "23505") throw { code: "P2002" }; throw error; }
    },
    async update({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) {
      const keys = Object.keys(data), filters = Object.keys(where);
      const row = (await db.query(`UPDATE "${table}" SET ${keys.map((key, index) => `"${key}"=$${index + 1}`).join(",")} WHERE ${filters.map((key, index) => `"${key}"=$${keys.length + index + 1}`).join(" AND ")} RETURNING *`, [...Object.values(data).map(json), ...Object.values(where)])).rows[0];
      if (!row) throw { code: "P2025" }; return row;
    },
    async findMany({ where, take }: { where: { botId?: string; nextAttemptAt?: { lte: Date }; OR?: unknown[] }; take: number }) {
      if (where.botId) return (await db.query(`SELECT * FROM "${table}" WHERE "botId"=$1 ORDER BY "createdAt" DESC,"id" DESC LIMIT $2`, [where.botId, take])).rows;
      return (await db.query(`SELECT * FROM "${table}" WHERE "nextAttemptAt" <= $1 AND ("leaseUntil" IS NULL OR "leaseUntil" <= $1) ORDER BY "nextAttemptAt" ASC,"id" ASC LIMIT $2`, [where.nextAttemptAt!.lte, take])).rows;
    },
    async count({ where }: { where: { botId: string; createdAt: { gte: Date }; data: { path: string[]; equals: string } } }) {
      return Number((await db.query<{ count: string }>(`SELECT count(*) FROM "${table}" WHERE "botId"=$1 AND "createdAt">=$2 AND "data"->>'authority'=$3`, [where.botId, where.createdAt.gte, where.data.equals])).rows[0]!.count);
    },
    async updateMany({ where }: { where: { id: string; botId: string; status: { in: string[] }; inferenceCalls: { lt: number } } }) {
      const rows = (await db.query(`UPDATE "${table}" SET "inferenceCalls"="inferenceCalls"+1 WHERE "id"=$1 AND "botId"=$2 AND "status"=ANY($3) AND "inferenceCalls"<$4 AND "data"->'cancelRequestedAt'='null'::jsonb RETURNING "id"`, [where.id, where.botId, where.status.in, where.inferenceCalls.lt])).rows;
      return { count: rows.length };
    },
  });
  return { codingConfig: model("CodingConfig"), codingTask: model("CodingTask") } as unknown as PrismaClient;
}

for (const storage of ["memory", "postgres"] as const) {
  describe(`${storage} coding repository`, () => {
    const make = async (): Promise<{ repo: CodingRepo; restart: () => CodingRepo }> => {
      if (storage === "memory") { const repo = createMemoryCodingRepo(); return { repo, restart: () => repo }; }
      const db = await database();
      return { repo: createPrismaCodingRepo(bridge(db)), restart: () => createPrismaCodingRepo(bridge(db)) };
    };
    it("persists the complete private checkpoint and public projection across recreation", async () => {
      const t = await make();
      await t.repo.saveConfig({ userId: "owner", data: config }, null);
      await t.repo.createTask(record);
      const repo = t.restart();
      expect(await repo.config("bot")).toEqual({ userId: "owner", data: config });
      expect(await repo.task("bot", "task")).toEqual(record);
      expect(await repo.findById("task")).toEqual(record);
      expect(await repo.byNonce("bot", "request")).toEqual(record);
      expect(await repo.task("other", "task")).toBeNull();
      expect(await repo.byNonce("other", "request")).toBeNull();
      expect(await repo.tasks("bot", 50)).toEqual([record]);
    });
    it("rejects stale, foreign, and duplicate writes", async () => {
      const t = await make();
      await t.repo.saveConfig({ userId: "owner", data: config }, null);
      await t.repo.createTask(record);
      await expect(t.repo.saveConfig({ userId: "owner", data: config }, null)).rejects.toThrow(CodingConflictError);
      await expect(t.repo.saveConfig({ userId: "other", data: { ...config, version: 2 } }, 1)).rejects.toThrow(CodingConflictError);
      await expect(t.repo.createTask({ ...record, data: { ...record.data, id: "duplicate-nonce" } })).rejects.toThrow(CodingConflictError);
      await expect(t.repo.updateTask({ ...record, data: { ...record.data, version: 2 } }, 9)).rejects.toThrow(CodingConflictError);
      await expect(t.repo.updateTask({ ...record, userId: "other", data: { ...record.data, version: 2 } }, 1)).rejects.toThrow(CodingConflictError);
      await expect(t.repo.updateTask({ ...record, clientNonce: "other", data: { ...record.data, version: 2 } }, 1)).rejects.toThrow(CodingConflictError);
    });
    it("scans expired leases, including terminal cleanup, without losing scheduled quota", async () => {
      const t = await make();
      await t.repo.createTask(record);
      expect(await t.repo.due(new Date(AT), 1)).toEqual([record]);
      const leased = { ...record, leaseId: "lease", leaseUntil: "2026-10-13T12:02:00.000Z", data: { ...record.data, version: 2 } };
      await t.repo.updateTask(leased, 1);
      expect(await t.repo.due(new Date(AT), 10)).toEqual([]);
      expect(await t.repo.due(new Date("2026-10-13T12:02:00Z"), 10)).toEqual([leased]);
      await t.repo.updateTask({ ...leased, leaseId: null, leaseUntil: null, data: { ...leased.data, state: "failed", version: 3 } }, 2);
      expect((await t.restart().due(new Date(AT), 10))[0]?.data.state).toBe("failed");
      expect(await t.restart().countSince("bot", new Date(AT), "scheduled")).toBe(1);
      expect(await t.repo.countSince("other", new Date(AT), "scheduled")).toBe(0);
    });
    it("atomically caps inference without rewriting the task checkpoint, including after restart", async () => {
      const t = await make();
      await t.repo.createTask(record);
      const reservations = await Promise.all(Array.from({ length: 20 }, () => t.repo.reserveInference("bot", "task", 3)));
      expect(reservations.filter(Boolean)).toHaveLength(3);
      expect(await t.repo.task("bot", "task")).toEqual(record);
      expect(await t.restart().reserveInference("bot", "task", 3)).toBe(false);
      expect(await t.repo.reserveInference("other", "task", 10)).toBe(false);
      expect(await t.repo.reserveInference("bot", "task", Number.NaN)).toBe(false);
      await t.repo.updateTask({ ...record, cancelRequestedAt: AT, data: { ...record.data, version: 2 } }, 1);
      expect(await t.repo.reserveInference("bot", "task", 10)).toBe(false);
    });
    it("validates private source, handle, and lease JSON instead of relying on casts", async () => {
      const t = await make();
      await expect(t.repo.createTask({ ...record, source: { ...record.source!, sourceSha: "bad" } })).rejects.toThrow();
      await expect(t.repo.createTask({ ...record, handle: { workspaceId: "", sessionId: "session" } })).rejects.toThrow();
      await expect(t.repo.createTask({ ...record, leaseId: "lease", leaseUntil: null })).rejects.toThrow();
      await expect(t.repo.createTask({ ...record, source: { ...record.source!, files: [{ path: "../escape", content: "bad", mode: "100644" }] } })).rejects.toThrow();
      await expect(t.repo.createTask({ ...record, source: { ...record.source!, files: [{ path: "src/large.ts", content: "😀".repeat(100_000), mode: "100644" }] } })).rejects.toThrow();
      expect(await t.repo.tasks("bot", 10)).toEqual([]);
    });
  });
}

it("rejects malformed or mismatched persisted JSON before returning a database record", async () => {
  const db = await database();
  const repo = createPrismaCodingRepo(bridge(db));
  await repo.createTask(record);
  await db.query(`UPDATE "CodingTask" SET "data"=jsonb_set("data",'{handle}', $1::jsonb) WHERE "id"='task'`, [JSON.stringify({ workspaceId: 123, sessionId: "session" })]);
  await expect(repo.task("bot", "task")).rejects.toThrow();
  await db.query(`UPDATE "CodingTask" SET "data"=$1::jsonb WHERE "id"='task'`, [JSON.stringify({ ...record, userId: "other" })]);
  await expect(repo.task("bot", "task")).rejects.toThrow(CodingConflictError);
});

it("keeps the manual upgrade equivalent to the migration", () => {
  const migration = readFileSync(new URL("../prisma/migrations/20261014010000_coding_tasks/migration.sql", import.meta.url), "utf8");
  const upgrade = readFileSync(new URL("../prisma/upgrades/coding-tasks.sql", import.meta.url), "utf8");
  expect(upgrade).toContain(migration.trim());
  expect(migration).toContain('CHECK ("inferenceCalls" >= 0)');
  expect(migration).toContain("ON DELETE CASCADE");
});
