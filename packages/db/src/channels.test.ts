import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { ChannelRecord } from "@hush/core";
import { ChannelMessageConflictError, ChannelNameConflictError } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import { createPrismaChannelRepo } from "./channels.js";
import type { Prisma, PrismaClient } from "./generated/client.js";

const migration = readFileSync(
  new URL("../prisma/migrations/20261015010000_workspace_channels/migration.sql", import.meta.url),
  "utf8",
);
const databases: PGlite[] = [];
const at = new Date("2026-10-15T08:00:00Z");

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

async function setup() {
  const db = new PGlite();
  databases.push(db);
  await db.exec(`
    CREATE TABLE "Team" ("id" TEXT PRIMARY KEY, "ownerId" TEXT NOT NULL UNIQUE);
    CREATE TABLE "TeamMember" (
      "id" TEXT PRIMARY KEY, "teamId" TEXT NOT NULL REFERENCES "Team"("id") ON DELETE CASCADE,
      "userId" TEXT NOT NULL, UNIQUE ("teamId", "userId")
    );
    INSERT INTO "Team" VALUES ('team-a', 'owner-a'), ('team-b', 'owner-b');
    INSERT INTO "TeamMember" VALUES ('member-a', 'team-a', 'user-a');
  `);
  await db.exec(migration);
  // Run the adapter's real parameterized SQL against an offline PostgreSQL engine.
  const client = {
    $transaction: <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
      db.transaction(async (tx) => {
        const raw = {
          $queryRaw: async <R>(query: Prisma.Sql): Promise<R> =>
            (await tx.query(query.text, [...query.values])).rows as R,
        };
        return work(raw as unknown as Prisma.TransactionClient);
      }),
  } as unknown as PrismaClient;
  return { db, repo: createPrismaChannelRepo(client) };
}

function channel(overrides: Partial<ChannelRecord> = {}): ChannelRecord {
  return {
    id: "public-a",
    teamId: "team-a",
    name: "general",
    visibility: "public",
    createdByMemberId: "team-a",
    memberIds: [],
    botIds: [],
    createdAt: at,
    ...overrides,
  };
}

function message(overrides = {}) {
  return {
    channelId: "public-a",
    userId: "user-a",
    id: "message-a",
    clientNonce: "nonce-a",
    text: "Example message",
    createdAt: at,
    ...overrides,
  };
}

describe("workspace channel PostgreSQL repository", () => {
  it("creates defaults once and keeps private names outside the shared namespace", async () => {
    const { repo } = await setup();
    const first = await repo.ensureDefault(channel(), "owner-a");
    expect(await repo.ensureDefault(channel({ id: "retry" }), "owner-a")).toEqual(first);
    expect(await repo.ensureDefault(channel({ id: "member-retry" }), "user-a")).toEqual(first);
    expect(
      await repo.ensureDefault(channel({ id: "announcements", name: "announcements" }), "user-a"),
    ).not.toBeNull();
    expect(await repo.create(channel({ id: "outsider", teamId: "team-b" }), "owner-a")).toBeNull();
    await expect(repo.create(channel({ id: "duplicate" }), "owner-a")).rejects.toBeInstanceOf(
      ChannelNameConflictError,
    );
    const secret = channel({
      id: "private-a",
      name: "planning",
      visibility: "private",
      memberIds: ["team-a"],
    });
    await repo.create(secret, "owner-a");
    await repo.create(
      channel({
        ...secret,
        id: "private-b",
        createdByMemberId: "member-a",
        memberIds: ["member-a"],
      }),
      "user-a",
    );
    await repo.create(channel({ id: "public-planning", name: "planning" }), "owner-a");
    expect((await repo.list("team-a", "user-a")).map((row) => row.id)).not.toContain("private-a");
    expect((await repo.list("team-a", "owner-a")).map((row) => row.id)).not.toContain("private-b");
    expect(await repo.find("private-b", "owner-a")).toBeNull();
    expect(await repo.find("private-a", "user-a")).toBeNull();
    expect(await repo.list("team-a", "owner-b")).toEqual([]);
  });

  it("checks current membership and never restores private grants after rejoining", async () => {
    const { db, repo } = await setup();
    await repo.create(channel(), "owner-a");
    await repo.create(
      channel({
        id: "private-a",
        name: "planning",
        visibility: "private",
        memberIds: ["team-a", "member-a"],
      }),
      "owner-a",
    );
    expect(await repo.append(message({ channelId: "private-a" }))).toMatchObject({
      authorMemberId: "member-a",
      seq: 1,
    });
    await db.exec(`DELETE FROM "TeamMember" WHERE "id" = 'member-a'`);
    expect(await repo.find("private-a", "user-a")).toBeNull();
    expect(await repo.messages("private-a", "user-a", 0, 200)).toBeNull();
    expect(await repo.append(message({ channelId: "private-a" }))).toBeNull();
    expect(await repo.append(message())).toBeNull();
    await db.exec(`INSERT INTO "TeamMember" VALUES ('member-new', 'team-a', 'user-a')`);
    expect(await repo.find("public-a", "user-a")).not.toBeNull();
    expect(await repo.find("private-a", "user-a")).toBeNull();
    expect(await repo.append(message({ channelId: "private-a" }))).toBeNull();
  });

  it("deduplicates sends, preserves sequence and guards reads and writes together", async () => {
    const { db, repo } = await setup();
    await repo.create(channel(), "owner-a");
    const first = await repo.append(message());
    expect(first).toMatchObject({ seq: 1, authorMemberId: "member-a" });
    expect(await repo.append(message({ id: "retry" }))).toEqual(first);
    await expect(repo.append(message({ text: "Changed retry" }))).rejects.toBeInstanceOf(
      ChannelMessageConflictError,
    );
    const next = await Promise.all([
      repo.append(message({ id: "message-b", clientNonce: "nonce-b" })),
      repo.append(message({ id: "message-c", clientNonce: "nonce-c" })),
    ]);
    expect(next.map((row) => row?.seq).sort()).toEqual([2, 3]);
    expect((await repo.messages("public-a", "owner-a", 1, 1))?.map((row) => row.seq)).toEqual([2]);
    expect(await repo.messages("public-a", "owner-b", 0, 200)).toBeNull();
    expect(await repo.append(message({ userId: "owner-b", id: "outsider" }))).toBeNull();
    await db.exec(`DELETE FROM "Team" WHERE "id" = 'team-a'`);
    expect((await db.query(`SELECT * FROM "ChannelMessage"`)).rows).toEqual([]);
    expect((await db.query(`SELECT * FROM "Channel"`)).rows).toEqual([]);
  });
});
