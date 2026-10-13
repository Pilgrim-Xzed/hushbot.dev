import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const upgrade = readFileSync(
  new URL("../prisma/upgrades/message-context-tokens.sql", import.meta.url),
  "utf8",
);
const migration = readFileSync(
  new URL(
    "../prisma/migrations/20261011010000_message_context_tokens/migration.sql",
    import.meta.url,
  ),
  "utf8",
);
const databases: PGlite[] = [];
async function database() {
  const db = new PGlite();
  databases.push(db);
  await db.exec(`
    CREATE TABLE "Bot" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL);
    CREATE TABLE "Message" (
      "id" TEXT PRIMARY KEY,
      "botId" TEXT REFERENCES "Bot"("id"),
      "role" TEXT NOT NULL,
      "blocks" JSONB NOT NULL
    );
    INSERT INTO "Bot" VALUES ('bot-a', 'owner-a');
    INSERT INTO "Message" VALUES
      ('message-a', 'bot-a', 'user', '[{"kind":"text","text":"Fictional question"}]'),
      ('message-b', 'bot-a', 'bot', '[{"kind":"text","text":"Fictional reply"}]');
  `);
  return db;
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

describe("message context tokens database upgrade", () => {
  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])(
    "keeps every conversation and records no count for existing messages (%s)",
    async (_name, sql) => {
      const db = await database();
      await db.exec(sql);
      expect(
        (
          await db.query(
            `SELECT "id", "role", "blocks", "contextTokens" FROM "Message" ORDER BY "id"`,
          )
        ).rows,
      ).toEqual([
        {
          id: "message-a",
          role: "user",
          blocks: [{ kind: "text", text: "Fictional question" }],
          contextTokens: null,
        },
        {
          id: "message-b",
          role: "bot",
          blocks: [{ kind: "text", text: "Fictional reply" }],
          contextTokens: null,
        },
      ]);
      await db.exec(`UPDATE "Message" SET "contextTokens" = 1850 WHERE "id" = 'message-b'`);
      await db.exec(`UPDATE "Message" SET "contextTokens" = 0 WHERE "id" = 'message-a'`);
      await expect(
        db.exec(`UPDATE "Message" SET "contextTokens" = -1 WHERE "id" = 'message-b'`),
      ).rejects.toThrow();
      expect((await db.query(`SELECT "contextTokens" FROM "Message" ORDER BY "id"`)).rows).toEqual([
        { contextTokens: 0 },
        { contextTokens: 1850 },
      ]);
    },
  );

  it("runs once: a second run fails and rolls back without touching stored counts", async () => {
    const db = await database();
    await db.exec(upgrade);
    await db.exec(`UPDATE "Message" SET "contextTokens" = 1850 WHERE "id" = 'message-b'`);
    await expect(db.exec(upgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect(
      (await db.query(`SELECT "contextTokens" FROM "Message" WHERE "id" = 'message-b'`)).rows,
    ).toEqual([{ contextTokens: 1850 }]);
  });
});
