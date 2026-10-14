import { createHash, hkdfSync } from "node:crypto";
import type { ConnectionProvider } from "@hush/contracts";
import { CONNECTIONS_CALLBACK_PATH } from "@hush/contracts";
import type { ConnectionDeps, ProviderRegistry, Repos, SafeFetch } from "@hush/core";
import {
  createProviderRegistry,
  DeliveryError,
  encodeConnectionToken,
  readConnectionToken,
} from "@hush/core";
import { createEnvelopeVault, VAULT_KEY_BYTES } from "./envelope-vault.js";
import { createFakeSiteAnalytics, createFakeSiteAudit } from "./fake-analytics.js";
import { createFakeCmsPublisher } from "./fake-cms.js";
import { createFakeRepoProvider } from "./fake-repo.js";
import { createFakeSocialPublisher } from "./fake-social.js";
import { createGhostCmsPublisher } from "./ghost-cms.js";
import { createGitHubRepoProvider } from "./github-repo.js";
import { createGoogleSiteAnalytics } from "./google-site-analytics.js";
import { createLinkedInSocialPublisher } from "./linkedin-social.js";
import { createFakeOAuthClient } from "./oauth/fake.js";
import { createGitHubAppClient } from "./oauth/github-app.js";
import { createGoogleOAuthClient } from "./oauth/google.js";
import { createLinkedInOAuthClient } from "./oauth/linkedin.js";
import { createWordPressOAuthClient } from "./oauth/wordpress.js";
import { createWordPressComOAuthClient } from "./oauth/wordpress-com.js";
import { createXOAuthClient } from "./oauth/x.js";
import { createPsiSiteAudit } from "./psi-site-audit.js";
import { createSafeFetch } from "./safe-fetch.js";
import { createWebflowCmsPublisher } from "./webflow-cms.js";
import { createWordPressCmsPublisher } from "./wordpress-cms.js";
import { createWordPressComCmsPublisher } from "./wordpress-com-cms.js";
import { createXSocialPublisher } from "./x-social.js";

const HEX_KEY = /^[0-9a-fA-F]{64}$/;
const BASE64_KEY = /^[A-Za-z0-9+/]{43}=$/;

/**
 * The key that seals the owners' third-party tokens, from HUSH_VAULT_KEY
 * (or the retired HUSH_VAULT_KEY_PREVIOUS during a rotation): 32 bytes as
 * 64 hex characters or base64. Null when unset; the error names the
 * variable and its shape, never its value.
 */
export function resolveVaultKey(
  env: NodeJS.ProcessEnv,
  name: "HUSH_VAULT_KEY" | "HUSH_VAULT_KEY_PREVIOUS" = "HUSH_VAULT_KEY",
): Buffer | null {
  const raw = env[name]?.trim();
  if (!raw) return null;
  const key = HEX_KEY.test(raw)
    ? Buffer.from(raw, "hex")
    : BASE64_KEY.test(raw)
      ? Buffer.from(raw, "base64")
      : null;
  if (!key || key.length !== VAULT_KEY_BYTES) {
    throw new Error(
      `${name} must be ${VAULT_KEY_BYTES} bytes as 64 hex characters or base64 (openssl rand -hex ${VAULT_KEY_BYTES})`,
    );
  }
  return key;
}

/**
 * Names a key without revealing it: the first 16 hex characters of its
 * SHA-256, stored on every Secret row sealed under it so a rotation can
 * tell which rows still wait for the new key.
 */
export function vaultKeyId(key: Uint8Array): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

export interface GitHubAppCredentials {
  appId: string;
  clientId: string;
  clientSecret: string;
  /** The app's URL slug, which its install page is under. */
  slug: string;
  /** PEM text, decoded from the base64 the variable carries. */
  privateKey: string;
  webhookSecret: string;
}

