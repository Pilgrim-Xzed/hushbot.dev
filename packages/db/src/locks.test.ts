import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { LockClient, LockPool } from "./locks.js";
import { createDatabaseLocks } from "./locks.js";

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A deterministic advisory-lock server shared by independent pool clients. */
function database() {
  const holders = new Map<string, Client>();
  const waiters = new Set<() => void>();
  class Client extends EventEmitter implements LockClient {
    statements: { sql: string; values?: string[] }[] = [];
    destroyed = false;
    failAcquire = false;
    async query(sql: string, values?: string[]) {
      this.statements.push({ sql, values });
      if (sql.startsWith("SELECT")) {
        if (this.failAcquire) throw new Error("driver detail: fixture-private-value");
        const key = values?.[0] ?? "";
        while (holders.has(key) && holders.get(key) !== this) {
          await new Promise<void>((resolve) => waiters.add(resolve));
        }
        holders.set(key, this);
      } else if (sql === "COMMIT" || sql === "ROLLBACK") {
        for (const [key, owner] of holders) if (owner === this) holders.delete(key);
        const ready = [...waiters];
        waiters.clear();
        for (const resume of ready) resume();
      }
    }
    release(destroy?: boolean) {
      this.destroyed = destroy === true;
    }
  }
  const clients: Client[] = [];
  const pool: LockPool = {
    connect: vi.fn(async () => {
      const client = new Client();
      clients.push(client);
      return client;
    }),
  };
  return { clients, pool };
}

describe("database locks", () => {
  it("serializes independent processes holding the same connection key", async () => {
    const db = database();
    const api = createDatabaseLocks(db.pool);
    const worker = createDatabaseLocks(db.pool);
    const entered = deferred();
    const finish = deferred();
    const order: string[] = [];
    const first = api.withLock("connection:fixture", async () => {
      order.push("verify");
      entered.resolve();
      await finish.promise;
      order.push("verified");
    });
    await entered.promise;
    const second = worker.withLock("connection:fixture", async () => {
      order.push("publish");
    });
    await vi.waitFor(() => expect(db.clients).toHaveLength(2));
    expect(order).toEqual(["verify"]);
    finish.resolve();
    await Promise.all([first, second]);
    expect(order).toEqual(["verify", "verified", "publish"]);
    const statements = db.clients.flatMap((client) => client.statements);
    expect(JSON.stringify(statements)).not.toContain("fixture");
    expect(statements.filter(({ sql }) => sql.startsWith("SELECT"))[0]?.values?.[0]).toMatch(
      /^-?\d+$/,
    );
  });

  it("shares one transaction for nested ledger, permission and token locks", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    const value = await locks.withLock("ledger:bot", () =>
      locks.withLock("autopilot:bot", () =>
        locks.withLock("connection:fixture", async () => "receipt"),
      ),
    );
    expect(value).toBe("receipt");
    expect(db.clients).toHaveLength(1);
    expect(db.clients[0]?.statements.map(({ sql }) => sql)).toEqual([
      "BEGIN",
      "SELECT pg_advisory_xact_lock($1::bigint)",
      "SELECT pg_advisory_xact_lock($1::bigint)",
      "SELECT pg_advisory_xact_lock($1::bigint)",
      "COMMIT",
    ]);
  });

  it("releases a failed callback for the next process without swallowing its error", async () => {
    const db = database();
    const first = createDatabaseLocks(db.pool);
    const second = createDatabaseLocks(db.pool);
    await expect(
      first.withLock("connection:fixture", async () => Promise.reject("failed")),
    ).rejects.toBe("failed");
    await expect(second.withLock("connection:fixture", async () => "recovered")).resolves.toBe(
      "recovered",
    );
    expect(db.clients[0]?.statements.at(-1)?.sql).toBe("ROLLBACK");
  });

  it("can reacquire a nested key while another transaction waits for it", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    const innerDone = deferred();
    const resume = deferred();
    const order: string[] = [];
    const job = locks.withLock("ledger:bot", async () => {
      await locks.withLock("autopilot:bot", async () => order.push("checked"));
      innerDone.resolve();
      await resume.promise;
      await locks.withLock("autopilot:bot", async () => order.push("recorded"));
    });
    await innerDone.promise;
    const outside = locks.withLock("autopilot:bot", async () => order.push("paused"));
    await vi.waitFor(() => expect(db.clients).toHaveLength(2));
    resume.resolve();
    await Promise.all([job, outside]);
    expect(order).toEqual(["checked", "recorded", "paused"]);
  });

  it("serializes parallel nested work using the same connection", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    const entered = deferred();
    const finish = deferred();
    const order: string[] = [];
    await locks.withLock("ledger:bot", async () => {
      const first = locks.withLock("connection:fixture", async () => {
        order.push("first");
        entered.resolve();
        await finish.promise;
        order.push("first done");
      });
      await entered.promise;
      const second = locks.withLock("connection:fixture", async () => order.push("second"));
      expect(order).toEqual(["first"]);
      finish.resolve();
      await Promise.all([first, second]);
    });
    expect(order).toEqual(["first", "first done", "second"]);
    expect(db.clients).toHaveLength(1);
  });

  it("fails closed before provider work if connection or lock acquisition fails", async () => {
    const work = vi.fn();
    const unavailable = createDatabaseLocks({
      connect: async () => Promise.reject(new Error("postgres://fixture-private-value")),
    });
    await expect(unavailable.withLock("connection:fixture", work)).rejects.toThrow(
      /^Database lock unavailable$/,
    );
    const db = database();
    const connect = db.pool.connect;
    db.pool.connect = async () => {
      const client = await connect();
      db.clients[0]!.failAcquire = true;
      return client;
    };
    await expect(createDatabaseLocks(db.pool).withLock("connection:fixture", work)).rejects.toThrow(
      /^Database lock unavailable$/,
    );
    expect(work).not.toHaveBeenCalled();
    expect(db.clients[0]?.destroyed).toBe(true);
  });

  it("does not accept a success or start nested work after losing its lock connection", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    const publish = vi.fn();
    await expect(
      locks.withLock("ledger:bot", async () => {
        db.clients[0]?.emit("error", new Error("fixture-private-value"));
        await expect(locks.withLock("connection:fixture", publish)).rejects.toThrow(
          /^Database lock unavailable$/,
        );
        return "not a confirmed success";
      }),
    ).rejects.toThrow(/^Database lock unavailable$/);
    expect(publish).not.toHaveBeenCalled();
    expect(db.clients[0]?.destroyed).toBe(true);
  });
});
