import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const upgrade = readFileSync(
  new URL("../prisma/upgrades/marketing-items.sql", import.meta.url),
  "utf8",
);
const migration = readFileSync(
  new URL("../prisma/migrations/20261011020000_marketing_items/migration.sql", import.meta.url),
  "utf8",
);
const APPROVALS = "20261012000000_marketing_item_approvals";
const approvalsUpgrade = readFileSync(
  new URL("../prisma/upgrades/marketing-item-approvals.sql", import.meta.url),
  "utf8",
);
const approvalsMigration = readFileSync(
  new URL(`../prisma/migrations/${APPROVALS}/migration.sql`, import.meta.url),
  "utf8",
);
const databases: PGlite[] = [];
const BODY_HASH = "a".repeat(64);

/** The tables the upgrade touches, as a legacy database holds them, with fake rows. */
async function database() {
  const db = new PGlite();
  databases.push(db);
  await db.exec(`
    CREATE TABLE "Bot" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL);
    CREATE TABLE "Run" (
      "id" TEXT PRIMARY KEY,
      "botId" TEXT REFERENCES "Bot"("id") ON DELETE CASCADE,
      "status" TEXT NOT NULL,
      "error" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL,
      "finishedAt" TIMESTAMP(3)
    );
    CREATE TABLE "Schedule" (
      "id" TEXT PRIMARY KEY,
      "botId" TEXT REFERENCES "Bot"("id") ON DELETE CASCADE,
      "instruction" TEXT NOT NULL,
      "enabled" BOOLEAN NOT NULL,
      "effort" TEXT NOT NULL DEFAULT 'medium'
    );
    INSERT INTO "Bot" VALUES ('bot-a', 'owner-a'), ('bot-b', 'owner-b');
    INSERT INTO "Run" VALUES
      ('run-a', 'bot-a', 'done', NULL, '2026-01-02 03:04:05', '2026-01-02 03:05:05'),
      ('run-b', 'bot-a', 'failed', 'fake error', '2026-01-02 04:04:05', '2026-01-02 04:05:05');
    INSERT INTO "Schedule" VALUES ('schedule-a', 'bot-a', 'Fictional instruction', true, 'low');
  `);
  return db;
}

