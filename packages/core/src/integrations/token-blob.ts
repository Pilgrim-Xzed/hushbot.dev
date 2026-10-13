import * as z from "zod";
import { DeliveryError } from "../errors.js";
import type { SecretRef, SecretVault } from "../secret-vault.js";

/**
 * The JSON a connection's SecretRef holds. OAuth providers fill accessToken,
 * refreshToken and expiresAt; token providers put the pasted key in
 * accessToken (WordPress: "login:application password") and the owner's
 * property in `target` (site URL, shop domain, project id). Core writes it
 * once at connect and once per refresh; adapters read it.
 */
export interface ConnectionTokenBlob {
  accessToken: string;
  refreshToken?: string;
  /** ISO time the access token stops working; absent when it does not expire. */
  expiresAt?: string;
  target?: string;
}

export const TOKEN_MAX_LENGTH = 4000;
export const TOKEN_TARGET_MAX_LENGTH = 2000;

const TokenBlobSchema = z.object({
  accessToken: z.string().min(1).max(TOKEN_MAX_LENGTH),
  refreshToken: z.string().min(1).max(TOKEN_MAX_LENGTH).optional(),
  expiresAt: z.string().optional(),
  target: z.string().min(1).max(TOKEN_TARGET_MAX_LENGTH).optional(),
});

/** The blob as stored: only the fields that are set. */
export function encodeConnectionToken(blob: ConnectionTokenBlob): string {
  return JSON.stringify({
    accessToken: blob.accessToken,
    ...(blob.refreshToken ? { refreshToken: blob.refreshToken } : {}),
    ...(blob.expiresAt ? { expiresAt: blob.expiresAt } : {}),
    ...(blob.target ? { target: blob.target } : {}),
  });
}

/** A malformed blob is an unusable credential: "auth", so the owner reconnects. */
export function decodeConnectionToken(plaintext: string): ConnectionTokenBlob {
  let raw: unknown;
  try {
    raw = JSON.parse(plaintext);
  } catch {
    throw new DeliveryError("auth");
  }
  const parsed = TokenBlobSchema.safeParse(raw);
  if (!parsed.success) throw new DeliveryError("auth");
  return parsed.data;
}

/** The connection's token blob; a missing, unreadable or malformed record means "reconnect". */
export async function readConnectionToken(
  vault: SecretVault,
  ref: SecretRef,
): Promise<ConnectionTokenBlob> {
  let plaintext: string;
  try {
    plaintext = await vault.get(ref);
  } catch {
    throw new DeliveryError("auth");
  }
  return decodeConnectionToken(plaintext);
}
