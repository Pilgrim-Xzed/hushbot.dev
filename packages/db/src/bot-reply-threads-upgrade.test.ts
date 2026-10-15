import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const upgrade = readFileSync(
  new URL("../prisma/upgrades/bot-reply-threads.sql", import.meta.url),
  "utf8",
);
const migration = readFileSync(
  new URL("../prisma/migrations/20261015020000_bot_reply_threads/migration.sql", import.meta.url),
  "utf8",
);

describe("reply thread schema", () => {
  for (const [name, sql] of [
    ["upgrade", upgrade],
    ["migration", migration],
  ]) {
    it(`${name} preserves existing roots, sessions and conversations`, async () => {
      const db = new PGlite();
      try {
        await db.exec(`CREATE TABLE "Bot" ("id" TEXT PRIMARY KEY, "parentBotId" TEXT);
          CREATE TABLE "Message" ("id" TEXT PRIMARY KEY, "botId" TEXT, "content" TEXT);
          INSERT INTO "Bot" VALUES ('root', NULL), ('task', 'root');
          INSERT INTO "Message" VALUES ('reply', 'root', 'Fictional reply');`);
        await db.exec(sql!);
        expect((await db.query(`SELECT * FROM "Bot" ORDER BY "id"`)).rows).toEqual([
          { id: "root", parentBotId: null, threadSourceBotId: null, threadSourceMessageId: null },
          { id: "task", parentBotId: "root", threadSourceBotId: null, threadSourceMessageId: null },
        ]);
        await db.exec(`INSERT INTO "Bot" VALUES ('thread', 'root', 'root', 'reply');`);
        expect(
          (await db.query(`SELECT "threadSourceMessageId" FROM "Bot" WHERE "id" = 'thread'`)).rows,
        ).toEqual([{ threadSourceMessageId: "reply" }]);
        expect((await db.query(`SELECT * FROM "Message"`)).rows).toEqual([
          { id: "reply", botId: "root", content: "Fictional reply" },
        ]);
      } finally {
        await db.close();
      }
    });
  }
});
