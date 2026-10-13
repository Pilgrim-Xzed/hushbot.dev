import { createHash } from "node:crypto";
import type { ConnectionProvider, DeliveryFailure } from "@hush/contracts";
import { DeliveryError } from "../errors.js";
import { isCodeVerifier } from "../oauth-state.js";
import type { SecretRef, SecretVault } from "../secret-vault.js";
import type { CmsDestination, CmsPublisher } from "./cms-publisher.js";
import type { OAuthClient, OAuthGrant } from "./oauth-client.js";
import type { ProviderRegistry } from "./registry.js";
import { createProviderRegistry } from "./registry.js";
import type { RepoProvider } from "./repo-provider.js";
import type { SiteAnalytics } from "./site-analytics.js";
import type { SocialPublisher } from "./social-publisher.js";
import { readConnectionToken } from "./token-blob.js";

/**
 * Test-only provider doubles for core's own tests: scripted, offline, and
 * reading the vault the way real adapters do, so a test sees which access
 * token a call used. Not exported from the package entry point; the
 * development "fake" provider lives in `@hush/adapters`.
 */
export const TEST_CODE = "ok";

interface Scriptable {
  /** The next provider call fails this way. */
  failNext(reason: DeliveryFailure): void;
}

function scripted(): { fail: () => void; failNext: Scriptable["failNext"] } {
  let pending: DeliveryFailure | null = null;
  return {
    fail() {
      if (!pending) return;
      const reason = pending;
      pending = null;
      throw new DeliveryError(reason);
    },
    failNext(reason) {
      pending = reason;
    },
  };
}

export interface TestOAuthClient extends OAuthClient, Scriptable {
  exchanges: { code: string; verifier: string }[];
  refreshes: string[];
  revoked: string[];
  /** When set, `revoke` rejects (the connection must still end). */
  revokeFails: boolean;
}

export function createTestOAuthClient(options: {
  now: () => Date;
  provider?: ConnectionProvider;
  /** False mimics a provider without refresh (LinkedIn): the grant ends on its own. */
  refreshable?: boolean;
  /** Access token lifetime; absent means it never expires. */
  accessMs?: number;
  callbackUrl?: string;
}): TestOAuthClient {
  const refreshable = options.refreshable ?? true;
  const script = scripted();
  const issued = new Set<string>();
  let generation = 0;
  const grant = (): OAuthGrant => {
    generation += 1;
    const refreshToken = `refresh-${generation}`;
    issued.add(refreshToken);
    return {
      accessToken: `access-${generation}`,
      ...(refreshable ? { refreshToken } : {}),
      ...(options.accessMs !== undefined
        ? { expiresAt: new Date(options.now().getTime() + options.accessMs) }
        : {}),
      scopes: ["read", "write"],
    };
  };
  const client: TestOAuthClient = {
    provider: options.provider ?? "fake",
    exchanges: [],
    refreshes: [],
    revoked: [],
    revokeFails: false,
    authorizeUrl(state, codeChallenge, target) {
      const url = new URL(options.callbackUrl ?? "http://127.0.0.1:3102/connections/callback/fake");
      url.searchParams.set("code", TEST_CODE);
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", codeChallenge);
      if (target) url.searchParams.set("target", target);
      return url.toString();
    },
    async exchange(code, verifier) {
      client.exchanges.push({ code, verifier });
      script.fail();
      if (code !== TEST_CODE || !isCodeVerifier(verifier)) throw new DeliveryError("auth");
      return grant();
    },
    async refresh(refreshToken) {
      client.refreshes.push(refreshToken);
      script.fail();
      if (!refreshable || !issued.has(refreshToken)) throw new DeliveryError("auth");
      // Rotation: a refresh token works once, like X's.
      issued.delete(refreshToken);
      return grant();
    },
    async revoke(token) {
      client.revoked.push(token);
      if (client.revokeFails) throw new DeliveryError("provider");
    },
    failNext: script.failNext,
  };
  return client;
}

/** Digits only, as an x item's remote id must be. */
function numericId(seed: string): string {
  return BigInt(`0x${createHash("sha256").update(seed).digest("hex").slice(0, 14)}`).toString(10);
}

export interface TestSocialPublisher extends SocialPublisher, Scriptable {
  /** The access token each call read from the vault, in order. */
  calls: string[];
  label: SocialPublisher["label"];
  labelText: string | null;
  /** The post ids `remove` deleted, in order. */
  removed: string[];
}

export function createTestSocialPublisher(options: {
  vault: SecretVault;
  now: () => Date;
}): TestSocialPublisher {
  const script = scripted();
  const publisher: TestSocialPublisher = {
    provider: "fake",
    calls: [],
    labelText: "@fake-account",
    removed: [],
    estimateCents: () => 2,
    async publish({ connection, text, parts, idempotencyKey }) {
      await read(connection);
      return {
        remoteId: numericId(`${idempotencyKey}:${text}`),
        at: options.now(),
        ...(parts && parts.length > 0
          ? { parts: parts.map((part, index) => numericId(`${idempotencyKey}:${index}:${part}`)) }
          : {}),
      };
    },
    async remove({ connection, remoteId }) {
      await read(connection);
      publisher.removed.push(remoteId);
    },
    async verify({ connection }) {
      await read(connection);
      return "live";
    },
    async label(connection) {
      await read(connection);
      return publisher.labelText;
    },
    failNext: script.failNext,
  };
  async function read(connection: SecretRef): Promise<void> {
    const blob = await readConnectionToken(options.vault, connection);
    publisher.calls.push(blob.accessToken);
    script.fail();
  }
  return publisher;
}

