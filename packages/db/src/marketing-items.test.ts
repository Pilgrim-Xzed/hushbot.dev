import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { DeliveryFailure, ItemNeed, MarketingItemFix } from "@hush/contracts";
import { X_LINK_POST_MILLICENTS, X_POST_MILLICENTS, xThreadMillicents } from "@hush/contracts";
import type { MarketingItem, MarketingItemRepo } from "@hush/core";
import { createMemoryRepos, MarketingItemConflictError, nextMarketingScanAt } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/client.js";
import { Prisma } from "./generated/client.js";
import { createPrismaRepos } from "./repos.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const databases: PGlite[] = [];
const createdAt = new Date("2026-01-02T03:04:05.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (offset: number) => new Date(createdAt.getTime() + offset);

const item = (over: Partial<MarketingItem> = {}): MarketingItem => ({
  id: "item-a",
  botId: "bot-a",
  kind: "post",
  channel: "x",
  status: "waiting",
  path: "handoff",
  title: "Fictional title",
  body: "Fictional body",
  bodyHash: "a".repeat(64),
  checks: [],
  metrics: [],
  version: 1,
  createdAt,
  updatedAt: createdAt,
  ...over,
});

/** Every optional field set, to prove each one round-trips. */
const full = (): MarketingItem =>
  item({
    id: "item-full",
    kind: "article",
    channel: "cms",
    status: "published",
    path: "api",
    destinationId: "conn-a:blog",
    pageId: "page-a",
    revision: 3,
    blockId: "block-a",
    rule: "Fictional rule",
    scheduledFor: at(HOUR),
    remoteId: "fictional-remote",
    url: "https://example.com/post",
    publishedAt: at(2 * HOUR),
    verifiedAt: at(3 * HOUR),
    checks: [{ at: at(4 * HOUR), state: "live" }],
    metrics: [{ at: at(5 * HOUR), source: "hn", values: { points: 3, comments: 1 } }],
    estimateCents: 120,
    chargedCents: 0,
    failure: "provider",
    deliveryAttempts: 2,
    grantId: "grant-a",
    approvedAt: at(30 * MINUTE),
    proposedHash: "b".repeat(64),
  });

/** An X thread autopilot sent and the owner took down: every autopilot column but `needs`. */
const takenDown = (): MarketingItem =>
  item({
    id: "item-thread",
    status: "removed",
    path: "api",
    destinationId: "conn-x:me",
    grantId: "mandate-a",
    proposedHash: "d".repeat(64),
    scheduledFor: at(HOUR),
    remoteId: "1840000000000000001",
    remoteParts: ["1840000000000000002", "1840000000000000003"],
    publishedAt: at(HOUR),
    chargedMillicents: 2 * X_POST_MILLICENTS,
    takenDownAt: at(2 * HOUR),
  });

/** A post the owner stopped in Going out: back in Needs you, held with its reason. */
const stopped = (): MarketingItem =>
  item({
    id: "item-stopped",
    status: "proposed",
    path: "api",
    destinationId: "conn-x:me",
    needs: "stopped",
    stoppedAt: at(30 * MINUTE),
    proposedHash: "e".repeat(64),
  });

/** A site fix's change as its card showed it. */
const titleFix: MarketingItemFix = {
  kind: "title",
  before: "Example Co",
  after: "Example Co: invoices in one minute",
  why: "The title names no benefit.",
};

/** A site fix handed to the owner, with its change. */
const fixed = (over: Partial<MarketingItem> = {}): MarketingItem =>
  item({
    id: "item-fix",
    kind: "fix",
    channel: "site",
    status: "proposed",
    url: "https://example.com/pricing",
    blockId: "block-fixes",
    fix: titleFix,
    ...over,
  });

/** A Reddit comment: the only channel that names a community and the thread it answers. */
const reddit = (over: Partial<MarketingItem> = {}): MarketingItem =>
  item({
    id: "item-reddit",
    kind: "comment",
    channel: "reddit",
    community: "r/examples",
    rule: "Fictional rule",
    inReplyTo: "abc123/def456",
    proposedHash: "c".repeat(64),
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
  "id",
  "botId",
  "kind",
  "channel",
  "status",
  "path",
  "destinationId",
  "title",
  "body",
  "pageId",
  "revision",
  "bodyHash",
  "proposedHash",
  "blockId",
  "approvedAt",
  "grantId",
  "rule",
  "community",
  "inReplyTo",
  "scheduledFor",
  "remoteId",
  "url",
  "publishedAt",
  "verifiedAt",
  "checks",
  "metrics",
  "estimateCents",
  "chargedCents",
  "failure",
  "deliveryAttempts",
  "needs",
  "stoppedAt",
  "takenDownAt",
  "chargedMillicents",
  "remoteParts",
  "fix",
  "version",
  "nextCheckAt",
  "createdAt",
  "updatedAt",
] as const;
const TIMESTAMPS = new Set([
  "approvedAt",
  "scheduledFor",
  "publishedAt",
  "verifiedAt",
  "stoppedAt",
  "takenDownAt",
  "nextCheckAt",
  "createdAt",
  "updatedAt",
]);
const JSON_COLUMNS = new Set(["checks", "metrics", "remoteParts", "fix"]);

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
interface ListArgs {
  where: Where;
  orderBy?: Record<string, "asc" | "desc">[];
  take?: number;
  select?: Record<string, true>;
}

/**
 * The real repository over an offline PostgreSQL engine: each Prisma call it
 * makes is answered with the SQL it stands for, and an argument shape the
 * stand-in does not know fails the test.
 */
async function databaseRepo(db?: PGlite): Promise<MarketingItemRepo> {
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
  /** A Prisma `select`: only `true` entries, each a column. */
  const picked = (columns: Record<string, true>) =>
    Object.entries(columns)
      .map(([name, on]) => {
        expect(on).toBe(true);
        expect(COLUMNS).toContain(name);
        return `"${name}"`;
      })
      .join(", ");
  /**
   * The SQL a Prisma filter stands for: equality, null, `not: null`, `in`, `gte`, `lte` and
   * `OR`, nothing else.
   */
  const condition = (where: Where, values: unknown[]): string =>
    Object.entries(where)
      .map(([name, value]) => {
        if (name === "OR") {
          const each = (value as Where[]).map((entry) => `(${condition(entry, values)})`);
          return `(${each.join(" OR ")})`;
        }
        expect(COLUMNS).toContain(name);
        if (value === null) return `"${name}" IS NULL`;
        if (typeof value === "string") {
          values.push(value);
          return `"${name}" = $${values.length}`;
        }
        const operator = value as { in?: string[]; gte?: Date; lte?: Date; not?: null };
        expect(Object.keys(operator)).toHaveLength(1);
        if ("not" in operator) {
          expect(operator.not).toBeNull();
          return `"${name}" IS NOT NULL`;
        }
        if (operator.in) {
          const list = operator.in.map((each) => {
            values.push(each);
            return `$${values.length}`;
          });
          return `"${name}" IN (${list.join(", ")})`;
        }
        const [[comparison, bound]] = Object.entries(operator) as [["gte" | "lte", Date]];
        expect(bound).toBeInstanceOf(Date);
        values.push(param(name, bound));
        return `"${name}" ${comparison === "gte" ? ">=" : "<="} $${values.length}`;
      })
      .join(" AND ");
  const client = {
    marketingItem: {
      async create({ data, ...rest }: { data: Row }) {
        expect(rest).toEqual({});
        expect(Object.keys(data).sort()).toEqual([...COLUMNS].sort());
        await database.query(
          `INSERT INTO "MarketingItem" (${COLUMNS.map((name) => `"${name}"`).join(", ")})
           VALUES (${COLUMNS.map((name, index) => placeholder(name, index + 1)).join(", ")})`,
          COLUMNS.map((name) => param(name, data[name])),
        );
      },
      async findUnique(args: unknown) {
        const { where } = args as { where: { id: string } };
        expect(args).toEqual({ where: { id: where.id } });
        const found = await database.query<Row>(
          `SELECT ${select} FROM "MarketingItem" WHERE "id" = $1`,
          [where.id],
        );
        return found.rows[0] ?? null;
      },
      async findMany(args: unknown) {
        const { where, orderBy, take, select: columns } = args as ListArgs;
        // toEqual skips undefined keys: an unknown argument still fails.
        expect(args).toEqual({ where, orderBy, take, select: columns });
        const values: unknown[] = [];
        const conditions = condition(where, values);
        const order = (orderBy ?? [])
          .flatMap((entry) => Object.entries(entry))
          .map(([name, direction]) => `"${name}" ${direction}`)
          .join(", ");
        const found = await database.query<Row>(
          `SELECT ${columns ? picked(columns) : select} FROM "MarketingItem" WHERE ${conditions}
           ${order ? `ORDER BY ${order}` : ""} ${take === undefined ? "" : `LIMIT ${Number(take)}`}`,
          values,
        );
        return found.rows;
      },
      async findFirst(args: unknown) {
        const { where, select: columns } = args as Required<Pick<ListArgs, "where" | "select">>;
        expect(args).toEqual({ where, select: columns });
        const values: unknown[] = [];
        const found = await database.query<Row>(
          `SELECT ${picked(columns)} FROM "MarketingItem" WHERE ${condition(where, values)} LIMIT 1`,
          values,
        );
        return found.rows[0] ?? null;
      },
      async aggregate(args: unknown) {
        const { where, _sum } = args as { where: Where; _sum: Record<string, true> };
        expect(args).toEqual({ where, _sum });
        const names = Object.keys(_sum);
        for (const name of names) expect(COLUMNS).toContain(name);
        const values: unknown[] = [];
        const found = await database.query<Row>(
          `SELECT ${names.map((name) => `sum("${name}")::int AS "${name}"`).join(", ")}
           FROM "MarketingItem" WHERE ${condition(where, values)}`,
          values,
        );
        return { _sum: found.rows[0] };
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
        const names = Object.keys(data);
        expect(names.sort()).toEqual(
          COLUMNS.filter((name) => !["id", "botId", "createdAt"].includes(name)).sort(),
        );
        const updated = await database.query(
          `UPDATE "MarketingItem"
           SET ${names.map((name, index) => `"${name}" = ${placeholder(name, index + 1)}`).join(", ")}
           WHERE "id" = $${names.length + 1} AND "botId" = $${names.length + 2}
             AND "version" = $${names.length + 3}
           RETURNING 1`,
          [...names.map((name) => param(name, data[name])), where.id, where.botId, where.version],
        );
        return { count: updated.rows.length };
      },
    },
  };
  return createPrismaRepos(client as unknown as PrismaClient).marketingItems;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

for (const [name, make] of [
  ["memory", async () => createMemoryRepos().marketingItems],
  ["Prisma/PostgreSQL", () => databaseRepo()],
] as const) {
  describe(`${name} marketing items`, () => {
    it("round-trips every field, and leaves unset ones absent", async () => {
      const repo = await make();
      expect(await repo.findById("item-a")).toBeNull();
      await repo.create(item());
      await repo.create(full());
      await repo.create(reddit());
      await repo.create(takenDown());
      await repo.create(stopped());
      await repo.create(fixed());
      expect(await repo.findById("item-a")).toEqual(item());
      expect(await repo.findById("item-full")).toEqual(full());
      expect(await repo.findById("item-reddit")).toEqual(reddit());
      expect(await repo.findById("item-thread")).toEqual(takenDown());
      expect(await repo.findById("item-stopped")).toEqual(stopped());
      expect(await repo.findById("item-fix")).toEqual(fixed());
      expect(Object.keys((await repo.findById("item-a")) ?? {}).sort()).toEqual(
        Object.keys(item()).sort(),
      );
    });

    it("drops a hold once the item moves on, and keeps thread parts the store's own", async () => {
      const repo = await make();
      await repo.create(stopped());
      await repo.create(takenDown());
      const held = (await repo.findById("item-stopped")) as MarketingItem;
      const queued = await repo.update({
        ...held,
        status: "scheduled",
        needs: undefined,
        grantId: "mandate-a",
        scheduledFor: at(3 * HOUR),
        updatedAt: at(HOUR),
      });
      expect(queued.needs).toBeUndefined();
      expect(queued.stoppedAt).toEqual(at(30 * MINUTE));
      expect(await repo.findById("item-stopped")).toEqual(queued);
      // A caller's change to the reply ids it read never reaches the store.
      const thread = (await repo.findById("item-thread")) as MarketingItem;
      thread.remoteParts?.push("1840000000000000004");
      expect(await repo.findById("item-thread")).toEqual(takenDown());
      // An empty list is a list, not an absent one.
      await repo.create(item({ id: "item-head-only", remoteParts: [] }));
      expect((await repo.findById("item-head-only"))?.remoteParts).toEqual([]);
    });

    it("keeps a fix's change, reads an invalid one as absent and the item as stored", async () => {
      const repo = await make();
      await repo.create(fixed());
      await repo.create(fixed({ id: "item-fix-plain", fix: undefined }));
      expect(await repo.findById("item-fix-plain")).not.toHaveProperty("fix");
      // A copy: changing what a read returned never reaches the store.
      const read = (await repo.findById("item-fix")) as MarketingItem;
      if (read.fix) read.fix.after = "Changed";
      const listed = await repo.listByBot("bot-a");
      expect(listed.map((each) => [each.id, each.fix])).toEqual([
        ["item-fix-plain", undefined],
        ["item-fix", titleFix],
      ]);
      for (const each of listed) if (each.fix) each.fix.before = "Changed";
      expect((await repo.findById("item-fix"))?.fix).toEqual(titleFix);
      // An update stores the new change; without a reason, it has none.
      const meta = { kind: "meta", before: "None", after: "Invoices for Example Co." } as const;
      const updated = await repo.update({ ...fixed(), fix: meta, updatedAt: at(HOUR) });
      expect(updated.fix).toEqual(meta);
      expect(await repo.findById("item-fix")).toEqual(updated);
      // One that fails MarketingItemFixSchema reads as absent; the item still reads.
      for (const [index, bad] of [
        { ...titleFix, kind: "bogus" },
        { ...titleFix, after: "" },
        { ...titleFix, why: "x".repeat(301) },
        { kind: "title", after: "Only after" },
      ].entries()) {
        const version = updated.version + index;
        const broken = await repo.update({
          ...updated,
          version,
          fix: bad as unknown as MarketingItemFix,
        });
        expect(broken).not.toHaveProperty("fix");
        expect(broken).toEqual({ ...updated, fix: undefined, version: version + 1 });
        expect(await repo.findById("item-fix")).toEqual(broken);
      }
      // Cleared by a write without one, it is gone from the row.
      const current = (await repo.findById("item-fix")) as MarketingItem;
      const cleared = await repo.update({ ...current, fix: undefined, status: "skipped" });
      expect(cleared).not.toHaveProperty("fix");
      expect(await repo.findById("item-fix")).toEqual(cleared);
    });

    it("lists a bot's items at one destination", async () => {
      const repo = await make();
      const ids = (items: MarketingItem[]) => items.map((each) => each.id);
      await repo.create(item({ id: "item-here", destinationId: "conn-x:me", createdAt: at(1) }));
      await repo.create(item({ id: "item-there", destinationId: "conn-x:other" }));
      await repo.create(item({ id: "item-nowhere" }));
      await repo.create(item({ id: "item-later", destinationId: "conn-x:me", createdAt: at(2) }));
      await repo.create(item({ id: "item-other-bot", botId: "bot-b", destinationId: "conn-x:me" }));
      expect(ids(await repo.listByBot("bot-a", { destinationId: "conn-x:me" }))).toEqual([
        "item-later",
        "item-here",
      ]);
      expect(
        ids(await repo.listByBot("bot-a", { destinationId: "conn-x:me", createdSince: at(2) })),
      ).toEqual(["item-later"]);
      expect(await repo.listByBot("bot-a", { destinationId: "conn-x:gone" })).toEqual([]);
    });

    it("counts only owner-sent X posts and CMS articles that went out toward the first post", async () => {
      const repo = await make();
      const sent = (id: string, over: Partial<MarketingItem> = {}) =>
        item({
          id,
          status: "published",
          path: "api",
          destinationId: "conn-x:me",
          remoteId: "1840000000000000001",
          publishedAt: at(HOUR),
          ...over,
        });
      const owner = { approvedAt: at(0) };
      // A proposal, autopilot's own sends, an approval still queued, a reply, other channels.
      await repo.create(item({ id: "item-proposal", status: "proposed", ...owner }));
      await repo.create(sent("item-autopilot", { grantId: "mandate-a" }));
      await repo.create(
        sent("item-autopilot-gone", {
          grantId: "mandate-a",
          status: "removed",
          takenDownAt: at(0),
        }),
      );
      await repo.create(
        sent("item-queued", {
          ...owner,
          status: "authorized",
          remoteId: undefined,
          publishedAt: undefined,
        }),
      );
      await repo.create(sent("item-failed", { ...owner, status: "failed", failure: "auth" }));
      await repo.create(sent("item-reply", { ...owner, kind: "reply" }));
      await repo.create(sent("item-linkedin", { ...owner, channel: "linkedin" }));
      await repo.create(
        sent("item-site", { ...owner, kind: "fix", channel: "cms", url: "https://example.com/" }),
      );
      await repo.create(sent("item-other-bot", { ...owner, botId: "bot-b" }));
      expect(await repo.hasOwnerPublished("bot-a", "x")).toBe(false);
      expect(await repo.hasOwnerPublished("bot-a", "cms")).toBe(false);
      expect(await repo.hasOwnerPublished("bot-a", "linkedin")).toBe(false);
      expect(await repo.hasOwnerPublished("bot-b", "x")).toBe(true);
      // The owner's Post in the Feed, once it went out.
      await repo.create(sent("item-feed", owner));
      expect(await repo.hasOwnerPublished("bot-a", "x")).toBe(true);
      expect(await repo.hasOwnerPublished("bot-a", "cms")).toBe(false);
      // A card's article counts too, even once removed.
      await repo.create(
        sent("item-card", {
          kind: "article",
          channel: "cms",
          status: "removed",
          blockId: "block-a",
          destinationId: "conn-a:blog",
          url: "https://example.com/post",
        }),
      );
      expect(await repo.hasOwnerPublished("bot-a", "cms")).toBe(true);
      expect(await repo.hasOwnerPublished("bot-c", "cms")).toBe(false);
    });

    it("sums autopilot fees in the window with X reservations, never the owner's spend", async () => {
      const repo = await make();
      const since = at(10 * DAY);
      const inside = at(39 * DAY);
      const linked = "Read the tide table at https://example.com/tides today.";
      const fee = (id: string, over: Partial<MarketingItem>) =>
        item({ id, path: "api", destinationId: "conn-x:me", grantId: "mandate-a", ...over });
      expect(await repo.autopilotSpentMillicents("bot-a", "x", since)).toBe(0);
      // Charged under a mandate inside the window, from its first instant, and before it.
      await repo.create(
        fee("item-sent", {
          status: "published",
          publishedAt: inside,
          chargedMillicents: X_POST_MILLICENTS,
        }),
      );
      await repo.create(
        fee("item-edge", {
          status: "removed",
          publishedAt: since,
          chargedMillicents: 2 * X_POST_MILLICENTS,
        }),
      );
      await repo.create(
        fee("item-old", {
          status: "published",
          publishedAt: at(10 * DAY - 1),
          chargedMillicents: 9,
        }),
      );
      // The owner's approvals, items no grant carried, other channels and other bots.
      await repo.create(
        fee("item-approved", {
          status: "published",
          approvedAt: inside,
          publishedAt: inside,
          chargedMillicents: 7,
        }),
      );
      await repo.create(
        fee("item-ungranted", {
          status: "published",
          grantId: undefined,
          publishedAt: inside,
          chargedMillicents: 11,
        }),
      );
      await repo.create(
        fee("item-article", {
          kind: "article",
          channel: "cms",
          destinationId: "conn-a:blog",
          status: "published",
          publishedAt: inside,
          chargedMillicents: 13,
        }),
      );
      await repo.create(
        fee("item-other-bot", {
          botId: "bot-b",
          status: "published",
          publishedAt: inside,
          chargedMillicents: 17,
        }),
      );
      // Reserved on X: queued, whenever it was queued, and a send that broke on the network
      // inside the window (it may have posted).
      await repo.create(fee("item-queued", { status: "scheduled", body: linked }));
      await repo.create(
        fee("item-network", { status: "failed", failure: "network", updatedAt: inside }),
      );
      // Being sent: no receipt to charge yet, so it still holds its price.
      await repo.create(fee("item-sending", { status: "delivering", updatedAt: at(10 * DAY - 1) }));
      // Not reserved: a network break before the window, a refusal, an approved queued post,
      // and a queued article (articles carry no per-post price).
      await repo.create(
        fee("item-network-old", {
          status: "failed",
          failure: "network",
          updatedAt: at(10 * DAY - 1),
        }),
      );
      await repo.create(
        fee("item-refused", { status: "failed", failure: "provider", updatedAt: inside }),
      );
      await repo.create(fee("item-queued-owner", { status: "scheduled", approvedAt: inside }));
      await repo.create(
        fee("item-article-queued", {
          kind: "article",
          channel: "cms",
          destinationId: "conn-a:blog",
          status: "scheduled",
        }),
      );
      expect(xThreadMillicents(linked)).toBe(X_LINK_POST_MILLICENTS);
      expect(xThreadMillicents("Fictional body")).toBe(X_POST_MILLICENTS);
      expect(await repo.autopilotSpentMillicents("bot-a", "x", since)).toBe(
        3 * X_POST_MILLICENTS + X_LINK_POST_MILLICENTS + X_POST_MILLICENTS + X_POST_MILLICENTS,
      );
      expect(await repo.autopilotSpentMillicents("bot-a", "cms", since)).toBe(13);
      expect(await repo.autopilotSpentMillicents("bot-b", "x", since)).toBe(17);
      expect(await repo.autopilotSpentMillicents("bot-a", "linkedin", since)).toBe(0);
      // The window rolls: from later on, only what is still inside it and the reservations.
      expect(await repo.autopilotSpentMillicents("bot-a", "x", at(39 * DAY + 1))).toBe(
        X_LINK_POST_MILLICENTS + X_POST_MILLICENTS,
      );
    });

    it("refuses a second item with a taken id", async () => {
      const repo = await make();
      await repo.create(item());
      await expect(repo.create(item({ title: "Other" }))).rejects.toThrow();
      expect(await repo.findById("item-a")).toEqual(item());
    });

    it("lists a bot's items newest first, by status, up to a limit", async () => {
      const repo = await make();
      await repo.create(item({ id: "item-a", createdAt: at(1000) }));
      await repo.create(item({ id: "item-b", createdAt: at(1000), status: "published" }));
      await repo.create(item({ id: "item-c", createdAt: at(0), status: "skipped" }));
      await repo.create(item({ id: "item-d", createdAt: at(2000), status: "proposed" }));
      await repo.create(item({ id: "item-x", botId: "bot-b", createdAt: at(3000) }));
      const ids = (items: MarketingItem[]) => items.map((each) => each.id);
      expect(ids(await repo.listByBot("bot-a"))).toEqual(["item-d", "item-b", "item-a", "item-c"]);
      expect(ids(await repo.listByBot("bot-a", { status: ["waiting", "proposed"] }))).toEqual([
        "item-d",
        "item-a",
      ]);
      expect(ids(await repo.listByBot("bot-a", { status: ["removed"] }))).toEqual([]);
      expect(ids(await repo.listByBot("bot-a", undefined, 2))).toEqual(["item-d", "item-b"]);
      expect(ids(await repo.listByBot("bot-a", {}, 1))).toEqual(["item-d"]);
      expect(ids(await repo.listByBot("bot-b"))).toEqual(["item-x"]);
      expect(await repo.listByBot("bot-c")).toEqual([]);
    });

    it("lists a bot's items of one channel created since a time, for daily limits", async () => {
      const repo = await make();
      await repo.create(item({ id: "item-x-old", createdAt: at(-1) }));
      await repo.create(item({ id: "item-x-start", createdAt: at(0) }));
      await repo.create(item({ id: "item-x-new", createdAt: at(HOUR), status: "proposed" }));
      await repo.create(item({ id: "item-li", channel: "linkedin", createdAt: at(HOUR) }));
      await repo.create(item({ id: "item-other-bot", botId: "bot-b", createdAt: at(HOUR) }));
      const ids = (items: MarketingItem[]) => items.map((each) => each.id);
      expect(ids(await repo.listByBot("bot-a", { channel: "x", createdSince: at(0) }))).toEqual([
        "item-x-new",
        "item-x-start",
      ]);
      expect(ids(await repo.listByBot("bot-a", { createdSince: at(0) }))).toEqual([
        "item-x-new",
        "item-li",
        "item-x-start",
      ]);
      expect(ids(await repo.listByBot("bot-a", { channel: "linkedin" }))).toEqual(["item-li"]);
      expect(
        ids(
          await repo.listByBot("bot-a", {
            channel: "x",
            status: ["proposed"],
            createdSince: at(0),
          }),
        ),
      ).toEqual(["item-x-new"]);
      expect(await repo.listByBot("bot-a", { channel: "reddit" })).toEqual([]);
      expect(await repo.listByBot("bot-a", { createdSince: at(2 * HOUR) })).toEqual([]);
    });

    it("updates by compare-and-set: the stored version must match, then bumps", async () => {
      const repo = await make();
      await repo.create(item());
      const read = (await repo.findById("item-a")) as MarketingItem;
      const posted: MarketingItem = {
        ...read,
        status: "published",
        remoteId: "12345",
        publishedAt: at(HOUR),
        checks: [{ at: at(2 * HOUR), state: "live" }],
        updatedAt: at(2 * HOUR),
      };
      const stored = await repo.update(posted);
      expect(stored).toEqual({ ...posted, version: 2 });
      expect(await repo.findById("item-a")).toEqual({ ...posted, version: 2 });
      // The same base version again: someone else's write already moved it on.
      await expect(repo.update({ ...posted, status: "skipped" })).rejects.toThrow(
        MarketingItemConflictError,
      );
      await expect(repo.update(item({ id: "missing" }))).rejects.toThrow(
        MarketingItemConflictError,
      );
      expect(await repo.findById("item-a")).toEqual({ ...posted, version: 2 });
      const skipped = await repo.update({ ...stored, status: "removed", updatedAt: at(3 * HOUR) });
      expect(skipped.version).toBe(3);
      expect((await repo.findById("item-a"))?.status).toBe("removed");
    });

    it("lists published items whose next check is due, earliest first", async () => {
      const repo = await make();
      const published = (id: string, publishedAt: Date, checks: MarketingItem["checks"]) =>
        item({ id, status: "published", remoteId: "1", publishedAt, checks });
      const live = (when: Date): MarketingItem["checks"][number] => ({ at: when, state: "live" });
      // Due at publishedAt + 24h, + 7d and + 30d; done after three checks.
      await repo.create(published("item-none", at(0), []));
      await repo.create(published("item-one", at(-6 * DAY), [live(at(-5 * DAY))]));
      await repo.create(
        published("item-two", at(-29 * DAY), [live(at(-28 * DAY)), live(at(-22 * DAY))]),
      );
      await repo.create(
        published("item-done", at(-40 * DAY), [
          live(at(-39 * DAY)),
          live(at(-33 * DAY)),
          live(at(-10 * DAY)),
        ]),
      );
      await repo.create(item({ id: "item-waiting", createdAt: at(-40 * DAY) }));
      await repo.create(
        item({ id: "item-unpublished", status: "published", checks: [], createdAt: at(-40 * DAY) }),
      );
      const ids = (items: MarketingItem[]) => items.map((each) => each.id);
      expect(ids(await repo.listDue(at(23 * HOUR)))).toEqual([]);
      expect(ids(await repo.listDue(at(DAY)))).toEqual(["item-none", "item-one", "item-two"]);
      expect(ids(await repo.listDue(at(DAY), 2))).toEqual(["item-none", "item-one"]);
      expect(ids(await repo.listDue(at(-DAY)))).toEqual([]);
      expect(ids(await repo.listDue(at(0)))).toEqual([]);
      await repo.create(published("item-later", at(-20 * DAY), [live(at(-19 * DAY))]));
      expect(ids(await repo.listDue(at(-12 * DAY)))).toEqual(["item-later"]);
      // A recorded check moves the item to its next slot; the third retires it.
      const two = (await repo.findById("item-two")) as MarketingItem;
      await repo.update({ ...two, checks: [...two.checks, live(at(DAY))] });
      expect(ids(await repo.listDue(at(400 * DAY)))).toEqual([
        "item-later",
        "item-none",
        "item-one",
      ]);
    });

    it("lists approved api items due for delivery with due checks, earliest first", async () => {
      const repo = await make();
      const now = at(DAY);
      const approved = (id: string, over: Partial<MarketingItem>) =>
        item({ id, status: "authorized", path: "api", destinationId: "conn-a:me", ...over });
      // Queued when approved: the scan picks one up only once the queue has had ten minutes.
      await repo.create(approved("item-lost", { updatedAt: at(DAY - 10 * MINUTE) }));
      await repo.create(approved("item-older", { updatedAt: at(HOUR) }));
      await repo.create(approved("item-queued", { updatedAt: at(DAY - 10 * MINUTE + 1) }));
      // A time to go out: due from that time on, however recently it was approved.
      await repo.create(
        approved("item-timed", { scheduledFor: at(DAY - 2 * HOUR), updatedAt: at(DAY - MINUTE) }),
      );
      await repo.create(approved("item-later", { scheduledFor: at(DAY + 1), updatedAt: at(0) }));
      // Never due for delivery: another path, or not approved.
      await repo.create(approved("item-browser", { path: "browser", updatedAt: at(0) }));
      await repo.create(approved("item-handoff", { path: "handoff", updatedAt: at(0) }));
      await repo.create(approved("item-proposed", { status: "proposed", updatedAt: at(0) }));
      // Delivering: due again only once presumed dead, an hour after its last write.
      await repo.create(
        approved("item-delivering", { status: "delivering", updatedAt: at(DAY - 30 * MINUTE) }),
      );
      await repo.create(
        approved("item-stuck", { status: "delivering", updatedAt: at(DAY - 2 * HOUR) }),
      );
      // Without a destination nothing can deliver it, so it never holds a place in the scan.
      await repo.create(approved("item-nowhere", { destinationId: undefined, updatedAt: at(0) }));
      // A published item's first liveness check, due a day after it went out.
      await repo.create(
        item({ id: "item-check", status: "published", remoteId: "1", publishedAt: at(-HOUR) }),
      );
      const ids = (items: MarketingItem[]) => items.map((each) => each.id);
      expect(ids(await repo.listDue(now))).toEqual([
        "item-older",
        "item-timed",
        "item-check",
        "item-stuck",
        "item-lost",
      ]);
      expect(ids(await repo.listDue(now, 2))).toEqual(["item-older", "item-timed"]);
      expect(ids(await repo.listDue(at(HOUR + 10 * MINUTE - 1)))).toEqual([]);
      expect(ids(await repo.listDue(at(HOUR + 10 * MINUTE)))).toEqual(["item-older"]);
      // Delivering, it leaves the list until presumed dead; once published it waits for its first check.
      const timed = (await repo.findById("item-timed")) as MarketingItem;
      const delivering = await repo.update({ ...timed, status: "delivering", updatedAt: now });
      expect(ids(await repo.listDue(now))).toEqual([
        "item-older",
        "item-check",
        "item-stuck",
        "item-lost",
      ]);
      expect(ids(await repo.listDue(at(DAY + HOUR)))).toContain("item-timed");
      await repo.update({
        ...delivering,
        status: "published",
        remoteId: "2",
        publishedAt: now,
        updatedAt: now,
      });
      expect(ids(await repo.listDue(at(2 * DAY)))).toEqual([
        "item-older",
        "item-check",
        "item-stuck",
        "item-lost",
        "item-later",
        "item-queued",
        "item-delivering",
        "item-timed",
      ]);
    });

    it("lists a queued autopilot item at its time to go out, and drops it once stopped", async () => {
      const repo = await make();
      const ids = (items: MarketingItem[]) => items.map((each) => each.id);
      const queued = item({
        id: "item-queued",
        status: "scheduled",
        path: "api",
        destinationId: "conn-x:me",
        grantId: "mandate-a",
        proposedHash: "d".repeat(64),
        scheduledFor: at(2 * HOUR),
      });
      await repo.create(queued);
      // Without a destination nothing can deliver it, so it never holds a place in the scan.
      await repo.create(
        item({ id: "item-nowhere", status: "scheduled", path: "api", scheduledFor: at(HOUR) }),
      );
      expect(nextMarketingScanAt(queued)).toEqual(at(2 * HOUR));
      expect(ids(await repo.listDue(at(2 * HOUR - 1)))).toEqual([]);
      expect(ids(await repo.listDue(at(2 * HOUR)))).toEqual(["item-queued"]);
      // Moved past quiet hours: due at its new time only.
      const read = (await repo.findById("item-queued")) as MarketingItem;
      await repo.update({ ...read, scheduledFor: at(12 * HOUR), updatedAt: at(2 * HOUR) });
      expect(ids(await repo.listDue(at(12 * HOUR - 1)))).toEqual([]);
      expect(ids(await repo.listDue(at(12 * HOUR)))).toEqual(["item-queued"]);
      // Stopped, it is back in Needs you and out of the scan.
      const due = (await repo.findById("item-queued")) as MarketingItem;
      await repo.update({
        ...due,
        status: "proposed",
        needs: "stopped",
        stoppedAt: at(3 * HOUR),
        scheduledFor: undefined,
        updatedAt: at(3 * HOUR),
      });
      expect(ids(await repo.listDue(at(400 * DAY)))).toEqual([]);
    });
  });
}

describe("marketing item migration", () => {
  it("refuses an item for an unknown bot, and drops a bot's items with it", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    await expect(repo.create(item({ botId: "bot-missing" }))).rejects.toThrow();
    await repo.create(item({ id: "item-a" }));
    await repo.create(item({ id: "item-x", botId: "bot-b" }));
    await db.exec(`DELETE FROM "Bot" WHERE "id" = 'bot-a'`);
    expect(await repo.findById("item-a")).toBeNull();
    expect(await repo.listByBot("bot-b")).toHaveLength(1);
  });

  it("keeps an item on its bot: an update naming another bot conflicts", async () => {
    const repo = await databaseRepo();
    await repo.create(item());
    await expect(repo.update(item({ botId: "bot-b" }))).rejects.toThrow(MarketingItemConflictError);
    expect(await repo.findById("item-a")).toEqual(item());
    expect(await repo.listByBot("bot-b")).toEqual([]);
  });

  it("round-trips where an api item delivers and why that failed, and refuses other codes", async () => {
    const repo = await databaseRepo();
    const delivered = item({
      id: "item-api",
      channel: "cms",
      path: "api",
      status: "failed",
      destinationId: "conn-a:sc-domain:example.test",
      failure: "auth",
    });
    await repo.create(delivered);
    expect(await repo.findById("item-api")).toEqual(delivered);
    const retried = await repo.update({ ...delivered, status: "authorized", failure: undefined });
    expect(retried).toEqual({ ...delivered, status: "authorized", failure: undefined, version: 2 });
    expect(Object.keys((await repo.findById("item-api")) ?? {})).not.toContain("failure");
    await expect(
      repo.create(item({ id: "item-bad", failure: "timeout" as DeliveryFailure })),
    ).rejects.toThrow();
    await expect(
      repo.create(item({ id: "item-bad", destinationId: "no-colon" })),
    ).rejects.toThrow();
    expect(await repo.findById("item-bad")).toBeNull();
  });

  it("names a community and the thread answered on Reddit only, by id, and hashes as hex", async () => {
    const repo = await databaseRepo();
    await repo.create(reddit());
    await repo.create(reddit({ id: "item-post", kind: "post", inReplyTo: "abc123" }));
    for (const bad of [
      item({ id: "item-bad", community: "r/examples" }),
      item({ id: "item-bad", inReplyTo: "abc123" }),
      reddit({ id: "item-bad", community: "examples" }),
      reddit({ id: "item-bad", community: "r/a" }),
      reddit({ id: "item-bad", community: "r/example-co" }),
      reddit({ id: "item-bad", inReplyTo: "https://www.reddit.com/r/examples/comments/abc123" }),
      reddit({ id: "item-bad", inReplyTo: "ABC123" }),
      reddit({ id: "item-bad", inReplyTo: "abc123/def456/ghi789" }),
      reddit({ id: "item-bad", proposedHash: "C".repeat(64) }),
      item({ id: "item-bad", proposedHash: "abc" }),
    ]) {
      await expect(repo.create(bad)).rejects.toThrow();
    }
    expect(await repo.findById("item-bad")).toBeNull();
    const stored = (await repo.findById("item-post")) as MarketingItem;
    await expect(repo.update({ ...stored, channel: "x" })).rejects.toThrow();
    expect(await repo.findById("item-post")).toEqual(stored);
  });

  it("keeps the count of deliveries that broke before the provider small and positive", async () => {
    const repo = await databaseRepo();
    const counted = item({ id: "item-counted", status: "authorized", deliveryAttempts: 1 });
    await repo.create(counted);
    expect(await repo.findById("item-counted")).toEqual(counted);
    for (const deliveryAttempts of [0, 4, -1]) {
      await expect(repo.create(item({ id: "item-bad", deliveryAttempts }))).rejects.toThrow();
    }
    // Cleared by a move, it is gone from the row.
    const moved = await repo.update({
      ...counted,
      status: "delivering",
      deliveryAttempts: undefined,
    });
    expect(moved).not.toHaveProperty("deliveryAttempts");
    expect(await repo.findById("item-counted")).not.toHaveProperty("deliveryAttempts");
  });

  it("keeps a hold code on proposed items only, and only the item codes", async () => {
    const repo = await databaseRepo();
    await repo.create(stopped());
    for (const needs of ["first_post", "sensitive", "check", "budget", "paused", "missed"]) {
      const held = stopped();
      await repo.create({ ...held, id: `item-${needs}`, needs: needs as ItemNeed });
    }
    for (const bad of [
      item({ id: "item-bad", status: "scheduled", needs: "stopped" }),
      item({ id: "item-bad", status: "waiting", needs: "paused" }),
      // Card-entry holds never reach the ledger.
      item({ id: "item-bad", status: "proposed", needs: "no_mandate" as ItemNeed }),
      item({ id: "item-bad", status: "proposed", needs: "reply" as ItemNeed }),
      item({ id: "item-bad", status: "proposed", needs: "Stopped" as ItemNeed }),
    ]) {
      await expect(repo.create(bad)).rejects.toThrow();
    }
    expect(await repo.findById("item-bad")).toBeNull();
    // A move off proposed must drop its hold: the store refuses to keep one.
    const read = (await repo.findById("item-stopped")) as MarketingItem;
    await expect(repo.update({ ...read, status: "authorized" })).rejects.toThrow();
    expect(await repo.findById("item-stopped")).toEqual(stopped());
    // Dropped, it is gone from the row.
    const moved = await repo.update({ ...read, status: "authorized", needs: undefined });
    expect(moved).not.toHaveProperty("needs");
    expect(await repo.findById("item-stopped")).not.toHaveProperty("needs");
  });

  it("keeps an X thread's reply ids to X, five at most, and a charge never negative", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    const five = ["2", "3", "4", "5", "6"];
    await repo.create(takenDown());
    await repo.create(item({ id: "item-five", remoteParts: five, chargedMillicents: 0 }));
    for (const bad of [
      item({ id: "item-bad", remoteParts: [...five, "7"] }),
      item({ id: "item-bad", channel: "linkedin", remoteParts: ["2"] }),
      item({ id: "item-bad", kind: "article", channel: "cms", remoteParts: ["2"] }),
      item({ id: "item-bad", chargedMillicents: -1 }),
    ]) {
      await expect(repo.create(bad)).rejects.toThrow();
    }
    expect(await repo.findById("item-bad")).toBeNull();
    expect((await repo.findById("item-five"))?.remoteParts).toEqual(five);
    // No reply ids is SQL NULL, never a JSON null the check would have to allow.
    await repo.create(item());
    expect(
      (
        await db.query(`SELECT "id", "remoteParts" IS NULL AS "none" FROM "MarketingItem"
        WHERE "id" IN ('item-a', 'item-five') ORDER BY "id"`)
      ).rows,
    ).toEqual([
      { id: "item-a", none: true },
      { id: "item-five", none: false },
    ]);
  });

  it("stores no fix as SQL NULL, and reads stored JSON only when it parses", async () => {
    const db = await migrated();
    const repo = await databaseRepo(db);
    await repo.create(fixed());
    await repo.create(item());
    expect(
      (
        await db.query(`SELECT "id", "fix" IS NULL AS "none" FROM "MarketingItem"
        WHERE "id" IN ('item-a', 'item-fix') ORDER BY "id"`)
      ).rows,
    ).toEqual([
      { id: "item-a", none: true },
      { id: "item-fix", none: false },
    ]);
    // Whatever else the column holds (written by hand, or by a newer version) reads as absent,
    // and the rest of the item still reads, in every list.
    for (const bad of [
      "null",
      `"Example Co"`,
      "[]",
      "{}",
      JSON.stringify({ ...titleFix, kind: "faq" }),
      JSON.stringify({ ...titleFix, before: "x".repeat(1001) }),
    ]) {
      await db.query(`UPDATE "MarketingItem" SET "fix" = $1::jsonb WHERE "id" = 'item-fix'`, [bad]);
      expect(await repo.findById("item-fix")).toEqual({ ...fixed(), fix: undefined });
      expect(await repo.findById("item-fix")).not.toHaveProperty("fix");
      const listed = await repo.listByBot("bot-a", { status: ["proposed"] });
      expect(listed.map((each) => each.id)).toEqual(["item-fix"]);
      expect(listed[0]).not.toHaveProperty("fix");
    }
    // A key the schema does not know is dropped, and text is read trimmed, as the wire reads it.
    await db.query(`UPDATE "MarketingItem" SET "fix" = $1::jsonb WHERE "id" = 'item-fix'`, [
      JSON.stringify({ ...titleFix, after: `  ${titleFix.after} `, later: true }),
    ]);
    expect((await repo.findById("item-fix"))?.fix).toEqual(titleFix);
  });

  it("refuses a URL on any channel but the owner's own site", async () => {
    const repo = await databaseRepo();
    await expect(
      repo.create(item({ id: "item-x", url: "https://x.com/i/status/1" })),
    ).rejects.toThrow();
    await repo.create(item({ id: "item-cms", channel: "cms", url: "https://example.com/" }));
    expect((await repo.findById("item-cms"))?.url).toBe("https://example.com/");
    expect(await repo.findById("item-x")).toBeNull();
  });
});
