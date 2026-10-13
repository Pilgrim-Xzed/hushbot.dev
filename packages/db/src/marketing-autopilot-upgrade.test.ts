import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { ITEM_NEEDS, PAUSE_REASONS } from "@hush/contracts";
import { afterEach, describe, expect, it } from "vitest";

const AUTOPILOT = "20261013000000_marketing_autopilot";
const upgrade = readFileSync(
  new URL("../prisma/upgrades/marketing-autopilot.sql", import.meta.url),
  "utf8",
);
const migration = readFileSync(
  new URL(`../prisma/migrations/${AUTOPILOT}/migration.sql`, import.meta.url),
  "utf8",
);
const databases: PGlite[] = [];
const AT = "2026-10-12 12:00:00";

const GRANT_COLUMNS = [
  "holdMinutes",
  "minGapMinutes",
  "feeCapMillicents",
  "pausedAt",
  "pauseReason",
  "consentVersion",
];
const ITEM_COLUMNS = ["needs", "stoppedAt", "takenDownAt", "chargedMillicents", "remoteParts"];
const TABLES = ["StandingGrant", "MarketingItem", "MarketingAutopilot"];

type Value = string | number | null;

function insert(table: string, columns: Record<string, Value>): string {
  const names = Object.keys(columns)
    .map((name) => `"${name}"`)
    .join(", ");
  const values = Object.values(columns)
    .map((value) => (value === null ? "NULL" : typeof value === "number" ? value : `'${value}'`))
    .join(", ");
  return `INSERT INTO "${table}" (${names}) VALUES (${values})`;
}

/** A card grant by default; `over` makes it a mandate. */
function grant(id: string, over: Record<string, Value> = {}) {
  return insert("StandingGrant", {
    id,
    botId: "bot-a",
    scope: "cms_drafts",
    destinationId: "conn-a:blog",
    cap: 5,
    expiresAt: "2026-11-11 12:00:00",
    createdAt: AT,
    ...over,
  });
}

/** An X autopilot mandate with every field it needs. */
function mandate(id: string, over: Record<string, Value> = {}) {
  return grant(id, {
    scope: "x_posts",
    destinationId: "conn-x:me",
    cap: 2,
    holdMinutes: 120,
    minGapMinutes: 180,
    feeCapMillicents: 500_000,
    consentVersion: 1,
    ...over,
  });
}

function item(id: string, over: Record<string, Value> = {}) {
  return insert("MarketingItem", {
    id,
    botId: "bot-a",
    kind: "post",
    channel: "x",
    status: "proposed",
    path: "api",
    destinationId: "conn-x:me",
    title: "Fictional title",
    body: "Fictional body from Example Co.",
    bodyHash: "a".repeat(64),
    version: 1,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  });
}

/** A database as every migration before autopilot left it, with fake grants and items. */
async function beforeAutopilot(): Promise<PGlite> {
  const db = new PGlite();
  databases.push(db);
  const migrations = new URL("../prisma/migrations/", import.meta.url);
  const names = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < AUTOPILOT)
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    await db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8"));
  }
  await db.exec(`
    INSERT INTO "User" ("id", "accountHash", "createdAt") VALUES ('owner-a', 'hash-a', now());
    INSERT INTO "Bot" ("id", "userId", "name", "createdAt") VALUES
      ('bot-a', 'owner-a', 'Bot A', now()), ('bot-b', 'owner-a', 'Bot B', now());
  `);
  await db.exec(grant("grant-drafts"));
  await db.exec(grant("grant-prs", { scope: "repo_prs", destinationId: "conn-g:repo" }));
  await db.exec(grant("grant-revoked", { revokedAt: "2026-10-13 00:00:00" }));
  await db.exec(item("item-proposed"));
  await db.exec(
    item("item-published", {
      status: "published",
      remoteId: "1840000000000000001",
      publishedAt: AT,
      approvedAt: AT,
      chargedCents: 2,
    }),
  );
  await db.exec(
    item("item-draft", {
      kind: "article",
      channel: "cms",
      status: "draft",
      destinationId: "conn-a:blog",
      grantId: "grant-drafts",
    }),
  );
  return db;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

