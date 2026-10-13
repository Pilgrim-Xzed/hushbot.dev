import type { SecretRecord, SecretRepo, SecretVault } from "@hush/core";
import { createMemoryRepos, createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import { createEnvelopeVault, SECRET_MAX_BYTES, VAULT_KEY_BYTES } from "./envelope-vault.js";

const key = (seed: number) => Buffer.alloc(VAULT_KEY_BYTES, seed);
const TOKEN = '{"accessToken":"ya29.secret-token","refreshToken":"1//refresh-secret"}';

/** What every vault must do, run against core's memory vault and the real one. */
function vaultConformance(name: string, make: () => SecretVault) {
  describe(`${name} vault`, () => {
    it("returns what it stored, under distinct opaque refs", async () => {
      const vault = make();
      const first = await vault.put(TOKEN, "connection-a");
      const second = await vault.put(TOKEN, "connection-a");
      expect(first.id).not.toBe(second.id);
      expect(first.id).not.toContain("secret-token");
      expect(await vault.get(first)).toBe(TOKEN);
      expect(await vault.get(second)).toBe(TOKEN);
    });
    it("keeps unicode intact", async () => {
      const vault = make();
      const text = "héllo ✓ 日本 \u0000 end";
      expect(await vault.get(await vault.put(text, "connection-a"))).toBe(text);
    });
    it("forgets a deleted secret and says so in fixed words", async () => {
      const vault = make();
      const ref = await vault.put(TOKEN, "connection-a");
      await vault.delete(ref);
      await vault.delete(ref);
      const failure = await vault.get(ref).catch((error: Error) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe("Secret not found");
      expect(String(failure)).not.toContain("secret-token");
      await expect(vault.get({ id: "never-stored" })).rejects.toThrow("Secret not found");
    });
    it("refuses an empty context", async () => {
      const vault = make();
      await expect(vault.put(TOKEN, "")).rejects.toThrow("Secret context");
    });
  });
}

/** The Secret table as core's memory repos keep it: what a Prisma repo does, offline. */
const secretRepo = (): SecretRepo => createMemoryRepos().secrets;

vaultConformance("memory", () => createMemoryVault());
vaultConformance("envelope", () =>
  createEnvelopeVault({ key: key(1), keyId: "k1", repo: secretRepo() }),
);

describe("envelope vault", () => {
  function harness() {
    const repo = secretRepo();
    const vault = createEnvelopeVault({ key: key(1), keyId: "k1", repo });
    const record = async (id: string): Promise<SecretRecord> => {
      const found = await repo.findById(id);
      if (!found) throw new Error("record missing");
      return found;
    };
    return { repo, vault, record };
  }
  const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

  it("stores ciphertext only, with a fresh 96-bit nonce per record under the active key id", async () => {
    const { vault, record } = harness();
    const refs = await Promise.all(
      Array.from({ length: 5 }, () => vault.put(TOKEN, "connection-a")),
    );
    const records = await Promise.all(refs.map((ref) => record(ref.id)));
    for (const stored of records) {
      expect(stored.keyId).toBe("k1");
      expect(stored.nonce).toHaveLength(12);
      expect(text(stored.ciphertext)).not.toContain("secret-token");
      expect(text(stored.ciphertext)).not.toContain("refresh-secret");
      expect(stored.createdAt).toBeInstanceOf(Date);
    }
    expect(new Set(records.map((stored) => text(stored.nonce))).size).toBe(5);
    expect(new Set(records.map((stored) => text(stored.ciphertext))).size).toBe(5);
  });

  it("refuses a tampered record, a swapped record, another key and a moved context", async () => {
    const { repo, vault, record } = harness();
    const a = await vault.put(TOKEN, "connection-a");
    const b = await vault.put("other", "connection-a");
    const original = await record(a.id);
    const tamper = async (patch: (stored: SecretRecord) => SecretRecord) => {
      await repo.update(patch(await record(a.id)));
      const failure = await vault.get(a).catch((error: Error) => error);
      expect((failure as Error).message).toBe("Secret unreadable");
      await repo.update(original);
      expect(await vault.get(a)).toBe(TOKEN);
    };
    // A flipped ciphertext byte.
    await tamper((stored) => {
      const ciphertext = Buffer.from(stored.ciphertext);
      ciphertext.writeUInt8(
        ciphertext.readUInt8(ciphertext.length - 1) ^ 0xff,
        ciphertext.length - 1,
      );
      return { ...stored, ciphertext };
    });
    // A flipped nonce byte.
    await tamper((stored) => {
      const nonce = Buffer.from(stored.nonce);
      nonce.writeUInt8(nonce.readUInt8(0) ^ 0x01, 0);
      return { ...stored, nonce };
    });
    // b's ciphertext and nonce copied onto a's row: bound to b's id, so refused.
    const other = await record(b.id);
    await tamper((stored) => ({ ...stored, ciphertext: other.ciphertext, nonce: other.nonce }));
    // The context rewritten in place ("connection-a" → "connection-b").
    await tamper((stored) => {
      const ciphertext = Buffer.from(stored.ciphertext);
      const at = ciphertext.indexOf("connection-a", 0, "utf8");
      expect(at).toBeGreaterThan(0);
      ciphertext.write("connection-b", at, "utf8");
      return { ...stored, ciphertext };
    });
    // A key with the same id but other bytes.
    const otherKey = createEnvelopeVault({ key: key(2), keyId: "k1", repo });
    await expect(otherKey.get(a)).rejects.toThrow("Secret unreadable");
    // A record whose key id this vault never had: unreadable, and the id is not echoed.
    await repo.update({ ...original, keyId: "k9-unknown" });
    const failure = await vault.get(a).catch((error: Error) => error);
    expect((failure as Error).message).toBe("Secret unreadable");
    expect(String(failure)).not.toContain("k9-unknown");
  });

  it("rotates a record to the active key in one update on read", async () => {
    const { repo, record } = harness();
    const before = createEnvelopeVault({ key: key(1), keyId: "k1", repo });
    const ref = await before.put(TOKEN, "connection-a");
    const { createdAt, nonce } = await record(ref.id);
    const rotated = createEnvelopeVault({
      key: key(2),
      keyId: "k2",
      repo,
      retiredKeys: [{ keyId: "k1", key: key(1) }],
    });
    expect(await rotated.get(ref)).toBe(TOKEN);
    const stored = await record(ref.id);
    expect(stored.keyId).toBe("k2");
    expect(stored.createdAt).toEqual(createdAt);
    expect(text(stored.nonce)).not.toBe(text(nonce));
    expect(text(stored.ciphertext)).not.toContain("secret-token");
    // Now readable by a vault that only ever knew k2, and still bound to its context.
    const after = createEnvelopeVault({ key: key(2), keyId: "k2", repo });
    expect(await after.get(ref)).toBe(TOKEN);
    // The retired key alone can no longer read it.
    await expect(before.get(ref)).rejects.toThrow("Secret unreadable");
    // A second read under the rotated vault rewrites nothing.
    const sealed = text(stored.ciphertext);
    expect(await rotated.get(ref)).toBe(TOKEN);
    expect(text((await record(ref.id)).ciphertext)).toBe(sealed);
  });

  it("leaves a record alone when a rotation finds it gone", async () => {
    const repo = secretRepo();
    const before = createEnvelopeVault({ key: key(1), keyId: "k1", repo });
    const ref = await before.put(TOKEN, "connection-a");
    const stored = await repo.findById(ref.id);
    // Deleted between the read and the re-encryption: the update is a no-op, the read still answers.
    const racing: SecretRepo = {
      ...repo,
      async findById(id) {
        const found = await repo.findById(id);
        await repo.delete(id);
        return found;
      },
    };
    const rotated = createEnvelopeVault({
      key: key(2),
      keyId: "k2",
      repo: racing,
      retiredKeys: [{ keyId: "k1", key: key(1) }],
    });
    expect(stored).not.toBeNull();
    expect(await rotated.get(ref)).toBe(TOKEN);
    expect(await repo.findById(ref.id)).toBeNull();
  });

  it("caps the plaintext and the context", async () => {
    const { vault } = harness();
    const ref = await vault.put("x".repeat(SECRET_MAX_BYTES), "connection-a");
    expect((await vault.get(ref)).length).toBe(SECRET_MAX_BYTES);
    await expect(vault.put("x".repeat(SECRET_MAX_BYTES + 1), "connection-a")).rejects.toThrow(
      "Secret too large",
    );
    await expect(vault.put(TOKEN, "c".repeat(513))).rejects.toThrow("Secret context");
  });

  it("checks its keys up front without echoing them", () => {
    const repo = secretRepo();
    expect(() => createEnvelopeVault({ key: Buffer.alloc(16, 1), keyId: "k1", repo })).toThrow(
      "Vault key must be 32 bytes",
    );
    expect(() => createEnvelopeVault({ key: key(1), keyId: " ", repo })).toThrow("key id");
    expect(() =>
      createEnvelopeVault({
        key: key(1),
        keyId: "k1",
        repo,
        retiredKeys: [{ keyId: "k1", key: key(2) }],
      }),
    ).toThrow("distinct");
    const failure = (() => {
      try {
        createEnvelopeVault({
          key: key(1),
          keyId: "k1",
          repo,
          retiredKeys: [{ keyId: "k0", key: Buffer.from("too-short-key-material-value") }],
        });
        return null;
      } catch (error) {
        return error as Error;
      }
    })();
    expect(failure?.message).toBe("Vault key must be 32 bytes");
    expect(String(failure)).not.toContain("too-short");
  });
});
