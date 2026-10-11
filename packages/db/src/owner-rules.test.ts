import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { OwnerRule, RuleRepo } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const createdAt = new Date("2026-01-02T03:04:05.000Z");

const rule = (over: Partial<OwnerRule> = {}): OwnerRule => ({
  id: "rule-a",
  userId: "owner-a",
  action: "send an email",
  policy: "ask",
  createdAt,
  ...over,
});

/** A database built the way `prisma migrate deploy` builds one: every migration, in order. */
async function migrated(): Promise<PGlite> {
  const db = new PGlite();
  databases.push(db);
  const names = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    await db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8"));
  }
  await db.exec(`
    INSERT INTO "User" ("id", "accountHash", "createdAt") VALUES
      ('owner-a', 'hash-a', now()), ('owner-b', 'hash-b', now());
  `);
  return db;
}

/**
 * The real repository over an offline PostgreSQL engine: each Prisma call it
 * makes is answered with the SQL it stands for, and an argument shape the
 * stand-in does not know fails the test.
 */
async function databaseRepo(db?: PGlite): Promise<RuleRepo> {
  const database = db ?? (await migrated());
  // Prisma reads and writes TIMESTAMP(3) as UTC; so does this stand-in.
  const columns = `"id", "userId", "action", "policy", "createdAt" AT TIME ZONE 'UTC' AS "createdAt"`;
  const utc = (date: Date) => date.toISOString().replace("Z", "");
  const client = {
    ownerRule: {
      async create({ data, ...rest }: { data: OwnerRule }) {
        expect(rest).toEqual({});
        await database.query(
          `INSERT INTO "OwnerRule" ("id", "userId", "action", "policy", "createdAt")
           VALUES ($1, $2, $3, $4, $5)`,
          [data.id, data.userId, data.action, data.policy, utc(data.createdAt)],
        );
      },
      async findMany(args: unknown) {
        const { where } = args as { where: { userId: string } };
        expect(args).toEqual({
          where: { userId: where.userId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        return (
          await database.query<OwnerRule>(
            `SELECT ${columns} FROM "OwnerRule" WHERE "userId" = $1 ORDER BY "createdAt", "id"`,
            [where.userId],
          )
        ).rows;
      },
      async count(args: unknown) {
        const { where } = args as { where: { userId: string } };
        expect(args).toEqual({ where: { userId: where.userId } });
        const counted = await database.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "OwnerRule" WHERE "userId" = $1`,
          [where.userId],
        );
        return counted.rows[0]?.count ?? 0;
      },
      async deleteMany(args: unknown) {
        const { where } = args as { where: { id: string; userId: string } };
        expect(args).toEqual({ where: { id: where.id, userId: where.userId } });
        const deleted = await database.query(
          `DELETE FROM "OwnerRule" WHERE "id" = $1 AND "userId" = $2 RETURNING 1`,
          [where.id, where.userId],
        );
        return { count: deleted.rows.length };
      },
    },
  };
  return createPrismaRepos(client as unknown as PrismaClient).rules;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

for (const [name, make] of [
  ["memory", async () => createMemoryRepos().rules],
  ["Prisma/PostgreSQL", () => databaseRepo()],
] as const) {
  describe(`${name} owner rules`, () => {
    it("lists an account's rules by creation then id, and counts them", async () => {
      const repo = await make();
      expect(await repo.listByUser("owner-a")).toEqual([]);
      expect(await repo.countByUser("owner-a")).toBe(0);
      const later = new Date(createdAt.getTime() + 1_000);
      await repo.create(rule({ id: "rule-c", action: "post online", createdAt: later }));
      await repo.create(rule({ id: "rule-b", action: "read the news", policy: "allow" }));
      await repo.create(rule({ id: "rule-a" }));
      await repo.create(rule({ id: "rule-x", userId: "owner-b", action: "spend money" }));
      expect((await repo.listByUser("owner-a")).map((each) => each.id)).toEqual([
        "rule-a",
        "rule-b",
        "rule-c",
      ]);
      expect(await repo.listByUser("owner-a")).toEqual([
        rule({ id: "rule-a" }),
        rule({ id: "rule-b", action: "read the news", policy: "allow" }),
        rule({ id: "rule-c", action: "post online", createdAt: later }),
      ]);
      expect(await repo.countByUser("owner-a")).toBe(3);
      expect(await repo.listByUser("owner-b")).toEqual([
        rule({ id: "rule-x", userId: "owner-b", action: "spend money" }),
      ]);
      expect(await repo.countByUser("nobody")).toBe(0);
    });

    it("deletes only the account's own rule, and nothing for unknown ids", async () => {
      const repo = await make();
      await repo.create(rule({ id: "rule-a" }));
      await repo.create(rule({ id: "rule-x", userId: "owner-b" }));
      await repo.delete("owner-b", "rule-a");
      await repo.delete("owner-a", "missing");
      expect(await repo.countByUser("owner-a")).toBe(1);
      await repo.delete("owner-a", "rule-a");
      await repo.delete("owner-a", "rule-a");
      expect(await repo.listByUser("owner-a")).toEqual([]);
      expect(await repo.listByUser("owner-b")).toEqual([rule({ id: "rule-x", userId: "owner-b" })]);
    });
  });
}

describe("owner rule migration", () => {
  it("adds the table with the action and policy, and no bot or team column", async () => {
    const db = await migrated();
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'OwnerRule' ORDER BY ordinal_position`,
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "id",
      "userId",
      "action",
      "policy",
      "createdAt",
    ]);
  });

  it("refuses a rule for an unknown account, and drops an account's rules with it", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    await expect(repo.create(rule({ userId: "missing" }))).rejects.toThrow();
    await repo.create(rule({ id: "rule-a" }));
    await repo.create(rule({ id: "rule-x", userId: "owner-b" }));
    await db.exec(`DELETE FROM "User" WHERE "id" = 'owner-a'`);
    expect(await repo.listByUser("owner-a")).toEqual([]);
    expect(await repo.countByUser("owner-b")).toBe(1);
  });
});