/** The providers whose self-host client credentials come in an id/secret pair. */
export const OAUTH_CREDENTIAL_VARS = {
  google: ["HUSH_GOOGLE_CLIENT_ID", "HUSH_GOOGLE_CLIENT_SECRET"],
  x: ["HUSH_X_CLIENT_ID", "HUSH_X_CLIENT_SECRET"],
  linkedin: ["HUSH_LINKEDIN_CLIENT_ID", "HUSH_LINKEDIN_CLIENT_SECRET"],
  wordpress_com: ["HUSH_WORDPRESS_COM_CLIENT_ID", "HUSH_WORDPRESS_COM_CLIENT_SECRET"],
} as const satisfies Partial<Record<ConnectionProvider, readonly [string, string]>>;
export type OAuthCredentialProvider = keyof typeof OAUTH_CREDENTIAL_VARS;
const GITHUB_VARS = [
  "HUSH_GITHUB_APP_ID",
  "HUSH_GITHUB_APP_SLUG",
  "HUSH_GITHUB_PRIVATE_KEY",
  "HUSH_GITHUB_WEBHOOK_SECRET",
  "HUSH_GITHUB_CLIENT_ID",
  "HUSH_GITHUB_CLIENT_SECRET",
] as const;

export interface ConnectionCredentials {
  /** Per provider: both halves set, or absent. */
  oauth: Partial<Record<OAuthCredentialProvider, ClientCredentials>>;
  github: GitHubAppCredentials | null;
  /** The development provider (HUSH_CONNECTIONS_FAKE=1); never in production. */
  fake: boolean;
  /**
   * Where providers send the owner back, without a trailing slash: HUSH_PUBLIC_URL,
   * which a real provider requires; the fake one falls back to API_URL, then
   * the loopback API. Null when nothing needs it.
   */
  publicUrl: string | null;
  /** Null when no provider is configured; required otherwise. */
  vaultKey: Buffer | null;
  /** The key being rotated out (HUSH_VAULT_KEY_PREVIOUS): reads only, re-sealing under `vaultKey`. */
  previousVaultKey: Buffer | null;
  /** Every secret value read here, for redaction; never the public ids. */
  secrets: string[];
}

/** HUSH_PUBLIC_URL as the providers must see it; errors name the variable only. */
function publicUrlOf(env: NodeJS.ProcessEnv, name: "HUSH_PUBLIC_URL" | "API_URL"): string | null {
  const raw = env[name]?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an http(s) URL`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
  ) {
    throw new Error(`${name} must be an https URL (http only on loopback) with no credentials`);
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * The self-host client credentials that let this server connect owners'
 * accounts, from HUSH_<PROVIDER>_CLIENT_ID/SECRET pairs, the GitHub App's
 * six values and HUSH_CONNECTIONS_FAKE=1 for the development provider
 * (ignored in production). Any provider at all requires HUSH_VAULT_KEY; a
 * real one requires HUSH_PUBLIC_URL for its callback. Errors name a
 * variable, never a value; secret values join `secrets` for redaction.
 */
export function resolveConnectionCredentials(env: NodeJS.ProcessEnv): ConnectionCredentials {
  const oauth: Partial<Record<OAuthCredentialProvider, ClientCredentials>> = {};
  const secrets: string[] = [];
  let configured: string | null = null;
  for (const [provider, [idName, secretName]] of Object.entries(OAUTH_CREDENTIAL_VARS) as [
    OAuthCredentialProvider,
    readonly [string, string],
  ][]) {
    const clientId = env[idName]?.trim();
    const clientSecret = env[secretName]?.trim();
    if (!clientId && !clientSecret) continue;
    if (!clientId || !clientSecret) {
      throw new Error(
        `${clientId ? idName : secretName} requires ${clientId ? secretName : idName} to be set`,
      );
    }
    oauth[provider] = { clientId, clientSecret };
    secrets.push(clientSecret);
    configured ??= idName;
  }
  let github: GitHubAppCredentials | null = null;
  const githubSet = GITHUB_VARS.filter((name) => env[name]?.trim());
  if (githubSet.length > 0) {
    const missing = GITHUB_VARS.find((name) => !env[name]?.trim());
    if (missing) throw new Error(`${githubSet[0]} requires ${missing} to be set`);
    const privateKey = Buffer.from(env.HUSH_GITHUB_PRIVATE_KEY?.trim() ?? "", "base64").toString(
      "utf8",
    );
    if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey)) {
      throw new Error("HUSH_GITHUB_PRIVATE_KEY must be the app's PEM private key, base64-encoded");
    }
    const webhookSecret = env.HUSH_GITHUB_WEBHOOK_SECRET?.trim() ?? "";
    github = {
      appId: env.HUSH_GITHUB_APP_ID?.trim() ?? "",
      clientId: env.HUSH_GITHUB_CLIENT_ID?.trim() ?? "",
      clientSecret: env.HUSH_GITHUB_CLIENT_SECRET?.trim() ?? "",
      slug: env.HUSH_GITHUB_APP_SLUG?.trim() ?? "",
      privateKey,
      webhookSecret,
    };
    secrets.push(privateKey, webhookSecret, github.clientSecret);
    configured ??= "HUSH_GITHUB_APP_ID";
  }
  const fakeWanted = env.HUSH_CONNECTIONS_FAKE?.trim() === "1";
  const fake = fakeWanted && env.NODE_ENV !== "production";
  if (fake) configured ??= "HUSH_CONNECTIONS_FAKE=1";
  // A real provider's callback must be a registered public URL; the fake one calls this API.
  let publicUrl = publicUrlOf(env, "HUSH_PUBLIC_URL");
  if (configured && configured !== "HUSH_CONNECTIONS_FAKE=1" && !publicUrl) {
    throw new Error(`${configured} requires HUSH_PUBLIC_URL to be set`);
  }
  if (fake && !publicUrl) {
    const port = Number.parseInt(env.API_PORT ?? "", 10) || 3102;
    publicUrl = publicUrlOf(env, "API_URL") ?? `http://127.0.0.1:${port}`;
  }
  const vaultKey = resolveVaultKey(env);
  if (configured && !vaultKey) throw new Error(`${configured} requires HUSH_VAULT_KEY to be set`);
  const previousVaultKey = resolveVaultKey(env, "HUSH_VAULT_KEY_PREVIOUS");
  if (previousVaultKey && !vaultKey) {
    throw new Error("HUSH_VAULT_KEY_PREVIOUS requires HUSH_VAULT_KEY to be set");
  }
  if (previousVaultKey && vaultKey?.equals(previousVaultKey)) {
    throw new Error("HUSH_VAULT_KEY_PREVIOUS must differ from HUSH_VAULT_KEY");
  }
  for (const key of [vaultKey, previousVaultKey]) {
    if (key) secrets.push(key.toString("hex"), key.toString("base64"));
  }
  return {
    oauth,
    github,
    fake,
    publicUrl: configured ? publicUrl : null,
    vaultKey,
    previousVaultKey,
    secrets,
  };
}