function item(id: string, over: Record<string, string | null> = {}) {
  const columns = {
    id,
    botId: "bot-a",
    kind: "post",
    channel: "x",
    status: "waiting",
    path: "handoff",
    title: "Fictional title",
    body: "Fictional body",
    bodyHash: BODY_HASH,
    url: null,
    checks: "[]",
    metrics: "[]",
    version: "1",
    createdAt: "2026-01-02 03:04:05",
    updatedAt: "2026-01-02 03:04:05",
    ...over,
  };
  const names = Object.keys(columns)
    .map((name) => `"${name}"`)
    .join(", ");
  const values = Object.values(columns)
    .map((value) => (value === null ? "NULL" : `'${value}'`))
    .join(", ");
  return `INSERT INTO "MarketingItem" (${names}) VALUES (${values})`;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

const TABLES = ["MarketingItem", "Run", "Schedule"];

/** The shape of the tables the upgrade touches, so two hand-written scripts can be compared. */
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

describe("marketing items database upgrade", () => {
  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])("keeps runs and schedules, adding no counts, slot or model (%s)", async (_name, sql) => {
    const db = await database();
    await db.exec(sql);
    expect(
      (await db.query(`SELECT "id", "status", "error", "steps", "tokens" FROM "Run" ORDER BY "id"`))
        .rows,
    ).toEqual([
      { id: "run-a", status: "done", error: null, steps: null, tokens: null },
      { id: "run-b", status: "failed", error: "fake error", steps: null, tokens: null },
    ]);
    expect(
      (
        await db.query(
          `SELECT "id", "instruction", "effort", "slot", "model" FROM "Schedule" ORDER BY "id"`,
        )
      ).rows,
    ).toEqual([
      {
        id: "schedule-a",
        instruction: "Fictional instruction",
        effort: "low",
        slot: null,
        model: null,
      },
    ]);
    await db.exec(`UPDATE "Run" SET "steps" = 12, "tokens" = 0 WHERE "id" = 'run-a'`);
    await expect(db.exec(`UPDATE "Run" SET "steps" = -1 WHERE "id" = 'run-a'`)).rejects.toThrow();
    await expect(db.exec(`UPDATE "Run" SET "tokens" = -1 WHERE "id" = 'run-a'`)).rejects.toThrow();
    expect(
      (await db.query(`SELECT "steps", "tokens" FROM "Run" WHERE "id" = 'run-a'`)).rows,
    ).toEqual([{ steps: 12, tokens: 0 }]);
    await db.exec(
      `UPDATE "Schedule" SET "slot" = 'measure', "model" = 'fake-model' WHERE "id" = 'schedule-a'`,
    );
    expect(
      (await db.query(`SELECT "slot", "model" FROM "Schedule" WHERE "id" = 'schedule-a'`)).rows,
    ).toEqual([{ slot: "measure", model: "fake-model" }]);
  });

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])("adds the ledger with every item field and no handle column (%s)", async (_name, sql) => {
    const db = await database();
    await db.exec(sql);
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'MarketingItem' ORDER BY ordinal_position`,
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "id",
      "botId",
      "kind",
      "channel",
      "status",
      "path",
      "title",
      "body",
      "pageId",
      "revision",
      "bodyHash",
      "blockId",
      "rule",
      "scheduledFor",
      "remoteId",
      "url",
      "publishedAt",
      "verifiedAt",
      "checks",
      "metrics",
      "estimateCents",
      "chargedCents",
      "version",
      "nextCheckAt",
      "createdAt",
      "updatedAt",
    ]);
    const indexes = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'MarketingItem' ORDER BY indexname`,
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      "MarketingItem_botId_createdAt_idx",
      "MarketingItem_botId_status_idx",
      "MarketingItem_nextCheckAt_idx",
      "MarketingItem_pkey",
    ]);
  });

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])("refuses a URL outside the owner's site, bad hashes and counts (%s)", async (_name, sql) => {
    const db = await database();
    await db.exec(sql);
    await db.exec(item("item-a"));
    await db.exec(item("item-site", { channel: "site", url: "https://example.com/post" }));
    await db.exec(item("item-cms", { channel: "cms", kind: "fix", url: "https://example.com/" }));
    await expect(db.exec(item("item-x", { url: "https://x.com/i/status/1" }))).rejects.toThrow();
    await expect(
      db.exec(item("item-reddit", { channel: "reddit", url: "https://www.reddit.com/" })),
    ).rejects.toThrow();
    await expect(db.exec(item("item-hash", { bodyHash: "A".repeat(64) }))).rejects.toThrow();
    await expect(db.exec(item("item-hash", { bodyHash: "abc" }))).rejects.toThrow();
    await expect(db.exec(item("item-version", { version: "0" }))).rejects.toThrow();
    await expect(db.exec(item("item-revision", { revision: "0" }))).rejects.toThrow();
    await expect(db.exec(item("item-cents", { estimateCents: "-1" }))).rejects.toThrow();
    await expect(db.exec(item("item-checks", { checks: "{}" }))).rejects.toThrow();
    const eleven = JSON.stringify(
      Array.from({ length: 11 }, () => ({ at: "2026-01-03T03:04:05.000Z", state: "live" })),
    );
    await expect(db.exec(item("item-checks", { checks: eleven }))).rejects.toThrow();
    await expect(db.exec(item("item-metrics", { metrics: eleven }))).rejects.toThrow();
    await expect(db.exec(item("item-orphan", { botId: "bot-missing" }))).rejects.toThrow();
    expect(
      (await db.query(`SELECT "id", "channel", "url" FROM "MarketingItem" ORDER BY "id"`)).rows,
    ).toEqual([
      { id: "item-a", channel: "x", url: null },
      { id: "item-cms", channel: "cms", url: "https://example.com/" },
      { id: "item-site", channel: "site", url: "https://example.com/post" },
    ]);
  });

  it("builds the same columns, indexes and constraints from either script", async () => {
    const [fromUpgrade, fromMigration] = await Promise.all([database(), database()]);
    await fromUpgrade.exec(upgrade);
    await fromMigration.exec(migration);
    const shape = await describeTables(fromUpgrade);
    expect(shape).toEqual(await describeTables(fromMigration));
    expect(shape.constraints.map((row) => row.conname)).toEqual([
      "MarketingItem_bodyHash_check",
      "MarketingItem_botId_fkey",
      "MarketingItem_counts_check",
      "MarketingItem_pkey",
      "MarketingItem_samples_check",
      "MarketingItem_url_check",
      "Run_botId_fkey",
      "Run_metering_check",
      "Run_pkey",
      "Schedule_botId_fkey",
      "Schedule_pkey",
    ]);
  });

  it("drops a bot's items with the bot and leaves other bots' items", async () => {
    const db = await database();
    await db.exec(upgrade);
    await db.exec(item("item-a"));
    await db.exec(item("item-b", { botId: "bot-b" }));
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect((await db.query(`SELECT "id" FROM "MarketingItem"`)).rows).toEqual([{ id: "item-b" }]);
  });

  it("runs once: a second run fails and rolls back without touching stored rows", async () => {
    const db = await database();
    await db.exec(upgrade);
    await db.exec(item("item-a"));
    await db.exec(`UPDATE "Run" SET "steps" = 3, "tokens" = 450 WHERE "id" = 'run-a'`);
    await expect(db.exec(upgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect((await db.query(`SELECT "id" FROM "MarketingItem"`)).rows).toEqual([{ id: "item-a" }]);
    expect(
      (await db.query(`SELECT "steps", "tokens" FROM "Run" WHERE "id" = 'run-a'`)).rows,
    ).toEqual([{ steps: 3, tokens: 450 }]);
  });
});

