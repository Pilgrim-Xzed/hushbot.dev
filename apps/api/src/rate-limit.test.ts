import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rate-limit.js";

function takes(
  limiter: { take(address: string | undefined): boolean },
  address: string,
  n: number,
) {
  return Array.from({ length: n }, () => limiter.take(address));
}

describe("rate limiter", () => {
  it("limits each client within a window and resets on the next", () => {
    let ms = 0;
    const limiter = createRateLimiter({ perClient: 2, global: 100, windowMs: 1_000 }, () => ms);
    expect(takes(limiter, "192.0.2.1", 3)).toEqual([true, true, false]);
    // Another client has its own budget.
    expect(takes(limiter, "192.0.2.2", 2)).toEqual([true, true]);
    ms = 999;
    expect(limiter.take("192.0.2.1")).toBe(false);
    ms = 1_000;
    expect(takes(limiter, "192.0.2.1", 3)).toEqual([true, true, false]);
  });

  it("limits everyone together", () => {
    const limiter = createRateLimiter({ perClient: 10, global: 3, windowMs: 1_000 }, () => 0);
    expect(["a", "b", "c", "d"].map((address) => limiter.take(address))).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("treats a missing address as one client", () => {
    const limiter = createRateLimiter({ perClient: 1, global: 10, windowMs: 1_000 }, () => 0);
    expect(limiter.take(undefined)).toBe(true);
    expect(limiter.take(undefined)).toBe(false);
  });
});
