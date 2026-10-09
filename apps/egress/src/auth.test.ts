import { describe, expect, it } from "vitest";
import { createLoginCheck, egressPasswordFor } from "./auth.js";

const SECRET = "test-egress-secret";

describe("egress logins", () => {
  it("derives a machine's password with the shared formula", () => {
    // The same vector is asserted in packages/adapters, which mints these passwords.
    expect(egressPasswordFor(SECRET, "machine-1")).toBe(
      "bbde7fe8acb9b2f98ced9a745db7c32c8eb2c96ffffa173696e02a74fa75068a",
    );
  });

  it("accepts a machine's own password and nothing else", () => {
    const check = createLoginCheck(SECRET);
    const password = (machine: string) => Buffer.from(egressPasswordFor(SECRET, machine));
    expect(check("machine-1", password("machine-1"))).toBe(true);
    expect(check("machine-1", password("machine-2"))).toBe(false);
    expect(check("machine-1", Buffer.from(egressPasswordFor("another-secret", "machine-1")))).toBe(
      false,
    );
    expect(check("machine-1", Buffer.from(""))).toBe(false);
    expect(
      check("machine-1", Buffer.from(egressPasswordFor(SECRET, "machine-1").toUpperCase())),
    ).toBe(false);
  });

  it("refuses usernames that are not machine ids, even with their derived password", () => {
    const check = createLoginCheck(SECRET);
    for (const username of ["", "has space", "x".repeat(129), "slash/id", "é"]) {
      expect(check(username, Buffer.from(egressPasswordFor(SECRET, username)))).toBe(false);
    }
    expect(check("a.b_c:d-1", Buffer.from(egressPasswordFor(SECRET, "a.b_c:d-1")))).toBe(true);
  });
});
