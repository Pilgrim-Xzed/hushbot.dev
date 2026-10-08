import { describe, expect, it } from "vitest";
import { accessCodeMatches, resolveAccessCode } from "./access.js";

describe("resolveAccessCode", () => {
  it("is off unless HUSH_ACCESS_CODE has a value", () => {
    expect(resolveAccessCode({})).toBeNull();
    expect(resolveAccessCode({ HUSH_ACCESS_CODE: " " })).toBeNull();
    expect(resolveAccessCode({ HUSH_ACCESS_CODE: " quiet-harbor-7\n" })).toBe("quiet-harbor-7");
  });
});

describe("accessCodeMatches", () => {
  it("accepts only the same code, ignoring surrounding space", () => {
    expect(accessCodeMatches("quiet-harbor-7", "quiet-harbor-7")).toBe(true);
    expect(accessCodeMatches("quiet-harbor-7", " quiet-harbor-7 ")).toBe(true);
    expect(accessCodeMatches("quiet-harbor-7", "quiet-harbor-8")).toBe(false);
    expect(accessCodeMatches("quiet-harbor-7", "")).toBe(false);
    expect(accessCodeMatches("quiet-harbor-7", undefined)).toBe(false);
  });
});
