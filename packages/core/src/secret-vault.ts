import { randomUUID } from "node:crypto";
import { VaultError } from "./errors.js";

/**
 * An opaque handle to one sealed secret: the only form in which core, the
 * ledger and the wire ever hold a third-party credential.
 */
export interface SecretRef {
  id: string;
}

/**
 * Where the owners' third-party tokens live. `put` seals a plaintext and
 * returns its ref; `aad` is the opaque id of what the secret belongs to (a
 * connection id), bound into the record's authenticated data so a
 * ciphertext cannot be moved onto another connection. Adapters read with
 * `get`; core only ever passes refs on and deletes them. Nothing here logs.
 */
export interface SecretVault {
  put(plaintext: string, aad: string): Promise<SecretRef>;
  /** Throws VaultError("Secret not found") for a deleted or unknown ref. */
  get(ref: SecretRef): Promise<string>;
  /** Idempotent. */
  delete(ref: SecretRef): Promise<void>;
}

/**
 * A vault record as the envelope adapter stores it: ciphertext under the
 * key `keyId` names, with its own 96-bit nonce. Core never reads one; the
 * repository exists so the adapter has a store.
 */
export interface SecretRecord {
  id: string;
  keyId: string;
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  createdAt: Date;
}

export interface SecretRepo {
  /** Throws when the id is taken. */
  create(secret: SecretRecord): Promise<void>;
  findById(id: string): Promise<SecretRecord | null>;
  /** Re-encryption in place (key rotation): replaces keyId, ciphertext and nonce; a no-op when gone. */
  update(secret: SecretRecord): Promise<void>;
  /** A no-op when gone. */
  delete(id: string): Promise<void>;
}

/** The context string is a short opaque id, never content. */
export const SECRET_AAD_MAX_LENGTH = 512;

export interface MemoryVault extends SecretVault {
  readonly size: number;
  has(ref: SecretRef): boolean;
}

/**
 * Plaintext in a map, for tests and the API's memory mode with the
 * development provider. Never a server holding real tokens.
 */
export function createMemoryVault(): MemoryVault {
  const secrets = new Map<string, { plaintext: string; aad: string }>();
  return {
    get size() {
      return secrets.size;
    },
    has(ref) {
      return secrets.has(ref.id);
    },
    async put(plaintext, aad) {
      if (!aad || aad.length > SECRET_AAD_MAX_LENGTH) throw new Error("Secret context required");
      const id = randomUUID();
      secrets.set(id, { plaintext, aad });
      return { id };
    },
    async get(ref) {
      const found = secrets.get(ref.id);
      if (!found) throw new VaultError("Secret not found");
      return found.plaintext;
    },
    async delete(ref) {
      secrets.delete(ref.id);
    },
  };
}
