import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { BotLocks, LockMode } from "@hush/core";
import { createBotLocks } from "@hush/core";
import { Pool } from "pg";

/** The small pool boundary also lets the lock protocol be exercised offline. */
export interface LockClient {
  query(sql: string, values?: string[]): Promise<unknown>;
  on(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
  release(destroy?: boolean): void;
}

export interface LockPool {
  connect(): Promise<LockClient>;
}

interface HeldTransaction {
  client: LockClient;
  active: boolean;
  lost: boolean;
  local: BotLocks;
  /** The strongest mode this transaction holds per key; an upgrade is refused before any SQL. */
  modes: Map<string, LockMode>;
}

const unavailable = () => new Error("Database lock unavailable");

const SQL: Record<LockMode, string> = {
  exclusive: "SELECT pg_advisory_xact_lock($1::bigint)",
  shared: "SELECT pg_advisory_xact_lock_shared($1::bigint)",
};

/**
 * Shared by the API and every worker. The database owns the lock until the
 * transaction ends, not until a lease timer expires during a provider call.
 * Nested keys share that transaction, so a full pool cannot strand a job
 * trying to acquire its connection lock. Repositories keep their own short
 * transactions; this connection carries only advisory locks, never content.
 *
 * A shared request queues behind an earlier waiting exclusive, so an
 * exclusive section drains and bars the shared holders in every process.
 * Nesting: different keys share the transaction's one connection; the same
 * key requested shared again is granted at once because the session already
 * holds it; an exclusive after a shared on one key would be a lock upgrade
 * PostgreSQL can resolve only by deadlock, so it is refused before any SQL.
 * Every advisory lock ends together at the outer COMMIT or ROLLBACK.
 */
export function createDatabaseLocks(pool: LockPool): BotLocks {
  const current = new AsyncLocalStorage<HeldTransaction>();
  const acquire = async (held: HeldTransaction, key: string, mode: LockMode): Promise<void> => {
    if (held.lost) throw unavailable();
    if (mode === "exclusive" && held.modes.get(key) === "shared") {
      throw new Error("Lock upgrade inside a transaction");
    }
    // Fixed namespace and a signed 64-bit digest: no raw ids or URLs in SQL.
    const id = createHash("sha256").update(`hush.lock.v1\0${key}`).digest().readBigInt64BE();
    try {
      await held.client.query(SQL[mode], [id.toString()]);
      if (held.lost) throw unavailable();
    } catch {
      held.lost = true;
      throw unavailable();
    }
    if (held.modes.get(key) !== "exclusive") held.modes.set(key, mode);
  };

  return {
    async withLock(key, work, options) {
      const mode = options?.mode ?? "exclusive";
      const parent = current.getStore();
      if (parent?.active) {
        // Local serialization belongs to this transaction only. A global
        // mutex could let a queued outsider block this transaction from
        // reacquiring a key PostgreSQL still holds for it.
        return parent.local.withLock(
          key,
          async () => {
            await acquire(parent, key, mode);
            return work();
          },
          options,
        );
      }
      let client: LockClient;
      try {
        client = await pool.connect();
      } catch {
        throw unavailable();
      }
      const held: HeldTransaction = {
        client,
        active: true,
        lost: false,
        local: createBotLocks(),
        modes: new Map(),
      };
      let committed = false;
      const lost = () => {
        held.lost = true;
      };
      client.on("error", lost);
      try {
        try {
          await client.query("BEGIN");
        } catch {
          held.lost = true;
          throw unavailable();
        }
        await acquire(held, key, mode);
        const result = await current.run(held, work);
        if (held.lost) throw unavailable();
        try {
          await client.query("COMMIT");
          committed = true;
        } catch {
          held.lost = true;
          throw unavailable();
        }
        return result;
      } finally {
        held.active = false;
        if (!committed) {
          try {
            await client.query("ROLLBACK");
          } catch {
            held.lost = true;
          }
        }
        client.removeListener("error", lost);
        client.release(held.lost);
      }
    },
  };
}

export function createPostgresLocks(
  connectionString: string,
  options: { max?: number } = {},
): BotLocks & { close(): Promise<void> } {
  // Separate from the repository pool: a held lock must not consume the last
  // connection the protected work needs to read or save a receipt. Every held
  // or waiting lock pins one connection, so the API, whose bots hold the
  // computer key shared while they work, asks for more than the default.
  const pool = new Pool({ connectionString, max: options.max ?? 4, keepAlive: true });
  pool.on("error", () => undefined);
  return { ...createDatabaseLocks(pool), close: () => pool.end() };
}
