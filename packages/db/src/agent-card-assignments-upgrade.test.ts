import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const initial = readFileSync(
  new URL("../prisma/upgrades/agent-cards.sql", import.meta.url),
  "utf8",
);
const upgrade = readFileSync(
  new URL("../prisma/upgrades/agent-card-assignments.sql", import.meta.url),
  "utf8",
);

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE "User" ("id" TEXT PRIMARY KEY);
    CREATE TABLE "Bot" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "parentBotId" TEXT);
    INSERT INTO "User" VALUES ('owner-a'), ('owner-b');
    INSERT INTO "Bot" VALUES ('bot-a', 'owner-a', NULL), ('bot-a2', 'owner-a', NULL),
      ('bot-b', 'owner-b', NULL), ('task-a', 'owner-a', 'bot-a');
  `);
  await db.exec(initial);
  await db.exec(`
    INSERT INTO "AgentCardAccount" VALUES
      ('account-a', 'owner-a', 'org-a', TRUE, 'holder-a', NULL, 'completed', '2026-01-01', '2026-01-01');
    INSERT INTO "AgentCardRecord" VALUES
      ('issued-a', 'account-a', 'card-a', 'bot-a', 'multi_use', 'issued-intent-hash', '2026-01-01', '2026-01-02'),
      ('workspace-card', 'account-a', 'card-b', NULL, 'multi_use', 'workspace-intent-hash', '2026-01-01', '2026-01-02'),
      ('pending-intent', 'account-a', NULL, 'bot-a', 'single_use', 'pending-intent-hash', '2026-01-01', '2026-01-02');
  `);
  return db;
}

describe("shared card assignment upgrade", () => {
  it("preserves issuance records and supports many bots per card without duplicating budgets", async () => {
    const db = await fixture();
    try {
      const before = (
        await db.query<Record<string, unknown>>(`SELECT * FROM "AgentCardRecord" ORDER BY "id"`)
      ).rows;
      await db.exec(upgrade);
      expect((await db.query(`SELECT * FROM "AgentCardRecord" ORDER BY "id"`)).rows).toEqual(
        before.map(({ assignedBotId: _assignedBotId, ...record }) => record),
      );
      expect(
        (await db.query(`SELECT * FROM "AgentCardAssignment" ORDER BY "cardRecordId"`)).rows,
      ).toEqual([
        { cardRecordId: "issued-a", botId: "bot-a" },
        { cardRecordId: "pending-intent", botId: "bot-a" },
      ]);
      await db.exec(
        `INSERT INTO "AgentCardAssignment" VALUES ('issued-a', 'bot-a2'), ('workspace-card', 'bot-a2')`,
      );
      await expect(
        db.exec(`INSERT INTO "AgentCardAssignment" VALUES ('issued-a', 'bot-a2')`),
      ).rejects.toThrow();
      await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
      expect((await db.query(`SELECT "id" FROM "AgentCardRecord"`)).rows).toHaveLength(3);
      expect(
        (await db.query(`SELECT * FROM "AgentCardAssignment" ORDER BY "cardRecordId"`)).rows,
      ).toEqual([
        { cardRecordId: "issued-a", botId: "bot-a2" },
        { cardRecordId: "workspace-card", botId: "bot-a2" },
      ]);
      await db.exec(`DELETE FROM "AgentCardRecord" WHERE "id" = 'issued-a'`);
      expect((await db.query(`SELECT * FROM "AgentCardAssignment"`)).rows).toEqual([
        { cardRecordId: "workspace-card", botId: "bot-a2" },
      ]);
      await db.exec(`DELETE FROM "User" WHERE "id" = 'owner-a'`);
      expect((await db.query(`SELECT * FROM "AgentCardAssignment"`)).rows).toEqual([]);
      expect((await db.query(`SELECT * FROM "AgentCardRecord"`)).rows).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it.each(["bot-b", "task-a"])(
    "rolls back invalid legacy assignment to %s without rewriting intents",
    async (botId) => {
      const db = await fixture();
      try {
        await db.query(
          `UPDATE "AgentCardRecord" SET "assignedBotId" = $1 WHERE "id" = 'issued-a'`,
          [botId],
        );
        const before = (await db.query(`SELECT * FROM "AgentCardRecord" ORDER BY "id"`)).rows;
        await expect(db.exec(upgrade)).rejects.toThrow("valid owned parent-bot assignments");
        await db.exec("ROLLBACK");
        expect((await db.query(`SELECT * FROM "AgentCardRecord" ORDER BY "id"`)).rows).toEqual(
          before,
        );
        expect(
          (await db.query(`SELECT to_regclass('"AgentCardAssignment"') AS table_name`)).rows,
        ).toEqual([{ table_name: null }]);
        await db.exec(
          `UPDATE "AgentCardRecord" SET "assignedBotId" = 'bot-a' WHERE "id" = 'issued-a'`,
        );
        await db.exec(upgrade);
      } finally {
        await db.close();
      }
    },
  );

  it("migrates empty tables and rejects a second run without losing the new schema", async () => {
    const db = await fixture();
    try {
      await db.exec(`DELETE FROM "AgentCardAccount"`);
      await db.exec(upgrade);
      await expect(db.exec(upgrade)).rejects.toThrow();
      await db.exec("ROLLBACK");
      expect((await db.query(`SELECT * FROM "AgentCardAssignment"`)).rows).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