/** The shape of the tables the upgrade touches, so the two hand-written scripts can be compared. */
async function describeTables(db: PGlite) {
  const list = TABLES.map((name) => `'${name}'`).join(", ");
  const columns = await db.query(
    `SELECT table_name, column_name, data_type, is_nullable, column_default
     FROM information_schema.columns WHERE table_name IN (${list})
     ORDER BY table_name, ordinal_position`,
  );
  const indexes = await db.query(
    `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE tablename IN (${list})
     ORDER BY tablename, indexname`,
  );
  const constraints = await db.query<{ conname: string }>(
    `SELECT conrelid::regclass::text AS "table", conname, pg_get_constraintdef(oid) AS definition
     FROM pg_constraint WHERE conrelid::regclass::text IN (${TABLES.map((name) => `'"${name}"'`).join(", ")})
     ORDER BY 1, 2`,
  );
  return { columns: columns.rows, indexes: indexes.rows, constraints: constraints.rows };
}

async function columnsOf(db: PGlite, table: string): Promise<string[]> {
  const found = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1
     ORDER BY ordinal_position`,
    [table],
  );
  return found.rows.map((row) => row.column_name);
}

describe("marketing autopilot database upgrade", () => {
  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])("keeps every grant and item as it was, the new columns empty (%s)", async (_name, sql) => {
    const db = await beforeAutopilot();
    const grants = `SELECT * FROM "StandingGrant" ORDER BY "id"`;
    const items = `SELECT * FROM "MarketingItem" ORDER BY "id"`;
    const grantsBefore = (await db.query<Record<string, unknown>>(grants)).rows;
    const itemsBefore = (await db.query<Record<string, unknown>>(items)).rows;
    const grantColumns = await columnsOf(db, "StandingGrant");
    const itemColumns = await columnsOf(db, "MarketingItem");
    await db.exec(sql);
    expect(await columnsOf(db, "StandingGrant")).toEqual([...grantColumns, ...GRANT_COLUMNS]);
    expect(await columnsOf(db, "MarketingItem")).toEqual([...itemColumns, ...ITEM_COLUMNS]);
    const without = (added: string[]) => (row: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(row).filter(([name]) => !added.includes(name)));
    const grantsAfter = (await db.query<Record<string, unknown>>(grants)).rows;
    const itemsAfter = (await db.query<Record<string, unknown>>(items)).rows;
    expect(grantsAfter.map(without(GRANT_COLUMNS))).toEqual(grantsBefore);
    expect(itemsAfter.map(without(ITEM_COLUMNS))).toEqual(itemsBefore);
    for (const row of grantsAfter)
      expect(GRANT_COLUMNS.map((name) => row[name])).toEqual(GRANT_COLUMNS.map(() => null));
    for (const row of itemsAfter)
      expect(ITEM_COLUMNS.map((name) => row[name])).toEqual(ITEM_COLUMNS.map(() => null));
    expect((await db.query(`SELECT * FROM "MarketingAutopilot"`)).rows).toEqual([]);
    // No index for the new columns: the ledger scan's nextCheckAt already covers them.
    const indexes = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename IN ('StandingGrant', 'MarketingAutopilot')
         ORDER BY indexname`,
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      "MarketingAutopilot_pkey",
      "StandingGrant_botId_createdAt_idx",
      "StandingGrant_botId_destinationId_idx",
      "StandingGrant_pkey",
    ]);
  });

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])(
    "takes both autopilot scopes, and keeps a mandate's fields to mandates (%s)",
    async (_name, sql) => {
      const db = await beforeAutopilot();
      await expect(db.exec(mandate("mandate-early"))).rejects.toThrow();
      await db.exec(sql);
      await db.exec(mandate("mandate-x"));
      await db.exec(
        mandate("mandate-cms", {
          scope: "cms_publish",
          destinationId: "conn-a:blog",
          cap: 1,
          feeCapMillicents: null,
          pausedAt: AT,
          pauseReason: "removed",
        }),
      );
      for (const [index, reason] of PAUSE_REASONS.entries()) {
        await db.exec(mandate(`mandate-${index}`, { pausedAt: AT, pauseReason: reason }));
      }
      for (const bad of [
        grant("bad", { scope: "linkedin_posts" }),
        grant("bad", { holdMinutes: 120 }),
        grant("bad", { consentVersion: 1 }),
        grant("bad", { pausedAt: AT }),
        grant("bad", { pauseReason: "spend" }),
        mandate("bad", { feeCapMillicents: null }),
        mandate("bad", { scope: "cms_publish" }),
        // A missing hold, gap or consent fails rather than passing as unknown.
        mandate("bad", { holdMinutes: null }),
        mandate("bad", { minGapMinutes: null }),
        mandate("bad", { consentVersion: null }),
        mandate("bad", { consentVersion: 0 }),
        mandate("bad", { holdMinutes: 10081 }),
        mandate("bad", { minGapMinutes: -1 }),
        mandate("bad", { feeCapMillicents: -1 }),
        mandate("bad", { pauseReason: "tired" }),
        mandate("bad", { expiresAt: "2026-11-11 12:00:01" }),
      ]) {
        await expect(db.exec(bad)).rejects.toThrow();
      }
      expect(
        (await db.query(`SELECT count(*)::int AS "n" FROM "StandingGrant" WHERE "id" = 'bad'`))
          .rows,
      ).toEqual([{ n: 0 }]);
    },
  );

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])(
    "keeps a hold code to proposed items, reply ids to X, and charges positive (%s)",
    async (_name, sql) => {
      const db = await beforeAutopilot();
      await db.exec(sql);
      for (const needs of ITEM_NEEDS) await db.exec(item(`item-${needs}`, { needs }));
      await db.exec(
        item("item-thread", {
          status: "removed",
          remoteParts: JSON.stringify(["2", "3", "4", "5", "6"]),
          chargedMillicents: 9000,
          stoppedAt: AT,
          takenDownAt: AT,
        }),
      );
      for (const bad of [
        item("bad", { status: "scheduled", needs: "stopped" }),
        item("bad", { needs: "no_mandate" }),
        item("bad", { needs: "by_hand" }),
        item("bad", { remoteParts: JSON.stringify(["2", "3", "4", "5", "6", "7"]) }),
        item("bad", { remoteParts: JSON.stringify({ head: "1" }) }),
        item("bad", { remoteParts: "null" }),
        item("bad", { channel: "linkedin", remoteParts: "[]" }),
        item("bad", { chargedMillicents: -1 }),
      ]) {
        await expect(db.exec(bad)).rejects.toThrow();
      }
      // Moving a held item off proposed without dropping the hold is refused.
      await expect(
        db.exec(`UPDATE "MarketingItem" SET "status" = 'scheduled' WHERE "id" = 'item-paused'`),
      ).rejects.toThrow();
      expect(
        (await db.query(`SELECT count(*)::int AS "n" FROM "MarketingItem" WHERE "id" = 'bad'`))
          .rows,
      ).toEqual([{ n: 0 }]);
    },
  );

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])(
    "adds one settings row per bot with the owner's defaults, gone with its bot (%s)",
    async (_name, sql) => {
      const db = await beforeAutopilot();
      await db.exec(sql);
      const settings = (botId: string, over: Record<string, Value> = {}) =>
        insert("MarketingAutopilot", {
          botId,
          version: 1,
          createdAt: AT,
          updatedAt: AT,
          ...over,
        });
      await db.exec(settings("bot-a"));
      for (const bad of [
        settings("bot-a"),
        settings("bot-missing"),
        settings("bot-b", { quietFrom: 1440 }),
        settings("bot-b", { quietTo: -1 }),
        insert("MarketingAutopilot", { botId: "bot-b", createdAt: AT, updatedAt: AT }),
      ]) {
        await expect(db.exec(bad)).rejects.toThrow();
      }
      await db.exec(settings("bot-b", { quietFrom: 0, quietTo: 1439, discloseAi: "true" }));
      expect(
        (
          await db.query(
            `SELECT "botId", "pausedAt", "quietFrom", "quietTo", "discloseAi"
             FROM "MarketingAutopilot" ORDER BY "botId"`,
          )
        ).rows,
      ).toEqual([
        { botId: "bot-a", pausedAt: null, quietFrom: 1260, quietTo: 480, discloseAi: false },
        { botId: "bot-b", pausedAt: null, quietFrom: 0, quietTo: 1439, discloseAi: true },
      ]);
      await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
      expect((await db.query(`SELECT "botId" FROM "MarketingAutopilot"`)).rows).toEqual([
        { botId: "bot-b" },
      ]);
    },
  );

  it("builds the same columns, indexes and constraints from either script", async () => {
    const [fromUpgrade, fromMigration] = await Promise.all([beforeAutopilot(), beforeAutopilot()]);
    await fromUpgrade.exec(upgrade);
    await fromMigration.exec(migration);
    const shape = await describeTables(fromUpgrade);
    expect(shape).toEqual(await describeTables(fromMigration));
    expect(shape.constraints.map((row) => row.conname)).toEqual(
      expect.arrayContaining([
        "MarketingAutopilot_botId_fkey",
        "MarketingAutopilot_pkey",
        "MarketingAutopilot_quiet_check",
        "MarketingItem_autopilot_check",
        "MarketingItem_needs_check",
        "StandingGrant_autopilot_check",
        "StandingGrant_pauseReason_check",
        "StandingGrant_scope_check",
      ]),
    );
  });

  it("lists exactly the item hold codes and pause reasons the contracts do", () => {
    const quoted = (codes: readonly string[]) => codes.map((code) => `'${code}'`).join(", ");
    for (const sql of [upgrade, migration]) {
      expect(sql).toContain(`"needs" IN (${quoted(ITEM_NEEDS)})`);
      expect(sql).toContain(`"pauseReason" IN (${quoted(PAUSE_REASONS)})`);
    }
  });

  it("runs once in a transaction that gives up on a lock after ten seconds", () => {
    const statements = upgrade
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("--"));
    expect(statements[0]).toBe("BEGIN;");
    expect(statements[1]).toBe("SET LOCAL lock_timeout = '10s';");
    expect(statements.at(-1)).toBe("COMMIT;");
  });

  it("runs once: a second run fails and rolls back without touching stored rows", async () => {
    const db = await beforeAutopilot();
    await db.exec(upgrade);
    await db.exec(mandate("mandate-x", { pausedAt: AT, pauseReason: "spend" }));
    await db.exec(`UPDATE "MarketingItem" SET "needs" = 'stopped' WHERE "id" = 'item-proposed'`);
    await db.exec(
      `INSERT INTO "MarketingAutopilot" ("botId", "version", "createdAt", "updatedAt")
       VALUES ('bot-a', 3, '${AT}', '${AT}')`,
    );
    await expect(db.exec(upgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect(
      (await db.query(`SELECT "id", "pauseReason" FROM "StandingGrant" WHERE "id" = 'mandate-x'`))
        .rows,
    ).toEqual([{ id: "mandate-x", pauseReason: "spend" }]);
    expect(
      (await db.query(`SELECT "needs" FROM "MarketingItem" WHERE "id" = 'item-proposed'`)).rows,
    ).toEqual([{ needs: "stopped" }]);
    expect((await db.query(`SELECT "version" FROM "MarketingAutopilot"`)).rows).toEqual([
      { version: 3 },
    ]);
    // The scope check the failed run dropped and re-added is still the four-scope one.
    await expect(db.exec(grant("bad", { scope: "linkedin_posts" }))).rejects.toThrow();
  });
});
