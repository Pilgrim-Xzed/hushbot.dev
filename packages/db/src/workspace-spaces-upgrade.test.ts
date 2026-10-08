import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const upgrade = readFileSync(
  new URL("../prisma/upgrades/workspace-spaces.sql", import.meta.url),
  "utf8",
);

// The legacy ownership edges and columns, including their actual Prisma names.
// No server, network, credentials, or real user content is involved.
const legacySchema = `
  CREATE TABLE "User" ("id" TEXT PRIMARY KEY);
  CREATE TABLE "Team" (
    "id" TEXT PRIMARY KEY,
    "ownerId" TEXT NOT NULL UNIQUE REFERENCES "User"("id") ON DELETE CASCADE
  );
  CREATE TABLE "Bot" (
    "id" TEXT PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE
  );
  CREATE TABLE "Space" (
    "id" TEXT PRIMARY KEY,
    "botId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Space_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id")
      ON DELETE CASCADE ON UPDATE CASCADE
  );
  CREATE INDEX "Space_botId_createdAt_idx" ON "Space"("botId", "createdAt");
  CREATE TABLE "Page" (
    "id" TEXT PRIMARY KEY,
    "botId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "parentId" TEXT,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Page_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Page_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Page_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Page"("id")
      ON DELETE CASCADE ON UPDATE CASCADE
  );
  CREATE INDEX "Page_spaceId_parentId_position_idx" ON "Page"("spaceId", "parentId", "position");
  CREATE INDEX "Page_botId_updatedAt_idx" ON "Page"("botId", "updatedAt");
`;

const fixtures = `
  INSERT INTO "User" VALUES ('owner-a'), ('owner-b');
  INSERT INTO "Team" VALUES ('team-a', 'owner-a'), ('team-b', 'owner-b');
  INSERT INTO "Bot" VALUES ('bot-a', 'owner-a'), ('bot-b', 'owner-a'), ('bot-c', 'owner-b');
  INSERT INTO "Space" VALUES
    ('space-a', 'bot-a', 'Fake notes', '2026-01-01', '2026-02-01'),
    ('space-b', 'bot-b', 'Fake notes', '2026-01-02', '2026-02-02'),
    ('space-c', 'bot-c', 'Fake other notes', '2026-01-03', '2026-02-03');
  INSERT INTO "Page" VALUES
    ('page-a', 'bot-a', 'space-a', NULL, 'Fake root', '# Fake body', 3, 7, 'owner', '2026-01-01', '2026-02-01'),
    ('page-child', 'bot-a', 'space-a', 'page-a', 'Fake child', 'Fake nested body', 9, 4, 'bot', '2026-01-02', '2026-02-02'),
    ('page-b', 'bot-b', 'space-b', NULL, 'Fake second root', 'Fake second body', 0, 2, 'bot', '2026-01-03', '2026-02-03'),
    ('page-c', 'bot-c', 'space-c', NULL, 'Fake other root', 'Fake other body', 0, 1, 'owner', '2026-01-04', '2026-02-04');
`;

const databases: PGlite[] = [];

async function database(seed = true) {
  const db = new PGlite();
  databases.push(db);
  await db.exec(legacySchema);
  if (seed) await db.exec(fixtures);
  return db;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

async function rows(db: PGlite, table: "Space" | "Page") {
  return (await db.query<Record<string, unknown>>(`SELECT * FROM "${table}" ORDER BY "id"`)).rows;
}

async function columns(db: PGlite, table: "Space" | "Page") {
  const result = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
    [table],
  );
  return result.rows.map((row) => row.column_name);
}

