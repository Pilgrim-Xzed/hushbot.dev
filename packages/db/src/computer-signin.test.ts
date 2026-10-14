import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { ComputerSignIn, ComputerSignInRepo } from "@hush/core";
import { ComputerSignInConflictError, createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const migration = "20261013020000_computer_sign_in";
const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const hold: ComputerSignIn = {
  id: "hold-a",
  userId: "owner-a",
  botId: "bot-a",
  appId: "gmail",
  requestBlockId: "request-a",
  startedAt: new Date("2026-10-13T12:00:00Z"),
};

async function database(upgrade = false) {
  const db = new PGlite();
  databases.push(db);
  for (const name of readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < migration)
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
  await db.exec(
    readFileSync(
      upgrade
        ? new URL("../prisma/upgrades/computer-sign-in.sql", import.meta.url)
        : new URL(`${migration}/migration.sql`, migrations),
      "utf8",
    ),
  );
  return db;
}

/** Execute the real repository's Prisma operations against offline PostgreSQL. */
function repository(db: PGlite): ComputerSignInRepo {
  const client = {
    computerSignIn: {
      async findUnique({ where }: { where: { userId: string } }) {
        const result = await db.query(
          'SELECT *, "startedAt" AT TIME ZONE \'UTC\' AS "startedAt" FROM "ComputerSignIn" WHERE "userId" = $1',
          [where.userId],
        );
        return result.rows[0] ?? null;
      },
      async create({ data }: { data: ComputerSignIn }) {
        try {
          await db.query(
            'INSERT INTO "ComputerSignIn" ("id", "userId", "botId", "appId", "requestBlockId", "startedAt") VALUES ($1,$2,$3,$4,$5,$6)',
            [
              data.id,
              data.userId,
              data.botId,
              data.appId,
              data.requestBlockId,
              data.startedAt.toISOString(),
            ],
          );
        } catch (error) {
          if (typeof error === "object" && error && "code" in error && error.code === "23505") {
            throw Object.assign(new Error("Duplicate fixture row"), { code: "P2002" });
          }
          throw error;
        }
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
