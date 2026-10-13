import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const upgrade = readFileSync(
  new URL("../prisma/upgrades/bot-templates.sql", import.meta.url),
  "utf8",
);
const databases: PGlite[] = [];
async function database() {
  const db = new PGlite();
  databases.push(db);
  await db.exec(`
    CREATE TABLE "Bot" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL);
    CREATE TABLE "Message" ("id" TEXT PRIMARY KEY, "botId" TEXT REFERENCES "Bot"("id"), "content" TEXT NOT NULL);
    INSERT INTO "Bot" VALUES ('bot-a', 'owner-a', 'Sample bot');
    INSERT INTO "Message" VALUES ('message-a', 'bot-a', 'Fictional conversation');
  `);
  return db;
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

describe("bot templates database upgrade", () => {
  it("preserves ordinary bots and conversations and allows a reserved workspace before setup", async () => {
    const db = await database();
    await db.exec(upgrade);
    expect((await db.query(`SELECT * FROM "Bot"`)).rows).toEqual([
      {
        id: "bot-a",
        userId: "owner-a",
        name: "Sample bot",
        templateId: null,
        templateSpaceId: null,
        templateSetup: null,
      },
    ]);
    expect((await db.query(`SELECT * FROM "Message"`)).rows).toEqual([
      { id: "message-a", botId: "bot-a", content: "Fictional conversation" },
    ]);
    await db.exec(
      `UPDATE "Bot" SET "templateId" = 'cmo', "templateSpaceId" = 'opaque-space', "templateSetup" = 'pending'`,
    );
    await db.exec(`UPDATE "Bot" SET "templateSetup" = 'ready'`);
    expect((await db.query(`SELECT "templateSetup" FROM "Bot"`)).rows).toEqual([
      { templateSetup: "ready" },
    ]);
    await expect(db.exec(upgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect((await db.query(`SELECT "templateSpaceId" FROM "Bot"`)).rows).toEqual([
      { templateSpaceId: "opaque-space" },
    ]);
  });

  it("rejects partial or unknown template identity including SQL NULL combinations", async () => {
    const db = await database();
    await db.exec(upgrade);
    for (const fields of [
      `"templateSpaceId" = 'opaque-space'`,
      `"templateSetup" = 'pending'`,
      `"templateId" = 'cmo', "templateSpaceId" = 'opaque-space'`,
      `"templateId" = 'cmo', "templateSetup" = 'pending'`,
      `"templateId" = 'unknown', "templateSpaceId" = 'opaque-space', "templateSetup" = 'pending'`,
    ])
      await expect(db.exec(`UPDATE "Bot" SET ${fields}`)).rejects.toThrow();
    expect((await db.query(`SELECT "templateId" FROM "Bot"`)).rows).toEqual([{ templateId: null }]);
  });
});
