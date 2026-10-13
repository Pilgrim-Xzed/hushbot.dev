import type { DeliveryFailure } from "@hush/contracts";
import { X_LINK_POST_CENTS, X_POST_CENTS, xPostCents } from "@hush/contracts";
import type { Liveness, SecretRef, SecretVault, SocialPublisher, SocialReceipt } from "@hush/core";
import { DeliveryError, PartialPublishError, readConnectionToken } from "@hush/core";
import * as z from "zod";
import {
  createReceipts,
  deliveryFailureForStatus,
  parseJson,
  providerFetch,
  providerJson,
} from "./publisher-http.js";

/**
 * X over the v2 API with the connection's OAuth 2.0 user token. Posts cost
 * the owner per request on X's pay-per-use plan, so the estimate is shown
 * before a card is authorized. Threads post part by part as replies, and the
 * receipt names every reply id so take down can delete each one; a part
 * that fails after the head went out throws PartialPublishError with the
 * head and the replies sent, and a retry under the same key throws the same
 * again and posts nothing, so a retried partial thread never reads as a
 * whole one (charged in full, with no take down). Media is not carried in
 * Phase 2.
 *
 * Reads are paid too. `metrics` resolves (numbers or null) and `verify`
 * says live or removed only when X answered the read (2xx or 404); every
 * other outcome throws, or reads as unknown from `verify`. So core charges
 * a read only when it came back as numbers, null, live or removed.
 */
export const X_API_ORIGIN = "https://api.x.com";
/** The prices live with the rule that applies them, in contracts, so the post preview agrees. */
export { X_LINK_POST_CENTS, X_POST_CENTS };

const TWEET_ID = /^\d{1,30}$/;

const TweetCreatedSchema = z.object({ data: z.object({ id: z.string().regex(TWEET_ID) }) });
const ProblemsSchema = z
  .array(z.object({ type: z.string().optional(), title: z.string().optional() }))
  .optional();
const TweetDeletedSchema = z.object({
  data: z.object({ deleted: z.boolean() }).optional(),
  errors: ProblemsSchema,
});
const MetricsSchema = z
  .object({
    impression_count: z.number(),
    like_count: z.number(),
    retweet_count: z.number(),
    reply_count: z.number(),
    quote_count: z.number(),
    bookmark_count: z.number(),
  })
  .partial();
const TweetLookupSchema = z.object({
  data: z.object({ id: z.string(), public_metrics: MetricsSchema.optional() }).optional(),
  errors: ProblemsSchema,
});
const MeSchema = z.object({ data: z.object({ username: z.string().min(1).max(50) }) });

/** X answers 403 for a refused post (a duplicate, a suspended account), not only for a bad token. */
function xFailure(status: number): DeliveryFailure | null {
  return status === 403 ? "provider" : deliveryFailureForStatus(status);
}

/** X's 2xx answer for a post that no longer exists. */
function notFound(errors: z.infer<typeof ProblemsSchema>): boolean {
  return (errors ?? []).some(
    (error) =>
      (error.type ?? "").endsWith("resource-not-found") || error.title === "Not Found Error",
  );
}

/** X always reads metrics and can delete a post, so neither is optional here. */
export interface XSocialPublisher extends SocialPublisher {
  readonly provider: "x";
  metrics: NonNullable<SocialPublisher["metrics"]>;
  /**
   * Deletes one post. A post X no longer has counts as deleted, so a retried
   * take down finishes; a 2xx that doesn't confirm the delete is "provider".
   */
  remove: NonNullable<SocialPublisher["remove"]>;
}