export interface ResolvedConnections {
  /** Null without HUSH_VAULT_KEY: nothing can be connected, delivered or measured. */
  hub: Pick<ConnectionDeps, "vault" | "providers" | "stateKey"> | null;
}

export interface ConnectionsDeps {
  /** Where the sealed records live; the adapter-owned table core never reads. */
  repos: Pick<Repos, "secrets">;
  now: () => Date;
  /** The SSRF-guarded fetch CMS adapters verify a published page with. */
  safeFetch?: SafeFetch;
  /** Optional PageSpeed Insights key (HUSH_PSI_API_KEY), which only raises the quota. */
  psiApiKey?: string | null;
}

/** The state-signing key, derived from the vault key so a restart keeps pending flows valid. */
export function connectionStateKey(vaultKey: Uint8Array): Buffer {
  return Buffer.from(hkdfSync("sha256", vaultKey, "", "hush/connections/state", 32));
}

/**
 * The connections hub from the resolved credentials: the envelope vault
 * over the Secret table, one OAuth client per configured provider with its
 * callback under HUSH_PUBLIC_URL, the publishers and readers each provider's
 * tokens drive, and the whole fake provider in development. Token providers
 * (WordPress, Webflow, Ghost) need only the vault; WordPress also gets its
 * browser flow, which calls nothing. PageSpeed Insights needs nothing, so
 * web vitals read whenever a vault exists; the fake audit stands in when the
 * fake provider is on, keeping development offline.
 */
