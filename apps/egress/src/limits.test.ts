import { describe, expect, it } from "vitest";
import type { Limits } from "./limits.js";
import {
  createLinkLimiter,
  createPendingLimiter,
  createResolutionLimiter,
  createTunnelLimiter,
  DEFAULT_LIMITS,
  linkSource,
} from "./limits.js";

function clock(): { now: () => number; advance: (ms: number) => void } {
  let time = 0;
  return { now: () => time, advance: (ms) => (time += ms) };
}

const limits = (overrides: Partial<Limits>): Limits => ({ ...DEFAULT_LIMITS, ...overrides });

describe("tunnel limits", () => {
  it("defaults to the documented caps", () => {
    expect(DEFAULT_LIMITS).toMatchObject({
      tunnelsPerMachine: 512,
      tunnels: 4096,
      connectsPerSecond: 30,
      connectBurst: 120,
      pendingLogins: 8192,
      resolutionsPerMachine: 8,
      negotiationTimeoutMs: 5_000,
      dialTimeoutMs: 10_000,
      idleTimeoutMs: 300_000,
    });
  });

  it("caps one machine's open tunnels and frees a slot exactly once", () => {
    const time = clock();
    const tunnels = createTunnelLimiter(limits({ tunnelsPerMachine: 2 }), time.now);
    const first = tunnels.open("machine-1");
    expect(first).not.toBeNull();
    expect(tunnels.open("machine-1")).not.toBeNull();
    expect(tunnels.open("machine-1")).toBeNull();
    expect(tunnels.open("machine-2")).not.toBeNull();
    first?.();
    first?.();
    expect(tunnels.open("machine-1")).not.toBeNull();
    expect(tunnels.open("machine-1")).toBeNull();
  });

  it("caps all tunnels together", () => {
    const tunnels = createTunnelLimiter(limits({ tunnels: 2 }), clock().now);
    expect(tunnels.open("machine-1")).not.toBeNull();
    expect(tunnels.open("machine-2")).not.toBeNull();
    expect(tunnels.open("machine-3")).toBeNull();
  });

  it("rate-limits new tunnels per machine with a token bucket", () => {
    const time = clock();
    const tunnels = createTunnelLimiter(
      limits({ connectsPerSecond: 2, connectBurst: 3 }),
      time.now,
    );
    for (let i = 0; i < 3; i += 1) tunnels.open("machine-1")?.();
    expect(tunnels.open("machine-1")).toBeNull();
    expect(tunnels.open("machine-2")).not.toBeNull();
    time.advance(500);
    expect(tunnels.open("machine-1")).not.toBeNull();
    expect(tunnels.open("machine-1")).toBeNull();
    time.advance(60_000);
    for (let i = 0; i < 3; i += 1) expect(tunnels.open("machine-1")).not.toBeNull();
    expect(tunnels.open("machine-1")).toBeNull();
  });

  it("keeps counting a machine's open tunnels across sweeps", () => {
    const time = clock();
    const tunnels = createTunnelLimiter(limits({ tunnelsPerMachine: 1 }), time.now);
    const held = tunnels.open("machine-1");
    expect(held).not.toBeNull();
    time.advance(120_000);
    tunnels.open("machine-2")?.();
    expect(tunnels.open("machine-1")).toBeNull();
    held?.();
    expect(tunnels.open("machine-1")).not.toBeNull();
  });
});

describe("connections before login", () => {
  it("caps every connection together, freeing a place exactly once", () => {
    const pending = createPendingLimiter(limits({ pendingLogins: 2 }));
    const first = pending.admit();
    expect(first).not.toBeNull();
    expect(pending.admit()).not.toBeNull();
    expect(pending.admit()).toBeNull();
    first?.();
    first?.();
    expect(pending.admit()).not.toBeNull();
    expect(pending.admit()).toBeNull();
  });
});

describe("owners' links", () => {
  it("leaves room for many sources, each with one owner's links twice over", () => {
    expect(DEFAULT_LIMITS).toMatchObject({ links: 256, linksPerSource: 64 });
    expect(DEFAULT_LIMITS.links / DEFAULT_LIMITS.linksPerSource).toBeGreaterThanOrEqual(4);
  });

  it("caps one source's links and frees a place exactly once", () => {
    const sources = createLinkLimiter(limits({ linksPerSource: 2 }));
    const first = sources.admit("198.51.100.7");
    expect(first).not.toBeNull();
    expect(sources.admit("198.51.100.7")).not.toBeNull();
    expect(sources.admit("198.51.100.7")).toBeNull();
    expect(sources.admit("198.51.100.8")).not.toBeNull();
    first?.();
    first?.();
    expect(sources.admit("198.51.100.7")).not.toBeNull();
    expect(sources.admit("198.51.100.7")).toBeNull();
  });

  it("counts an IPv6 source by its /64 and a mapped IPv4 address as itself", () => {
    expect(linkSource("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2:0:0:0:0/64");
    expect(linkSource("2001:db8:1:2:bbbb:cccc:dddd:eeee")).toBe("2001:db8:1:2:0:0:0:0/64");
    expect(linkSource("2001:db8:1:3::1")).toBe("2001:db8:1:3:0:0:0:0/64");
    expect(linkSource("::ffff:198.51.100.7")).toBe("198.51.100.7");
    expect(linkSource("198.51.100.7")).toBe("198.51.100.7");

    const sources = createLinkLimiter(limits({ linksPerSource: 1 }));
    expect(sources.admit("2001:db8:1:2::1")).not.toBeNull();
    expect(sources.admit("2001:db8:1:2::2")).toBeNull();
    expect(sources.admit("2001:db8:1:3::1")).not.toBeNull();
    expect(sources.admit("198.51.100.7")).not.toBeNull();
    expect(sources.admit("::ffff:198.51.100.7")).toBeNull();
  });
});

describe("name resolution slots", () => {
  const live = (): AbortSignal => new AbortController().signal;

  it("holds a machine to its slots and hands a freed one to the next in line", async () => {
    const slots = createResolutionLimiter(limits({ resolutionsPerMachine: 2 }));
    const first = await slots.acquire("machine-1", live());
    await slots.acquire("machine-1", live());
    const order: string[] = [];
    const third = slots.acquire("machine-1", live()).then((release) => {
      order.push("third");
      return release;
    });
    const fourth = slots.acquire("machine-1", live()).then(() => order.push("fourth"));
    // Another machine never waits behind this one.
    await slots.acquire("machine-2", live());
    await Promise.resolve();
    expect(order).toEqual([]);
    first();
    first();
    (await third)();
    await fourth;
    expect(order).toEqual(["third", "fourth"]);
  });

  it("drops a waiter whose signal aborts, and refuses an aborted signal outright", async () => {
    const slots = createResolutionLimiter(limits({ resolutionsPerMachine: 1 }));
    const held = await slots.acquire("machine-1", live());
    const gone = new AbortController();
    const waiting = slots.acquire("machine-1", gone.signal);
    gone.abort(new Error("gone"));
    await expect(waiting).rejects.toThrow("gone");
    await expect(slots.acquire("machine-1", gone.signal)).rejects.toThrow("gone");
    const next = slots.acquire("machine-1", live());
    held();
    const release = await next;
    release();
    // Every slot came back: a full set is free again.
    await slots.acquire("machine-1", live());
  });
});
