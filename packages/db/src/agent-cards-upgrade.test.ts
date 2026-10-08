import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const upgrade = readFileSync(
  new URL("../prisma/upgrades/agent-cards.sql", import.meta.url),
  "utf8",
);

describe("Agentcard binding upgrade", () => {
  it("preserves bot records, separates modes and enforces unique card assignments", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE "User" ("id" TEXT PRIMARY KEY);
        CREATE TABLE "Bot" ("id" TEXT PRIMARY KEY);
        INSERT INTO "User" VALUES ('owner-a');
        INSERT INTO "Bot" VALUES ('bot-a');
      `);
      await db.exec(upgrade);
      await db.exec(`
        INSERT INTO "AgentCardAccount" VALUES
          ('binding-a', 'owner-a', 'org-a', TRUE, 'holder-a', NULL, 'completed', '2026-01-01', '2026-01-01'),
          ('binding-b', 'owner-a', 'org-a', FALSE, 'holder-b', NULL, 'completed', '2026-01-01', '2026-01-01');
        INSERT INTO "AgentCardRecord" VALUES
          ('intent-a', 'binding-a', 'card-a', 'bot-a', 'multi_use', 'fake-hash', '2026-01-01', '2026-01-01');
      `);
      await expect(
        db.exec(
          `INSERT INTO "AgentCardRecord" VALUES ('intent-b', 'binding-a', 'card-a', 'bot-a', 'multi_use', 'fake-hash', '2026-01-01', '2026-01-01')`,
        ),
      ).rejects.toThrow();
      await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
      expect(
        (await db.query(`SELECT "providerCardId", "assignedBotId" FROM "AgentCardRecord"`)).rows,
      ).toEqual([{ providerCardId: "card-a", assignedBotId: null }]);
      await db.exec(`DELETE FROM "User" WHERE "id" = 'owner-a'`);
      expect((await db.query(`SELECT * FROM "AgentCardRecord"`)).rows).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
