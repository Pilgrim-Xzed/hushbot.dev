import type { Liveness, SecretRef, SecretVault, SocialPublisher, SocialReceipt } from "@hush/core";
import { DeliveryError, readConnectionToken } from "@hush/core";
import * as z from "zod";
import {
  createReceipts,
  deliveryFailureForStatus,
  providerFetch,
  providerJson,
} from "./publisher-http.js";

/**
 * LinkedIn member posts over the versioned Posts API with the connection's
 * token (openid profile w_member_social; the grant ends after 60 days, so
 * the owner reconnects). The author URN comes from userinfo on each publish
 * rather than being stored. Metrics stay null until r_member_social.
 */
export const LINKEDIN_API_ORIGIN = "https://api.linkedin.com";
export const LINKEDIN_VERSION = "202509";
const POST_URN = /^urn:li:(?:activity|share|ugcPost):\d{1,30}$/;

const UserInfoSchema = z.object({
  sub: z.string().min(1).max(200),
  name: z.string().min(1).max(200).optional(),
});

/** LinkedIn's "little text" reserves these; escaping keeps an @ or () literal, so nothing becomes a mention. */
export function escapeLinkedInText(text: string): string {
  return text.replace(/[\\|{}@[\]()<>*_~]/g, (character) => `\\${character}`);
}

export function createLinkedInSocialPublisher(options: {
  vault: SecretVault;
  fetch?: typeof fetch;
  now?: () => Date;
  version?: string;
}): SocialPublisher {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const version = options.version ?? LINKEDIN_VERSION;
  const receipts = createReceipts<SocialReceipt>();
  async function headers(connection: SecretRef): Promise<Record<string, string>> {
    const blob = await readConnectionToken(options.vault, connection);
    return {
      Authorization: `Bearer ${blob.accessToken}`,
      "Linkedin-Version": version,
      "X-Restli-Protocol-Version": "2.0.0",
    };
  }
  const userInfo = (auth: Record<string, string>) =>
    providerJson(
      fetcher,
      { method: "GET", url: `${LINKEDIN_API_ORIGIN}/v2/userinfo`, headers: auth },
      UserInfoSchema,
    );
  return {
    provider: "linkedin",
    estimateCents() {
      return 0;
    },
    async publish({ connection, text, parts = [], media, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      if (media && media.length > 0) throw new DeliveryError("provider");
      const auth = await headers(connection);
      const author = `urn:li:person:${(await userInfo(auth)).sub}`;
      const response = await providerFetch(fetcher, {
        method: "POST",
        url: `${LINKEDIN_API_ORIGIN}/rest/posts`,
        headers: auth,
        body: {
          author,
          commentary: escapeLinkedInText([text, ...parts].join("\n\n")),
          visibility: "PUBLIC",
          distribution: {
            feedDistribution: "MAIN_FEED",
            targetEntities: [],
            thirdPartyDistributionChannels: [],
          },
          lifecycleState: "PUBLISHED",
          isReshareDisabledByAuthor: false,
        },
      });
      const failure = deliveryFailureForStatus(response.status);
      if (failure) throw new DeliveryError(failure);
      const remoteId = response.headers.get("x-restli-id") ?? "";
      if (!POST_URN.test(remoteId)) throw new DeliveryError("provider");
      const receipt = { remoteId, at: now() };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async verify({ connection, remoteId }): Promise<Liveness> {
      if (!POST_URN.test(remoteId)) throw new DeliveryError("provider");
      const response = await providerFetch(fetcher, {
        method: "GET",
        url: `${LINKEDIN_API_ORIGIN}/rest/posts/${encodeURIComponent(remoteId)}`,
        headers: await headers(connection),
      });
      if (response.status === 404) return "removed";
      if (response.status === 401 || response.status === 403 || response.status === 429) {
        throw new DeliveryError(deliveryFailureForStatus(response.status) ?? "provider");
      }
      return response.status >= 200 && response.status < 300 ? "live" : "unknown";
    },
    async metrics() {
      return null;
    },
    async label(connection) {
      const info = await userInfo(await headers(connection));
      return info.name ?? null;
    },
  };
}
