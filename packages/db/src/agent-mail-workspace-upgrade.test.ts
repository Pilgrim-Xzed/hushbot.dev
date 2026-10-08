import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const initial = readFileSync(
  new URL("../prisma/upgrades/agent-mail-bindings.sql", import.meta.url),
  "utf8",
);
const upgrade = readFileSync(
  new URL("../prisma/upgrades/agent-mail-workspace.sql", import.meta.url),
  "utf8",
);
const mailboxA = "a".repeat(64);
const mailboxB = "b".repeat(64);
const mailboxC = "c".repeat(64);

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE "User" ("id" TEXT PRIMARY KEY);
    CREATE TABLE "Bot" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "parentBotId" TEXT);
    INSERT INTO "User" VALUES ('workspace-a'), ('workspace-b');
    INSERT INTO "Bot" VALUES ('bot-a', 'workspace-a', NULL), ('bot-z', 'workspace-a', NULL),
      ('bot-b', 'workspace-b', NULL), ('task-a', 'workspace-a', 'bot-a');
  `);
  await db.exec(initial);
  return db;
}

describe("workspace mailbox upgrade", () => {
  it("chooses a deterministic primary across old bot selections and keeps it after bot deletion", async () => {
    const db = await fixture();
    try {
      // Reverse insertion order proves selection does not depend on physical row order.
      await db.query(
        `INSERT INTO "AgentMailBinding" VALUES ('bot-z', 'workspace-a', $1), ('bot-b', 'workspace-b', $2), ('bot-a', 'workspace-a', $3)`,
        [mailboxA, mailboxC, mailboxB],
      );
      await db.exec(upgrade);
      expect(
        (await db.query(`SELECT * FROM "AgentMailBinding" ORDER BY "workspaceId"`)).rows,
      ).toEqual([
        { workspaceId: "workspace-a", mailboxId: mailboxB },
        { workspaceId: "workspace-b", mailboxId: mailboxC },
      ]);
      expect((await db.query(`SELECT "id" FROM "Bot"`)).rows).toHaveLength(4);
      await expect(
        db.query(`INSERT INTO "AgentMailBinding" VALUES ('workspace-a', $1)`, [mailboxA]),
      ).rejects.toThrow();
      await db.exec(`DELETE FROM "Bot" WHERE "userId" = 'workspace-a'`);
      expect(
        (
          await db.query(
            `SELECT "mailboxId" FROM "AgentMailBinding" WHERE "workspaceId" = 'workspace-a'`,
          )
        ).rows,
      ).toEqual([{ mailboxId: mailboxB }]);
      // An old nonprimary inbox can still be selected by its existing opaque handle.
      await db.query(
        `UPDATE "AgentMailBinding" SET "mailboxId" = $1 WHERE "workspaceId" = 'workspace-a'`,
        [mailboxA],
      );
      await expect(
        db.exec(`UPDATE "AgentMailBinding" SET "mailboxId" = 'invalid-handle'`),
      ).rejects.toThrow();
      await db.exec(`DELETE FROM "User" WHERE "id" = 'workspace-a'`);
      expect((await db.query(`SELECT * FROM "AgentMailBinding"`)).rows).toEqual([
        { workspaceId: "workspace-b", mailboxId: mailboxC },
      ]);
    } finally {
      await db.close();
    }
  });

  it.each(["bot-b", "task-a"])(
    "rejects invalid legacy selection through %s without discarding bindings",
    async (botId) => {
      const db = await fixture();
      try {
        await db.query(`INSERT INTO "AgentMailBinding" VALUES ($1, 'workspace-a', $2)`, [
          botId,
          mailboxA,
        ]);
        const before = (await db.query(`SELECT * FROM "AgentMailBinding"`)).rows;
        await expect(db.exec(upgrade)).rejects.toThrow("valid owned parent-bot bindings");
        await db.exec("ROLLBACK");
        expect((await db.query(`SELECT * FROM "AgentMailBinding"`)).rows).toEqual(before);
        await db.exec(`UPDATE "AgentMailBinding" SET "botId" = 'bot-a'`);
        await db.exec(upgrade);
      } finally {
        await db.close();
      }
    },
  );

  it("supports empty tables and fails safely when reapplied", async () => {
    const db = await fixture();
    try {
      await db.exec(upgrade);
      await expect(db.exec(upgrade)).rejects.toThrow();
      await db.exec("ROLLBACK");
      expect((await db.query(`SELECT * FROM "AgentMailBinding"`)).rows).toEqual([]);
      await db.query(
        `INSERT INTO "AgentMailBinding" ("workspaceId", "mailboxId") VALUES ('workspace-a', $1)`,
        [mailboxA],
      );
    } finally {
      await db.close();
    }
  });
});
