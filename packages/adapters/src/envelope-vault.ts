import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SecretRecord, SecretRepo, SecretVault } from "@hush/core";
import { SECRET_AAD_MAX_LENGTH, VaultError } from "@hush/core";

/**
 * The one place third-party tokens exist in the clear is inside an adapter
 * call. At rest they are AES-256-GCM ciphertext under HUSH_VAULT_KEY in a
 * Secret row that core addresses only by an opaque SecretRef. Core never
 * sees ciphertext either: the repo is adapter-owned.
 *
 * Each record gets a fresh 96-bit nonce. The authenticated data is the
 * record id plus the caller's context (`aad`, an opaque id such as the
 * connection id), so a ciphertext copied onto another row or another
 * connection fails to decrypt. The context is kept beside the ciphertext in
 * the clear, under the same tag.
 *
 * Rotation: start the server with the new key as `key`/`keyId` and the old
 * one in `retiredKeys`; a record read under a retired key is re-encrypted
 * under the active one in a single `SecretRepo.update`, so after every live
 * connection has been read once (a Check or a delivery does it), the old key
 * can be dropped. The id of a key is the composition root's: a fingerprint,
 * never the key.
 */
export const VAULT_KEY_BYTES = 32;
export const SECRET_MAX_BYTES = 65_536;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT_VERSION = 1;
const ALGORITHM = "aes-256-gcm";

export interface VaultKey {
  keyId: string;
  key: Uint8Array;
}
export interface EnvelopeVaultOptions {
  key: Uint8Array;
  keyId: string;
  repo: SecretRepo;
  /** Earlier keys, still able to read; their records move to `key` when read. */
  retiredKeys?: readonly VaultKey[];
  clock?: () => Date;
}

function checkKey({ keyId, key }: VaultKey): void {
  if (!keyId.trim() || keyId.length > 64)
    throw new Error("Vault key id must be 1 to 64 characters");
  if (key.length !== VAULT_KEY_BYTES) throw new Error("Vault key must be 32 bytes");
}

/** `[version][aad length u16][aad][tag][ciphertext]`, the adapter-owned layout of the ciphertext column. */
function pack(aad: Buffer, tag: Buffer, ciphertext: Buffer): Uint8Array {
  const header = Buffer.alloc(3);
  header[0] = FORMAT_VERSION;
  header.writeUInt16BE(aad.length, 1);
  return Buffer.concat([header, aad, tag, ciphertext]);
}
function unpack(bytes: Uint8Array): { aad: Buffer; tag: Buffer; ciphertext: Buffer } | null {
  const buffer = Buffer.from(bytes);
  if (buffer.length < 3 || buffer[0] !== FORMAT_VERSION) return null;
  const aadLength = buffer.readUInt16BE(1);
  const tagStart = 3 + aadLength;
  if (buffer.length < tagStart + TAG_BYTES) return null;
  return {
    aad: buffer.subarray(3, tagStart),
    tag: buffer.subarray(tagStart, tagStart + TAG_BYTES),
    ciphertext: buffer.subarray(tagStart + TAG_BYTES),
  };
}
const bound = (id: string, aad: Buffer) => Buffer.concat([Buffer.from(`${id}\n`), aad]);

export function createEnvelopeVault(options: EnvelopeVaultOptions): SecretVault {
  const active: VaultKey = { keyId: options.keyId, key: options.key };
  checkKey(active);
  const keys = new Map<string, Uint8Array>([[active.keyId, active.key]]);
  for (const retired of options.retiredKeys ?? []) {
    checkKey(retired);
    if (keys.has(retired.keyId)) throw new Error("Vault key ids must be distinct");
    keys.set(retired.keyId, retired.key);
  }
  const now = options.clock ?? (() => new Date());

  function seal(
    id: string,
    aad: Buffer,
    plaintext: Buffer,
  ): Pick<SecretRecord, "ciphertext" | "nonce"> {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, active.key, nonce);
    cipher.setAAD(bound(id, aad));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { ciphertext: pack(aad, cipher.getAuthTag(), ciphertext), nonce };
  }
  function open(record: SecretRecord): { plaintext: Buffer; aad: Buffer } {
    const key = keys.get(record.keyId);
    const parts = unpack(record.ciphertext);
    if (!key || !parts || record.nonce.length !== NONCE_BYTES)
      throw new VaultError("Secret unreadable");
    try {
      const decipher = createDecipheriv(ALGORITHM, key, record.nonce);
      decipher.setAAD(bound(record.id, parts.aad));
      decipher.setAuthTag(parts.tag);
      return {
        plaintext: Buffer.concat([decipher.update(parts.ciphertext), decipher.final()]),
        aad: parts.aad,
      };
    } catch {
      throw new VaultError("Secret unreadable");
    }
  }

  return {
    async put(plaintext, aad) {
      const context = Buffer.from(aad, "utf8");
      if (context.length === 0 || context.length > SECRET_AAD_MAX_LENGTH)
        throw new Error("Secret context must be 1 to 512 bytes");
      const bytes = Buffer.from(plaintext, "utf8");
      if (bytes.length > SECRET_MAX_BYTES) throw new VaultError("Secret too large");
      const id = randomBytes(16).toString("hex");
      await options.repo.create({
        id,
        keyId: active.keyId,
        createdAt: now(),
        ...seal(id, context, bytes),
      });
      return { id };
    },
    async get(ref) {
      const record = await options.repo.findById(ref.id);
      if (!record) throw new VaultError("Secret not found");
      const { plaintext, aad } = open(record);
      if (record.keyId !== active.keyId) {
        // Re-sealed under the active key with a fresh nonce; the row keeps its id and age.
        await options.repo.update({
          id: record.id,
          keyId: active.keyId,
          createdAt: record.createdAt,
          ...seal(record.id, aad, plaintext),
        });
      }
      return plaintext.toString("utf8");
    },
    async delete(ref) {
      await options.repo.delete(ref.id);
    },
  };
}
