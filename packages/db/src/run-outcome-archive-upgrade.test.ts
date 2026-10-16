import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

const migration = "20261016000000_run_outcome_archive";
const migrations = new URL("../prisma/migrations/", import.meta.url);
const upgrade = new URL("../prisma/upgrades/run-outcome-archive.sql", import.meta.url);

/** A database at the schema just before Stage 1, holding a root bot, a task session and a run. */
async function database(): Promise<PGlite> {
  const db = new PGlite();
  const names = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < migration)
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    await db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8"));
  }
  await db.exec(`
    INSERT INTO "User" ("id", "accountHash", "createdAt") VALUES ('owner-a', 'hash-a', now());
    INSERT INTO "Bot" ("id", "userId", "name", "createdAt") VALUES ('bot-a', 'owner-a', 'Fictional bot', now());
    INSERT INTO "Bot" ("id", "userId", "name", "parentBotId", "createdAt")
      VALUES ('bot-b', 'owner-a', 'Fictional task', 'bot-a', now());
    INSERT INTO "Run" ("id", "botId", "status", "createdAt") VALUES ('run-a', 'bot-a', 'running', now());
  `);
  return db;
}

async function rows(db: PGlite, table: "Bot" | "Run"): Promise<Record<string, unknown>[]> {
  return (await db.query<Record<string, unknown>>(`SELECT * FROM "${table}" ORDER BY "id"`)).rows;
}

it.each([new URL(`${migration}/migration.sql`, migrations), upgrade])(
  "adds the Stage 1 run and bot columns, keeping every row as it was: %s",
  async (script) => {
    const db = await database();
    try {
      const runs = await rows(db, "Run");
      const bots = await rows(db, "Bot");
      expect(runs).toHaveLength(1);
      expect(bots).toHaveLength(2);
      await db.exec(readFileSync(script, "utf8"));
      expect(await rows(db, "Run")).toEqual([
        { ...runs[0], outcome: null, reason: null, stopRequestedAt: null },
      ]);
      expect(await rows(db, "Bot")).toEqual(bots.map((bot) => ({ ...bot, archivedAt: null })));
      await db.exec(`UPDATE "Bot" SET "archivedAt" = now() WHERE "id" = 'bot-b'`);
      const [archived] = (
        await db.query<{ archivedAt: unknown }>(
          `SELECT "archivedAt" FROM "Bot" WHERE "id" = 'bot-b'`,
        )
      ).rows;
      expect(archived?.archivedAt).toBeInstanceOf(Date);
    } finally {
      await db.close();
    }
  },
);

it("refuses to run the upgrade a second time", async () => {
  const db = await database();
  try {
    const script = readFileSync(upgrade, "utf8");
    await db.exec(script);
    await expect(db.exec(script)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect((await rows(db, "Run"))[0]).toMatchObject({
      id: "run-a",
      outcome: null,
      reason: null,
      stopRequestedAt: null,
    });
  } finally {
    await db.close();
  }
});
