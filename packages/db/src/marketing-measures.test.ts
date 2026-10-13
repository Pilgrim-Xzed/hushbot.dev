import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { MarketingMeasure, MarketingMeasureRepo } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const DAY_MS = 86_400_000;
/** analytics.pull keeps a bot's days for 120 days and passes the cutoff day to `prune`. */
const KEEP_DAYS = 120;
const now = new Date("2026-10-13T08:00:00.000Z");
const dayKey = (date: Date) => date.toISOString().slice(0, 10);
const cutoff = dayKey(new Date(now.getTime() - KEEP_DAYS * DAY_MS));

/** One day of a bot's own site figures (fictional counts). */
const measure = (day: string, over: Partial<MarketingMeasure> = {}): MarketingMeasure => ({
  botId: "bot-a",
  day,
  clicks: 12,
  impressions: 340,
  sessions: 56,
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
    INSERT INTO "User" ("id", "accountHash", "createdAt") VALUES ('owner-a', 'hash-a', now());
    INSERT INTO "Bot" ("id", "userId", "name", "createdAt") VALUES
      ('bot-a', 'owner-a', 'Bot A', now()), ('bot-b', 'owner-a', 'Bot B', now());
  `);
  return db;
}

const COLUMNS = ["botId", "day", "clicks", "impressions", "sessions"] as const;
const COUNTS = ["clicks", "impressions", "sessions"] as const;
const select = COLUMNS.map((name) => `"${name}"`).join(", ");

type Row = Record<string, unknown>;
type Key = { botId_day: { botId: string; day: string } };

/** A PostgreSQL error from PGlite, by its SQLSTATE code. */
function sqlState(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/** What Prisma throws for a known request error: its code is all the repository reads. */
function prismaError(code: string): Error {
  return Object.assign(new Error(`Fictional Prisma error ${code}`), { code });
}

interface Options {
  /**
   * The first upsert loses a race: another pull inserts the same day (with these counts)
   * between the upsert's read and its insert, and Prisma reports the taken key.
   */
  raceWith?: Pick<MarketingMeasure, "clicks" | "impressions" | "sessions">;
}

/**
 * The real repository over an offline PostgreSQL engine: each Prisma call it
 * makes is answered with the SQL it stands for, and an argument shape the
 * stand-in does not know fails the test. A taken key comes back as Prisma
 * reports it (P2002), an update that matched no row as P2025.
 */
async function databaseRepo(db?: PGlite, options: Options = {}): Promise<MarketingMeasureRepo> {
  const database = db ?? (await migrated());
  let race = options.raceWith;
  const client = {
    marketingMeasure: {
      async upsert(args: unknown) {
        const { where, create, update } = args as { where: Key; create: Row; update: Row };
        expect(args).toEqual({
          where: { botId_day: { botId: create.botId, day: create.day } },
          create,
          update,
        });
        expect(Object.keys(create).sort()).toEqual([...COLUMNS].sort());
        expect(Object.keys(update).sort()).toEqual([...COUNTS].sort());
        if (race) {
          const counts = race;
          race = undefined;
          await database.query(
            `INSERT INTO "MarketingMeasure" (${select}) VALUES ($1, $2, $3, $4, $5)`,
            [where.botId_day.botId, where.botId_day.day, ...COUNTS.map((name) => counts[name])],
          );
          throw prismaError("P2002");
        }
        // PostgreSQL's native upsert: one INSERT … ON CONFLICT on the primary key.
        const saved = await database.query<Row>(
          `INSERT INTO "MarketingMeasure" (${select}) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT ("botId", "day") DO UPDATE
           SET "clicks" = $6, "impressions" = $7, "sessions" = $8
           RETURNING ${select}`,
          [...COLUMNS.map((name) => create[name]), ...COUNTS.map((name) => update[name])],
        );
        return saved.rows[0];
      },
      async update(args: unknown) {
        const { where, data } = args as { where: Key; data: Row };
        expect(args).toEqual({ where: { botId_day: where.botId_day }, data });
        expect(Object.keys(data).sort()).toEqual([...COUNTS].sort());
        const updated = await database.query<Row>(
          `UPDATE "MarketingMeasure" SET "clicks" = $1, "impressions" = $2, "sessions" = $3
           WHERE "botId" = $4 AND "day" = $5 RETURNING ${select}`,
          [...COUNTS.map((name) => data[name]), where.botId_day.botId, where.botId_day.day],
        );
        if (updated.rows.length === 0) throw prismaError("P2025");
        return updated.rows[0];
      },
      async findMany(args: unknown) {
        const { where, take } = args as { where: { botId: string }; take: number };
        expect(args).toEqual({ where: { botId: where.botId }, orderBy: { day: "desc" }, take });
        const found = await database.query<Row>(
          `SELECT ${select} FROM "MarketingMeasure" WHERE "botId" = $1
           ORDER BY "day" DESC LIMIT $2`,
          [where.botId, take],
        );
        return found.rows;
      },
      async deleteMany(args: unknown) {
        const { where } = args as { where: { botId: string; day: { lt: string } } };
        expect(args).toEqual({ where: { botId: where.botId, day: { lt: where.day.lt } } });
        const deleted = await database.query(
          `DELETE FROM "MarketingMeasure" WHERE "botId" = $1 AND "day" < $2 RETURNING "day"`,
          [where.botId, where.day.lt],
        );
        return { count: deleted.rows.length };
      },
    },
  };
  return createPrismaRepos(client as unknown as PrismaClient).marketingMeasures;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

for (const [name, make] of [
  ["memory", async () => createMemoryRepos().marketingMeasures],
  ["Prisma/PostgreSQL", () => databaseRepo()],
] as const) {
  describe(`${name} daily site figures`, () => {
    it("keeps one row per bot and day, newest day first, at most the limit", async () => {
      const repo = await make();
      expect(await repo.list("bot-a", 90)).toEqual([]);
      await repo.upsert(measure("2026-10-10"));
      await repo.upsert(measure("2026-10-12", { clicks: 0, impressions: 0, sessions: 0 }));
      await repo.upsert(measure("2026-10-11", { sessions: 7 }));
      await repo.upsert(measure("2026-10-12", { botId: "bot-b", clicks: 3 }));
      expect(await repo.list("bot-a", 90)).toEqual([
        measure("2026-10-12", { clicks: 0, impressions: 0, sessions: 0 }),
        measure("2026-10-11", { sessions: 7 }),
        measure("2026-10-10"),
      ]);
      expect((await repo.list("bot-a", 2)).map((row) => row.day)).toEqual([
        "2026-10-12",
        "2026-10-11",
      ]);
      expect(await repo.list("bot-a", 0)).toEqual([]);
      expect(await repo.list("bot-b", 90)).toEqual([
        measure("2026-10-12", { botId: "bot-b", clicks: 3 }),
      ]);
      expect(await repo.list("bot-missing", 90)).toEqual([]);
    });

    it("replaces a day's counts when the day is pulled again", async () => {
      const repo = await make();
      await repo.upsert(measure("2026-10-12"));
      await repo.upsert(measure("2026-10-12", { clicks: 15, impressions: 402, sessions: 0 }));
      expect(await repo.list("bot-a", 90)).toEqual([
        measure("2026-10-12", { clicks: 15, impressions: 402, sessions: 0 }),
      ]);
    });

    it("keeps a figure no property read as null, never 0 (R20)", async () => {
      const repo = await make();
      // Search Console alone reads no sessions; Analytics alone, no clicks or impressions.
      await repo.upsert(measure("2026-10-11", { sessions: null }));
      await repo.upsert(measure("2026-10-12", { clicks: null, impressions: null }));
      expect(await repo.list("bot-a", 90)).toEqual([
        measure("2026-10-12", { clicks: null, impressions: null }),
        measure("2026-10-11", { sessions: null }),
      ]);
    });

    it("returns copies, so a caller's change never reaches the store", async () => {
      const repo = await make();
      const written = measure("2026-10-12");
      await repo.upsert(written);
      written.clicks = 999;
      const [read] = await repo.list("bot-a", 1);
      expect(read).toEqual(measure("2026-10-12"));
      if (read) read.sessions = 999;
      expect(await repo.list("bot-a", 1)).toEqual([measure("2026-10-12")]);
    });

    it("prunes the bot's days older than 120 days, keeping the cutoff day and other bots'", async () => {
      expect(cutoff).toBe("2026-06-15");
      const repo = await make();
      for (const day of ["2026-01-31", "2026-06-14", cutoff, "2026-08-01", dayKey(now)]) {
        await repo.upsert(measure(day));
      }
      await repo.upsert(measure("2026-06-14", { botId: "bot-b" }));
      expect(await repo.prune("bot-a", cutoff)).toBe(2);
      expect((await repo.list("bot-a", 90)).map((row) => row.day)).toEqual([
        "2026-10-13",
        "2026-08-01",
        "2026-06-15",
      ]);
      // Nothing left to prune; another bot's old day waits for its own pull.
      expect(await repo.prune("bot-a", cutoff)).toBe(0);
      expect(await repo.prune("bot-missing", cutoff)).toBe(0);
      expect(await repo.list("bot-b", 90)).toEqual([measure("2026-06-14", { botId: "bot-b" })]);
    });

    it("refuses a day that is no YYYY-MM-DD key and a count that is no whole number from 0 that fits", async () => {
      const repo = await make();
      for (const bad of [
        measure("12 Oct"),
        measure("2026-10-12T00:00"),
        measure("2026-1-2"),
        measure(""),
        measure("2026-10-12", { clicks: -1 }),
        measure("2026-10-12", { impressions: -340 }),
        measure("2026-10-12", { sessions: -1 }),
        measure("2026-10-12", { clicks: 1.5 }),
        measure("2026-10-12", { sessions: Number.NaN }),
        // Past PostgreSQL's INTEGER: memory refuses it as the column does.
        measure("2026-10-12", { impressions: 2_147_483_648 }),
      ]) {
        await expect(repo.upsert(bad)).rejects.toThrow();
      }
      expect(await repo.list("bot-a", 90)).toEqual([]);
      // A refused pull leaves the day's earlier counts as they were.
      await repo.upsert(measure("2026-10-12"));
      await expect(repo.upsert(measure("2026-10-12", { clicks: -1 }))).rejects.toThrow();
      expect(await repo.list("bot-a", 90)).toEqual([measure("2026-10-12")]);
    });
  });
}

describe("Prisma/PostgreSQL daily site figures table", () => {
  it("goes with its bot, and refuses figures for an unknown bot", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    await repo.upsert(measure("2026-10-12"));
    await repo.upsert(measure("2026-10-12", { botId: "bot-b" }));
    const orphan = await repo.upsert(measure("2026-10-12", { botId: "bot-missing" })).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(sqlState(orphan)).toBe("23503");
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect(await repo.list("bot-a", 90)).toEqual([]);
    expect(await repo.list("bot-b", 90)).toEqual([measure("2026-10-12", { botId: "bot-b" })]);
  });

  it("refuses a malformed day and a negative count by the CHECKs memory mirrors", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    const refusal = (bad: MarketingMeasure) =>
      repo.upsert(bad).then(
        () => undefined,
        (error: unknown) => ({
          state: sqlState(error),
          constraint: (error as { constraint?: unknown }).constraint,
        }),
      );
    expect(await refusal(measure("12 Oct"))).toEqual({
      state: "23514",
      constraint: "MarketingMeasure_day_check",
    });
    for (const count of COUNTS) {
      expect(await refusal(measure("2026-10-12", { [count]: -1 }))).toEqual({
        state: "23514",
        constraint: "MarketingMeasure_counts_check",
      });
    }
    expect((await db.query(`SELECT count(*)::int AS "n" FROM "MarketingMeasure"`)).rows).toEqual([
      { n: 0 },
    ]);
  });

  it("stores the counts the pull read when another pull inserted the day first", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db, { raceWith: { clicks: 1, impressions: 2, sessions: 3 } });
    await repo.upsert(measure("2026-10-12"));
    expect(await repo.list("bot-a", 90)).toEqual([measure("2026-10-12")]);
    // A refusal that is no taken key still reaches the caller, and leaves the day as it was.
    await expect(repo.upsert(measure("2026-10-12", { sessions: -1 }))).rejects.toThrow();
    expect(await repo.list("bot-a", 90)).toEqual([measure("2026-10-12")]);
  });
});