/** A database as every migration before the approvals one left it, with fake rows. */
async function beforeApprovals() {
  const db = new PGlite();
  databases.push(db);
  const migrations = new URL("../prisma/migrations/", import.meta.url);
  const names = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < APPROVALS)
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    await db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8"));
  }
  const grant = (id: string, botId: string, destinationId: string, createdAt: string) =>
    `('${id}', '${botId}', 'cms_drafts', '${destinationId}', 5, TIMESTAMP '${createdAt}' + INTERVAL '30 days',
      '${createdAt}', NULL)`;
  await db.exec(`
    INSERT INTO "User" ("id", "accountHash", "createdAt") VALUES ('owner-a', 'hash-a', now());
    INSERT INTO "Bot" ("id", "userId", "name", "createdAt") VALUES
      ('bot-a', 'owner-a', 'Bot A', now()), ('bot-b', 'owner-a', 'Bot B', now());
    INSERT INTO "StandingGrant" VALUES
      ${grant("grant-old", "bot-a", "conn-a:blog", "2026-01-02 00:00:00")},
      ${grant("grant-new", "bot-a", "conn-a:blog", "2026-01-05 00:00:00")},
      ${grant("grant-tie-a", "bot-a", "conn-a:news", "2026-01-05 00:00:00")},
      ${grant("grant-tie-b", "bot-a", "conn-a:news", "2026-01-05 00:00:00")};
    UPDATE "StandingGrant" SET "revokedAt" = '2026-01-05 00:00:00' WHERE "id" = 'grant-old';
  `);
  return db;
}

/** A legacy ledger row: a card-less api draft at conn-a:blog unless `over` says otherwise. */
function legacyItem(id: string, createdAt: string, over: Record<string, string | null> = {}) {
  return item(id, {
    kind: "article",
    channel: "cms",
    status: "draft",
    path: "api",
    destinationId: "conn-a:blog",
    createdAt,
    updatedAt: createdAt,
    ...over,
  });
}

const APPROVAL_COLUMNS = [
  "grantId",
  "approvedAt",
  "proposedHash",
  "community",
  "inReplyTo",
  "deliveryAttempts",
];

