import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { PauseReason } from "@hush/contracts";
import { AUTOPILOT_DAYS } from "@hush/contracts";
import type { Connection, ConnectionRepos, SecretRecord, StandingGrant } from "@hush/core";
import { ConnectionConflictError, createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import { createPrismaConnectionRepos } from "./connections.js";
import type { PrismaClient } from "./generated/client.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const createdAt = new Date("2026-01-02T03:04:05.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const at = (offset: number) => new Date(createdAt.getTime() + offset);
const STATE_HASH = "b".repeat(64);

const connection = (over: Partial<Connection> = {}): Connection => ({
  id: "conn-a",
  botId: "bot-a",
  userId: "owner-a",
  provider: "fake",
  kind: "oauth",
  status: "pending",
  scopes: [],
  destinations: [],
  lastVerifiedAt: null,
  revokedAt: null,
  version: 1,
  createdAt,
  updatedAt: createdAt,
  ...over,
});

/** Every optional field set, to prove each one round-trips. */
const full = (): Connection =>
  connection({
    id: "conn-full",
    provider: "google",
    status: "connected",
    scopes: ["webmasters.readonly", "analytics.readonly"],
    secretId: "secret-full",
    destinations: [
      {
        id: "conn-full:sc-domain:example.test",
        connectionId: "conn-full",
        provider: "google",
        kind: "analytics",
        name: "example.test",
      },
      {
        id: "conn-full:blog",
        connectionId: "conn-full",
        provider: "google",
        kind: "cms",
        name: "Fictional blog",
        fields: [{ id: "title", type: "text" }],
      },
    ],
    pkceVerifierSecretId: "verifier-full",
    stateHash: STATE_HASH,
    expiresAt: at(60 * DAY),
    lastVerifiedAt: at(HOUR),
    updatedAt: at(HOUR),
  });

const secret = (over: Partial<SecretRecord> = {}): SecretRecord => ({
  id: "secret-a",
  keyId: "k1",
  ciphertext: new Uint8Array([1, 2, 3, 255, 0, 7]),
  nonce: new Uint8Array(12).fill(9),
  createdAt,
  ...over,
});

const grant = (over: Partial<StandingGrant> = {}): StandingGrant => ({
  id: "grant-a",
  botId: "bot-a",
  scope: "cms_drafts",
  destinationId: "conn-a:blog",
  cap: 5,
  expiresAt: at(30 * DAY),
  createdAt,
  revokedAt: null,
  ...over,
});

/** An X autopilot mandate as an Allow writes it: every field a mandate needs. */
const mandate = (over: Partial<StandingGrant> = {}): StandingGrant =>
  grant({
    id: "mandate-x",
    scope: "x_posts",
    destinationId: "conn-x:me",
    cap: 2,
    expiresAt: at(AUTOPILOT_DAYS * DAY),
    holdMinutes: 120,
    minGapMinutes: 180,
    feeCapMillicents: 500_000,
    consentVersion: 1,
    ...over,
  });

/** A live-articles mandate: no fee limit, articles carry no per-post price. */
const articles = (over: Partial<StandingGrant> = {}): StandingGrant =>
  mandate({
    id: "mandate-cms",
    scope: "cms_publish",
    destinationId: "conn-a:blog",
    cap: 1,
    holdMinutes: 240,
    minGapMinutes: 720,
    feeCapMillicents: undefined,
    ...over,
  });

/** A database built the way `prisma migrate deploy` builds one: every migration, in order. */
async function migrated(): Promise<PGlite> {
  const db = new PGlite();
  databases.push(db);
  const names = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    await db.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8"));
  }
  await db.exec(`
    INSERT INTO "User" ("id", "accountHash", "createdAt") VALUES
      ('owner-a', 'hash-a', now()), ('owner-b', 'hash-b', now());
    INSERT INTO "Bot" ("id", "userId", "name", "createdAt") VALUES
      ('bot-a', 'owner-a', 'Bot A', now()),
      ('bot-b', 'owner-a', 'Bot B', now()),
      ('bot-c', 'owner-b', 'Bot C', now());
  `);
  return db;
}

const CONNECTION_COLUMNS = [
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
] as const;
const SECRET_COLUMNS = ["id", "keyId", "ciphertext", "nonce", "createdAt"] as const;
const GRANT_COLUMNS = [
  "id",
  "botId",
  "scope",
  "destinationId",
  "cap",
  "expiresAt",
  "createdAt",
  "revokedAt",
  "holdMinutes",
  "minGapMinutes",
  "feeCapMillicents",
  "pausedAt",
  "pauseReason",
  "consentVersion",
] as const;
/** The card columns the blind `update` writes; a mandate changes only through pause and revoke. */
const CARD_GRANT_WRITES = ["cap", "destinationId", "expiresAt", "revokedAt", "scope"];
const TIMESTAMPS = new Set([
  "expiresAt",
  "lastVerifiedAt",
  "revokedAt",
  "pausedAt",
  "createdAt",
  "updatedAt",
]);
const JSON_COLUMNS = new Set(["scopes", "destinations"]);

