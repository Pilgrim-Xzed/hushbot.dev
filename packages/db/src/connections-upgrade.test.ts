import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const upgrade = readFileSync(
  new URL("../prisma/upgrades/connections.sql", import.meta.url),
  "utf8",
);
const migration = readFileSync(
  new URL("../prisma/migrations/20261011030000_connections/migration.sql", import.meta.url),
  "utf8",
);
const databases: PGlite[] = [];
const BODY_HASH = "a".repeat(64);
const STATE_HASH = "b".repeat(64);
const AT = "2026-01-02 03:04:05";

/** The tables the upgrade touches, as a legacy database holds them, with fake rows. */
async function database() {
  const db = new PGlite();
  databases.push(db);
  await db.exec(`
    CREATE TABLE "User" ("id" TEXT PRIMARY KEY, "accountHash" TEXT NOT NULL);
    CREATE TABLE "Bot" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE
    );
    CREATE TABLE "MarketingItem" (
      "id" TEXT PRIMARY KEY,
      "botId" TEXT NOT NULL REFERENCES "Bot"("id") ON DELETE CASCADE,
      "channel" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "path" TEXT NOT NULL,
      "title" TEXT NOT NULL,
      "bodyHash" TEXT NOT NULL,
      "version" INTEGER NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL
    );
    INSERT INTO "User" VALUES ('owner-a', 'hash-a'), ('owner-b', 'hash-b');
    INSERT INTO "Bot" VALUES ('bot-a', 'owner-a'), ('bot-b', 'owner-b');
    INSERT INTO "MarketingItem" VALUES
      ('item-a', 'bot-a', 'x', 'published', 'handoff', 'Fictional title', '${BODY_HASH}', 2, '${AT}'),
      ('item-b', 'bot-b', 'cms', 'draft', 'browser', 'Other title', '${BODY_HASH}', 1, '${AT}');
  `);
  return db;
}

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

function connection(id: string, over: Record<string, Value> = {}) {
  return insert("Connection", {
    id,
    botId: "bot-a",
    userId: "owner-a",
    provider: "fake",
    kind: "oauth",
    status: "pending",
    secretId: null,
    stateHash: null,
    revokedAt: null,
    version: 1,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  });
}

function secret(id: string, over: Record<string, Value> = {}) {
  return insert("Secret", {
    id,
    keyId: "k1",
    ciphertext: "\\x0102",
    nonce: `\\x${"00".repeat(12)}`,
    createdAt: AT,
    ...over,
  });
}