describe("marketing item approvals database upgrade", () => {
  it.each([
    ["upgrade script", approvalsUpgrade],
    ["migration", approvalsMigration],
  ])(
    "names the grant behind each card-less api item and leaves every other row alone (%s)",
    async (_name, sql) => {
      const db = await beforeApprovals();
      await db.exec(legacyItem("item-old", "2026-01-03 00:00:00"));
      await db.exec(legacyItem("item-new", "2026-01-05 00:00:00"));
      await db.exec(legacyItem("item-later", "2026-01-20 00:00:00"));
      await db.exec(
        legacyItem("item-tie", "2026-01-06 00:00:00", { destinationId: "conn-a:news" }),
      );
      await db.exec(legacyItem("item-early", "2026-01-01 00:00:00"));
      await db.exec(legacyItem("item-card", "2026-01-06 00:00:00", { blockId: "block-a" }));
      await db.exec(
        legacyItem("item-handoff", "2026-01-06 00:00:00", { path: "handoff", destinationId: null }),
      );
      await db.exec(legacyItem("item-api-only", "2026-01-06 00:00:00", { destinationId: null }));
      await db.exec(
        legacyItem("item-elsewhere", "2026-01-06 00:00:00", { destinationId: "conn-a:shop" }),
      );
      await db.exec(legacyItem("item-other-bot", "2026-01-06 00:00:00", { botId: "bot-b" }));
      const rest = `SELECT * FROM "MarketingItem" ORDER BY "id"`;
      const before = (await db.query<Record<string, unknown>>(rest)).rows;
      await db.exec(sql);
      expect(
        (await db.query(`SELECT "id", "grantId" FROM "MarketingItem" ORDER BY "id"`)).rows,
      ).toEqual([
        { id: "item-api-only", grantId: null },
        { id: "item-card", grantId: null },
        { id: "item-early", grantId: null },
        { id: "item-elsewhere", grantId: null },
        { id: "item-handoff", grantId: null },
        // The newest grant the bot held there when the item was made, revoked since or not.
        { id: "item-later", grantId: "grant-new" },
        { id: "item-new", grantId: "grant-new" },
        { id: "item-old", grantId: "grant-old" },
        { id: "item-other-bot", grantId: null },
        { id: "item-tie", grantId: "grant-tie-b" },
      ]);
      const after = (await db.query<Record<string, unknown>>(rest)).rows;
      const old = (row: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(row).filter(([name]) => !APPROVAL_COLUMNS.includes(name)),
        );
      expect(after.map(old)).toEqual(before);
      for (const row of after) {
        expect(APPROVAL_COLUMNS.slice(1).map((name) => row[name])).toEqual([
          null,
          null,
          null,
          null,
          null,
        ]);
      }
    },
  );

  it.each([
    ["upgrade script", approvalsUpgrade],
    ["migration", approvalsMigration],
  ])(
    "queues approved api deliveries and ones a crash left delivering for the ledger scan, and no other item (%s)",
    async (_name, sql) => {
      const db = await beforeApprovals();
      const approved = { status: "authorized", blockId: "block-a" };
      await db.exec(legacyItem("item-lost", "2026-01-06 00:00:00", approved));
      await db.exec(
        legacyItem("item-timed", "2026-01-06 00:00:00", {
          ...approved,
          scheduledFor: "2026-01-07 09:30:00",
        }),
      );
      await db.exec(
        legacyItem("item-browser", "2026-01-06 00:00:00", {
          ...approved,
          path: "browser",
          destinationId: null,
        }),
      );
      // Nothing can deliver an api item without a destination: due, it would hold a scan slot forever.
      await db.exec(
        legacyItem("item-nowhere", "2026-01-06 00:00:00", { ...approved, destinationId: null }),
      );
      await db.exec(
        legacyItem("item-checked", "2026-01-06 00:00:00", {
          status: "published",
          nextCheckAt: "2026-01-07 00:00:00",
        }),
      );
      await db.exec(legacyItem("item-draft", "2026-01-06 00:00:00"));
      // Left delivering by a crash: retried an hour after its last write, under the same key.
      const delivering = { ...approved, status: "delivering", updatedAt: "2026-01-06 02:00:00" };
      await db.exec(legacyItem("item-stuck", "2026-01-06 00:00:00", delivering));
      await db.exec(
        legacyItem("item-stuck-nowhere", "2026-01-06 00:00:00", {
          ...delivering,
          destinationId: null,
        }),
      );
      await db.exec(sql);
      expect(
        (await db.query(`SELECT "id", "nextCheckAt"::text FROM "MarketingItem" ORDER BY "id"`))
          .rows,
      ).toEqual([
        { id: "item-browser", nextCheckAt: null },
        { id: "item-checked", nextCheckAt: "2026-01-07 00:00:00" },
        { id: "item-draft", nextCheckAt: null },
        { id: "item-lost", nextCheckAt: "2026-01-06 00:10:00" },
        { id: "item-nowhere", nextCheckAt: null },
        { id: "item-stuck", nextCheckAt: "2026-01-06 03:00:00" },
        { id: "item-stuck-nowhere", nextCheckAt: null },
        { id: "item-timed", nextCheckAt: "2026-01-07 09:30:00" },
      ]);
    },
  );

  it.each([
    ["upgrade script", approvalsUpgrade],
    ["migration", approvalsMigration],
  ])("adds the six columns and the grant index, and no handle column (%s)", async (_name, sql) => {
    const db = await beforeApprovals();
    const columns = async () =>
      (
        await db.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns WHERE table_name = 'MarketingItem'
           ORDER BY ordinal_position`,
        )
      ).rows.map((row) => row.column_name);
    const before = await columns();
    await db.exec(sql);
    expect(await columns()).toEqual([...before, ...APPROVAL_COLUMNS]);
    const indexes = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'MarketingItem' ORDER BY indexname`,
    );
    expect(indexes.rows.map((row) => row.indexname)).toContain(
      "MarketingItem_grantId_createdAt_idx",
    );
  });

  it.each([
    ["upgrade script", approvalsUpgrade],
    ["migration", approvalsMigration],
  ])(
    "keeps a community and a thread id to Reddit, hashes to hex, counts small (%s)",
    async (_name, sql) => {
      const db = await beforeApprovals();
      await db.exec(sql);
      const reddit = { kind: "comment", channel: "reddit", path: "handoff" };
      await db.exec(item("item-reddit", { ...reddit, community: "r/examples", inReplyTo: "abc" }));
      await db.exec(item("item-thread", { ...reddit, inReplyTo: "abc123/def456" }));
      await db.exec(
        item("item-approved", {
          approvedAt: "2026-01-02 04:00:00",
          proposedHash: "b".repeat(64),
          grantId: "grant-new",
          deliveryAttempts: "2",
        }),
      );
      for (const bad of [
        item("item-x", { community: "r/examples" }),
        item("item-x", { inReplyTo: "abc" }),
        item("item-x", { ...reddit, community: "examples" }),
        item("item-x", { ...reddit, community: `r/${"a".repeat(22)}` }),
        item("item-x", { ...reddit, inReplyTo: "https://www.reddit.com/comments/abc" }),
        item("item-x", { ...reddit, inReplyTo: "abc/def/ghi" }),
        item("item-x", { ...reddit, inReplyTo: "Abc" }),
        item("item-x", { proposedHash: "B".repeat(64) }),
        item("item-x", { proposedHash: "abc" }),
        item("item-x", { deliveryAttempts: "0" }),
        item("item-x", { deliveryAttempts: "4" }),
      ]) {
        await expect(db.exec(bad)).rejects.toThrow();
      }
      expect((await db.query(`SELECT "id" FROM "MarketingItem" ORDER BY "id"`)).rows).toEqual([
        { id: "item-approved" },
        { id: "item-reddit" },
        { id: "item-thread" },
      ]);
    },
  );

  it("builds the same columns, indexes and constraints from either script", async () => {
    const [fromUpgrade, fromMigration] = await Promise.all([beforeApprovals(), beforeApprovals()]);
    await fromUpgrade.exec(approvalsUpgrade);
    await fromMigration.exec(approvalsMigration);
    const shape = await describeTables(fromUpgrade);
    expect(shape).toEqual(await describeTables(fromMigration));
    expect(shape.constraints.map((row) => row.conname)).toEqual(
      expect.arrayContaining(["MarketingItem_proposedHash_check", "MarketingItem_reddit_check"]),
    );
  });

  it("runs once: a second run fails and rolls back without touching stored rows", async () => {
    const db = await beforeApprovals();
    await db.exec(legacyItem("item-new", "2026-01-05 00:00:00"));
    await db.exec(approvalsUpgrade);
    await db.exec(
      `UPDATE "MarketingItem" SET "approvedAt" = '2026-01-05 01:00:00' WHERE "id" = 'item-new'`,
    );
    await expect(db.exec(approvalsUpgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect(
      (await db.query(`SELECT "id", "grantId", "approvedAt"::text FROM "MarketingItem"`)).rows,
    ).toEqual([{ id: "item-new", grantId: "grant-new", approvedAt: "2026-01-05 01:00:00" }]);
  });
});
