import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

const migration = "20261014020000_computer_sign_in_idle";
const migrations = new URL("../prisma/migrations/", import.meta.url);

it.each([
  new URL(`${migration}/migration.sql`, migrations),
  new URL("../prisma/upgrades/computer-sign-in-idle.sql", import.meta.url),
])("preserves an existing hold and dates its input from its start: %s", async (script) => {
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
      INSERT INTO "ComputerSignIn" ("id", "userId", "botId", "appId", "requestBlockId", "startedAt")
        VALUES ('hold-a', 'owner-a', 'bot-a', 'gmail', 'request-a', '2026-10-13 12:00:00');
    `);
    const before = (await db.query<Record<string, unknown>>('SELECT * FROM "ComputerSignIn"'))
      .rows[0];
    await db.exec(readFileSync(script, "utf8"));
    const after = (await db.query<Record<string, unknown>>('SELECT * FROM "ComputerSignIn"'))
      .rows[0];
    expect(after).toEqual({ ...before, lastInputAt: before?.startedAt, remindedAt: null });
    expect(after?.lastInputAt).toBeInstanceOf(Date);
  } finally {
    await db.close();
  }
});