export function resolveConnections(
  credentials: ConnectionCredentials,
  deps: ConnectionsDeps,
): ResolvedConnections {
  const { vaultKey, publicUrl } = credentials;
  if (!vaultKey) return { hub: null };
  const vault = createEnvelopeVault({
    key: vaultKey,
    keyId: vaultKeyId(vaultKey),
    repo: deps.repos.secrets,
    ...(credentials.previousVaultKey
      ? {
          retiredKeys: [
            { keyId: vaultKeyId(credentials.previousVaultKey), key: credentials.previousVaultKey },
          ],
        }
      : {}),
    clock: deps.now,
  });
  const safeFetch = deps.safeFetch ?? createSafeFetch();
  const callback = (provider: ConnectionProvider) =>
    `${publicUrl}${CONNECTIONS_CALLBACK_PATH}/${provider}`;
  const registry: ProviderRegistry = createProviderRegistry({
    cms: {
      wordpress: createWordPressCmsPublisher({ vault, safeFetch }),
      webflow: createWebflowCmsPublisher({ vault, safeFetch }),
      ghost: createGhostCmsPublisher({ vault, safeFetch, now: deps.now }),
    },
    // The desktop's hush:// flow: the site's own page, no client credentials.
    oauth: { wordpress: createWordPressOAuthClient() },
    audit: createPsiSiteAudit({
      ...(deps.psiApiKey ? { apiKey: deps.psiApiKey } : {}),
      now: deps.now,
    }),
  });
  const { google, x, linkedin, wordpress_com: wordpressCom } = credentials.oauth;
  if (google && publicUrl) {
    registry.oauth.google = createGoogleOAuthClient({ ...google, redirectUri: callback("google") });
    registry.analytics.google = createGoogleSiteAnalytics({ vault });
  }
  if (x && publicUrl) {
    registry.oauth.x = createXOAuthClient({ ...x, redirectUri: callback("x") });
    registry.social.x = createXSocialPublisher({ vault, now: deps.now });
  }
  if (linkedin && publicUrl) {
    registry.oauth.linkedin = createLinkedInOAuthClient({
      ...linkedin,
      redirectUri: callback("linkedin"),
    });
    registry.social.linkedin = createLinkedInSocialPublisher({ vault, now: deps.now });
  }
  if (wordpressCom && publicUrl) {
    registry.oauth.wordpress_com = createWordPressComOAuthClient({
      ...wordpressCom,
      redirectUri: callback("wordpress_com"),
    });
    registry.cms.wordpress_com = createWordPressComCmsPublisher({ vault, safeFetch });
  }
  if (credentials.github) {
    const { appId, slug, privateKey, clientId, clientSecret } = credentials.github;
    const github = createGitHubAppClient({
      appId,
      slug,
      privateKey,
      clientId,
      clientSecret,
      redirectUri: callback("github"),
      clock: () => deps.now().getTime(),
    });
    registry.oauth.github = github;
    registry.repo.github = createGitHubRepoProvider({
      vault,
      appSlug: slug,
      now: deps.now,
      async allowedRepositories(connection, mode) {
        const blob = await readConnectionToken(vault, connection);
        if (!blob.refreshToken) throw new DeliveryError("auth");
        return github.repositoryIds(blob.refreshToken, mode);
      },
      async withRepositoryToken(connection, repoId, mode, work) {
        const blob = await readConnectionToken(vault, connection);
        if (!blob.refreshToken) throw new DeliveryError("auth");
        const grant = await github.repositoryToken(blob.refreshToken, repoId, mode);
        const secret = await vault.put(
          encodeConnectionToken({
            accessToken: grant.accessToken,
            ...(grant.expiresAt ? { expiresAt: grant.expiresAt.toISOString() } : {}),
          }),
          connection.id,
        );
        try {
          return await work(secret);
        } finally {
          await vault.delete(secret);
        }
      },
    });
  }
  if (credentials.fake && publicUrl) {
    registry.oauth.fake = createFakeOAuthClient({
      callbackUrl: callback("fake"),
      clock: () => deps.now().getTime(),
    });
    registry.social.fake = createFakeSocialPublisher({ vault, now: deps.now });
    registry.cms.fake = createFakeCmsPublisher({ vault, now: deps.now });
    registry.repo.fake = createFakeRepoProvider({ vault, now: deps.now });
    registry.analytics.fake = createFakeSiteAnalytics({ vault });
    registry.audit = createFakeSiteAudit({ now: deps.now });
  }
  return { hub: { vault, providers: registry, stateKey: connectionStateKey(vaultKey) } };
}
