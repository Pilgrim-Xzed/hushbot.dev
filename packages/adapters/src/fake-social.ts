import type { DeliveryFailure } from "@hush/contracts";
import type { Liveness, SecretRef, SecretVault, SocialPublisher, SocialReceipt } from "@hush/core";
import { DeliveryError, readConnectionToken } from "@hush/core";
import { createReceipts, sha256Hex } from "./publisher-http.js";

/**
 * In-memory social network for tests and the development "fake" provider.
 * Receipts are x-shaped: a numeric remote id derived from the body's prefix,
 * so the same text posts once, like X refusing a duplicate, and one numeric
 * id per reply of a thread. It reads the vault like a real adapter, so a
 * deleted secret means "reconnect".
 */
export interface FakeSocialPost {
  remoteId: string;
  text: string;
  parts: string[];
  /** The replies' ids, in thread order. */
  partIds: string[];
  at: Date;
}

export interface FakeSocialPublisher extends SocialPublisher {
  readonly provider: "fake";
  metrics: NonNullable<SocialPublisher["metrics"]>;
  /** Take down: records the id, and the post then reads removed. An unknown id counts as done, like X's 404. */
  remove: NonNullable<SocialPublisher["remove"]>;
  /** `removals` lists every id taken down through `remove`, in call order. */
  inspect(): { posts: FakeSocialPost[]; removals: string[] };
  /** The network now reports this post gone, as if the platform removed it. */
  markRemoved(remoteId: string): void;
  /** The next provider call fails this way. */
  failNext(reason: DeliveryFailure): void;
}

export const FAKE_POST_CENTS = 1;

/** Digits only, so `marketingItemUrl` accepts it for an x item. */
export function fakeRemoteId(text: string): string {
  return BigInt(`0x${sha256Hex(text.slice(0, 280)).slice(0, 14)}`).toString(10);
}

export function createFakeSocialPublisher(options: {
  vault: SecretVault;
  now?: () => Date;
}): FakeSocialPublisher {
  const now = options.now ?? (() => new Date());
  const posts = new Map<string, FakeSocialPost>();
  /** Every id the network knows: heads and replies. */
  const ids = new Set<string>();
  const removed = new Set<string>();
  const removals: string[] = [];
  const receipts = createReceipts<SocialReceipt>();
  let pendingFailure: DeliveryFailure | null = null;
  async function call(connection: SecretRef): Promise<void> {
    await readConnectionToken(options.vault, connection);
    if (pendingFailure) {
      const reason = pendingFailure;
      pendingFailure = null;
      throw new DeliveryError(reason);
    }
  }
  return {
    provider: "fake",
    estimateCents({ parts = [] }) {
      return FAKE_POST_CENTS * (1 + parts.length);
    },
    async publish({ connection, text, parts = [], idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      await call(connection);
      const remoteId = fakeRemoteId(text);
      const post = posts.get(remoteId) ?? {
        remoteId,
        text,
        parts,
        partIds: parts.map((part, index) => fakeRemoteId(`${remoteId}/${index + 1}/${part}`)),
        at: now(),
      };
      posts.set(remoteId, post);
      for (const id of [remoteId, ...post.partIds]) ids.add(id);
      const receipt = {
        remoteId,
        at: post.at,
        ...(post.partIds.length > 0 ? { parts: [...post.partIds] } : {}),
      };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async remove({ connection, remoteId }) {
      await call(connection);
      removed.add(remoteId);
      removals.push(remoteId);
    },
    async verify({ connection, remoteId }): Promise<Liveness> {
      try {
        await call(connection);
      } catch (error) {
        // Like the real networks: a bad token or a rate limit surfaces, an outage reads as unknown.
        if (
          error instanceof DeliveryError &&
          (error.reason === "auth" || error.reason === "rate_limit")
        )
          throw error;
        return "unknown";
      }
      if (removed.has(remoteId)) return "removed";
      return ids.has(remoteId) ? "live" : "unknown";
    },
    async metrics({ connection, remoteId }) {
      await call(connection);
      const post = posts.get(remoteId);
      if (!post || removed.has(remoteId)) return null;
      const seed = Number(remoteId.slice(-3));
      return { impressions: 100 + seed, engagements: 1 + (seed % 10) };
    },
    async label(connection) {
      await call(connection);
      return "@fake";
    },
    inspect() {
      return { posts: [...posts.values()], removals: [...removals] };
    },
    markRemoved(remoteId) {
      removed.add(remoteId);
    },
    failNext(reason) {
      pendingFailure = reason;
    },
  };
}
