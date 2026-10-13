import { describe, expect, it } from "vitest";
import { DeliveryError } from "../errors.js";
import { createMemoryVault } from "../secret-vault.js";
import { decodeConnectionToken, encodeConnectionToken, readConnectionToken } from "./token-blob.js";

describe("connection token blob", () => {
  it("encodes only set fields and decodes them back", () => {
    expect(JSON.parse(encodeConnectionToken({ accessToken: "a" }))).toEqual({ accessToken: "a" });
    const full = {
      accessToken: "a",
      refreshToken: "r",
      expiresAt: "2026-10-11T12:00:00.000Z",
      target: "https://site.example",
    };
    expect(decodeConnectionToken(encodeConnectionToken(full))).toEqual(full);
  });

  it("treats a malformed blob as a dead credential, without echoing it", () => {
    for (const text of ["", "not json", "{}", JSON.stringify({ accessToken: "" })]) {
      let caught: unknown;
      try {
        decodeConnectionToken(text);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DeliveryError);
      expect((caught as DeliveryError).reason).toBe("auth");
      expect((caught as DeliveryError).message).toBe("Delivery failed: auth");
    }
  });

  it("reads through the vault and maps a missing record to auth", async () => {
    const vault = createMemoryVault();
    const ref = await vault.put(encodeConnectionToken({ accessToken: "tok" }), "c1");
    await expect(readConnectionToken(vault, ref)).resolves.toEqual({ accessToken: "tok" });
    await vault.delete(ref);
    await expect(readConnectionToken(vault, ref)).rejects.toMatchObject({ reason: "auth" });
  });
});
