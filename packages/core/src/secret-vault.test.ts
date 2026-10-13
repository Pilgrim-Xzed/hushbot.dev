import { describe, expect, it } from "vitest";
import { VaultError } from "./errors.js";
import { createMemoryVault } from "./secret-vault.js";

describe("createMemoryVault", () => {
  it("puts, gets and deletes by an opaque ref", async () => {
    const vault = createMemoryVault();
    const ref = await vault.put("fixture-token", "connection-1");
    expect(ref.id).not.toContain("fixture-token");
    expect(vault.size).toBe(1);
    expect(vault.has(ref)).toBe(true);
    await expect(vault.get(ref)).resolves.toBe("fixture-token");
    await vault.delete(ref);
    expect(vault.size).toBe(0);
    await vault.delete(ref);
    await expect(vault.get(ref)).rejects.toThrow(VaultError);
    await expect(vault.get(ref)).rejects.toThrow("Secret not found");
  });

  it("gives every put its own ref and requires a context", async () => {
    const vault = createMemoryVault();
    const first = await vault.put("same", "c1");
    const second = await vault.put("same", "c1");
    expect(first.id).not.toBe(second.id);
    await expect(vault.put("x", "")).rejects.toThrow("Secret context required");
    await expect(vault.put("x", "a".repeat(513))).rejects.toThrow("Secret context required");
  });
});