type Row = Record<string, unknown>;
type Order = Record<string, "asc" | "desc">[];

/**
 * The real repositories over an offline PostgreSQL engine: each Prisma call
 * they make is answered with the SQL it stands for, and an argument shape the
 * stand-in does not know fails the test.
 */
async function databaseRepos(db?: PGlite): Promise<ConnectionRepos> {
  const database = db ?? (await migrated());
  // Prisma reads and writes TIMESTAMP(3) as UTC; so does this stand-in.
  const select = (columns: readonly string[]) =>
    columns
      .map((name) =>
        TIMESTAMPS.has(name) ? `"${name}" AT TIME ZONE 'UTC' AS "${name}"` : `"${name}"`,
      )
      .join(", ");
  const param = (name: string, value: unknown) => {
    if (value === null || value === undefined) return null;
    if (TIMESTAMPS.has(name)) return (value as Date).toISOString().replace("Z", "");
    if (JSON_COLUMNS.has(name)) return JSON.stringify(value);
    return value;
  };
  const placeholder = (name: string, index: number) =>
    JSON_COLUMNS.has(name) ? `$${index}::jsonb` : `$${index}`;
  const insert = async (table: string, columns: readonly string[], data: Row) => {
    expect(Object.keys(data).sort()).toEqual([...columns].sort());
    await database.query(
      `INSERT INTO "${table}" (${columns.map((name) => `"${name}"`).join(", ")})
       VALUES (${columns.map((name, index) => placeholder(name, index + 1)).join(", ")})`,
      columns.map((name) => param(name, data[name])),
    );
  };
  const orderClause = (orderBy: Order) =>
    orderBy
      .flatMap((entry) => Object.entries(entry))
      .map(([name, direction]) => `"${name}" ${direction}`)
      .join(", ");
  const update = async (
    table: string,
    where: Record<string, unknown>,
    data: Row,
  ): Promise<{ count: number }> => {
    const names = Object.keys(data);
    // A null in the filter is Prisma's IS NULL; every other value an equality.
    const keys = Object.keys(where).filter((key) => where[key] !== null);
    const empty = Object.keys(where).filter((key) => where[key] === null);
    const conditions = [
      ...keys.map((key, index) => `"${key}" = $${names.length + index + 1}`),
      ...empty.map((key) => `"${key}" IS NULL`),
    ];
    const updated = await database.query(
      `UPDATE "${table}"
       SET ${names.map((name, index) => `"${name}" = ${placeholder(name, index + 1)}`).join(", ")}
       WHERE ${conditions.join(" AND ")}
       RETURNING 1`,
      [...names.map((name) => param(name, data[name])), ...keys.map((key) => where[key])],
    );
    return { count: updated.rows.length };
  };
  const client = {
    connection: {
      async create({ data, ...rest }: { data: Row }) {
        expect(rest).toEqual({});
        await insert("Connection", CONNECTION_COLUMNS, data);
      },
      async findFirst(args: unknown) {
        const { where } = args as { where: { id: string; botId: string } };
        expect(args).toEqual({ where: { id: where.id, botId: where.botId } });
        const found = await database.query<Row>(
          `SELECT ${select(CONNECTION_COLUMNS)} FROM "Connection" WHERE "id" = $1 AND "botId" = $2`,
          [where.id, where.botId],
        );
        return found.rows[0] ?? null;
      },
      async findUnique(args: unknown) {
        const { where } = args as { where: { stateHash: string } };
        expect(args).toEqual({ where: { stateHash: where.stateHash } });
        const found = await database.query<Row>(
          `SELECT ${select(CONNECTION_COLUMNS)} FROM "Connection" WHERE "stateHash" = $1`,
          [where.stateHash],
        );
        return found.rows[0] ?? null;
      },
      async findMany(args: unknown) {
        const { where, orderBy } = args as {
          where: { botId: string } | { userId: string };
          orderBy: Order;
        };
        expect(args).toEqual({ where, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
        const [column, value] = Object.entries(where)[0] as [string, string];
        expect(Object.keys(where)).toHaveLength(1);
        expect(["botId", "userId"]).toContain(column);
        const found = await database.query<Row>(
          `SELECT ${select(CONNECTION_COLUMNS)} FROM "Connection" WHERE "${column}" = $1
           ORDER BY ${orderClause(orderBy)}`,
          [value],
        );
        return found.rows;
      },
      async updateMany(args: unknown) {
        const { where, data } = args as {
          where: { id: string; botId: string; version: number };
          data: Row;
        };
        expect(args).toEqual({
          where: { id: where.id, botId: where.botId, version: where.version },
          data,
        });
        expect(Object.keys(data).sort()).toEqual(
          CONNECTION_COLUMNS.filter(
            (name) => !["id", "botId", "userId", "createdAt"].includes(name),
          ).sort(),
        );
        return update("Connection", where, data);
      },
    },
    secret: {
      async create({ data, ...rest }: { data: Row }) {
        expect(rest).toEqual({});
        await insert("Secret", SECRET_COLUMNS, data);
      },
      async findUnique(args: unknown) {
        const { where } = args as { where: { id: string } };
        expect(args).toEqual({ where: { id: where.id } });
        const found = await database.query<Row>(
          `SELECT ${select(SECRET_COLUMNS)} FROM "Secret" WHERE "id" = $1`,
          [where.id],
        );
        return found.rows[0] ?? null;
      },
      async updateMany(args: unknown) {
        const { where, data } = args as { where: { id: string }; data: Row };
        expect(args).toEqual({ where: { id: where.id }, data });
        expect(Object.keys(data).sort()).toEqual(["ciphertext", "keyId", "nonce"]);
        return update("Secret", where, data);
      },
      async deleteMany(args: unknown) {
        const { where } = args as { where: { id: string } };
        expect(args).toEqual({ where: { id: where.id } });
        const deleted = await database.query(`DELETE FROM "Secret" WHERE "id" = $1 RETURNING 1`, [
          where.id,
        ]);
        return { count: deleted.rows.length };
      },
    },
    standingGrant: {
      async create({ data, ...rest }: { data: Row }) {
        expect(rest).toEqual({});
        await insert("StandingGrant", GRANT_COLUMNS, data);
      },
      async findFirst(args: unknown) {
        const { where } = args as { where: { id: string; botId: string } };
        expect(args).toEqual({ where: { id: where.id, botId: where.botId } });
        const found = await database.query<Row>(
          `SELECT ${select(GRANT_COLUMNS)} FROM "StandingGrant" WHERE "id" = $1 AND "botId" = $2`,
          [where.id, where.botId],
        );
        return found.rows[0] ?? null;
      },
      async findMany(args: unknown) {
        const { where, orderBy } = args as { where: { botId: string }; orderBy: Order };
        expect(args).toEqual({
          where: { botId: where.botId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        const found = await database.query<Row>(
          `SELECT ${select(GRANT_COLUMNS)} FROM "StandingGrant" WHERE "botId" = $1
           ORDER BY ${orderClause(orderBy)}`,
          [where.botId],
        );
        return found.rows;
      },
      async updateMany(args: unknown) {
        const { where, data } = args as {
          where: { id: string; botId: string; revokedAt?: null };
          data: Row;
        };
        if ("revokedAt" in where) {
          // A targeted write: only while unrevoked, and only the pause or revoke columns.
          expect(args).toEqual({
            where: { id: where.id, botId: where.botId, revokedAt: null },
            data,
          });
          const names = Object.keys(data).sort();
          expect([
            ["pauseReason", "pausedAt"],
            ["revokedAt"],
            ["pauseReason", "revokedAt"],
          ]).toContainEqual(names);
        } else {
          expect(args).toEqual({ where: { id: where.id, botId: where.botId }, data });
          expect(Object.keys(data).sort()).toEqual(CARD_GRANT_WRITES);
        }
        return update("StandingGrant", where, data);
      },
    },
    marketingItem: {
      async count(args: unknown) {
        const { where } = args as {
          where: { botId: string; grantId: string; createdAt: { gte: Date } };
        };
        expect(args).toEqual({
          where: {
            botId: where.botId,
            grantId: where.grantId,
            createdAt: { gte: where.createdAt.gte },
          },
        });
        const counted = await database.query<{ count: number }>(
          `SELECT count(*)::int AS "count" FROM "MarketingItem"
           WHERE "botId" = $1 AND "grantId" = $2 AND "createdAt" >= $3`,
          [where.botId, where.grantId, param("createdAt", where.createdAt.gte)],
        );
        return counted.rows[0]?.count ?? 0;
      },
    },
  };
  return createPrismaConnectionRepos(client as unknown as PrismaClient);
}

/** A ledger row straight into the table, for the grant's daily count. */
function ledgerItem(
  db: PGlite,
  id: string,
  over: {
    botId?: string;
    destinationId?: string;
    blockId?: string;
    grantId?: string;
    approvedAt?: Date;
    createdAt: Date;
  },
) {
  return db.query(
    `INSERT INTO "MarketingItem" ("id", "botId", "kind", "channel", "status", "path", "destinationId",
       "title", "body", "bodyHash", "blockId", "grantId", "approvedAt", "version", "createdAt",
       "updatedAt")
     VALUES ($1, $2, 'article', 'cms', 'draft', 'api', $3, 'Fictional', 'Body', $4, $5, $6, $7, 1,
       $8, $8)`,
    [
      id,
      over.botId ?? "bot-a",
      over.destinationId ?? "conn-a:blog",
      "a".repeat(64),
      over.blockId ?? null,
      over.grantId ?? null,
      over.approvedAt ? over.approvedAt.toISOString().replace("Z", "") : null,
      over.createdAt.toISOString().replace("Z", ""),
    ],
  );
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

describe("Prisma/PostgreSQL connections", () => {
  it("round-trips every field, and leaves unset ones absent", async () => {
    const { connections, secrets } = await databaseRepos();
    expect(await connections.findById("bot-a", "conn-a")).toBeNull();
    await secrets.create(secret({ id: "secret-full" }));
    await connections.create(connection());
    await connections.create(full());
    expect(await connections.findById("bot-a", "conn-a")).toEqual(connection());
    expect(await connections.findById("bot-a", "conn-full")).toEqual(full());
    expect(Object.keys((await connections.findById("bot-a", "conn-a")) ?? {}).sort()).toEqual(
      Object.keys(connection()).sort(),
    );
  });

  it("refuses a taken id, and keeps a connection to its bot", async () => {
    const { connections } = await databaseRepos();
    await connections.create(connection());
    await expect(connections.create(connection({ provider: "x" }))).rejects.toThrow();
    expect(await connections.findById("bot-b", "conn-a")).toBeNull();
    expect(await connections.findById("bot-a", "conn-a")).toEqual(connection());
  });

  it("finds a pending connection by its single-use state hash", async () => {
    const { connections } = await databaseRepos();
    expect(await connections.findByStateHash(STATE_HASH)).toBeNull();
    await connections.create(connection({ stateHash: STATE_HASH }));
    expect(await connections.findByStateHash(STATE_HASH)).toEqual(
      connection({ stateHash: STATE_HASH }),
    );
    await expect(
      connections.create(connection({ id: "conn-b", stateHash: STATE_HASH })),
    ).rejects.toThrow();
    const read = (await connections.findByStateHash(STATE_HASH)) as Connection;
    await connections.update({ ...read, stateHash: undefined });
    expect(await connections.findByStateHash(STATE_HASH)).toBeNull();
    await connections.create(connection({ id: "conn-b", stateHash: STATE_HASH }));
    expect((await connections.findByStateHash(STATE_HASH))?.id).toBe("conn-b");
  });

  it("lists a bot's and an owner's connections oldest first, revoked ones included", async () => {
    const { connections } = await databaseRepos();
    await connections.create(connection({ id: "conn-b", createdAt: at(1000) }));
    await connections.create(
      connection({ id: "conn-a", createdAt: at(1000), status: "revoked", revokedAt: at(2000) }),
    );
    await connections.create(connection({ id: "conn-c", createdAt: at(0) }));
    await connections.create(connection({ id: "conn-d", botId: "bot-b", createdAt: at(3000) }));
    await connections.create(
      connection({ id: "conn-e", botId: "bot-c", userId: "owner-b", createdAt: at(-1000) }),
    );
    const ids = (list: Connection[]) => list.map((each) => each.id);
    expect(ids(await connections.listByBot("bot-a"))).toEqual(["conn-c", "conn-a", "conn-b"]);
    expect(ids(await connections.listByBot("bot-b"))).toEqual(["conn-d"]);
    expect(ids(await connections.listByBot("bot-missing"))).toEqual([]);
    expect(ids(await connections.listByUser("owner-a"))).toEqual([
      "conn-c",
      "conn-a",
      "conn-b",
      "conn-d",
    ]);
    expect(ids(await connections.listByUser("owner-b"))).toEqual(["conn-e"]);
  });

  it("updates by compare-and-set: the stored version must match, then bumps", async () => {
    const { connections, secrets } = await databaseRepos();
    await secrets.create(secret());
    await connections.create(connection({ stateHash: STATE_HASH, pkceVerifierSecretId: "v1" }));
    const read = (await connections.findById("bot-a", "conn-a")) as Connection;
    const connected: Connection = {
      ...read,
      status: "connected",
      secretId: "secret-a",
      scopes: ["tweet.write"],
      destinations: [
        { id: "conn-a:me", connectionId: "conn-a", provider: "fake", kind: "social", name: "Me" },
      ],
      stateHash: undefined,
      pkceVerifierSecretId: undefined,
      lastVerifiedAt: at(HOUR),
      updatedAt: at(HOUR),
    };
    const stored = await connections.update(connected);
    const expected = connection({
      status: "connected",
      secretId: "secret-a",
      scopes: ["tweet.write"],
      destinations: connected.destinations,
      lastVerifiedAt: at(HOUR),
      updatedAt: at(HOUR),
      version: 2,
    });
    expect(stored).toEqual(expected);
    expect(await connections.findById("bot-a", "conn-a")).toEqual(expected);
    // The same base version again: someone else's write already moved it on.
    await expect(connections.update({ ...connected, status: "expired" })).rejects.toThrow(
      ConnectionConflictError,
    );
    await expect(connections.update(connection({ id: "missing" }))).rejects.toThrow(
      ConnectionConflictError,
    );
    await expect(connections.update({ ...stored, botId: "bot-b" })).rejects.toThrow(
      ConnectionConflictError,
    );
    expect(await connections.findById("bot-a", "conn-a")).toEqual(expected);
    const revoked = await connections.update({
      ...stored,
      status: "revoked",
      secretId: undefined,
      revokedAt: at(2 * HOUR),
      updatedAt: at(2 * HOUR),
    });
    expect(revoked.version).toBe(3);
    expect(await connections.findById("bot-a", "conn-a")).toEqual(revoked);
  });

  it("refuses a connected row without a secret, a revoked one with it, and shared secrets", async () => {
    const { connections, secrets } = await databaseRepos();
    await secrets.create(secret());
    await expect(connections.create(connection({ status: "connected" }))).rejects.toThrow();
    await expect(
      connections.create(connection({ status: "revoked", secretId: "secret-a", revokedAt: at(0) })),
    ).rejects.toThrow();
    await expect(connections.create(connection({ status: "revoked" }))).rejects.toThrow();
    await expect(connections.create(connection({ revokedAt: at(0) }))).rejects.toThrow();
    await expect(
      connections.create(connection({ scopes: Array.from({ length: 21 }, () => "s") })),
    ).rejects.toThrow();
    await expect(connections.create(connection({ stateHash: "abc" }))).rejects.toThrow();
    await connections.create(connection({ status: "connected", secretId: "secret-a" }));
    await expect(
      connections.create(connection({ id: "conn-b", status: "connected", secretId: "secret-a" })),
    ).rejects.toThrow();
    expect((await connections.listByBot("bot-a")).map((each) => each.id)).toEqual(["conn-a"]);
  });

  it("drops a bot's connections with the bot, and an owner's with the owner", async () => {
    const db = await migrated();
    const { connections } = await databaseRepos(db);
    await connections.create(connection());
    await connections.create(connection({ id: "conn-b", botId: "bot-b" }));
    await connections.create(connection({ id: "conn-c", botId: "bot-c", userId: "owner-b" }));
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect(await connections.findById("bot-a", "conn-a")).toBeNull();
    expect((await connections.listByUser("owner-a")).map((each) => each.id)).toEqual(["conn-b"]);
    await db.exec(`DELETE FROM "User" WHERE "id" = 'owner-b'`);
    expect(await connections.listByUser("owner-b")).toEqual([]);
  });
});

describe("Prisma/PostgreSQL secrets", () => {
  it("round-trips a record's bytes and key id", async () => {
    const { secrets } = await databaseRepos();
    expect(await secrets.findById("secret-a")).toBeNull();
    await secrets.create(secret());
    const found = await secrets.findById("secret-a");
    expect(found).toEqual(secret());
    expect(found?.ciphertext).toBeInstanceOf(Uint8Array);
    expect([...(found?.nonce ?? [])]).toEqual(Array.from({ length: 12 }, () => 9));
    await expect(secrets.create(secret({ keyId: "k2" }))).rejects.toThrow();
    expect((await secrets.findById("secret-a"))?.keyId).toBe("k1");
  });

  it("re-encrypts in place for key rotation, and ignores a record that is gone", async () => {
    const { secrets } = await databaseRepos();
    await secrets.create(secret());
    const rotated = secret({
      keyId: "k2",
      ciphertext: new Uint8Array([9, 8, 7]),
      nonce: new Uint8Array(12).fill(1),
    });
    await secrets.update(rotated);
    expect(await secrets.findById("secret-a")).toEqual(rotated);
    await secrets.update(secret({ id: "missing" }));
    expect(await secrets.findById("missing")).toBeNull();
  });

  it("deletes once, and refuses a short nonce or an empty record", async () => {
    const { secrets } = await databaseRepos();
    await secrets.create(secret());
    await secrets.delete("secret-a");
    await secrets.delete("secret-a");
    expect(await secrets.findById("secret-a")).toBeNull();
    await expect(secrets.create(secret({ nonce: new Uint8Array(11) }))).rejects.toThrow();
    await expect(secrets.create(secret({ nonce: new Uint8Array(16) }))).rejects.toThrow();
    await expect(secrets.create(secret({ ciphertext: new Uint8Array(0) }))).rejects.toThrow();
    await expect(secrets.create(secret({ keyId: "" }))).rejects.toThrow();
    expect(await secrets.findById("secret-a")).toBeNull();
  });
});

describe("Prisma/PostgreSQL standing grants", () => {
  it("round-trips a grant, keeps it to its bot and lists newest first", async () => {
    const { standingGrants } = await databaseRepos();
    expect(await standingGrants.findById("bot-a", "grant-a")).toBeNull();
    await standingGrants.create(grant());
    await standingGrants.create(grant({ id: "grant-b", scope: "repo_prs", createdAt: at(1000) }));
    await standingGrants.create(
      grant({ id: "grant-0", createdAt: at(1000), revokedAt: at(2000), expiresAt: at(DAY) }),
    );
    await standingGrants.create(grant({ id: "grant-c", botId: "bot-b", createdAt: at(5000) }));
    expect(await standingGrants.findById("bot-a", "grant-a")).toEqual(grant());
    expect(await standingGrants.findById("bot-b", "grant-a")).toBeNull();
    await expect(standingGrants.create(grant({ cap: 1 }))).rejects.toThrow();
    const ids = (list: StandingGrant[]) => list.map((each) => each.id);
    expect(ids(await standingGrants.listByBot("bot-a"))).toEqual(["grant-b", "grant-0", "grant-a"]);
    expect(ids(await standingGrants.listByBot("bot-b"))).toEqual(["grant-c"]);
    expect(await standingGrants.listByBot("bot-c")).toEqual([]);
  });

  it("stores a revoke, and ignores an update of a missing or another bot's grant", async () => {
    const { standingGrants } = await databaseRepos();
    await standingGrants.create(grant());
    const revoked = grant({ revokedAt: at(HOUR) });
    await standingGrants.update(revoked);
    expect(await standingGrants.findById("bot-a", "grant-a")).toEqual(revoked);
    await standingGrants.update(grant({ botId: "bot-b", cap: 50 }));
    await standingGrants.update(grant({ id: "missing" }));
    expect(await standingGrants.findById("bot-a", "grant-a")).toEqual(revoked);
    expect(await standingGrants.findById("bot-b", "grant-a")).toBeNull();
  });

  it("counts the items that went out under the grant since midnight UTC", async () => {
    const db = await migrated();
    const { standingGrants } = await databaseRepos(db);
    const now = new Date("2026-01-02T15:00:00.000Z");
    const midnight = new Date("2026-01-02T00:00:00.000Z");
    expect(await standingGrants.countUsedToday(grant(), now)).toBe(0);
    await ledgerItem(db, "item-1", { grantId: "grant-a", createdAt: midnight });
    await ledgerItem(db, "item-2", { grantId: "grant-a", createdAt: now });
    await ledgerItem(db, "item-3", {
      grantId: "grant-a",
      createdAt: new Date("2026-01-02T23:59:59.999Z"),
    });
    await ledgerItem(db, "item-yesterday", {
      grantId: "grant-a",
      createdAt: new Date("2026-01-01T23:59:59.999Z"),
    });
    // The owner's Post in the Feed and a card answer use no grant slot at the same destination.
    await ledgerItem(db, "item-approved", { createdAt: now, approvedAt: now });
    await ledgerItem(db, "item-card", { createdAt: now, blockId: "block-a" });
    await ledgerItem(db, "item-other-grant", {
      grantId: "grant-b",
      destinationId: "conn-a:news",
      createdAt: now,
    });
    await ledgerItem(db, "item-other-bot", { grantId: "grant-c", botId: "bot-b", createdAt: now });
    // Another bot's row naming this grant's id is never this bot's use.
    await ledgerItem(db, "item-foreign", { grantId: "grant-a", botId: "bot-b", createdAt: now });
    expect(await standingGrants.countUsedToday(grant(), now)).toBe(3);
    expect(await standingGrants.countUsedToday(grant({ id: "grant-b" }), now)).toBe(1);
    expect(await standingGrants.countUsedToday(grant({ id: "grant-c", botId: "bot-b" }), now)).toBe(
      1,
    );
    expect(await standingGrants.countUsedToday(grant({ id: "grant-c" }), now)).toBe(0);
    expect(await standingGrants.countUsedToday(grant({ id: "grant-missing" }), now)).toBe(0);
    expect(await standingGrants.countUsedToday(grant(), new Date("2026-01-03T00:00:00.000Z"))).toBe(
      0,
    );
  });

  it("bounds a card grant to drafts or pull requests, fifty a day and thirty days", async () => {
    const { standingGrants } = await databaseRepos();
    await standingGrants.create(grant({ id: "grant-max", cap: 50, expiresAt: at(30 * DAY) }));
    await expect(standingGrants.create(grant({ cap: 0 }))).rejects.toThrow();
    await expect(standingGrants.create(grant({ cap: 51 }))).rejects.toThrow();
    await expect(standingGrants.create(grant({ expiresAt: at(30 * DAY + 1) }))).rejects.toThrow();
    await expect(standingGrants.create(grant({ expiresAt: createdAt }))).rejects.toThrow();
    await expect(
      standingGrants.create(grant({ scope: "social" as StandingGrant["scope"] })),
    ).rejects.toThrow();
    await expect(standingGrants.create(grant({ destinationId: "blog" }))).rejects.toThrow();
    await expect(standingGrants.create(grant({ botId: "bot-missing" }))).rejects.toThrow();
    expect((await standingGrants.listByBot("bot-a")).map((each) => each.id)).toEqual(["grant-max"]);
  });

  it("drops a bot's grants with the bot", async () => {
    const db = await migrated();
    const { standingGrants } = await databaseRepos(db);
    await standingGrants.create(grant());
    await standingGrants.create(grant({ id: "grant-b", botId: "bot-b" }));
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect(await standingGrants.listByBot("bot-a")).toEqual([]);
    expect((await standingGrants.listByBot("bot-b")).map((each) => each.id)).toEqual(["grant-b"]);
  });
});

for (const [name, make] of [
  ["memory", async () => createMemoryRepos().standingGrants],
  ["Prisma/PostgreSQL", async () => (await databaseRepos()).standingGrants],
] as const) {
  describe(`${name} autopilot mandates`, () => {
    it("round-trips a mandate's autopilot fields, and a card grant carries none", async () => {
      const grants = await make();
      const paused = mandate({ id: "mandate-paused", pausedAt: at(HOUR), pauseReason: "spend" });
      await grants.create(grant());
      await grants.create(mandate());
      await grants.create(articles());
      await grants.create(paused);
      expect(await grants.findById("bot-a", "grant-a")).toEqual(grant());
      expect(Object.keys((await grants.findById("bot-a", "grant-a")) ?? {}).sort()).toEqual(
        Object.keys(grant()).sort(),
      );
      expect(await grants.findById("bot-a", "mandate-x")).toEqual(mandate());
      expect(await grants.findById("bot-a", "mandate-cms")).toEqual(articles());
      expect(await grants.findById("bot-a", "mandate-paused")).toEqual(paused);
      expect((await grants.listByBot("bot-a")).map((each) => each.id).sort()).toEqual([
        "grant-a",
        "mandate-cms",
        "mandate-paused",
        "mandate-x",
      ]);
    });

    it("pauses and resumes only an unrevoked grant, touching nothing else", async () => {
      const grants = await make();
      await grants.create(mandate());
      expect(await grants.pause("bot-a", "mandate-x", at(HOUR), "rate_limit")).toBe(true);
      expect(await grants.findById("bot-a", "mandate-x")).toEqual(
        mandate({ pausedAt: at(HOUR), pauseReason: "rate_limit" }),
      );
      // Another bot's grant or an unknown one is never written.
      expect(await grants.pause("bot-b", "mandate-x", null, null)).toBe(false);
      expect(await grants.pause("bot-a", "missing", null, null)).toBe(false);
      expect(await grants.findById("bot-a", "mandate-x")).toEqual(
        mandate({ pausedAt: at(HOUR), pauseReason: "rate_limit" }),
      );
      // Resumed, the grant reads exactly as the Allow wrote it.
      expect(await grants.pause("bot-a", "mandate-x", null, null)).toBe(true);
      expect(await grants.findById("bot-a", "mandate-x")).toEqual(mandate());
      expect((await grants.findById("bot-a", "mandate-x"))?.pausedAt).toBeUndefined();
      expect((await grants.findById("bot-a", "mandate-x"))?.pauseReason).toBeUndefined();
    });

    it("pause then revoke: revoked once, keeping the breaker's reason", async () => {
      const grants = await make();
      await grants.create(mandate());
      expect(await grants.pause("bot-a", "mandate-x", at(HOUR), "spend")).toBe(true);
      expect(await grants.revoke("bot-a", "mandate-x", at(2 * HOUR))).toBe(true);
      const revoked = mandate({
        pausedAt: at(HOUR),
        pauseReason: "spend",
        revokedAt: at(2 * HOUR),
      });
      expect(await grants.findById("bot-a", "mandate-x")).toEqual(revoked);
      // A second revoke (Turn off racing a breaker) changes nothing.
      expect(await grants.revoke("bot-a", "mandate-x", at(3 * HOUR), "stops")).toBe(false);
      expect(await grants.findById("bot-a", "mandate-x")).toEqual(revoked);
    });

    it("revoke then a stale pause: the grant stays revoked and the pause writes nothing", async () => {
      const grants = await make();
      await grants.create(mandate());
      expect(await grants.revoke("bot-a", "mandate-x", at(HOUR))).toBe(true);
      expect(await grants.pause("bot-a", "mandate-x", at(2 * HOUR), "failures")).toBe(false);
      expect(await grants.pause("bot-a", "mandate-x", null, null)).toBe(false);
      expect(await grants.findById("bot-a", "mandate-x")).toEqual(mandate({ revokedAt: at(HOUR) }));
      // Three Stops end a mandate with their reason; another bot can't end it.
      await grants.create(articles());
      expect(await grants.revoke("bot-b", "mandate-cms", at(HOUR), "stops")).toBe(false);
      expect(await grants.revoke("bot-a", "mandate-cms", at(HOUR), "stops")).toBe(true);
      expect(await grants.findById("bot-a", "mandate-cms")).toEqual(
        articles({ revokedAt: at(HOUR), pauseReason: "stops" }),
      );
      // A card grant revokes the same targeted way.
      await grants.create(grant());
      expect(await grants.revoke("bot-a", "grant-a", at(HOUR))).toBe(true);
      expect(await grants.findById("bot-a", "grant-a")).toEqual(grant({ revokedAt: at(HOUR) }));
      expect(await grants.revoke("bot-a", "missing", at(HOUR))).toBe(false);
    });
  });
}

describe("Prisma/PostgreSQL autopilot mandate constraints", () => {
  it("accepts the two autopilot scopes for thirty days, and refuses an unknown scope", async () => {
    const { standingGrants } = await databaseRepos();
    await standingGrants.create(mandate());
    await standingGrants.create(articles());
    await expect(
      standingGrants.create(mandate({ id: "mandate-li", scope: "linkedin_posts" as "x_posts" })),
    ).rejects.toThrow();
    await expect(
      standingGrants.create(mandate({ id: "mandate-long", expiresAt: at(31 * DAY) })),
    ).rejects.toThrow();
    expect((await standingGrants.listByBot("bot-a")).map((each) => each.id).sort()).toEqual([
      "mandate-cms",
      "mandate-x",
    ]);
  });

  it("keeps the autopilot fields to mandates, and every field a mandate needs on it", async () => {
    const { standingGrants } = await databaseRepos();
    for (const bad of [
      // A card grant carries none of them.
      grant({ holdMinutes: 120 }),
      grant({ minGapMinutes: 180 }),
      grant({ feeCapMillicents: 500_000 }),
      grant({ consentVersion: 1 }),
      grant({ pausedAt: at(HOUR) }),
      grant({ pauseReason: "spend" }),
      // A mandate carries every one, and a fee limit exactly when it covers X.
      mandate({ feeCapMillicents: undefined }),
      articles({ feeCapMillicents: 500_000 }),
      mandate({ holdMinutes: undefined }),
      mandate({ minGapMinutes: undefined }),
      mandate({ consentVersion: undefined }),
      articles({ holdMinutes: undefined }),
      // Storage bounds.
      mandate({ consentVersion: 0 }),
      mandate({ holdMinutes: -1 }),
      mandate({ holdMinutes: 10_081 }),
      mandate({ minGapMinutes: 10_081 }),
      mandate({ feeCapMillicents: -1 }),
      mandate({ pauseReason: "tired" as PauseReason }),
      mandate({ cap: 0 }),
    ]) {
      await expect(standingGrants.create(bad)).rejects.toThrow();
    }
    expect(await standingGrants.listByBot("bot-a")).toEqual([]);
    // At the bounds, and with every pause reason.
    await standingGrants.create(
      mandate({ holdMinutes: 0, minGapMinutes: 10_080, feeCapMillicents: 0, consentVersion: 2 }),
    );
    const reasons: PauseReason[] = [
      "removed",
      "reconnect",
      "rate_limit",
      "refused",
      "failures",
      "spend",
      "stops",
    ];
    for (const pauseReason of reasons) {
      await standingGrants.create(
        mandate({ id: `mandate-${pauseReason}`, pausedAt: at(HOUR), pauseReason }),
      );
    }
    expect(await standingGrants.listByBot("bot-a")).toHaveLength(1 + reasons.length);
  });

  it("never lets a card grant carry a pause or a reason", async () => {
    const { standingGrants } = await databaseRepos();
    await standingGrants.create(grant());
    await expect(standingGrants.pause("bot-a", "grant-a", at(HOUR), "spend")).rejects.toThrow();
    await expect(standingGrants.revoke("bot-a", "grant-a", at(HOUR), "stops")).rejects.toThrow();
    expect(await standingGrants.findById("bot-a", "grant-a")).toEqual(grant());
  });

  it("drops a bot's mandates with the bot", async () => {
    const db = await migrated();
    const { standingGrants } = await databaseRepos(db);
    await standingGrants.create(mandate());
    await standingGrants.create(mandate({ id: "mandate-b", botId: "bot-b" }));
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect(await standingGrants.findById("bot-a", "mandate-x")).toBeNull();
    expect((await standingGrants.listByBot("bot-b")).map((each) => each.id)).toEqual(["mandate-b"]);
  });
});