export const TEST_BLOG: CmsDestination = {
  id: "blog",
  name: "Fake blog",
  fields: [
    { id: "title", type: "PlainText" },
    { id: "body", type: "RichText" },
  ],
};

export interface TestCmsPublisher extends CmsPublisher, Scriptable {
  calls: string[];
  /** What `destinations` lists; tests change it to see a re-list stored. */
  listing: CmsDestination[];
  labelText: string | null;
  /** The articles `unpublish` put back to draft, as `destination:remoteId`. */
  unpublished: string[];
}

export function createTestCmsPublisher(options: {
  vault: SecretVault;
  now: () => Date;
}): TestCmsPublisher {
  const script = scripted();
  const publisher: TestCmsPublisher = {
    provider: "fake",
    calls: [],
    listing: [TEST_BLOG],
    labelText: "Fake site",
    unpublished: [],
    async unpublish({ connection, destination, remoteId }) {
      await read(connection);
      publisher.unpublished.push(`${destination}:${remoteId}`);
    },
    async destinations(connection) {
      await read(connection);
      return publisher.listing.map((entry) => ({ ...entry, fields: [...entry.fields] }));
    },
    async publish({ connection, article, status, idempotencyKey }) {
      await read(connection);
      return {
        remoteId: createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 12),
        url: `https://fake.invalid/${article.slug}`,
        status: typeof status === "string" ? status : "future",
      };
    },
    async update({ connection, article }) {
      await read(connection);
      return { url: `https://fake.invalid/${article.slug}` };
    },
    async verify() {
      return { state: "live" };
    },
    async label(connection) {
      await read(connection);
      return publisher.labelText;
    },
    failNext: script.failNext,
  };
  async function read(connection: SecretRef): Promise<void> {
    const blob = await readConnectionToken(options.vault, connection);
    publisher.calls.push(blob.accessToken);
    script.fail();
  }
  return publisher;
}

export interface TestRepoProvider extends RepoProvider, Scriptable {
  calls: string[];
}

export function createTestRepoProvider(options: {
  vault: SecretVault;
  now: () => Date;
}): TestRepoProvider {
  const script = scripted();
  const provider: TestRepoProvider = {
    provider: "fake",
    calls: [],
    installUrl: (state) => `https://fake.invalid/install?state=${encodeURIComponent(state)}`,
    async listRepos(connection) {
      await read(connection);
      return [{ id: "1", fullName: "fake/site", defaultBranch: "main" }];
    },
    async cloneCredential(connection) {
      await read(connection);
      return { credential: connection, expiresAt: new Date(options.now().getTime() + 3_600_000) };
    },
    async pushFiles({ connection, branch }) {
      await read(connection);
      return { headSha: createHash("sha256").update(branch).digest("hex").slice(0, 40) };
    },
    async openPullRequest({ connection, head, idempotencyKey }) {
      await read(connection);
      return {
        number: 1 + (Number.parseInt(idempotencyKey.slice(0, 4), 16) % 900),
        headSha: createHash("sha256").update(head).digest("hex").slice(0, 40),
        fullName: "fake/site",
      };
    },
    async pullRequestState(connection) {
      await read(connection);
      return "open";
    },
    async label(connection) {
      await read(connection);
      return "fake";
    },
    failNext: script.failNext,
  };
  async function read(connection: SecretRef): Promise<void> {
    const blob = await readConnectionToken(options.vault, connection);
    provider.calls.push(blob.accessToken);
    script.fail();
  }
  return provider;
}

export interface TestSiteAnalytics extends SiteAnalytics, Scriptable {
  calls: string[];
}

export function createTestSiteAnalytics(options: { vault: SecretVault }): TestSiteAnalytics {
  const script = scripted();
  const analytics: TestSiteAnalytics = {
    provider: "fake",
    calls: [],
    async sites(connection) {
      await read(connection);
      return [{ id: "sc-domain:fake.invalid", name: "fake.invalid", kind: "search" }];
    },
    async pages({ connection }) {
      await read(connection);
      return [];
    },
    async queries({ connection }) {
      await read(connection);
      return [];
    },
    async label(connection) {
      await read(connection);
      return "Fake account";
    },
    failNext: script.failNext,
  };
  async function read(connection: SecretRef): Promise<void> {
    const blob = await readConnectionToken(options.vault, connection);
    analytics.calls.push(blob.accessToken);
    script.fail();
  }
  return analytics;
}

export interface TestProviders {
  registry: ProviderRegistry;
  oauth: TestOAuthClient;
  social: TestSocialPublisher;
  cms: TestCmsPublisher;
  repo: TestRepoProvider;
  analytics: TestSiteAnalytics;
}

/** Every double registered under one provider ("fake" by default), the way the development provider is. */
export function createTestProviders(options: {
  vault: SecretVault;
  now: () => Date;
  provider?: ConnectionProvider;
  oauth?: Partial<Parameters<typeof createTestOAuthClient>[0]>;
}): TestProviders {
  const provider = options.provider ?? "fake";
  const oauth = createTestOAuthClient({ now: options.now, provider, ...options.oauth });
  const social = createTestSocialPublisher(options);
  const cms = createTestCmsPublisher(options);
  const repo = createTestRepoProvider(options);
  const analytics = createTestSiteAnalytics(options);
  const registry = createProviderRegistry({
    oauth: { [provider]: oauth },
    social: { [provider]: social },
    cms: { [provider]: cms },
    repo: { [provider]: repo },
    analytics: { [provider]: analytics },
  });
  return { registry, oauth, social, cms, repo, analytics };
}
