import { describe, expect, it } from "vitest";
import {
  clearedSessionCookie,
  readSessionToken,
  sessionCookie,
  sessionCookieName,
} from "./cookies.js";

describe("session cookies", () => {
  it("names the secure cookie host-only and the plain one by port", () => {
    expect(sessionCookieName(true, 3102)).toBe("__Host-hush_session");
    expect(sessionCookieName(false, 3102)).toBe("hush_session_3102");
    expect(sessionCookieName(false, 3202)).toBe("hush_session_3202");
  });

  it("reads only the cookie with the exact name", () => {
    const name = "hush_session_3102";
    expect(readSessionToken(undefined, name)).toBeUndefined();
    expect(readSessionToken("hush_session_3202=other", name)).toBeUndefined();
    expect(readSessionToken("hush_session_31020=other", name)).toBeUndefined();
    expect(readSessionToken("hush_session=old", name)).toBeUndefined();
    expect(readSessionToken(`theme=dark; ${name}=abc; hush_session_3202=other`, name)).toBe("abc");
    expect(readSessionToken(`${name}=`, name)).toBeUndefined();
  });

  it("expires with the session: Expires and Max-Age", () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const expiresAt = new Date("2026-03-31T00:00:00.000Z");
    const options = { name: "__Host-hush_session", secure: true };
    expect(sessionCookie(options, "tok", expiresAt, now)).toBe(
      "__Host-hush_session=tok; Path=/; Expires=Tue, 31 Mar 2026 00:00:00 GMT; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure",
    );
    expect(sessionCookie(options, "tok", now, expiresAt)).toContain("Max-Age=0");
    expect(clearedSessionCookie({ name: "hush_session_3102", secure: false })).toBe(
      "hush_session_3102=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=Lax",
    );
  });
});