export function createXSocialPublisher(options: {
  vault: SecretVault;
  fetch?: typeof fetch;
  now?: () => Date;
}): XSocialPublisher {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const receipts = createReceipts<SocialReceipt>();
  /** Threads whose head went out but not every reply, by key: the head, when and the replies sent. */
  const partials = createReceipts<{ remoteId: string; at: Date; parts: readonly string[] }>();
  async function headers(connection: SecretRef): Promise<Record<string, string>> {
    const blob = await readConnectionToken(options.vault, connection);
    return { Authorization: `Bearer ${blob.accessToken}` };
  }
  async function createTweet(
    auth: Record<string, string>,
    text: string,
    replyTo: string | null,
  ): Promise<string> {
    const response = await providerFetch(fetcher, {
      method: "POST",
      url: `${X_API_ORIGIN}/2/tweets`,
      headers: auth,
      body: { text, ...(replyTo ? { reply: { in_reply_to_tweet_id: replyTo } } : {}) },
    });
    const failure = xFailure(response.status);
    if (failure) throw new DeliveryError(failure);
    return parseJson(TweetCreatedSchema, response.text).data.id;
  }
  async function lookup(connection: SecretRef, remoteId: string, fields: string) {
    if (!TWEET_ID.test(remoteId)) throw new DeliveryError("provider");
    const response = await providerFetch(fetcher, {
      method: "GET",
      url: `${X_API_ORIGIN}/2/tweets/${remoteId}${fields}`,
      headers: await headers(connection),
    });
    return response;
  }
  return {
    provider: "x",
    estimateCents({ text, parts = [] }) {
      return [text, ...parts].reduce((sum, part) => sum + xPostCents(part), 0);
    },
    async publish({ connection, text, parts = [], media, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      const partial = partials.get(idempotencyKey);
      if (partial) throw new PartialPublishError(partial.remoteId, partial.at, [...partial.parts]);
      if (media && media.length > 0) throw new DeliveryError("provider");
      const auth = await headers(connection);
      const head = await createTweet(auth, text, null);
      const at = now();
      const sent: string[] = [];
      try {
        for (const part of parts) sent.push(await createTweet(auth, part, sent.at(-1) ?? head));
      } catch {
        // The head and the replies sent are live: a retry must not post them again, and
        // must not pass them off as the whole thread either.
        partials.set(idempotencyKey, { remoteId: head, at, parts: [...sent] });
        throw new PartialPublishError(head, at, [...sent]);
      }
      const receipt: SocialReceipt = {
        remoteId: head,
        at,
        ...(sent.length > 0 ? { parts: sent } : {}),
      };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async remove({ connection, remoteId }) {
      if (!TWEET_ID.test(remoteId)) throw new DeliveryError("provider");
      const response = await providerFetch(fetcher, {
        method: "DELETE",
        url: `${X_API_ORIGIN}/2/tweets/${remoteId}`,
        headers: await headers(connection),
      });
      if (response.status === 404) return;
      const failure = xFailure(response.status);
      if (failure) throw new DeliveryError(failure);
      const body = parseJson(TweetDeletedSchema, response.text);
      if (body.data?.deleted === true || notFound(body.errors)) return;
      throw new DeliveryError("provider");
    },
    async verify({ connection, remoteId }): Promise<Liveness> {
      const response = await lookup(connection, remoteId, "");
      if (response.status === 404) return "removed";
      if (response.status === 401 || response.status === 429) {
        throw new DeliveryError(deliveryFailureForStatus(response.status) ?? "provider");
      }
      if (response.status < 200 || response.status >= 300) return "unknown";
      let body: z.infer<typeof TweetLookupSchema>;
      try {
        body = parseJson(TweetLookupSchema, response.text);
      } catch {
        return "unknown";
      }
      if (body.data) return "live";
      return notFound(body.errors) ? "removed" : "unknown";
    },
    async metrics({ connection, remoteId }) {
      const response = await lookup(connection, remoteId, "?tweet.fields=public_metrics");
      if (response.status === 404) return null;
      const failure = xFailure(response.status);
      if (failure) throw new DeliveryError(failure);
      const body = parseJson(TweetLookupSchema, response.text);
      const metrics = body.data?.public_metrics;
      if (!body.data || !metrics) return null;
      const engagements =
        (metrics.like_count ?? 0) +
        (metrics.retweet_count ?? 0) +
        (metrics.reply_count ?? 0) +
        (metrics.quote_count ?? 0) +
        (metrics.bookmark_count ?? 0);
      return {
        ...(metrics.impression_count === undefined
          ? {}
          : { impressions: metrics.impression_count }),
        engagements,
      };
    },
    async label(connection) {
      const me = await providerJson(
        fetcher,
        { method: "GET", url: `${X_API_ORIGIN}/2/users/me`, headers: await headers(connection) },
        MeSchema,
      );
      return `@${me.data.username}`;
    },
  };
}
