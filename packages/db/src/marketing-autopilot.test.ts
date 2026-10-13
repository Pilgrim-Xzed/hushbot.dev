import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { WeeklyPlan, WeeklyReview } from "@hush/contracts";
import { QUIET_FROM_DEFAULT, QUIET_TO_DEFAULT } from "@hush/contracts";
import type { MarketingAutopilot, MarketingAutopilotRepo } from "@hush/core";
import { createMemoryRepos, MarketingAutopilotConflictError } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { Prisma } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const createdAt = new Date("2026-10-12T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const at = (offset: number) => new Date(createdAt.getTime() + offset);

/** What a weekly review set for the week of 12 Oct (fictional). */
const plan: WeeklyPlan = {
  weekOf: "2026-10-12",
  cadence: { x: 14, linkedin: 3, cms: 2 },
  topics: ["Setup in five minutes", "Pricing at Example Co"],
  experiment: {
    channel: "x",
    change: "Open each post with a question",
    startsOn: "2026-10-12",
    endsOn: "2026-10-18",
    baseline: 0.026,
  },
};

/** The review of the week of 5 Oct: numbers that were measured, and none that were not. */
const review: WeeklyReview = {
  weekOf: "2026-10-05",
  channels: [
    {
      channel: "x",
      out: 12,
      removed: 0,
      measured: 9,
      impressions: 4210,
      engagedRate: 0.029,
      visits: 31,
    },
    { channel: "linkedin", out: 3, removed: 0 },
    { channel: "cms", out: 1, removed: 0, visits: 85 },
  ],
  tried: {
    channel: "x",
    change: "Post at 8:30 AM instead of noon",
    startsOn: "2026-09-28",
    endsOn: "2026-10-04",
    baseline: 0.026,
    verdict: "better",
    rate: 0.036,
    posts: 12,
  },
  learned: "Questions drew more replies than links.",
  ownerAsk: "Allow Articles to go out on their own.",
  pageId: "page-results",
};

const settings = (over: Partial<MarketingAutopilot> = {}): MarketingAutopilot => ({
  botId: "bot-a",
  pausedAt: null,
  quietFrom: QUIET_FROM_DEFAULT,
  quietTo: QUIET_TO_DEFAULT,
  discloseAi: false,
  version: 7,
  createdAt,
  updatedAt: createdAt,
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

const COLUMNS = [
  "botId",
  "pausedAt",
  "quietFrom",
  "quietTo",
  "discloseAi",
  "plan",
  "review",
  "version",
  "createdAt",
  "updatedAt",
] as const;
const TIMESTAMPS = new Set(["pausedAt", "createdAt", "updatedAt"]);
const JSON_COLUMNS = new Set(["plan", "review"]);

type Row = Record<string, unknown>;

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

/**
 * The real repository over an offline PostgreSQL engine: each Prisma call it
 * makes is answered with the SQL it stands for, and an argument shape the
 * stand-in does not know fails the test. Errors come back as Prisma reports
 * them: P2002 for a taken key, P2025 when an update matched no row.
 */
async function databaseRepo(db?: PGlite): Promise<MarketingAutopilotRepo> {
  const database = db ?? (await migrated());
  // Prisma reads and writes TIMESTAMP(3) as UTC; so does this stand-in.
  const select = COLUMNS.map((name) =>
    TIMESTAMPS.has(name) ? `"${name}" AT TIME ZONE 'UTC' AS "${name}"` : `"${name}"`,
  ).join(", ");
  const param = (name: string, value: unknown) => {
    // DbNull is how Prisma writes SQL NULL to a nullable JSON column; it refuses a plain null.
    if (JSON_COLUMNS.has(name)) expect(value).not.toBeNull();
    if (value === null || value === undefined || value === Prisma.DbNull) return null;
    if (TIMESTAMPS.has(name)) return (value as Date).toISOString().replace("Z", "");
    if (JSON_COLUMNS.has(name)) return JSON.stringify(value);
    return value;
  };
  const placeholder = (name: string, index: number) =>
    JSON_COLUMNS.has(name) ? `$${index}::jsonb` : `$${index}`;
  const client = {
    marketingAutopilot: {
      async findUnique(args: unknown) {
        const { where } = args as { where: { botId: string } };
        expect(args).toEqual({ where: { botId: where.botId } });
        const found = await database.query<Row>(
          `SELECT ${select} FROM "MarketingAutopilot" WHERE "botId" = $1`,
          [where.botId],
        );
        return found.rows[0] ?? null;
      },
      async create(args: unknown) {
        const { data } = args as { data: Row };
        expect(args).toEqual({ data });
        expect(Object.keys(data).sort()).toEqual([...COLUMNS].sort());
        try {
          const created = await database.query<Row>(
            `INSERT INTO "MarketingAutopilot" (${COLUMNS.map((name) => `"${name}"`).join(", ")})
             VALUES (${COLUMNS.map((name, index) => placeholder(name, index + 1)).join(", ")})
             RETURNING ${select}`,
            COLUMNS.map((name) => param(name, data[name])),
          );
          return created.rows[0];
        } catch (error) {
          if (sqlState(error) === "23505") throw prismaError("P2002");
          throw error;
        }
      },
      async update(args: unknown) {
        const { where, data } = args as { where: { botId: string; version: number }; data: Row };
        expect(args).toEqual({ where: { botId: where.botId, version: where.version }, data });
        const names = Object.keys(data);
        // An update writes every column but the key and the first createdAt.
        expect([...names].sort()).toEqual(
          COLUMNS.filter((name) => name !== "botId" && name !== "createdAt").sort(),
        );
        const updated = await database.query<Row>(
          `UPDATE "MarketingAutopilot"
           SET ${names.map((name, index) => `"${name}" = ${placeholder(name, index + 1)}`).join(", ")}
           WHERE "botId" = $${names.length + 1} AND "version" = $${names.length + 2}
           RETURNING ${select}`,
          [...names.map((name) => param(name, data[name])), where.botId, where.version],
        );
        if (updated.rows.length === 0) throw prismaError("P2025");
        return updated.rows[0];
      },
    },
  };
  return createPrismaRepos(client as unknown as PrismaClient).marketingAutopilot;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

for (const [name, make] of [
  ["memory", async () => createMemoryRepos().marketingAutopilot],
  ["Prisma/PostgreSQL", () => databaseRepo()],
] as const) {
  describe(`${name} autopilot settings`, () => {
    it("creates with null at version 1, and refuses a second create", async () => {
      const repo = await make();
      expect(await repo.find("bot-a")).toBeNull();
      const created = await repo.save(settings(), null);
      expect(created).toEqual(settings({ version: 1 }));
      expect(await repo.find("bot-a")).toEqual(created);
      await expect(repo.save(settings({ discloseAi: true }), null)).rejects.toThrow(
        MarketingAutopilotConflictError,
      );
      expect(await repo.find("bot-a")).toEqual(created);
      expect(await repo.find("bot-b")).toBeNull();
    });

    it("saves only at the stored version, keeping the first createdAt", async () => {
      const repo = await make();
      await repo.save(settings(), null);
      const later = at(HOUR);
      const saved = await repo.save(
        settings({
          pausedAt: later,
          quietFrom: 22 * 60,
          quietTo: 7 * 60,
          discloseAi: true,
          createdAt: later,
          updatedAt: later,
        }),
        1,
      );
      // The version is the store's, whatever the row said; createdAt stays the first.
      expect(saved).toEqual(
        settings({
          pausedAt: later,
          quietFrom: 22 * 60,
          quietTo: 7 * 60,
          discloseAi: true,
          version: 2,
          updatedAt: later,
        }),
      );
      expect(await repo.find("bot-a")).toEqual(saved);
      // A stale version, a missing row and another bot's row all conflict and write nothing.
      await expect(repo.save(settings({ pausedAt: null }), 1)).rejects.toThrow(
        MarketingAutopilotConflictError,
      );
      await expect(repo.save(settings({ botId: "bot-b" }), 1)).rejects.toThrow(
        MarketingAutopilotConflictError,
      );
      expect(await repo.find("bot-a")).toEqual(saved);
      expect(await repo.find("bot-b")).toBeNull();
      // Resumed: the pause clears at the next version.
      const resumed = await repo.save({ ...saved, pausedAt: null, updatedAt: at(2 * HOUR) }, 2);
      expect(resumed).toEqual({ ...saved, pausedAt: null, version: 3, updatedAt: at(2 * HOUR) });
      // Copies: a caller's change never reaches the store.
      resumed.quietFrom = 0;
      expect((await repo.find("bot-a"))?.quietFrom).toBe(22 * 60);
    });

    it("keeps the weekly plan and review a spread save carries, and clears them on a bare save", async () => {
      const repo = await make();
      const created = await repo.save(settings({ plan, review }), null);
      expect(created).toEqual(settings({ plan, review, version: 1 }));
      expect(await repo.find("bot-a")).toEqual(created);
      // A settings write spreads the row it read, so the review's plan survives a pause.
      const paused = await repo.save({ ...created, pausedAt: at(HOUR), updatedAt: at(HOUR) }, 1);
      expect(paused).toEqual(
        settings({ plan, review, pausedAt: at(HOUR), version: 2, updatedAt: at(HOUR) }),
      );
      // The next review replaces both; a channel left out of the cadence is simply not there.
      const next: WeeklyPlan = { weekOf: "2026-10-19", cadence: { x: 10 }, topics: ["Exports"] };
      const reviewed = await repo.save(
        { ...paused, plan: next, review: { ...review, weekOf: "2026-10-12" } },
        2,
      );
      expect(reviewed.plan).toEqual(next);
      expect(reviewed.plan).not.toHaveProperty("experiment");
      expect(reviewed.review?.weekOf).toBe("2026-10-12");
      // Every field is written as given: a row without them clears both.
      const cleared = await repo.save(settings({ pausedAt: at(HOUR) }), 3);
      expect(cleared).toEqual(settings({ pausedAt: at(HOUR), version: 4 }));
      expect(cleared).not.toHaveProperty("plan");
      expect(cleared).not.toHaveProperty("review");
      expect(await repo.find("bot-a")).toEqual(cleared);
      // Copies: a caller's change to what it read never reaches the store.
      const again = await repo.save({ ...cleared, plan, review }, 4);
      again.plan?.topics.push("Changed");
      const found = await repo.find("bot-a");
      if (found?.review) found.review.learned = "Changed";
      expect(await repo.find("bot-a")).toEqual(
        settings({ plan, review, pausedAt: at(HOUR), version: 5 }),
      );
    });

    it("reads an invalid plan or review as absent and the rest of the row as stored", async () => {
      const repo = await make();
      const badPlan = { ...plan, topics: [] } as WeeklyPlan;
      const badReview = { ...review, weekOf: "5 Oct" } as WeeklyReview;
      const saved = await repo.save(settings({ plan: badPlan, review, discloseAi: true }), null);
      expect(saved).toEqual(settings({ review, discloseAi: true, version: 1 }));
      expect(saved).not.toHaveProperty("plan");
      expect(await repo.find("bot-a")).toEqual(saved);
      const swapped = await repo.save(settings({ plan, review: badReview, discloseAi: true }), 1);
      expect(swapped).toEqual(settings({ plan, discloseAi: true, version: 2 }));
      expect(await repo.find("bot-a")).toEqual(swapped);
      // Still a row the next review can write over at its version.
      const fixed = await repo.save({ ...swapped, review }, 2);
      expect(fixed).toEqual(settings({ plan, review, discloseAi: true, version: 3 }));
    });
  });
}

describe("Prisma/PostgreSQL autopilot settings table", () => {
  it("drops a bot's settings with the bot, and refuses settings for an unknown bot", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    await repo.save(settings(), null);
    await repo.save(settings({ botId: "bot-b" }), null);
    await expect(repo.save(settings({ botId: "bot-missing" }), null)).rejects.toThrow();
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect(await repo.find("bot-a")).toBeNull();
    expect((await repo.find("bot-b"))?.version).toBe(1);
  });

  it("keeps quiet hours to minutes of a day", async () => {
    const repo = await databaseRepo();
    for (const bad of [
      settings({ quietFrom: -1 }),
      settings({ quietFrom: 1440 }),
      settings({ quietTo: 1440 }),
    ]) {
      await expect(repo.save(bad, null)).rejects.toThrow();
    }
    expect(await repo.find("bot-a")).toBeNull();
    const edges = await repo.save(settings({ quietFrom: 0, quietTo: 1439 }), null);
    expect(edges).toMatchObject({ quietFrom: 0, quietTo: 1439 });
    await expect(repo.save({ ...edges, quietTo: 1440 }, 1)).rejects.toThrow();
    expect(await repo.find("bot-a")).toEqual(edges);
  });

  it("defaults a bare row to the owner's defaults: 9 PM to 8 AM quiet, no AI line, running", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    await db.exec(`
      INSERT INTO "MarketingAutopilot" ("botId", "version", "createdAt", "updatedAt")
      VALUES ('bot-a', 1, '2026-10-12 12:00:00', '2026-10-12 12:00:00')
    `);
    expect(await repo.find("bot-a")).toEqual(settings({ version: 1 }));
  });

  it("stores no plan or review as SQL NULL, and reads stored JSON only when it parses", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    await repo.save(settings(), null);
    await repo.save(settings({ botId: "bot-b", plan, review }), null);
    const nulls = `SELECT "botId", "plan" IS NULL AS "noPlan", "review" IS NULL AS "noReview"
      FROM "MarketingAutopilot" ORDER BY "botId"`;
    expect((await db.query(nulls)).rows).toEqual([
      { botId: "bot-a", noPlan: true, noReview: true },
      { botId: "bot-b", noPlan: false, noReview: false },
    ]);
    // Whatever else the columns hold (written by hand, or by a newer version) reads as absent,
    // and the row's settings still read.
    for (const [badPlan, badReview] of [
      ["null", "null"],
      [`"Week of 12 Oct"`, "42"],
      ["[]", "{}"],
      [JSON.stringify({ ...plan, weekOf: "12 Oct" }), JSON.stringify({ ...review, learned: "" })],
      [
        JSON.stringify({ ...plan, cadence: { x: -1 } }),
        JSON.stringify({ ...review, channels: "x" }),
      ],
    ]) {
      await db.query(
        `UPDATE "MarketingAutopilot" SET "plan" = $1::jsonb, "review" = $2::jsonb
         WHERE "botId" = 'bot-b'`,
        [badPlan, badReview],
      );
      const found = await repo.find("bot-b");
      expect(found).toEqual(settings({ botId: "bot-b", version: 1 }));
      expect(found).not.toHaveProperty("plan");
      expect(found).not.toHaveProperty("review");
    }
    // One bad column leaves the other: an invalid review never hides a valid plan.
    await db.query(
      `UPDATE "MarketingAutopilot" SET "plan" = $1::jsonb, "review" = '"Learned"'::jsonb
       WHERE "botId" = 'bot-b'`,
      [JSON.stringify(plan)],
    );
    expect(await repo.find("bot-b")).toEqual(settings({ botId: "bot-b", plan, version: 1 }));
    // A key the schema does not know is dropped, and text is read trimmed, as the wire reads it.
    await db.query(`UPDATE "MarketingAutopilot" SET "plan" = $1::jsonb WHERE "botId" = 'bot-b'`, [
      JSON.stringify({ ...plan, topics: ["  Setup in five minutes "], later: true }),
    ]);
    expect((await repo.find("bot-b"))?.plan).toEqual({
      ...plan,
      topics: ["Setup in five minutes"],
    });
  });
});