function grant(id: string, over: Record<string, Value> = {}) {
  return insert("StandingGrant", {
    id,
    botId: "bot-a",
    scope: "cms_drafts",
    destinationId: "conn-a:blog",
    cap: 5,
    expiresAt: "2026-01-31 03:04:05",
    createdAt: AT,
    revokedAt: null,
    ...over,
  });
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

const TABLES = ["Connection", "MarketingItem", "Secret", "StandingGrant"];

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

async function columnsOf(db: PGlite, table: string): Promise<string[]> {
  const result = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position`,
    [table],
  );
  return result.rows.map((row) => row.column_name);
}

describe("connections database upgrade", () => {
  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])("keeps every item, naming no destination and no failure (%s)", async (_name, sql) => {
    const db = await database();
    await db.exec(sql);
    expect(
      (
        await db.query(
          `SELECT "id", "status", "path", "destinationId", "failure" FROM "MarketingItem" ORDER BY "id"`,
        )
      ).rows,
    ).toEqual([
      { id: "item-a", status: "published", path: "handoff", destinationId: null, failure: null },
      { id: "item-b", status: "draft", path: "browser", destinationId: null, failure: null },
    ]);
    await db.exec(
      `UPDATE "MarketingItem" SET "destinationId" = 'conn-a:sc-domain:example.test', "failure" = 'auth'
       WHERE "id" = 'item-a'`,
    );
    for (const bad of [
      `UPDATE "MarketingItem" SET "destinationId" = 'no-colon' WHERE "id" = 'item-a'`,
      `UPDATE "MarketingItem" SET "destinationId" = ':blog' WHERE "id" = 'item-a'`,
      `UPDATE "MarketingItem" SET "destinationId" = 'conn-a:' WHERE "id" = 'item-a'`,
      `UPDATE "MarketingItem" SET "destinationId" = 'c:${"x".repeat(119)}' WHERE "id" = 'item-a'`,
      `UPDATE "MarketingItem" SET "failure" = 'timeout' WHERE "id" = 'item-a'`,
    ]) {
      await expect(db.exec(bad)).rejects.toThrow();
    }
    expect(
      (
        await db.query(
          `SELECT "destinationId", "failure" FROM "MarketingItem" WHERE "id" = 'item-a'`,
        )
      ).rows,
    ).toEqual([{ destinationId: "conn-a:sc-domain:example.test", failure: "auth" }]);
  });

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])(
    "adds the tables with ids and status only: no token, handle or label column (%s)",
    async (_name, sql) => {
      const db = await database();
      await db.exec(sql);
      expect(await columnsOf(db, "Connection")).toEqual([
        "id",
        "botId",
        "userId",
        "provider",
        "kind",
        "status",
        "scopes",
        "secretId",
        "destinations",
        "pkceVerifierSecretId",
        "stateHash",
        "expiresAt",
        "lastVerifiedAt",
        "revokedAt",
        "version",
        "createdAt",
        "updatedAt",
      ]);
      expect(await columnsOf(db, "Secret")).toEqual([
        "id",
        "keyId",
        "ciphertext",
        "nonce",
        "createdAt",
      ]);
      expect(await columnsOf(db, "StandingGrant")).toEqual([
        "id",
        "botId",
        "scope",
        "destinationId",
        "cap",
        "expiresAt",
        "createdAt",
        "revokedAt",
      ]);
      const indexes = await db.query<{ tablename: string; indexname: string }>(
        `SELECT tablename, indexname FROM pg_indexes
       WHERE tablename IN ('Connection', 'Secret', 'StandingGrant') ORDER BY tablename, indexname`,
      );
      expect(indexes.rows.map((row) => row.indexname)).toEqual([
        "Connection_botId_idx",
        "Connection_pkceVerifierSecretId_key",
        "Connection_pkey",
        "Connection_secretId_key",
        "Connection_stateHash_key",
        "Connection_userId_idx",
        "Secret_pkey",
        "StandingGrant_botId_createdAt_idx",
        "StandingGrant_botId_destinationId_idx",
        "StandingGrant_pkey",
      ]);
    },
  );

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])("keeps a connection's status, lists and state hash consistent (%s)", async (_name, sql) => {
    const db = await database();
    await db.exec(sql);
    await db.exec(secret("secret-a"));
    await db.exec(secret("secret-b"));
    await db.exec(connection("conn-pending", { stateHash: STATE_HASH }));
    await db.exec(connection("conn-live", { status: "connected", secretId: "secret-a" }));
    await db.exec(
      connection("conn-gone", {
        status: "revoked",
        revokedAt: AT,
        kind: "token",
        provider: "ghost",
      }),
    );
    for (const bad of [
      // A connected connection names its secret; a revoked one has none and says when.
      connection("conn-x", { status: "connected" }),
      connection("conn-x", { status: "revoked" }),
      connection("conn-x", { status: "revoked", revokedAt: AT, secretId: "secret-b" }),
      connection("conn-x", { status: "pending", revokedAt: AT }),
      // One secret, one verifier and one state per connection; the state hash is sha256 hex.
      connection("conn-x", { status: "connected", secretId: "secret-a" }),
      connection("conn-x", { stateHash: STATE_HASH }),
      connection("conn-x", { stateHash: "B".repeat(64) }),
      connection("conn-x", { stateHash: "abc" }),
      connection("conn-x", { version: 0 }),
      connection("conn-x", { scopes: "{}" }),
      connection("conn-x", { scopes: JSON.stringify(Array.from({ length: 21 }, () => "s")) }),
      connection("conn-x", { destinations: '{"id":"x"}' }),
      connection("conn-x", { botId: "bot-missing" }),
      connection("conn-x", { userId: "owner-missing" }),
      connection("conn-pending"),
    ]) {
      await expect(db.exec(bad)).rejects.toThrow();
    }
    await expect(
      db.exec(
        `UPDATE "Connection" SET "pkceVerifierSecretId" = 'v' WHERE "id" IN ('conn-pending', 'conn-live')`,
      ),
    ).rejects.toThrow();
    expect(
      (
        await db.query(
          `SELECT "id", "status", "secretId", "stateHash", "scopes", "destinations" FROM "Connection" ORDER BY "id"`,
        )
      ).rows,
    ).toEqual([
      {
        id: "conn-gone",
        status: "revoked",
        secretId: null,
        stateHash: null,
        scopes: [],
        destinations: [],
      },
      {
        id: "conn-live",
        status: "connected",
        secretId: "secret-a",
        stateHash: null,
        scopes: [],
        destinations: [],
      },
      {
        id: "conn-pending",
        status: "pending",
        secretId: null,
        stateHash: STATE_HASH,
        scopes: [],
        destinations: [],
      },
    ]);
  });

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])(
    "refuses a secret without a 96-bit nonce, a key id or any ciphertext (%s)",
    async (_name, sql) => {
      const db = await database();
      await db.exec(sql);
      await db.exec(secret("secret-a"));
      for (const bad of [
        secret("secret-x", { nonce: `\\x${"00".repeat(11)}` }),
        secret("secret-x", { nonce: `\\x${"00".repeat(13)}` }),
        secret("secret-x", { ciphertext: "\\x" }),
        secret("secret-x", { keyId: "" }),
        secret("secret-a"),
      ]) {
        await expect(db.exec(bad)).rejects.toThrow();
      }
      expect((await db.query(`SELECT "id", "keyId" FROM "Secret"`)).rows).toEqual([
        { id: "secret-a", keyId: "k1" },
      ]);
    },
  );

  it.each([
    ["upgrade script", upgrade],
    ["migration", migration],
  ])(
    "bounds a grant to drafts or pull requests, fifty a day and thirty days (%s)",
    async (_name, sql) => {
      const db = await database();
      await db.exec(sql);
      await db.exec(grant("grant-a"));
      await db.exec(
        grant("grant-max", { scope: "repo_prs", cap: 50, expiresAt: "2026-02-01 03:04:05" }),
      );
      for (const bad of [
        grant("grant-x", { scope: "social_posts" }),
        grant("grant-x", { cap: 0 }),
        grant("grant-x", { cap: 51 }),
        grant("grant-x", { expiresAt: "2026-02-01 03:04:05.001" }),
        grant("grant-x", { expiresAt: AT }),
        grant("grant-x", { expiresAt: "2026-01-01 03:04:05" }),
        grant("grant-x", { destinationId: "no-colon" }),
        grant("grant-x", { botId: "bot-missing" }),
        grant("grant-a"),
      ]) {
        await expect(db.exec(bad)).rejects.toThrow();
      }
      expect(
        (await db.query(`SELECT "id", "cap" FROM "StandingGrant" ORDER BY "id"`)).rows,
      ).toEqual([
        { id: "grant-a", cap: 5 },
        { id: "grant-max", cap: 50 },
      ]);
    },
  );

  it("builds the same columns, indexes and constraints from either script", async () => {
    const [fromUpgrade, fromMigration] = await Promise.all([database(), database()]);
    await fromUpgrade.exec(upgrade);
    await fromMigration.exec(migration);
    const shape = await describeTables(fromUpgrade);
    expect(shape).toEqual(await describeTables(fromMigration));
    expect(shape.constraints.map((row) => row.conname)).toEqual([
      "Connection_botId_fkey",
      "Connection_lists_check",
      "Connection_pkey",
      "Connection_stateHash_check",
      "Connection_status_check",
      "Connection_userId_fkey",
      "Connection_version_check",
      "MarketingItem_botId_fkey",
      "MarketingItem_destinationId_check",
      "MarketingItem_failure_check",
      "MarketingItem_pkey",
      "Secret_envelope_check",
      "Secret_pkey",
      "StandingGrant_botId_fkey",
      "StandingGrant_bounds_check",
      "StandingGrant_destinationId_check",
      "StandingGrant_pkey",
      "StandingGrant_scope_check",
    ]);
  });

  it("drops a bot's connections and grants with the bot, and an owner's with the owner", async () => {
    const db = await database();
    await db.exec(upgrade);
    await db.exec(secret("secret-a"));
    await db.exec(secret("secret-b"));
    await db.exec(connection("conn-a", { status: "connected", secretId: "secret-a" }));
    await db.exec(
      connection("conn-b", {
        botId: "bot-b",
        userId: "owner-b",
        status: "connected",
        secretId: "secret-b",
      }),
    );
    await db.exec(grant("grant-a"));
    await db.exec(grant("grant-b", { botId: "bot-b", destinationId: "conn-b:blog" }));
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect((await db.query(`SELECT "id" FROM "Connection"`)).rows).toEqual([{ id: "conn-b" }]);
    expect((await db.query(`SELECT "id" FROM "StandingGrant"`)).rows).toEqual([{ id: "grant-b" }]);
    await db.exec(`DELETE FROM "User" WHERE "id" = 'owner-b'`);
    expect((await db.query(`SELECT "id" FROM "Connection"`)).rows).toEqual([]);
    expect((await db.query(`SELECT "id" FROM "StandingGrant"`)).rows).toEqual([]);
    // Vault records are not the bot's: the application deletes them when it revokes.
    expect((await db.query(`SELECT "id" FROM "Secret" ORDER BY "id"`)).rows).toEqual([
      { id: "secret-a" },
      { id: "secret-b" },
    ]);
  });

  it("runs once: a second run fails and rolls back without touching stored rows", async () => {
    const db = await database();
    await db.exec(upgrade);
    await db.exec(secret("secret-a"));
    await db.exec(connection("conn-a", { status: "connected", secretId: "secret-a" }));
    await db.exec(grant("grant-a"));
    await db.exec(
      `UPDATE "MarketingItem" SET "destinationId" = 'conn-a:blog', "failure" = 'network' WHERE "id" = 'item-a'`,
    );
    await expect(db.exec(upgrade)).rejects.toThrow();
    await db.exec("ROLLBACK");
    expect((await db.query(`SELECT "id" FROM "Connection"`)).rows).toEqual([{ id: "conn-a" }]);
    expect((await db.query(`SELECT "id" FROM "Secret"`)).rows).toEqual([{ id: "secret-a" }]);
    expect((await db.query(`SELECT "id" FROM "StandingGrant"`)).rows).toEqual([{ id: "grant-a" }]);
    expect(
      (
        await db.query(
          `SELECT "destinationId", "failure" FROM "MarketingItem" WHERE "id" = 'item-a'`,
        )
      ).rows,
    ).toEqual([{ destinationId: "conn-a:blog", failure: "network" }]);
  });
});
