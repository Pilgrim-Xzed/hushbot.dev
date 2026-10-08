import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const upgrade = readFileSync(
  new URL("../prisma/upgrades/bot-task-sessions.sql", import.meta.url),
  "utf8",
);

const databases: PGlite[] = [];

async function database() {
  const db = new PGlite();
  databases.push(db);
  await db.exec(`
    CREATE TABLE "Bot" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "name" TEXT NOT NULL
    );
    CREATE TABLE "Message" (
      "id" TEXT PRIMARY KEY,
      "botId" TEXT NOT NULL REFERENCES "Bot"("id") ON DELETE CASCADE,
      "content" TEXT NOT NULL
    );
    INSERT INTO "Bot" VALUES ('bot-a', 'owner-a', 'Sample bot'), ('bot-b', 'owner-b', 'Other bot');
    INSERT INTO "Message" VALUES ('message-a', 'bot-a', 'Existing fictional conversation');
  `);
  return db;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

describe("bot task sessions database upgrade", () => {
  it("preserves existing bots and messages as root conversations", async () => {
    const db = await database();
    await db.exec(upgrade);

    expect((await db.query(`SELECT * FROM "Bot" ORDER BY "id"`)).rows).toEqual([
      { id: "bot-a", userId: "owner-a", name: "Sample bot", parentBotId: null, task: null },
      { id: "bot-b", userId: "owner-b", name: "Other bot", parentBotId: null, task: null },
    ]);
    expect((await db.query(`SELECT * FROM "Message"`)).rows).toEqual([
      { id: "message-a", botId: "bot-a", content: "Existing fictional conversation" },
    ]);
  });

  it("keeps each session's history separate and cascades only through its parent", async () => {
    const db = await database();
    await db.exec(upgrade);
    await db.exec(`
      INSERT INTO "Bot" VALUES
        ('session-a', 'owner-a', 'Sample planning', 'bot-a', 'Draft a fictional plan'),
        ('session-b', 'owner-b', 'Other planning', 'bot-b', 'Draft another fictional plan');
      INSERT INTO "Message" VALUES
        ('session-message-a', 'session-a', 'First task history'),
        ('session-message-b', 'session-b', 'Second task history');
      DELETE FROM "Bot" WHERE "id" = 'bot-a';
    `);

    expect((await db.query(`SELECT "id" FROM "Bot" ORDER BY "id"`)).rows).toEqual([
      { id: "bot-b" },
      { id: "session-b" },
    ]);
    expect((await db.query(`SELECT "id" FROM "Message"`)).rows).toEqual([
      { id: "session-message-b" },
    ]);
    await expect(
      db.exec(`
      INSERT INTO "Bot" VALUES ('orphan', 'owner-a', 'Orphan', 'missing-parent', 'Sample task');
    `),
    ).rejects.toThrow();
  });
});
