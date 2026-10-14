import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { SeoBinding, SeoChange } from "@hush/contracts";
import type { SeoRepo } from "@hush/core";
import { createMemorySeoRepo, SeoConflictError } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaSeoRepo } from "./seo.js";

const databases: PGlite[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
});
const AT = "2026-10-13T12:00:00.000Z";
const repository = {
  connectionId: "connection",
  repoId: "1",
  fullName: "example/site",
  baseBranch: "main",
  siteRoot: "",
  siteUrl: "https://example.com/",
};
const binding: SeoBinding = {
  ...repository,
  botId: "bot",
  autopilot: { enabled: true, weeklyPrCap: 1 },
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};
const change: SeoChange = {
  id: "change",
  botId: "bot",
  repository,
  bindingVersion: 1,
  risk: "routine",
  title: "Title fix",
  summary: "Fictional title fix",
  sourceSha: "a".repeat(40),
  branch: "hush/fix",
  files: [{ path: "index.html", before: "<title>Old</title>", after: "<title>New</title>" }],
  checks: [],
  expectations: [],
  liveBaseline: "unavailable",
  status: "prepared",
  blockedReason: null,
  pullRequest: null,
  mergeSha: null,
  deploymentUrl: null,
  autopilotReservedAt: null,
  approval: null,
  deliveryAttempts: 0,
  nextAttemptAt: null,
  lastCheckedAt: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};