describe("workspace spaces database upgrade", () => {
  it("keeps every document field and tree while merging an owner's bot spaces into their team", async () => {
    const db = await database();
    const oldSpaces = await rows(db, "Space");
    const oldPages = await rows(db, "Page");

    await db.exec(upgrade);

    const workspaceRows = (before: Record<string, unknown>[]) =>
      before.map(({ botId, ...row }) => ({
        ...row,
        teamId: botId === "bot-c" ? "team-b" : "team-a",
      }));
    expect(await rows(db, "Space")).toEqual(workspaceRows(oldSpaces));
    expect(await rows(db, "Page")).toEqual(workspaceRows(oldPages));
    expect(await columns(db, "Space")).not.toContain("botId");
    expect(await columns(db, "Page")).not.toContain("botId");

    // Removing either old bot must no longer remove the owner's documents.
    await db.exec(`DELETE FROM "Bot" WHERE "userId" = 'owner-a'`);
    expect(await rows(db, "Space")).toEqual(workspaceRows(oldSpaces));
    expect(await rows(db, "Page")).toEqual(workspaceRows(oldPages));

    // Workspace deletion still cascades, without touching another owner's data.
    await db.exec(`DELETE FROM "Team" WHERE "id" = 'team-a'`);
    expect((await rows(db, "Space")).map((row) => row.id)).toEqual(["space-c"]);
    expect((await rows(db, "Page")).map((row) => row.id)).toEqual(["page-c"]);
  });

  it("retains parent and space cascades after moving ownership", async () => {
    const db = await database();
    await db.exec(upgrade);
    await db.exec(`DELETE FROM "Page" WHERE "id" = 'page-a'`);
    expect((await rows(db, "Page")).map((row) => row.id)).toEqual(["page-b", "page-c"]);
    await db.exec(`DELETE FROM "Space" WHERE "id" = 'space-b'`);
    expect((await rows(db, "Page")).map((row) => row.id)).toEqual(["page-c"]);
  });

  it("upgrades an empty legacy database", async () => {
    const db = await database(false);
    await db.exec(upgrade);
    expect(await columns(db, "Space")).toContain("teamId");
    expect(await columns(db, "Page")).toContain("teamId");
    expect(await rows(db, "Page")).toEqual([]);
  });

  it("rolls back without an owned team and can retry after the missing team is restored", async () => {
    const db = await database();
    await db.exec(`DELETE FROM "Team" WHERE "id" = 'team-a'`);
    const oldSpaces = await rows(db, "Space");
    const oldPages = await rows(db, "Page");

    await expect(db.exec(upgrade)).rejects.toThrow(
      "Workspace spaces upgrade requires an owned team for every legacy space",
    );
    await db.exec("ROLLBACK");
    expect(await rows(db, "Space")).toEqual(oldSpaces);
    expect(await rows(db, "Page")).toEqual(oldPages);
    expect(await columns(db, "Space")).not.toContain("teamId");

    await db.exec(`INSERT INTO "Team" VALUES ('team-a', 'owner-a')`);
    await db.exec(upgrade);
    expect((await rows(db, "Space")).map((row) => row.teamId)).toEqual([
      "team-a",
      "team-a",
      "team-b",
    ]);
  });

  it.each([
    [
      `UPDATE "Page" SET "botId" = 'bot-c' WHERE "id" = 'page-a'`,
      "Workspace spaces upgrade requires consistent legacy page ownership",
    ],
    [
      `UPDATE "Page" SET "parentId" = 'page-c' WHERE "id" = 'page-child'`,
      "Workspace spaces upgrade requires parents within the same space",
    ],
  ])(
    "rejects inconsistent legacy relationships without changing data: %s",
    async (change, error) => {
      const db = await database();
      await db.exec(change);
      const before = await rows(db, "Page");
      await expect(db.exec(upgrade)).rejects.toThrow(error);
      await db.exec("ROLLBACK");
      expect(await rows(db, "Page")).toEqual(before);
      expect(await columns(db, "Page")).not.toContain("teamId");
    },
  );

  it("rolls back new columns and backfilled rows if a later schema statement fails", async () => {
    const db = await database();
    // An unexpected local index name simulates drift detected after the UPDATEs.
    await db.exec(`CREATE INDEX "Page_teamId_updatedAt_idx" ON "Page"("updatedAt")`);
    const oldSpaces = await rows(db, "Space");
    const oldPages = await rows(db, "Page");
    await expect(db.exec(upgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect(await rows(db, "Space")).toEqual(oldSpaces);
    expect(await rows(db, "Page")).toEqual(oldPages);
    expect(await columns(db, "Space")).not.toContain("teamId");
    expect(await columns(db, "Page")).not.toContain("teamId");

    // The old cascade still works: the partial DDL did not leave a mixed schema.
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect((await rows(db, "Space")).map((row) => row.id)).toEqual(["space-b", "space-c"]);
    expect((await rows(db, "Page")).map((row) => row.id)).toEqual(["page-b", "page-c"]);
  });

  it("fails a second application without changing migrated documents", async () => {
    const db = await database();
    await db.exec(upgrade);
    const before = await rows(db, "Page");
    await expect(db.exec(upgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect(await rows(db, "Page")).toEqual(before);
  });
});
