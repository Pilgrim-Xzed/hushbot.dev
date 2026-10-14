import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { LockClient, LockPool } from "./locks.js";
import { createDatabaseLocks, createPostgresLocks } from "./locks.js";

const pg = vi.hoisted(() => ({ pools: [] as { max?: number }[] }));
vi.mock("pg", () => ({
  Pool: class {
    constructor(options: { max?: number }) {
      pg.pools.push(options);
    }
    on() {}
    async end() {}
  },
}));

const EXCLUSIVE = "SELECT pg_advisory_xact_lock($1::bigint)";
const SHARED = "SELECT pg_advisory_xact_lock_shared($1::bigint)";

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Drains every pending microtask so work a lock wrongly let through has shown up in the log. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * A deterministic advisory-lock server shared by independent pool clients.
 * With `max`, `connect` queues past that many open clients, as pg-pool does
 * without a connection timeout, instead of failing.
 */
function database(options: { max?: number } = {}) {
  type Mode = "exclusive" | "shared";
  interface KeyState {
    exclusive: Client | null;
    shared: Set<Client>;
    /** Arrival order: the head is granted while it fits, so a waiting exclusive bars later shared requests. */
    waiters: { client: Client; mode: Mode; resume: () => void }[];
  }
  const keys = new Map<string, KeyState>();
  const stateFor = (key: string): KeyState => {
    let state = keys.get(key);
    if (!state) {
      state = { exclusive: null, shared: new Set(), waiters: [] };
      keys.set(key, state);
    }
    return state;
  };
  const holds = (state: KeyState, client: Client) =>
    state.exclusive === client || state.shared.has(client);
  const admits = (state: KeyState, client: Client, mode: Mode) => {
    // The same session is granted a key it already holds in any mode.
    if (holds(state, client)) return true;
    if (mode === "shared") return state.exclusive === null;
    return state.exclusive === null && state.shared.size === 0;
  };
  const grant = (state: KeyState, client: Client, mode: Mode) => {
    if (mode === "shared") state.shared.add(client);
    else state.exclusive = client;
  };
  const wake = (state: KeyState) => {
    let head = state.waiters[0];
    while (head && admits(state, head.client, head.mode)) {
      state.waiters.shift();
      grant(state, head.client, head.mode);
      head.resume();
      head = state.waiters[0];
    }
  };
  class Client extends EventEmitter implements LockClient {
    statements: { sql: string; values?: string[] }[] = [];
    destroyed = false;
    failAcquire = false;
    async query(sql: string, values?: string[]) {
      this.statements.push({ sql, values });
      if (sql.startsWith("SELECT")) {
        if (this.failAcquire) throw new Error("driver detail: fixture-private-value");
        const mode: Mode = sql.includes("_shared") ? "shared" : "exclusive";
        const state = stateFor(values?.[0] ?? "");
        if (holds(state, this) || (state.waiters.length === 0 && admits(state, this, mode))) {
          grant(state, this, mode);
        } else {
          await new Promise<void>((resume) => state.waiters.push({ client: this, mode, resume }));
        }
      } else if (sql === "COMMIT" || sql === "ROLLBACK") {
        for (const state of keys.values()) {
          if (state.exclusive === this) state.exclusive = null;
          state.shared.delete(this);
          wake(state);
        }
      }
    }
    release(destroy?: boolean) {
      this.destroyed = destroy === true;
      open -= 1;
      queued.shift()?.();
    }
  }
  const clients: Client[] = [];
  let open = 0;
  let peak = 0;
  const queued: (() => void)[] = [];
  const pool: LockPool = {
    connect: vi.fn(async () => {
      if (options.max !== undefined && open >= options.max) {
        await new Promise<void>((resume) => queued.push(resume));
      }
      open += 1;
      peak = Math.max(peak, open);
      const client = new Client();
      clients.push(client);
      return client;
    }),
  };
  return { clients, pool, peak: () => peak };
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

  it("takes the shared side with its own statement and the digest only", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    await locks.withLock("computer-owner:fixture", async () => "observed", { mode: "shared" });
    await locks.withLock("computer-owner:fixture", async () => "signed in");
    const statements = db.clients.flatMap((client) => client.statements);
    expect(statements.map(({ sql }) => sql)).toEqual([
      "BEGIN",
      SHARED,
      "COMMIT",
      "BEGIN",
      EXCLUSIVE,
      "COMMIT",
    ]);
    const digests = statements
      .filter(({ sql }) => sql.startsWith("SELECT"))
      .map(({ values }) => values);
    expect(digests).toEqual([
      [expect.stringMatching(/^-?\d+$/)],
      [expect.stringMatching(/^-?\d+$/)],
    ]);
    expect(digests[0]).toEqual(digests[1]);
    expect(JSON.stringify(statements)).not.toContain("fixture");
  });

  it("lets two processes hold a key shared while a third's exclusive waits for both", async () => {
    const db = database();
    const api = createDatabaseLocks(db.pool);
    const worker = createDatabaseLocks(db.pool);
    const owner = createDatabaseLocks(db.pool);
    const oneEntered = deferred();
    const twoEntered = deferred();
    const oneFinish = deferred();
    const twoFinish = deferred();
    const order: string[] = [];
    const one = api.withLock(
      "computer-owner:fixture",
      async () => {
        order.push("one");
        oneEntered.resolve();
        await oneFinish.promise;
        order.push("one done");
      },
      { mode: "shared" },
    );
    const two = worker.withLock(
      "computer-owner:fixture",
      async () => {
        order.push("two");
        twoEntered.resolve();
        await twoFinish.promise;
        order.push("two done");
      },
      { mode: "shared" },
    );
    await Promise.all([oneEntered.promise, twoEntered.promise]);
    expect(order).toEqual(["one", "two"]);
    const signIn = owner.withLock("computer-owner:fixture", async () => order.push("sign-in"));
    await vi.waitFor(() => expect(db.clients[2]?.statements.at(-1)?.sql).toBe(EXCLUSIVE));
    oneFinish.resolve();
    await one;
    expect(order).toEqual(["one", "two", "one done"]);
    expect(db.clients[2]?.statements.at(-1)?.sql).toBe(EXCLUSIVE);
    twoFinish.resolve();
    await Promise.all([two, signIn]);
    expect(order).toEqual(["one", "two", "one done", "two done", "sign-in"]);
    expect(db.clients.map((client) => client.statements.at(-1)?.sql)).toEqual([
      "COMMIT",
      "COMMIT",
      "COMMIT",
    ]);
  });

  it("queues a shared request behind an exclusive already waiting", async () => {
    const db = database();
    const api = createDatabaseLocks(db.pool);
    const owner = createDatabaseLocks(db.pool);
    const worker = createDatabaseLocks(db.pool);
    const entered = deferred();
    const finish = deferred();
    const order: string[] = [];
    const first = api.withLock(
      "computer-owner:fixture",
      async () => {
        order.push("s1");
        entered.resolve();
        await finish.promise;
      },
      { mode: "shared" },
    );
    await entered.promise;
    const barrier = owner.withLock("computer-owner:fixture", async () => order.push("x"));
    await vi.waitFor(() => expect(db.clients[1]?.statements.at(-1)?.sql).toBe(EXCLUSIVE));
    const late = worker.withLock("computer-owner:fixture", async () => order.push("s2"), {
      mode: "shared",
    });
    await vi.waitFor(() => expect(db.clients[2]?.statements.at(-1)?.sql).toBe(SHARED));
    expect(order).toEqual(["s1"]);
    finish.resolve();
    await Promise.all([first, barrier, late]);
    expect(order).toEqual(["s1", "x", "s2"]);
  });

  it("an exclusive sweep request drains a shared input holder and bars a later shared input", async () => {
    const db = database();
    const api = createDatabaseLocks(db.pool);
    const sweeper = createDatabaseLocks(db.pool);
    const entered = deferred();
    const finish = deferred();
    const order: string[] = [];
    const input = api.withLock(
      "computer-owner:fixture",
      async () => {
        order.push("input");
        entered.resolve();
        await finish.promise;
        order.push("input done");
      },
      { mode: "shared" },
    );
    await entered.promise;
    const sweep = sweeper.withLock("computer-owner:fixture", async () => order.push("sweep"));
    await vi.waitFor(() => expect(db.clients[1]?.statements.at(-1)?.sql).toBe(EXCLUSIVE));
    const later = api.withLock("computer-owner:fixture", async () => order.push("later input"), {
      mode: "shared",
    });
    await vi.waitFor(() => expect(db.clients[2]?.statements.at(-1)?.sql).toBe(SHARED));
    await settle();
    expect(order).toEqual(["input"]);
    finish.resolve();
    await Promise.all([input, sweep, later]);
    expect(order).toEqual(["input", "input done", "sweep", "later input"]);
    expect(db.clients.map((client) => client.statements.at(-1)?.sql)).toEqual([
      "COMMIT",
      "COMMIT",
      "COMMIT",
    ]);
  });

  it("nests a shared key inside an exclusive transaction on the one connection", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    const value = await locks.withLock("ledger:bot", () =>
      locks.withLock("computer-owner:fixture", async () => "observed", { mode: "shared" }),
    );
    expect(value).toBe("observed");
    expect(db.clients).toHaveLength(1);
    expect(db.clients[0]?.statements.map(({ sql }) => sql)).toEqual([
      "BEGIN",
      EXCLUSIVE,
      SHARED,
      "COMMIT",
    ]);
  });

  it("overlaps nested shared work on one key while nested exclusive work serializes", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    const order: string[] = [];
    await locks.withLock("ledger:bot", async () => {
      const sharedEntered = deferred();
      const sharedFinish = deferred();
      const first = locks.withLock(
        "computer-owner:fixture",
        async () => {
          order.push("first");
          sharedEntered.resolve();
          await sharedFinish.promise;
          order.push("first done");
        },
        { mode: "shared" },
      );
      await sharedEntered.promise;
      const second = locks.withLock("computer-owner:fixture", async () => order.push("second"), {
        mode: "shared",
      });
      await vi.waitFor(() => expect(order).toEqual(["first", "second"]));
      sharedFinish.resolve();
      await Promise.all([first, second]);

      const exclusiveEntered = deferred();
      const exclusiveFinish = deferred();
      const third = locks.withLock("autopilot:bot", async () => {
        order.push("third");
        exclusiveEntered.resolve();
        await exclusiveFinish.promise;
        order.push("third done");
      });
      await exclusiveEntered.promise;
      const fourth = locks.withLock("autopilot:bot", async () => order.push("fourth"));
      await settle();
      expect(order).toEqual(["first", "second", "first done", "third"]);
      expect(db.clients[0]?.statements.filter(({ sql }) => sql === EXCLUSIVE)).toHaveLength(2);
      exclusiveFinish.resolve();
      await Promise.all([third, fourth]);
    });
    expect(order).toEqual(["first", "second", "first done", "third", "third done", "fourth"]);
    expect(db.clients).toHaveLength(1);
    expect(db.clients[0]?.statements.map(({ sql }) => sql)).toEqual([
      "BEGIN",
      EXCLUSIVE,
      SHARED,
      SHARED,
      EXCLUSIVE,
      EXCLUSIVE,
      "COMMIT",
    ]);
  });

  it("does not accept a shared holder's success after losing its lock connection", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    await expect(
      locks.withLock(
        "computer-owner:fixture",
        async () => {
          db.clients[0]?.emit("error", new Error("fixture-private-value"));
          return "not a confirmed observation";
        },
        { mode: "shared" },
      ),
    ).rejects.toThrow(/^Database lock unavailable$/);
    expect(db.clients[0]?.statements.map(({ sql }) => sql)).toEqual(["BEGIN", SHARED, "ROLLBACK"]);
    expect(db.clients[0]?.destroyed).toBe(true);
  });

  it("refuses an exclusive upgrade of a key the transaction holds shared before any SQL", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    const work = vi.fn();
    await expect(
      locks.withLock(
        "computer-owner:fixture",
        () => locks.withLock("computer-owner:fixture", work),
        { mode: "shared" },
      ),
    ).rejects.toThrow(/^Lock upgrade inside a transaction$/);
    expect(work).not.toHaveBeenCalled();
    expect(db.clients[0]?.statements.map(({ sql }) => sql)).toEqual(["BEGIN", SHARED, "ROLLBACK"]);
    expect(db.clients[0]?.destroyed).toBe(false);
  });

  it("keeps the strongest mode so a shared nested under an exclusive is no later upgrade", async () => {
    const db = database();
    const locks = createDatabaseLocks(db.pool);
    const order: string[] = [];
    await locks.withLock("computer-owner:fixture", async () => {
      await locks.withLock("computer-owner:fixture", async () => order.push("observed"), {
        mode: "shared",
      });
      await locks.withLock("computer-owner:fixture", async () => order.push("signed in"));
    });
    expect(order).toEqual(["observed", "signed in"]);
    expect(db.clients).toHaveLength(1);
    expect(db.clients[0]?.statements.map(({ sql }) => sql)).toEqual([
      "BEGIN",
      EXCLUSIVE,
      SHARED,
      EXCLUSIVE,
      "COMMIT",
    ]);
  });

  it("queues shared callers past an eight-connection pool behind an exclusive instead of failing them", async () => {
    const db = database({ max: 8 });
    const owner = createDatabaseLocks(db.pool);
    const entered = deferred();
    const finish = deferred();
    const order: string[] = [];
    const reset = owner.withLock("computer-owner:fixture", async () => {
      order.push("reset");
      entered.resolve();
      await finish.promise;
      order.push("reset done");
    });
    await entered.promise;
    // Nine bots' shared calls arrive during the section, each from its own process.
    const bots = Array.from({ length: 9 }, (_, index) =>
      createDatabaseLocks(db.pool).withLock(
        "computer-owner:fixture",
        async () => order.push(`bot-${index}`),
        { mode: "shared" },
      ),
    );
    // Seven wait on the key, each pinning a connection beside the owner's;
    // the last two wait for a connection, none fails.
    await vi.waitFor(() => expect(db.clients).toHaveLength(8));
    await settle();
    expect(db.pool.connect).toHaveBeenCalledTimes(10);
    expect(order).toEqual(["reset"]);
    finish.resolve();
    await Promise.all([reset, ...bots]);
    expect(db.peak()).toBe(8);
    expect(db.clients).toHaveLength(10);
    expect(order.slice(0, 2)).toEqual(["reset", "reset done"]);
    expect([...order.slice(2)].sort()).toEqual(
      Array.from({ length: 9 }, (_, index) => `bot-${index}`).sort(),
    );
    expect(db.clients.map((client) => client.statements.at(-1)?.sql)).toEqual(
      Array.from({ length: 10 }, () => "COMMIT"),
    );
  });

  it("sizes the lock pool per process, four connections unless asked for more", async () => {
    const api = createPostgresLocks("postgres://fixture-private-value", { max: 8 });
    const worker = createPostgresLocks("postgres://fixture-private-value");
    expect(pg.pools.map(({ max }) => max)).toEqual([8, 4]);
    await Promise.all([api.close(), worker.close()]);
  });
});
