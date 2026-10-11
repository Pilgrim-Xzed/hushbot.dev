import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { EgressGrant, EgressGrantRepo, WorkspaceEgressGrant } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const createdAt = new Date("2026-01-02T03:04:05.000Z");

const grant = (over: Partial<EgressGrant> = {}): EgressGrant => ({
  botId: "bot-a",
  linkId: "00000000-0000-4000-8000-000000000001",
  deviceId: "device-1",
  createdAt,
  revokedAt: null,
  ...over,
});

const workspaceGrant = (over: Partial<WorkspaceEgressGrant> = {}): WorkspaceEgressGrant => ({
  userId: "owner-a",
  linkId: "00000000-0000-4000-8000-000000000002",
  deviceId: "device-1",
  createdAt,
  revokedAt: null,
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
      ('bot-a', 'owner-a', 'Sample bot', now()),
      ('bot-b', 'owner-a', 'Second bot', now()),
      ('bot-c', 'owner-b', 'Other bot', now());
  `);
  return db;
}

/**
 * The real repository over an offline PostgreSQL engine: each Prisma call it
 * makes is answered with the SQL it stands for, and an argument shape the
 * stand-in does not know fails the test.
 */
async function databaseRepo(db?: PGlite): Promise<EgressGrantRepo> {
  const database = db ?? (await migrated());
  // Prisma reads and writes TIMESTAMP(3) as UTC; so does this stand-in.
  const columns = `g."botId", g."linkId", g."deviceId", g."createdAt" AT TIME ZONE 'UTC' AS "createdAt", g."revokedAt" AT TIME ZONE 'UTC' AS "revokedAt"`;
  const utc = (date: Date | null) => date?.toISOString().replace("Z", "") ?? null;
  const rows = async (text: string, parameters: unknown[]) =>
    (await database.query<EgressGrant>(text, parameters)).rows;
  const client = {
    workspaceEgressGrant: {
      async findUnique({ where, ...rest }: { where: { userId: string } }) {
        expect(rest).toEqual({});
        const result = await database.query<WorkspaceEgressGrant>(
          `SELECT "userId", "linkId", "deviceId", "createdAt" AT TIME ZONE 'UTC' AS "createdAt",
           "revokedAt" AT TIME ZONE 'UTC' AS "revokedAt" FROM "WorkspaceEgressGrant" WHERE "userId" = $1`,
          [where.userId],
        );
        return result.rows[0] ?? null;
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { userId: string };
        create: WorkspaceEgressGrant;
        update: Omit<WorkspaceEgressGrant, "userId">;
      }) {
        expect(create).toEqual({ userId: where.userId, ...update });
        await database.query(
          `INSERT INTO "WorkspaceEgressGrant" ("userId", "linkId", "deviceId", "createdAt", "revokedAt")
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT ("userId") DO UPDATE SET "linkId" = $2, "deviceId" = $3, "createdAt" = $4, "revokedAt" = $5`,
          [
            where.userId,
            update.linkId,
            update.deviceId,
            utc(update.createdAt),
            utc(update.revokedAt),
          ],
        );
      },
      async updateMany(args: unknown) {
        const { where, data } = args as {
          where: { userId: string; revokedAt: null };
          data: { revokedAt: Date };
        };
        expect(args).toEqual({ where: { userId: where.userId, revokedAt: null }, data });
        const updated = await database.query(
          `UPDATE "WorkspaceEgressGrant" SET "revokedAt" = $2 WHERE "userId" = $1 AND "revokedAt" IS NULL RETURNING 1`,
          [where.userId, utc(data.revokedAt)],
        );
        return { count: updated.rows.length };
      },
    },
    egressGrant: {
      async findUnique({ where, ...rest }: { where: { botId: string } }) {
        expect(rest).toEqual({});
        return (
          (
            await rows(`SELECT ${columns} FROM "EgressGrant" g WHERE "botId" = $1`, [where.botId])
          )[0] ?? null
        );
      },
      async findMany(args: unknown) {
        const { where } = args as { where: { bot: { userId: string } } };
        expect(args).toEqual({
          where: { revokedAt: null, bot: { userId: where.bot.userId } },
          orderBy: [{ createdAt: "asc" }, { botId: "asc" }],
        });
        return rows(
          `SELECT ${columns} FROM "EgressGrant" g JOIN "Bot" b ON b."id" = g."botId"
           WHERE g."revokedAt" IS NULL AND b."userId" = $1 ORDER BY g."createdAt", g."botId"`,
          [where.bot.userId],
        );
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: EgressGrant;
        create: EgressGrant;
        update: Omit<EgressGrant, "botId">;
      }) {
        expect(create).toEqual({ botId: where.botId, ...update });
        await database.query(
          `INSERT INTO "EgressGrant" ("botId", "linkId", "deviceId", "createdAt", "revokedAt")
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT ("botId") DO UPDATE SET "linkId" = $2, "deviceId" = $3, "createdAt" = $4, "revokedAt" = $5`,
          [
            where.botId,
            update.linkId,
            update.deviceId,
            utc(update.createdAt),
            utc(update.revokedAt),
          ],
        );
      },
      async updateMany(args: unknown) {
        const { where, data } = args as {
          where: { botId: string; revokedAt: null };
          data: { revokedAt: Date };
        };
        expect(args).toEqual({ where: { botId: where.botId, revokedAt: null }, data });
        const updated = await database.query(
          `UPDATE "EgressGrant" SET "revokedAt" = $2 WHERE "botId" = $1 AND "revokedAt" IS NULL RETURNING 1`,
          [where.botId, utc(data.revokedAt)],
        );
        return { count: updated.rows.length };
      },
    },
  };
  return createPrismaRepos(client as unknown as PrismaClient).egressGrants;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

for (const [name, make] of [
  [
    "memory",
    async () => {
      const repos = createMemoryRepos();
      for (const [id, userId] of [
        ["bot-a", "owner-a"],
        ["bot-b", "owner-a"],
        ["bot-c", "owner-b"],
      ] as const) {
        await repos.bots.create({
          id,
          userId,
          name: id,
          description: "",
          character: "hush",
          createdAt,
        });
      }
      return repos.egressGrants;
    },
  ],
  ["Prisma/PostgreSQL", () => databaseRepo()],
] as const) {
  describe(`${name} egress grants`, () => {
    it("persists an independent workspace choice, revokes once and rotates on re-allow", async () => {
      const repo = await make();
      expect(await repo.findByWorkspace("owner-a")).toBeNull();
      await repo.upsertWorkspace(workspaceGrant());
      expect(await repo.findByWorkspace("owner-a")).toEqual(workspaceGrant());
      expect(await repo.findByWorkspace("owner-b")).toBeNull();
      const revokedAt = new Date("2026-02-01T00:00:00.000Z");
      await repo.revokeWorkspace("owner-a", revokedAt);
      await repo.revokeWorkspace("owner-a", new Date("2026-03-01T00:00:00.000Z"));
      await repo.revokeWorkspace("owner-b", revokedAt);
      expect(await repo.findByWorkspace("owner-a")).toEqual(workspaceGrant({ revokedAt }));
      expect(await repo.findByWorkspace("owner-b")).toBeNull();
      const again = workspaceGrant({
        linkId: "new-workspace-link",
        deviceId: "device-2",
        createdAt: revokedAt,
      });
      await repo.upsertWorkspace(again);
      expect(await repo.findByWorkspace("owner-a")).toEqual(again);
      expect(await repo.findByBot("bot-a")).toBeNull();
    });
    it("round-trips a grant, revokes it once and re-allows it with a new link", async () => {
      const repo = await make();
      expect(await repo.findByBot("bot-a")).toBeNull();
      await repo.upsert(grant());
      expect(await repo.findByBot("bot-a")).toEqual(grant());

      const revokedAt = new Date("2026-02-01T00:00:00.000Z");
      await repo.revoke("bot-a", revokedAt);
      await repo.revoke("bot-a", new Date("2026-03-01T00:00:00.000Z"));
      await repo.revoke("bot-b", revokedAt);
      expect(await repo.findByBot("bot-a")).toEqual(grant({ revokedAt }));
      expect(await repo.findByBot("bot-b")).toBeNull();

      const again = grant({
        linkId: "00000000-0000-4000-8000-000000000002",
        deviceId: "device-2",
        createdAt: revokedAt,
      });
      await repo.upsert(again);
      expect(await repo.findByBot("bot-a")).toEqual(again);
    });

    it("lists only the owner's active grants, by creation then bot", async () => {
      const repo = await make();
      const later = new Date(createdAt.getTime() + 1_000);
      await repo.upsert(grant({ botId: "bot-b", linkId: "link-b", createdAt: later }));
      await repo.upsert(grant({ botId: "bot-a", linkId: "link-a" }));
      await repo.upsert(grant({ botId: "bot-c", linkId: "link-c" }));
      expect((await repo.listActiveByUser("owner-a")).map((each) => each.linkId)).toEqual([
        "link-a",
        "link-b",
      ]);
      await repo.revoke("bot-a", later);
      expect(await repo.listActiveByUser("owner-a")).toEqual([
        grant({ botId: "bot-b", linkId: "link-b", createdAt: later }),
      ]);
      expect(await repo.listActiveByUser("owner-b")).toEqual([
        grant({ botId: "bot-c", linkId: "link-c" }),
      ]);
      expect(await repo.listActiveByUser("nobody")).toEqual([]);
    });
  });
}

describe("egress grant migration", () => {
  it("stores only opaque identifiers and timestamps for workspace routing", async () => {
    const db = await migrated();
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'WorkspaceEgressGrant' ORDER BY ordinal_position`,
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "userId",
      "linkId",
      "deviceId",
      "createdAt",
      "revokedAt",
    ]);
    const repo = await databaseRepo(db);
    await repo.upsertWorkspace(workspaceGrant());
    await expect(repo.upsertWorkspace(workspaceGrant({ userId: "owner-b" }))).rejects.toThrow();
    await expect(
      repo.upsertWorkspace(workspaceGrant({ userId: "missing", linkId: "missing-link" })),
    ).rejects.toThrow();
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect(await repo.findByWorkspace("owner-a")).toEqual(workspaceGrant());
    await db.exec(`DELETE FROM "User" WHERE "id" = 'owner-a'`);
    expect(await repo.findByWorkspace("owner-a")).toBeNull();
  });
  it("adds the table with one grant per bot and no column for an address or name", async () => {
    const db = await migrated();
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'EgressGrant' ORDER BY ordinal_position`,
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "botId",
      "linkId",
      "deviceId",
      "createdAt",
      "revokedAt",
    ]);
  });

  it("never lets two grants share a link, and drops a bot's grant with the bot", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    await repo.upsert(grant({ botId: "bot-a", linkId: "link-shared" }));
    await expect(repo.upsert(grant({ botId: "bot-b", linkId: "link-shared" }))).rejects.toThrow();
    await expect(repo.upsert(grant({ botId: "missing", linkId: "link-x" }))).rejects.toThrow();
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect(await repo.findByBot("bot-a")).toBeNull();
  });
});
