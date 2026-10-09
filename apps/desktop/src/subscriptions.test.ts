import { describe, expect, it } from "vitest";
import { createSubscriptions } from "./subscriptions.js";

describe("createSubscriptions", () => {
  it("replaces the previous renderer subscription on reload", () => {
    const subscriptions = createSubscriptions();
    const disposed: string[] = [];
    subscriptions.set(1, () => disposed.push("first"));
    subscriptions.set(1, () => disposed.push("second"));
    expect(disposed).toEqual(["first"]);
    expect(subscriptions.size).toBe(1);
    subscriptions.delete(1);
    expect(disposed).toEqual(["first", "second"]);
    expect(subscriptions.size).toBe(0);
  });

  it("ignores unknown ids and clears everything at once", () => {
    const subscriptions = createSubscriptions();
    const disposed: number[] = [];
    subscriptions.delete(9);
    subscriptions.set(1, () => disposed.push(1));
    subscriptions.set(2, () => disposed.push(2));
    subscriptions.clear();
    expect(disposed.sort()).toEqual([1, 2]);
    expect(subscriptions.size).toBe(0);
  });
});
