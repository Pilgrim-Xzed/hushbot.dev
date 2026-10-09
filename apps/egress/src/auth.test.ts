import { describe, expect, it } from "vitest";
import {
  createDesktopCheck,
  createLinkLoginCheck,
  createLoginCheck,
  egressPasswordFor,
  relayDesktopPasswordFor,
  relaySandboxPasswordFor,
} from "./auth.js";

const SECRET = "test-egress-secret";
const LINK = "00000000-0000-4000-8000-000000000001";
const EXP = 1_800_000_000;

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

describe("owner link credentials", () => {
  it("derives the sandbox and desktop passwords with the shared formulas", () => {
    // The same vectors are asserted in packages/adapters and apps/desktop.
    expect(relaySandboxPasswordFor(SECRET, LINK)).toBe(
      "3a8e4baf330a77655df3d91ea217bc3c343ca15a6f8769f75a7010802e8ff27c",
    );
    expect(relayDesktopPasswordFor(SECRET, LINK, EXP)).toBe(
      "cae751b5017b14cfb161c77ee8aa02033be7a944bfcf73a1b56299aec63a126f",
    );
  });

  it("accepts a sandbox's link login and nothing else", () => {
    const check = createLinkLoginCheck(SECRET);
    const other = "00000000-0000-4000-8000-000000000002";
    expect(check(`link:${LINK}`, Buffer.from(relaySandboxPasswordFor(SECRET, LINK)))).toBe(true);
    expect(check(`link:${LINK}`, Buffer.from(relaySandboxPasswordFor(SECRET, other)))).toBe(false);
    expect(
      check(`link:${LINK}`, Buffer.from(relaySandboxPasswordFor("another-secret", LINK))),
    ).toBe(false);
    // Each role's password is useless in another role.
    expect(check(`link:${LINK}`, Buffer.from(egressPasswordFor(SECRET, `link:${LINK}`)))).toBe(
      false,
    );
    expect(check(`link:${LINK}`, Buffer.from(relayDesktopPasswordFor(SECRET, LINK, EXP)))).toBe(
      false,
    );
    expect(
      createLoginCheck(SECRET)(`link:${LINK}`, Buffer.from(relaySandboxPasswordFor(SECRET, LINK))),
    ).toBe(false);
    const upper = "ABCDEF00-0000-4000-8000-000000000001";
    expect(
      check(
        `link:${upper.toLowerCase()}`,
        Buffer.from(relaySandboxPasswordFor(SECRET, upper.toLowerCase())),
      ),
    ).toBe(true);
    for (const id of [upper, "not-a-uuid", "", `${LINK} `]) {
      expect(check(`link:${id}`, Buffer.from(relaySandboxPasswordFor(SECRET, id))), id).toBe(false);
    }
    expect(check(LINK, Buffer.from(relaySandboxPasswordFor(SECRET, "")))).toBe(false);
  });

  it("accepts a desktop's credential for its own link and expiry only", () => {
    const check = createDesktopCheck(SECRET);
    const password = relayDesktopPasswordFor(SECRET, LINK, EXP);
    expect(check(LINK, EXP, password)).toBe(true);
    expect(check(LINK, EXP + 1, password)).toBe(false);
    expect(check("00000000-0000-4000-8000-000000000002", EXP, password)).toBe(false);
    expect(check(LINK, EXP, password.toUpperCase())).toBe(false);
    expect(check(LINK, EXP, relaySandboxPasswordFor(SECRET, LINK))).toBe(false);
    expect(check(LINK, EXP + 0.5, relayDesktopPasswordFor(SECRET, LINK, EXP + 0.5))).toBe(false);
    expect(check(LINK, EXP, relayDesktopPasswordFor("another-secret", LINK, EXP))).toBe(false);
  });
});
