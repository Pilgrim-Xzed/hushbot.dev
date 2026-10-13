import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { CMO_SECTIONS } from "@hush/contracts";
import {
  cmoPageId,
  cmoSectionId,
  createBotLocks,
  retryBotTemplateSetup,
  templateSpaceId,
} from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const NOW = new Date("2026-10-12T08:00:00.000Z");
/** The Page table's columns: what Prisma accepts for a page, and nothing else. */
const PAGE_COLUMNS = [
  "id",
  "teamId",
  "spaceId",
  "parentId",
  "title",
  "body",
  "position",
  "revision",
  "updatedBy",
  "createdAt",
  "updatedAt",
];
const SPACE_COLUMNS = ["id", "teamId", "name", "createdAt", "updatedAt"];
const SKILL_COLUMNS = ["botId", "skillId", "enabled", "createdAt", "updatedAt"];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

/** A database built the way `prisma migrate deploy` builds one, with an owner and a pending CMO. */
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
  await db.query(
    `INSERT INTO "User" ("id", "accountHash", "createdAt") VALUES ('owner-a', 'hash-a', now())`,
  );
  await db.query(
    `INSERT INTO "Team" ("id", "ownerId", "name", "createdAt") VALUES ('team-a', 'owner-a', 'Example Co', now())`,
  );
  await db.query(
    `INSERT INTO "Bot" ("id", "userId", "name", "templateId", "templateSpaceId", "templateSetup", "createdAt")
     VALUES ('bot-a', 'owner-a', 'CMO', 'cmo', $1, 'pending', now())`,
    [templateSpaceId("bot-a")],
  );
  return db;
}

type Row = Record<string, unknown>;

const value = (input: unknown) =>
  input instanceof Date ? input.toISOString().replace("Z", "") : (input ?? null);

/** Inserts exactly `columns`: a key the table lacks fails, as it does in Prisma. */
async function insert(db: PGlite, table: string, columns: readonly string[], data: Row) {
  expect(Object.keys(data).sort()).toEqual([...columns].sort());
  await db.query(
    `INSERT INTO "${table}" (${columns.map((name) => `"${name}"`).join(", ")})
     VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
    columns.map((name) => value(data[name])),
  );
}

/**
 * The real repository over an offline PostgreSQL engine: each Prisma call the
 * template setup makes is answered with the SQL it stands for, inside one
 * transaction, and any other call fails the test.
 */
function standIn(db: PGlite) {
  const pageCreates: Row[] = [];
  const client = {
    bot: {
      async findUnique({ where }: { where: { id: string } }) {
        return (await db.query<Row>(`SELECT * FROM "Bot" WHERE "id" = $1`, [where.id])).rows[0];
      },
      async updateMany({
        where,
        data,
      }: {
        where: { id: string; userId: string; templateSetup: string };
        data: { templateSetup: string };
      }) {
        const updated = await db.query(
          `UPDATE "Bot" SET "templateSetup" = $1
           WHERE "id" = $2 AND "userId" = $3 AND "templateSetup" = $4 RETURNING 1`,
          [data.templateSetup, where.id, where.userId, where.templateSetup],
        );
        return { count: updated.rows.length };
      },
    },
    team: {
      async findUnique({ where }: { where: { id?: string; ownerId?: string } }) {
        const [column, key] = where.id ? ["id", where.id] : ["ownerId", where.ownerId];
        return (
          (await db.query<Row>(`SELECT * FROM "Team" WHERE "${column}" = $1`, [key])).rows[0] ??
          null
        );
      },
    },
    space: {
      async findMany({ where }: { where: { teamId: string } }) {
        return (await db.query<Row>(`SELECT * FROM "Space" WHERE "teamId" = $1`, [where.teamId]))
          .rows;
      },
      async create({ data }: { data: Row }) {
        await insert(db, "Space", SPACE_COLUMNS, data);
      },
    },
    page: {
      async create({ data }: { data: Row }) {
        pageCreates.push(data);
        await insert(db, "Page", PAGE_COLUMNS, data);
      },
    },
    botSkill: {
      async upsert({ create }: { create: Row }) {
        await insert(db, "BotSkill", SKILL_COLUMNS, create);
      },
    },
    async $transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      await db.query("BEGIN");
      try {
        const result = await work(client);
        await db.query("COMMIT");
        return result;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    },
  };
  return { repos: createPrismaRepos(client as unknown as PrismaClient), pageCreates };
}

describe("CMO template setup on PostgreSQL", () => {
  it("reaches ready with four sections and fourteen fixed pages, parents created first", async () => {
    const db = await migrated();
    const { repos, pageCreates } = standIn(db);
    const bot = await retryBotTemplateSetup(
      { repos, now: () => NOW, locks: createBotLocks() },
      { userId: "owner-a", botId: "bot-a" },
    );
    expect(bot.templateSetup).toBe("ready");
    const spaceId = templateSpaceId("bot-a");
    // Every page object carries the table's columns only: no role reaches Prisma.
    expect(pageCreates).toHaveLength(18);
    for (const data of pageCreates)
      expect(Object.keys(data).sort()).toEqual([...PAGE_COLUMNS].sort());
    const order = pageCreates.map((data) => data.id);
    for (const data of pageCreates) {
      if (data.parentId !== null) {
        expect(order.indexOf(data.parentId)).toBeLessThan(order.indexOf(data.id));
      }
    }
    const pages = (
      await db.query<{ id: string; parentId: string | null; title: string; position: number }>(
        `SELECT "id", "parentId", "title", "position" FROM "Page" WHERE "spaceId" = $1`,
        [spaceId],
      )
    ).rows;
    expect(pages).toHaveLength(18);
    for (const section of CMO_SECTIONS) {
      const sectionId = cmoSectionId(spaceId, section.key);
      expect(pages.find((page) => page.id === sectionId)).toMatchObject({
        parentId: null,
        title: section.title,
      });
      expect(
        pages
          .filter((page) => page.parentId === sectionId)
          .sort((a, b) => a.position - b.position)
          .map((page) => page.id),
      ).toEqual(section.roles.map((role) => cmoPageId(spaceId, role)));
    }
    expect((await db.query(`SELECT "templateSetup" FROM "Bot" WHERE "id" = 'bot-a'`)).rows).toEqual(
      [{ templateSetup: "ready" }],
    );
  });
});
