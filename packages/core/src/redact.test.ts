import { describe, expect, it } from "vitest";
import { clampRunError, sanitizeSensitiveText } from "./redact.js";

describe("sanitizeSensitiveText", () => {
  it("strips key-shaped substrings", () => {
    expect(sanitizeSensitiveText("failed with sk-abcdef1234567890")).not.toContain("sk-abcdef");
    expect(sanitizeSensitiveText("vck_1234567890abcdef rejected")).not.toContain("vck_12345");
    expect(sanitizeSensitiveText("Authorization: Bearer abc123def456ghi789")).not.toContain(
      "abc123def456",
    );
    expect(sanitizeSensitiveText("api_key=supersecretvalue1234 was rejected")).not.toContain(
      "supersecretvalue1234",
    );
  });

  it("strips exact extra secrets wherever they appear", () => {
    const secret = "plain-but-secret-value";
    expect(sanitizeSensitiveText(`upstream said ${secret}!`, [secret])).toBe(
      "upstream said [redacted]!",
    );
  });

  it("leaves ordinary text alone", () => {
    expect(sanitizeSensitiveText("connection refused to 127.0.0.1:7070")).toBe(
      "connection refused to 127.0.0.1:7070",
    );
  });
});

describe("clampRunError", () => {
  it("collapses whitespace and clamps to the wire limit", () => {
    const long = "x".repeat(500);
    expect(clampRunError(long).length).toBeLessThanOrEqual(300);
    expect(clampRunError("a\n\n  b")).toBe("a b");
  });

  it("never returns an empty string", () => {
    expect(clampRunError("   ")).toBe("Something went wrong.");
  });
});
