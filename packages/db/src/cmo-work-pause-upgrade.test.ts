import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

const migration = "20261013010000_cmo_work_pause";
const migrations = new URL("../prisma/migrations/", import.meta.url);

it.each([
  new URL(`${migration}/migration.sql`, migrations),
  new URL("../prisma/upgrades/cmo-work-pause.sql", import.meta.url),
])("preserves existing publishing pauses and settings: %s", async (script) => {
  const db = new PGlite();
  try {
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
      INSERT INTO "MarketingAutopilot" ("botId", "pausedAt", "quietFrom", "quietTo", "version", "createdAt", "updatedAt")
        VALUES ('bot-a', '2026-10-12 12:00:00', 1320, 420, 7, now(), now());
    `);
    const before = (await db.query<Record<string, unknown>>('SELECT * FROM "MarketingAutopilot"'))
      .rows[0];
    await db.exec(readFileSync(script, "utf8"));
    const after = (await db.query<Record<string, unknown>>('SELECT * FROM "MarketingAutopilot"'))
      .rows[0];
    expect(after).toEqual({ ...before, workPausedAt: null });
  } finally {
    await db.close();
  }
});
