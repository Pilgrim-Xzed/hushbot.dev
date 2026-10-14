import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { ComputerSignIn, ComputerSignInRepo } from "@hush/core";
import { ComputerSignInConflictError, createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const migration = "20261014020000_computer_sign_in_idle";
const tableMigration = "20261013020000_computer_sign_in";
const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const startedAt = new Date("2026-10-13T12:00:00Z");
const hold: ComputerSignIn = {
  id: "hold-a",
  userId: "owner-a",
  botId: "bot-a",
  appId: "gmail",
  requestBlockId: "request-a",
  startedAt,
  lastInputAt: startedAt,
  remindedAt: null,
};
const at = (offsetMs: number) => new Date(startedAt.getTime() + offsetMs);

async function database(upgrade = false) {
  const db = new PGlite();
  databases.push(db);
  const last = upgrade ? tableMigration : migration;
  for (const name of readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < last)
    .map((entry) => entry.name)
    .sort()) {
    await db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8"));
  }
  await db.exec(`
    INSERT INTO "User" ("id", "accountHash", "createdAt") VALUES
      ('owner-a', 'hash-a', now()), ('owner-b', 'hash-b', now());
    INSERT INTO "Bot" ("id", "userId", "name", "createdAt") VALUES
      ('bot-a', 'owner-a', 'Fictional bot A', now()), ('bot-b', 'owner-b', 'Fictional bot B', now());
  `);
  const scripts = upgrade
    ? [
        new URL("../prisma/upgrades/computer-sign-in.sql", import.meta.url),
        new URL("../prisma/upgrades/computer-sign-in-idle.sql", import.meta.url),
      ]
    : [new URL(`${migration}/migration.sql`, migrations)];
  for (const script of scripts) await db.exec(readFileSync(script, "utf8"));
  return db;
}

const projection =
  'SELECT *, "startedAt" AT TIME ZONE \'UTC\' AS "startedAt", "lastInputAt" AT TIME ZONE \'UTC\' AS "lastInputAt", "remindedAt" AT TIME ZONE \'UTC\' AS "remindedAt" FROM "ComputerSignIn"';