async function database(): Promise<PGlite> {
  const db = new PGlite();
  databases.push(db);
  const migrations = new URL("../prisma/migrations/", import.meta.url);
  for (const name of readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort())
    await db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8"));
  await db.exec(
    `INSERT INTO "User" ("id","accountHash","createdAt") VALUES ('owner','hash',now()); INSERT INTO "Bot" ("id","userId","name","createdAt") VALUES ('bot','owner','CMO',now());`,
  );
  return db;
}
/** Executes the Prisma repository's query shapes on an actual offline PostgreSQL engine. */
function bridge(db: PGlite): PrismaClient {
  const model = (table: "SeoBinding" | "SeoChange") => ({
    async findUnique({ where }: { where: Record<string, unknown> }) {
      return this.findFirst({ where });
    },
    async findFirst({ where }: { where: Record<string, unknown> }) {
      const keys = Object.keys(where);
      return (
        (
          await db.query(
            `SELECT * FROM "${table}" WHERE ${keys.map((key, index) => `"${key}" = $${index + 1}`).join(" AND ")}`,
            Object.values(where),
          )
        ).rows[0] ?? null
      );
    },
    async create({ data }: { data: Record<string, unknown> }) {
      const keys = Object.keys(data);
      try {
        return (
          await db.query(
            `INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(",")}) VALUES (${keys.map((_key, index) => `$${index + 1}`).join(",")}) RETURNING *`,
            Object.values(data).map((value) =>
              typeof value === "object" && value !== null && !(value instanceof Date)
                ? JSON.stringify(value)
                : value,
            ),
          )
        ).rows[0];
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "23505")
          throw { code: "P2002" };
        throw error;
      }
    },
    async update({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      const keys = Object.keys(data),
        filters = Object.keys(where);
      const result = await db.query(
        `UPDATE "${table}" SET ${keys.map((key, index) => `"${key}" = $${index + 1}`).join(",")} WHERE ${filters.map((key, index) => `"${key}" = $${keys.length + index + 1}`).join(" AND ")} RETURNING *`,
        [
          ...Object.values(data).map((value) =>
            typeof value === "object" && value !== null && !(value instanceof Date)
              ? JSON.stringify(value)
              : value,
          ),
          ...Object.values(where),
        ],
      );
      if (!result.rows[0]) throw { code: "P2025" };
      return result.rows[0];
    },
    async findMany({ where, take }: { where: { botId?: string; OR?: unknown[] }; take: number }) {
      if (where.botId)
        return (
          await db.query(
            `SELECT * FROM "${table}" WHERE "botId"=$1 ORDER BY "createdAt" DESC LIMIT $2`,
            [where.botId, take],
          )
        ).rows;
      return (
        await db.query(
          `SELECT * FROM "${table}" WHERE "status" IN ('pr_open','merged','deployed') OR "deliveryPending" = true ORDER BY "lastCheckedAt" ASC NULLS FIRST,"createdAt" ASC LIMIT $1`,
          [take],
        )
      ).rows;
    },
    async count({ where }: { where: { botId: string; autopilotReservedAt: { gte: Date } } }) {
      return Number(
        (
          await db.query<{ count: number }>(
            `SELECT count(*) FROM "${table}" WHERE "botId"=$1 AND "autopilotReservedAt">=$2`,
            [where.botId, where.autopilotReservedAt.gte],
          )
        ).rows[0]?.count ?? 0,
      );
    },
  });
  return {
    seoBinding: model("SeoBinding"),
    seoChange: model("SeoChange"),
  } as unknown as PrismaClient;
}
for (const storage of ["memory", "postgres"] as const) {
  describe(`${storage} SEO repository`, () => {
    const make = async (): Promise<{ repo: SeoRepo; restart: () => SeoRepo }> => {
      if (storage === "memory") {
        const repo = createMemorySeoRepo();
        return { repo, restart: () => repo };
      }
      const db = await database();
      return {
        repo: createPrismaSeoRepo(bridge(db)),
        restart: () => createPrismaSeoRepo(bridge(db)),
      };
    };
    it("persists binding and immutable approval across repository recreation", async () => {
      const t = await make();
      await t.repo.saveBinding({ userId: "owner", data: binding }, null);
      await t.repo.createChange({
        userId: "owner",
        data: {
          ...change,
          approval: { authority: "owner", at: AT },
          deliveryAttempts: 1,
          nextAttemptAt: AT,
        },
      });
      expect((await t.restart().binding("bot"))?.data).toEqual(binding);
      expect((await t.restart().change("bot", "change"))?.data.approval?.authority).toBe("owner");
      expect(await t.repo.change("other", "change")).toBeNull();
      expect(await t.repo.pending(new Date("2026-10-14"), 5)).toHaveLength(1);
    });
    it("rejects stale settings and stale or foreign change updates", async () => {
      const t = await make();
      await t.repo.saveBinding({ userId: "owner", data: binding }, null);
      await expect(t.repo.saveBinding({ userId: "owner", data: binding }, null)).rejects.toThrow(
        SeoConflictError,
      );
      await t.repo.createChange({ userId: "owner", data: change });
      await expect(
        t.repo.updateChange({ userId: "owner", data: { ...change, version: 2 } }, 9),
      ).rejects.toThrow(SeoConflictError);
      await expect(
        t.repo.updateChange({ userId: "other", data: { ...change, version: 2 } }, 1),
      ).rejects.toThrow(SeoConflictError);
    });
    it("reserves quota durably before a PR exists and preserves cap counts across restarts", async () => {
      const t = await make();
      await t.repo.createChange({
        userId: "owner",
        data: {
          ...change,
          autopilotReservedAt: AT,
          approval: { authority: "autopilot", at: AT },
          deliveryAttempts: 1,
          nextAttemptAt: AT,
        },
      });
      expect(await t.restart().autopilotReservations("bot", new Date("2026-10-12"))).toBe(1);
      expect(await t.repo.autopilotReservations("other", new Date("2026-10-12"))).toBe(0);
      expect(await t.repo.autopilotReservations("bot", new Date("2026-10-19"))).toBe(0);
    });
  });
}
it("manual upgrade defines the same tables and bounded state constraints", () => {
  const migration = readFileSync(
    new URL("../prisma/migrations/20261013030000_seo_workflow/migration.sql", import.meta.url),
    "utf8",
  );
  const upgrade = readFileSync(
    new URL("../prisma/upgrades/seo-workflow.sql", import.meta.url),
    "utf8",
  );
  expect(upgrade).toContain(migration.trim());
  expect(migration).toContain('CHECK ("version" > 0)');
  expect(migration).toContain("ON DELETE CASCADE");
});
