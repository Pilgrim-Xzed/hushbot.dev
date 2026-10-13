import type { SecretRef } from "../secret-vault.js";

export interface MediaRef {
  url: string;
  alt?: string;
}

export interface SocialReceipt {
  remoteId: string;
  at: Date;
  /** The ids of a thread's replies after the head, in order; absent for a single post. */
  parts?: string[];
}

export type Liveness = "live" | "removed" | "unknown";

/**
 * Posts to one social network through its official API. The adapter reads
 * the token out of the vault itself; `idempotencyKey` makes a retried
 * delivery post once. Every rejection is a DeliveryError.
 */
export interface SocialPublisher {
  readonly provider: "x" | "linkedin" | "fake";
  estimateCents(input: { text: string; parts?: string[] }): number;
  publish(input: {
    connection: SecretRef;
    text: string;
    parts?: string[];
    media?: MediaRef[];
    idempotencyKey: string;
  }): Promise<SocialReceipt>;
  verify(input: { connection: SecretRef; remoteId: string }): Promise<Liveness>;
  metrics?(input: {
    connection: SecretRef;
    remoteId: string;
  }): Promise<{ impressions?: number; engagements?: number } | null>;
  /**
   * Deletes one post the connection made (the owner's Take down). A post
   * already gone (404) is success; a refused token is DeliveryError("auth").
   * Absent where the provider can't delete.
   */
  remove?(input: { connection: SecretRef; remoteId: string }): Promise<void>;
  /** One read call: the provider's own name for the account; returned, never stored. */
  label(connection: SecretRef): Promise<string | null>;
}
