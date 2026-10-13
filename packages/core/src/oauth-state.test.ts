import { describe, expect, it } from "vitest";
import {
  CONNECTION_STATE_TTL_MS,
  codeChallenge,
  connectionStateHash,
  connectionStateTarget,
  createCodeVerifier,
  isCodeVerifier,
  isConnectionStateFresh,
  newConnectionStateNonce,
  parseConnectionState,
  signConnectionState,
  verifyConnectionState,
} from "./oauth-state.js";

const KEY = "test-state-key-0123456789abcdef";
const NOW = new Date("2026-10-11T12:00:00.000Z");
const binding = { userId: "u1", botId: "b1", provider: "fake" };

function issue(at = NOW): string {
  return signConnectionState(KEY, binding, {
    nonce: newConnectionStateNonce(),
    issuedAt: at.getTime(),
  });
}

describe("connection state", () => {
  it("round-trips and names nothing", () => {
    // A fixed nonce keeps the check deterministic: a random one can contain "u1" by chance.
    const state = signConnectionState(KEY, binding, {
      nonce: "zzzzzzzzzzzzzzzzzzzzzz",
      issuedAt: NOW.getTime(),
    });
    expect(parseConnectionState(state)).toMatchObject({ issuedAt: NOW.getTime() });
    expect(verifyConnectionState(KEY, state, binding, NOW)).toBe(true);
    expect(state).not.toContain("u1");
    expect(state).not.toContain("b1");
    expect(state).not.toContain("fake");
    expect(state.length).toBeLessThan(120);
  });

  it("refuses a tampered mac, another key and another binding", () => {
    const state = issue();
    const flipped = `${state.slice(0, -1)}${state.endsWith("A") ? "B" : "A"}`;
    expect(verifyConnectionState(KEY, flipped, binding, NOW)).toBe(false);
    expect(verifyConnectionState("another-key-0123456789abcdef", state, binding, NOW)).toBe(false);
    expect(verifyConnectionState(KEY, state, { ...binding, botId: "b2" }, NOW)).toBe(false);
    expect(verifyConnectionState(KEY, state, { ...binding, userId: "u2" }, NOW)).toBe(false);
    expect(verifyConnectionState(KEY, state, { ...binding, provider: "x" }, NOW)).toBe(false);
    expect(verifyConnectionState(KEY, state, { ...binding, target: "https://a.test" }, NOW)).toBe(
      false,
    );
  });

  it("binds a site's origin only, so a subdirectory install still matches", () => {
    const bound = { ...binding, target: connectionStateTarget("https://Blog.example/wp/") };
    const state = signConnectionState(KEY, bound, {
      nonce: newConnectionStateNonce(),
      issuedAt: NOW.getTime(),
    });
    expect(connectionStateTarget("https://blog.example")).toBe("https://blog.example");
    expect(connectionStateTarget("not a url")).toBe("");
    expect(connectionStateTarget(undefined)).toBe("");
    expect(verifyConnectionState(KEY, state, bound, NOW)).toBe(true);
    expect(verifyConnectionState(KEY, state, binding, NOW)).toBe(false);
    expect(
      verifyConnectionState(KEY, state, { ...binding, target: "https://other.example" }, NOW),
    ).toBe(false);
  });

  it("expires after ten minutes and tolerates a minute of skew ahead", () => {
    const state = issue();
    const late = new Date(NOW.getTime() + CONNECTION_STATE_TTL_MS + 1);
    expect(verifyConnectionState(KEY, state, binding, late)).toBe(false);
    expect(verifyConnectionState(KEY, state, binding, new Date(NOW.getTime() + 60_000))).toBe(true);
    expect(isConnectionStateFresh(NOW.getTime(), new Date(NOW.getTime() - 30_000))).toBe(true);
    expect(isConnectionStateFresh(NOW.getTime(), new Date(NOW.getTime() - 61_000))).toBe(false);
  });

  it("parses only its own shape", () => {
    expect(parseConnectionState("")).toBeNull();
    expect(parseConnectionState("1.abc.nonce.mac")).toBeNull();
    expect(
      parseConnectionState(`2.${NOW.getTime()}.${"a".repeat(22)}.${"b".repeat(43)}`),
    ).toBeNull();
    expect(parseConnectionState("x".repeat(600))).toBeNull();
    expect(verifyConnectionState(KEY, "not a state", binding, NOW)).toBe(false);
  });

  it("refuses a short key", () => {
    expect(() =>
      signConnectionState("short", binding, { nonce: newConnectionStateNonce(), issuedAt: 1 }),
    ).toThrow("State key too short");
  });

  it("hashes deterministically to hex", () => {
    const state = issue();
    expect(connectionStateHash(state)).toBe(connectionStateHash(state));
    expect(connectionStateHash(state)).toMatch(/^[0-9a-f]{64}$/);
    expect(connectionStateHash(state)).not.toBe(connectionStateHash(issue()));
  });
});

describe("PKCE", () => {
  it("makes 43-character verifiers and S256 challenges", () => {
    const verifier = createCodeVerifier();
    expect(verifier).toHaveLength(43);
    expect(isCodeVerifier(verifier)).toBe(true);
    expect(isCodeVerifier("short")).toBe(false);
    // RFC 7636 appendix B.
    expect(codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
});
