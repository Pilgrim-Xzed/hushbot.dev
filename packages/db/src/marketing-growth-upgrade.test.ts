import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const GROWTH = "20261014000000_marketing_growth";
const upgrade = readFileSync(
  new URL("../prisma/upgrades/marketing-growth.sql", import.meta.url),
  "utf8",
);
const migration = readFileSync(
  new URL(`../prisma/migrations/${GROWTH}/migration.sql`, import.meta.url),
  "utf8",
);
const databases: PGlite[] = [];
const AT = "2026-10-12 12:00:00";

const AUTOPILOT_COLUMNS = ["plan", "review"];
const ITEM_COLUMNS = ["fix"];
const MEASURE_COLUMNS = ["botId", "day", "clicks", "impressions", "sessions"];
const TABLES = ["MarketingAutopilot", "MarketingItem", "MarketingMeasure"];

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

/** One day of a bot's own site figures (fictional counts). */
function measure(day: string, over: Record<string, Value> = {}) {
  return insert("MarketingMeasure", {
    botId: "bot-a",
    day,
    clicks: 12,
    impressions: 340,
    sessions: 56,
    ...over,
  });
}

/** A database as every migration before the growth loop left it, with fake settings and items. */
async function beforeGrowth(): Promise<PGlite> {
  const db = new PGlite();
  databases.push(db);
  const migrations = new URL("../prisma/migrations/", import.meta.url);
  const names = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < GROWTH)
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
  await db.exec(
    insert("MarketingAutopilot", {
      botId: "bot-a",
      pausedAt: AT,
      quietFrom: 1320,
      quietTo: 420,
      discloseAi: "true",
      version: 4,
      createdAt: AT,
      updatedAt: AT,
    }),
  );
  await db.exec(item("item-proposed", { needs: "first_post" }));
  await db.exec(
    item("item-published", {
      status: "published",
      remoteId: "1840000000000000001",
      publishedAt: AT,
      approvedAt: AT,
      chargedMillicents: 1500,
      remoteParts: JSON.stringify(["1840000000000000002"]),
    }),
  );
  await db.exec(
    item("item-fix", {
      kind: "fix",
      channel: "site",
      path: "handoff",
      status: "waiting",
      destinationId: null,
      url: "https://example.com/pricing",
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

const SCRIPTS = [
  ["upgrade script", upgrade],
  ["migration", migration],
] as const;

describe("marketing growth database upgrade", () => {
  it.each(SCRIPTS)(
    "keeps every settings row and item as it was, the new columns empty (%s)",
    async (_name, sql) => {
      const db = await beforeGrowth();
      const settings = `SELECT * FROM "MarketingAutopilot" ORDER BY "botId"`;
      const items = `SELECT * FROM "MarketingItem" ORDER BY "id"`;
      const settingsBefore = (await db.query<Record<string, unknown>>(settings)).rows;
      const itemsBefore = (await db.query<Record<string, unknown>>(items)).rows;
      const autopilotColumns = await columnsOf(db, "MarketingAutopilot");
      const itemColumns = await columnsOf(db, "MarketingItem");
      expect(await columnsOf(db, "MarketingMeasure")).toEqual([]);
      await db.exec(sql);
      expect(await columnsOf(db, "MarketingAutopilot")).toEqual([
        ...autopilotColumns,
        ...AUTOPILOT_COLUMNS,
      ]);
      expect(await columnsOf(db, "MarketingItem")).toEqual([...itemColumns, ...ITEM_COLUMNS]);
      expect(await columnsOf(db, "MarketingMeasure")).toEqual(MEASURE_COLUMNS);
      const without = (added: string[]) => (row: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(row).filter(([name]) => !added.includes(name)));
      const settingsAfter = (await db.query<Record<string, unknown>>(settings)).rows;
      const itemsAfter = (await db.query<Record<string, unknown>>(items)).rows;
      expect(settingsAfter.map(without(AUTOPILOT_COLUMNS))).toEqual(settingsBefore);
      expect(itemsAfter.map(without(ITEM_COLUMNS))).toEqual(itemsBefore);
      for (const row of settingsAfter) expect([row.plan, row.review]).toEqual([null, null]);
      for (const row of itemsAfter) expect(row.fix).toBeNull();
      expect((await db.query(`SELECT * FROM "MarketingMeasure"`)).rows).toEqual([]);
      // The primary key is the only index: a bot's days are read and pruned by (botId, day).
      const indexes = await db.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'MarketingMeasure'`,
      );
      expect(indexes.rows.map((row) => row.indexname)).toEqual(["MarketingMeasure_pkey"]);
    },
  );

  it.each(SCRIPTS)(
    "stores the plan, review and fix as any JSON, read and checked by the app (%s)",
    async (_name, sql) => {
      const db = await beforeGrowth();
      await db.exec(sql);
      const plan = JSON.stringify({ weekOf: "2026-10-12", cadence: { x: 14 }, topics: ["Setup"] });
      await db.query(
        `UPDATE "MarketingAutopilot" SET "plan" = $1::jsonb, "review" = '"Not a review"'::jsonb
         WHERE "botId" = 'bot-a'`,
        [plan],
      );
      const fix = JSON.stringify({
        kind: "title",
        before: "Example Co",
        after: "Example Co: invoices",
      });
      await db.query(`UPDATE "MarketingItem" SET "fix" = $1::jsonb WHERE "id" = 'item-fix'`, [fix]);
      expect((await db.query(`SELECT "plan", "review" FROM "MarketingAutopilot"`)).rows).toEqual([
        { plan: JSON.parse(plan), review: "Not a review" },
      ]);
      expect(
        (await db.query(`SELECT "fix" FROM "MarketingItem" WHERE "id" = 'item-fix'`)).rows,
      ).toEqual([{ fix: JSON.parse(fix) }]);
    },
  );

  it.each(SCRIPTS)(
    "keeps one row per bot and day, with a day key and whole counts, gone with its bot (%s)",
    async (_name, sql) => {
      const db = await beforeGrowth();
      await expect(db.exec(measure("2026-10-12"))).rejects.toThrow();
      await db.exec(sql);
      await db.exec(measure("2026-10-12"));
      await db.exec(measure("2026-10-11", { clicks: 0, impressions: 0, sessions: 0 }));
      await db.exec(measure("2026-10-12", { botId: "bot-b" }));
      // A figure no property read is NULL, never 0 (R20): Search Console alone reads no sessions.
      await db.exec(measure("2026-10-10", { sessions: null }));
      expect(
        (
          await db.query(
            `SELECT "clicks", "sessions" FROM "MarketingMeasure" WHERE "day" = '2026-10-10'`,
          )
        ).rows,
      ).toEqual([{ clicks: 12, sessions: null }]);
      for (const bad of [
        measure("2026-10-12"),
        measure("2026-10-13", { botId: "bot-missing" }),
        measure("12 Oct"),
        measure("2026-10-13T00:00"),
        measure("2026-1-13"),
        measure("2026-10-13", { clicks: -1 }),
        measure("2026-10-13", { impressions: -1 }),
        measure("2026-10-13", { sessions: -1 }),
        measure("2026-10-13", { sessions: 2_147_483_648 }),
      ]) {
        await expect(db.exec(bad)).rejects.toThrow();
      }
      expect(
        (await db.query(`SELECT "botId", "day" FROM "MarketingMeasure" ORDER BY "botId", "day"`))
          .rows,
      ).toEqual([
        { botId: "bot-a", day: "2026-10-10" },
        { botId: "bot-a", day: "2026-10-11" },
        { botId: "bot-a", day: "2026-10-12" },
        { botId: "bot-b", day: "2026-10-12" },
      ]);
      await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
      expect((await db.query(`SELECT "botId", "day" FROM "MarketingMeasure"`)).rows).toEqual([
        { botId: "bot-b", day: "2026-10-12" },
      ]);
    },
  );

  it("builds the same columns, indexes and constraints from either script", async () => {
    const [fromUpgrade, fromMigration] = await Promise.all([beforeGrowth(), beforeGrowth()]);
    await fromUpgrade.exec(upgrade);
    await fromMigration.exec(migration);
    const shape = await describeTables(fromUpgrade);
    expect(shape).toEqual(await describeTables(fromMigration));
    expect(
      shape.constraints
        .map((row) => row.conname)
        .filter((name) => name.startsWith("MarketingMeasure")),
    ).toEqual([
      "MarketingMeasure_botId_fkey",
      "MarketingMeasure_counts_check",
      "MarketingMeasure_day_check",
      "MarketingMeasure_pkey",
    ]);
  });

  it("adds no column that could name or locate a person", () => {
    const added = [...AUTOPILOT_COLUMNS, ...ITEM_COLUMNS, ...MEASURE_COLUMNS];
    for (const name of added) {
      expect(name).not.toMatch(/handle|user|name|email|phone|ip|origin|url|query|visitor/i);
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
    const db = await beforeGrowth();
    await db.exec(upgrade);
    const plan = JSON.stringify({ weekOf: "2026-10-12", cadence: { x: 14 }, topics: ["Setup"] });
    await db.query(`UPDATE "MarketingAutopilot" SET "plan" = $1::jsonb WHERE "botId" = 'bot-a'`, [
      plan,
    ]);
    await db.exec(measure("2026-10-12"));
    await expect(db.exec(upgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect((await db.query(`SELECT "plan", "version" FROM "MarketingAutopilot"`)).rows).toEqual([
      { plan: JSON.parse(plan), version: 4 },
    ]);
    expect((await db.query(`SELECT "day", "clicks" FROM "MarketingMeasure"`)).rows).toEqual([
      { day: "2026-10-12", clicks: 12 },
    ]);
    expect(await columnsOf(db, "MarketingItem")).toContain("fix");
  });
});
