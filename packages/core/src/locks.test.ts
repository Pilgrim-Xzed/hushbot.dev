import { describe, expect, it, vi } from "vitest";
import type { LockMode } from "./locks.js";
import { createBotLocks } from "./locks.js";

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const shared = { mode: "shared" as const };
const exclusive = { mode: "exclusive" as const };

/** A section that logs its entry, waits for `finish`, then logs its exit. */
function section(order: string[], name: string, finish: Promise<void>) {
  return async () => {
    order.push(`${name} in`);
    await finish;
    order.push(`${name} out`);
    return name;
  };
}

describe("bot locks", () => {
  it("lets two shared holders of one key run together", async () => {
    const locks = createBotLocks();
    const finish = deferred();
    const order: string[] = [];
    const first = locks.withLock("owner", section(order, "s1", finish.promise), shared);
    const second = locks.withLock("owner", section(order, "s2", finish.promise), shared);
    await vi.waitFor(() => expect(order).toEqual(["s1 in", "s2 in"]));
    finish.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual(["s1", "s2"]);
    expect(order).toEqual(["s1 in", "s2 in", "s1 out", "s2 out"]);
  });

  it("runs an exclusive request only after every shared holder has released", async () => {
    const locks = createBotLocks();
    const first = deferred();
    const second = deferred();
    const order: string[] = [];
    const s1 = locks.withLock("owner", section(order, "s1", first.promise), shared);
    const s2 = locks.withLock("owner", section(order, "s2", second.promise), shared);
    await vi.waitFor(() => expect(order).toEqual(["s1 in", "s2 in"]));
    const x = locks.withLock("owner", section(order, "x", Promise.resolve()), exclusive);
    first.resolve();
    await s1;
    expect(order).toEqual(["s1 in", "s2 in", "s1 out"]);
    second.resolve();
    await Promise.all([s2, x]);
    expect(order).toEqual(["s1 in", "s2 in", "s1 out", "s2 out", "x in", "x out"]);
  });

  it("bars a shared request made after a queued exclusive until it has run", async () => {
    const locks = createBotLocks();
    const holders = deferred();
    const writer = deferred();
    const order: string[] = [];
    const s1 = locks.withLock("owner", section(order, "s1", holders.promise), shared);
    const s2 = locks.withLock("owner", section(order, "s2", holders.promise), shared);
    await vi.waitFor(() => expect(order).toEqual(["s1 in", "s2 in"]));
    const x = locks.withLock("owner", section(order, "x", writer.promise), exclusive);
    const s3 = locks.withLock("owner", section(order, "s3", Promise.resolve()), shared);
    holders.resolve();
    await Promise.all([s1, s2]);
    await vi.waitFor(() => expect(order).toContain("x in"));
    expect(order).toEqual(["s1 in", "s2 in", "s1 out", "s2 out", "x in"]);
    writer.resolve();
    await Promise.all([x, s3]);
    expect(order).toEqual([
      "s1 in",
      "s2 in",
      "s1 out",
      "s2 out",
      "x in",
      "x out",
      "s3 in",
      "s3 out",
    ]);
  });

  it("grants the shared requests queued behind an exclusive together", async () => {
    const locks = createBotLocks();
    const writer = deferred();
    const readers = deferred();
    const order: string[] = [];
    const x = locks.withLock("owner", section(order, "x", writer.promise), exclusive);
    await vi.waitFor(() => expect(order).toEqual(["x in"]));
    const s1 = locks.withLock("owner", section(order, "s1", readers.promise), shared);
    const s2 = locks.withLock("owner", section(order, "s2", readers.promise), shared);
    writer.resolve();
    await x;
    await vi.waitFor(() => expect(order).toEqual(["x in", "x out", "s1 in", "s2 in"]));
    readers.resolve();
    await Promise.all([s1, s2]);
    expect(order).toEqual(["x in", "x out", "s1 in", "s2 in", "s1 out", "s2 out"]);
  });

  it("grants a mixed queue in arrival order, one exclusive at a time", async () => {
    const locks = createBotLocks();
    const x1Finish = deferred();
    const s1Finish = deferred();
    const x2Finish = deferred();
    const order: string[] = [];
    const x1 = locks.withLock("owner", section(order, "x1", x1Finish.promise), exclusive);
    await vi.waitFor(() => expect(order).toEqual(["x1 in"]));
    const s1 = locks.withLock("owner", section(order, "s1", s1Finish.promise), shared);
    const x2 = locks.withLock("owner", section(order, "x2", x2Finish.promise), exclusive);
    const s2 = locks.withLock("owner", section(order, "s2", Promise.resolve()), shared);
    x1Finish.resolve();
    await x1;
    // Only the shared run ahead of x2 is granted; s2 waits behind it.
    await vi.waitFor(() => expect(order).toContain("s1 in"));
    expect(order).toEqual(["x1 in", "x1 out", "s1 in"]);
    s1Finish.resolve();
    await s1;
    await vi.waitFor(() => expect(order).toContain("x2 in"));
    expect(order).toEqual(["x1 in", "x1 out", "s1 in", "s1 out", "x2 in"]);
    x2Finish.resolve();
    await Promise.all([x2, s2]);
    expect(order).toEqual([
      "x1 in",
      "x1 out",
      "s1 in",
      "s1 out",
      "x2 in",
      "x2 out",
      "s2 in",
      "s2 out",
    ]);
  });

  it("serialises calls without options as exclusive, in arrival order, across a rejection", async () => {
    const locks = createBotLocks();
    const first = deferred();
    const order: string[] = [];
    const a = locks.withLock("bot", section(order, "a", first.promise));
    const b = locks.withLock("bot", section(order, "b", Promise.resolve()));
    const c = expect(
      locks.withLock("bot", async () => {
        order.push("c in");
        throw new Error("c failed");
      }),
    ).rejects.toThrow("c failed");
    const d = locks.withLock("bot", section(order, "d", Promise.resolve()));
    await vi.waitFor(() => expect(order).toEqual(["a in"]));
    first.resolve();
    await expect(a).resolves.toBe("a");
    await expect(b).resolves.toBe("b");
    await c;
    await expect(d).resolves.toBe("d");
    expect(order).toEqual(["a in", "a out", "b in", "b out", "c in", "d in", "d out"]);
  });

  it("propagates a rejection from a shared or an exclusive section and releases the key", async () => {
    const locks = createBotLocks();
    const order: string[] = [];
    for (const mode of ["shared", "exclusive"] as const satisfies LockMode[]) {
      const failing = locks.withLock(
        "owner",
        async () => {
          order.push(`${mode} in`);
          throw new Error(`${mode} failed`);
        },
        { mode },
      );
      const next = locks.withLock("owner", section(order, `after ${mode}`, Promise.resolve()), {
        mode: "exclusive",
      });
      await expect(failing).rejects.toThrow(`${mode} failed`);
      await expect(next).resolves.toBe(`after ${mode}`);
    }
    expect(order).toEqual([
      "shared in",
      "after shared in",
      "after shared out",
      "exclusive in",
      "after exclusive in",
      "after exclusive out",
    ]);
  });

  it("keeps keys independent", async () => {
    const locks = createBotLocks();
    const finish = deferred();
    const order: string[] = [];
    const a = locks.withLock("bot-a", section(order, "a", finish.promise), exclusive);
    await vi.waitFor(() => expect(order).toEqual(["a in"]));
    await expect(
      locks.withLock("bot-b", section(order, "b exclusive", Promise.resolve()), exclusive),
    ).resolves.toBe("b exclusive");
    await expect(
      locks.withLock("bot-b", section(order, "b shared", Promise.resolve()), shared),
    ).resolves.toBe("b shared");
    expect(order).toEqual([
      "a in",
      "b exclusive in",
      "b exclusive out",
      "b shared in",
      "b shared out",
    ]);
    finish.resolve();
    await expect(a).resolves.toBe("a");
  });

  it("queues a request for the key of its own section until that section has ended", async () => {
    // A section may start same-key work and let it run after it ends, as an
    // autopilot slot does when the owner pauses mid-way; it must not await it.
    const locks = createBotLocks();
    const combinations: [LockMode, LockMode][] = [
      ["exclusive", "exclusive"],
      ["shared", "exclusive"],
      ["exclusive", "shared"],
    ];
    for (const [outer, inner] of combinations) {
      const order: string[] = [];
      let nested: Promise<string> | undefined;
      await locks.withLock(
        "owner",
        async () => {
          order.push("outer in");
          nested = locks.withLock("owner", section(order, "inner", Promise.resolve()), {
            mode: inner,
          });
          await new Promise((resolve) => setTimeout(resolve, 0));
          // Still waiting for the outer section, not granted and not refused.
          expect(order).toEqual(["outer in"]);
          order.push("outer out");
        },
        { mode: outer },
      );
      await expect(nested).resolves.toBe("inner");
      expect(order).toEqual(["outer in", "outer out", "inner in", "inner out"]);
    }
    // Other keys are granted inside a section at once.
    await expect(
      locks.withLock("bot", () => locks.withLock("owner", async () => "nested", shared), exclusive),
    ).resolves.toBe("nested");
  });

  it("lets a promise detached from a section request the same key once the section has ended", async () => {
    const locks = createBotLocks();
    const release = deferred();
    const holder = deferred();
    const order: string[] = [];
    let detached: Promise<string> | undefined;
    await locks.withLock(
      "owner",
      async () => {
        order.push("section in");
        detached = (async () => {
          await release.promise;
          order.push("detached requested");
          return locks.withLock("owner", section(order, "detached", Promise.resolve()), exclusive);
        })();
        order.push("section out");
      },
      shared,
    );
    expect(order).toEqual(["section in", "section out"]);
    const blocker = locks.withLock("owner", section(order, "holder", holder.promise), exclusive);
    await vi.waitFor(() => expect(order).toContain("holder in"));
    release.resolve();
    // Queued behind the holder like any other request: neither rejected nor granted early.
    await vi.waitFor(() => expect(order).toContain("detached requested"));
    expect(order).toEqual(["section in", "section out", "holder in", "detached requested"]);
    holder.resolve();
    await expect(blocker).resolves.toBe("holder");
    await expect(detached).resolves.toBe("detached");
    expect(order).toEqual([
      "section in",
      "section out",
      "holder in",
      "detached requested",
      "holder out",
      "detached in",
      "detached out",
    ]);
  });
});