/** Execute the real repository's Prisma operations against offline PostgreSQL. */
function repository(db: PGlite): ComputerSignInRepo {
  const client = {
    computerSignIn: {
      async findUnique({ where }: { where: { userId: string } }) {
        const result = await db.query(`${projection} WHERE "userId" = $1`, [where.userId]);
        return result.rows[0] ?? null;
      },
      async findMany({
        where,
      }: {
        where: {
          OR: [{ remindedAt: null; lastInputAt: { lte: Date } }, { lastInputAt: { lte: Date } }];
        };
        orderBy: { lastInputAt: "asc" };
      }) {
        const result = await db.query(
          `${projection} WHERE ("remindedAt" IS NULL AND "lastInputAt" <= $1) OR "lastInputAt" <= $2 ORDER BY "ComputerSignIn"."lastInputAt"`,
          [where.OR[0].lastInputAt.lte.toISOString(), where.OR[1].lastInputAt.lte.toISOString()],
        );
        return result.rows;
      },
      async create({ data }: { data: ComputerSignIn }) {
        try {
          await db.query(
            'INSERT INTO "ComputerSignIn" ("id", "userId", "botId", "appId", "requestBlockId", "startedAt", "lastInputAt", "remindedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
            [
              data.id,
              data.userId,
              data.botId,
              data.appId,
              data.requestBlockId,
              data.startedAt.toISOString(),
              data.lastInputAt.toISOString(),
              data.remindedAt?.toISOString() ?? null,
            ],
          );
        } catch (error) {
          if (typeof error === "object" && error && "code" in error && error.code === "23505") {
            throw Object.assign(new Error("Duplicate fixture row"), { code: "P2002" });
          }
          throw error;
        }
      },
      async updateMany({
        where,
        data,
      }: {
        where: {
          userId: string;
          id: string;
          remindedAt?: null;
          OR?: [{ lastInputAt: { lte: Date } }, { remindedAt: { not: null } }];
        };
        data: { lastInputAt: Date; remindedAt: null } | { remindedAt: Date };
      }) {
        // Built from the exact shapes the repository passes, so a dropped guard shows up here.
        const values: string[] = [where.userId, where.id];
        const sets: string[] = [];
        for (const [column, value] of Object.entries(data) as [string, Date | null][]) {
          if (value === null) sets.push(`"${column}" = NULL`);
          else sets.push(`"${column}" = $${values.push(value.toISOString())}`);
        }
        const guards = ['"userId" = $1', '"id" = $2'];
        if (where.remindedAt === null) guards.push('"remindedAt" IS NULL');
        if (where.OR) {
          const branches = where.OR.map((branch) =>
            "lastInputAt" in branch
              ? `"lastInputAt" <= $${values.push(branch.lastInputAt.lte.toISOString())}`
              : '"remindedAt" IS NOT NULL',
          );
          guards.push(`(${branches.join(" OR ")})`);
        }
        const result = await db.query(
          `UPDATE "ComputerSignIn" SET ${sets.join(", ")} WHERE ${guards.join(" AND ")}`,
          values,
        );
        return { count: result.affectedRows };
      },
      async deleteMany({ where }: { where: { userId: string; id: string } }) {
        const result = await db.query(
          'DELETE FROM "ComputerSignIn" WHERE "userId" = $1 AND "id" = $2',
          [where.userId, where.id],
        );
        return { count: result.affectedRows };
      },
    },
  };
  return createPrismaRepos(client as unknown as PrismaClient).computerSignIns;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

describe.each(["memory", "prisma"] as const)("%s private sign-in repository", (adapter) => {
  const setup = async () =>
    adapter === "memory" ? createMemoryRepos().computerSignIns : repository(await database());

  it("allows independent owners but only one hold per owner", async () => {
    const repo = await setup();
    await repo.create(hold);
    await expect(repo.create({ ...hold, id: "hold-new" })).rejects.toBeInstanceOf(
      ComputerSignInConflictError,
    );
    await repo.create({ ...hold, id: "hold-b", userId: "owner-b", botId: "bot-b" });
    expect(await repo.findByUserId("owner-a")).toEqual(hold);
    expect(await repo.findByUserId("missing")).toBeNull();
  });

  it("never lets a foreign or stale Done release a newer hold", async () => {
    const repo = await setup();
    await repo.create(hold);
    expect(await repo.delete("owner-b", hold.id)).toBe(false);
    expect(await repo.delete(hold.userId, "stale")).toBe(false);
    expect(await repo.delete(hold.userId, hold.id)).toBe(true);
    await repo.create({ ...hold, id: "hold-new" });
    expect(await repo.delete(hold.userId, hold.id)).toBe(false);
    expect((await repo.findByUserId(hold.userId))?.id).toBe("hold-new");
  });

  it("touch writes only past the window or while reminded, and clears the reminder", async () => {
    const repo = await setup();
    await repo.create(hold);
    expect(await repo.touch(hold.userId, hold.id, at(10_000), at(-20_000))).toBe(false);
    expect(await repo.findByUserId(hold.userId)).toEqual(hold);
    expect(await repo.touch(hold.userId, hold.id, at(30_000), at(0))).toBe(true);
    expect(await repo.findByUserId(hold.userId)).toEqual({ ...hold, lastInputAt: at(30_000) });
    expect(await repo.remind(hold.userId, hold.id, at(20 * 60_000))).toBe(true);
    expect(await repo.touch(hold.userId, hold.id, at(40_000), at(10_000))).toBe(true);
    expect(await repo.findByUserId(hold.userId)).toEqual({ ...hold, lastInputAt: at(40_000) });
    expect(await repo.touch("owner-b", hold.id, at(90_000), at(60_000))).toBe(false);
    expect(await repo.touch(hold.userId, "stale", at(90_000), at(60_000))).toBe(false);
    expect(await repo.findByUserId(hold.userId)).toEqual({ ...hold, lastInputAt: at(40_000) });
  });

  it("remind marks once", async () => {
    const repo = await setup();
    await repo.create(hold);
    expect(await repo.remind("owner-b", hold.id, at(60_000))).toBe(false);
    expect(await repo.remind(hold.userId, "stale", at(60_000))).toBe(false);
    expect(await repo.remind(hold.userId, hold.id, at(60_000))).toBe(true);
    expect(await repo.remind(hold.userId, hold.id, at(120_000))).toBe(false);
    expect(await repo.findByUserId(hold.userId)).toEqual({ ...hold, remindedAt: at(60_000) });
  });

  it("listIdle returns unreminded holds past the reminder bound and any hold past the release bound, oldest first", async () => {
    const repo = await setup();
    const older: ComputerSignIn = {
      ...hold,
      id: "hold-b",
      userId: "owner-b",
      botId: "bot-b",
      lastInputAt: at(-10 * 60_000),
      remindedAt: at(-60_000),
    };
    await repo.create(hold);
    await repo.create(older);
    expect(await repo.listIdle(at(0), at(-20 * 60_000))).toEqual([hold]);
    expect(await repo.listIdle(at(-30 * 60_000), at(-10 * 60_000))).toEqual([older]);
    expect(await repo.listIdle(at(1_000), at(-5 * 60_000))).toEqual([older, hold]);
    expect(await repo.listIdle(at(-1_000), at(-20 * 60_000))).toEqual([]);
  });
});

it.each([false, true])(
  "migration/manual upgrade persists holds across adapters and prevents deleting the sign-in bot (%s)",
  async (upgrade) => {
    const db = await database(upgrade);
    await repository(db).create(hold);
    expect(await repository(db).findByUserId(hold.userId)).toEqual(hold);
    await expect(db.exec('DELETE FROM "Bot" WHERE "id" = \'bot-a\'')).rejects.toMatchObject({
      code: "23503",
    });
    expect((await db.query('SELECT "id" FROM "Bot" ORDER BY "id"')).rows).toEqual([
      { id: "bot-a" },
      { id: "bot-b" },
    ]);
    expect(await repository(db).delete(hold.userId, hold.id)).toBe(true);
    await db.exec('DELETE FROM "Bot" WHERE "id" = \'bot-a\'');
  },
);
