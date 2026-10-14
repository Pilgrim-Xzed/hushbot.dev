import type { KeyObject } from "node:crypto";
import { createPrivateKey, createSign } from "node:crypto";
import type { OAuthClient, OAuthGrant } from "@hush/core";
import { DeliveryError, TOKEN_MAX_LENGTH } from "@hush/core";
import * as z from "zod";
import { buildUrl, providerRequest, requireHttpUrl, requireText } from "./client.js";

/**
 * The install callback must carry a user OAuth code and an installation id.
 * The user token proves repository access before an app token is minted.
 * User credentials live only in the encrypted, versioned refresh envelope;
 * legacy installation-id-only credentials cannot be used or refreshed.
 */
const API = "https://api.github.com";
const API_VERSION = "2022-11-28";
const JWT_SKEW_SECONDS = 60;
const JWT_LIFETIME_SECONDS = 540;
const INSTALLATION_ID = /^\d{1,20}$/;
const REFRESH_SKEW_MS = 60_000;
const REPOSITORIES_MAX = 500;
const Token = z.string().min(1).max(TOKEN_MAX_LENGTH);
const userToken = z.object({
  access_token: Token,
  refresh_token: Token.optional(),
  expires_in: z.number().positive().optional(),
});
const installationToken = z.object({
  token: Token,
  expires_at: z.string().min(1),
  permissions: z.record(z.string(), z.string()).optional(),
});
const repositories = z.object({
  total_count: z.number().int().min(0).max(REPOSITORIES_MAX),
  repositories: z
    .array(
      z.object({
        id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        permissions: z.object({ push: z.boolean().optional(), admin: z.boolean().optional() }),
      }),
    )
    .max(100),
});
const Credential = z.object({
  version: z.literal(1),
  appId: z.string().regex(INSTALLATION_ID),
  installationId: z.string().regex(INSTALLATION_ID),
  userAccessToken: Token,
  userRefreshToken: Token.optional(),
  userExpiresAt: z.number().finite().positive().optional(),
});
type Credential = z.infer<typeof Credential>;

export interface GitHubAppOptions {
  appId: string;
  privateKey: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: typeof fetch;
  clock?: () => number;
}

export interface GitHubAppClient extends OAuthClient {
  repositoryIds(refreshCredential: string, mode: "read" | "write"): Promise<string[]>;
  /** A single-repository token. Call under the connection's fresh-token lock. */
  repositoryToken(
    refreshCredential: string,
    repoId: string,
    mode: "read" | "write",
  ): Promise<OAuthGrant>;
}

export function decodeGitHubPrivateKey(value: string): string {
  const text = value.trim();
  if (text.includes("-----BEGIN")) return text;
  const decoded = Buffer.from(text, "base64").toString("utf8").trim();
  if (!decoded.includes("-----BEGIN")) throw new Error("GitHub App private key must be PEM");
  return decoded;
}
const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export function signGitHubAppJwt(appId: string, key: KeyObject, nowMs: number): string {
  const seconds = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iat: seconds - JWT_SKEW_SECONDS,
      exp: seconds + JWT_LIFETIME_SECONDS,
      iss: appId,
    }),
  );
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).end().sign(key);
  return `${header}.${claims}.${base64url(signature)}`;
}

export function createGitHubAppClient(options: GitHubAppOptions): GitHubAppClient {
  const appId = requireText(options.appId, "GitHub App id");
  if (!/^\d+$/.test(appId)) throw new Error("GitHub App id must be a number");
  const slug = requireText(options.slug, "GitHub App slug");
  if (!/^[A-Za-z0-9-]+$/.test(slug)) throw new Error("GitHub App slug must be a URL slug");
  let key: KeyObject;
  try {
    key = createPrivateKey(
      decodeGitHubPrivateKey(requireText(options.privateKey, "GitHub App key")),
    );
  } catch {
    throw new Error("GitHub App private key must be PEM");
  }
  if (key.asymmetricKeyType !== "rsa") throw new Error("GitHub App private key must be RSA");
  const clientId = requireText(options.clientId, "GitHub App client id");
  const clientSecret = requireText(options.clientSecret, "GitHub App client secret");
  const redirectUri = requireHttpUrl(options.redirectUri, "GitHub App callback URL");
  const fetcher = options.fetch ?? fetch;
  const now = options.clock ?? Date.now;
  const headers = (token: string) => ({
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": API_VERSION,
  });
  const appHeaders = () => headers(signGitHubAppJwt(appId, key, now()));
  function readCredential(raw: string | undefined): Credential {
    let parsed: ReturnType<typeof Credential.safeParse>;
    try {
      parsed = Credential.safeParse(JSON.parse(raw ?? ""));
    } catch {
      throw new DeliveryError("auth");
    }
    if (!parsed.success || parsed.data.appId !== appId) throw new DeliveryError("auth");
    return parsed.data;
  }
  function encodeCredential(value: Credential): string {
    const raw = JSON.stringify(value);
    if (raw.length > TOKEN_MAX_LENGTH) throw new DeliveryError("provider");
    return raw;
  }
  function userCredential(value: z.infer<typeof userToken>, installationId: string): Credential {
    return {
      version: 1,
      appId,
      installationId,
      userAccessToken: value.access_token,
      ...(value.refresh_token ? { userRefreshToken: value.refresh_token } : {}),
      ...(value.expires_in ? { userExpiresAt: now() + value.expires_in * 1000 } : {}),
    };
  }
  async function authorizeUser(form: Record<string, string>): Promise<z.infer<typeof userToken>> {
    const response = await providerRequest(
      fetcher,
      {
        url: "https://github.com/login/oauth/access_token",
        form,
      },
      z.union([userToken, z.object({ error: z.string() })]),
    );
    // GitHub can answer an invalid/spent code with HTTP 200 and an error body.
    if ("error" in response) throw new DeliveryError("auth");
    return response;
  }
  async function refreshUser(value: Credential): Promise<Credential> {
    if (!value.userExpiresAt || value.userExpiresAt - REFRESH_SKEW_MS > now()) return value;
    if (!value.userRefreshToken) throw new DeliveryError("auth");
    const renewed = await authorizeUser({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: value.userRefreshToken,
    });
    return userCredential(renewed, value.installationId);
  }
  /**
   * The user endpoint returns only the intersection of user and installation
   * access, so a spoofed installation id lists nothing the user can reach.
   * In "write" mode read-only repositories are dropped, and an empty result
   * fails closed as "auth" in either mode.
   */
  async function accessibleRepositories(
    value: Credential,
    mode: "read" | "write",
  ): Promise<number[]> {
    if (value.userExpiresAt && value.userExpiresAt <= now()) throw new DeliveryError("auth");
    const ids = new Set<number>();
    for (let page = 1; page <= REPOSITORIES_MAX / 100; page += 1) {
      const result = await providerRequest(
        fetcher,
        {
          method: "GET",
          url: `${API}/user/installations/${value.installationId}/repositories?per_page=100&page=${page}`,
          headers: headers(value.userAccessToken),
        },
        repositories,
      );
      for (const repo of result.repositories) {
        if (mode === "read" || repo.permissions.push || repo.permissions.admin) ids.add(repo.id);
      }
      if (result.repositories.length < 100 || page * 100 >= result.total_count) break;
    }
    if (ids.size === 0) throw new DeliveryError("auth");
    return [...ids];
  }
  async function mint(
    credential: Credential,
    repositoryIds: number[],
    permissions: Record<string, string>,
  ): Promise<OAuthGrant> {
    const refreshToken = encodeCredential(credential);
    const data = await providerRequest(
      fetcher,
      {
        url: `${API}/app/installations/${credential.installationId}/access_tokens`,
        headers: appHeaders(),
        json: { repository_ids: repositoryIds, permissions },
      },
      installationToken,
    );
    const expiry = Date.parse(data.expires_at);
    if (!Number.isFinite(expiry) || expiry <= now()) throw new DeliveryError("provider");
    // Refresh before either credential expires, so a repository operation never
    // needs to rotate a user refresh token outside the connection's vault write.
    const expiresAt = new Date(Math.min(expiry, credential.userExpiresAt ?? expiry));
    return {
      accessToken: data.token,
      refreshToken,
      expiresAt,
      scopes: Object.entries(data.permissions ?? permissions)
        .map(([name, level]) => `${name}:${level}`)
        .sort()
        .slice(0, 20),
    };
  }
  /**
   * The connection grant: a read-only installation token scoped to the
   * repositories the user can write to, proven against the user token every
   * time it is minted, so a refresh re-verifies access before minting again.
   */
  const discoveryToken = async (value: Credential) =>
    mint(value, await accessibleRepositories(value, "write"), {
      contents: "read",
      metadata: "read",
    });
  return {
    provider: "github",
    authorizeUrl(state) {
      // App registration must request user authorization during installation.
      return buildUrl(`https://github.com/apps/${slug}/installations/new`, { state });
    },
    async exchange(code, _verifier, context) {
      const installationId = context?.installationId ?? "";
      if (!code.trim() || !INSTALLATION_ID.test(installationId)) throw new DeliveryError("auth");
      const token = await authorizeUser({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      });
      return discoveryToken(userCredential(token, installationId));
    },
    validateStoredGrant(grant) {
      readCredential(grant.refreshToken);
    },
    async refresh(refreshToken) {
      return discoveryToken(await refreshUser(readCredential(refreshToken)));
    },
    async repositoryIds(refreshToken, mode) {
      return (await accessibleRepositories(readCredential(refreshToken), mode)).map(String);
    },
    async repositoryToken(refreshToken, repoId, mode) {
      const value = readCredential(refreshToken);
      const id = Number(repoId);
      if (!INSTALLATION_ID.test(repoId) || !Number.isSafeInteger(id) || id < 1) {
        throw new DeliveryError("auth");
      }
      if (!(await accessibleRepositories(value, mode)).includes(id))
        throw new DeliveryError("auth");
      const installation = await providerRequest(
        fetcher,
        {
          method: "GET",
          url: `${API}/app/installations/${value.installationId}`,
          headers: appHeaders(),
        },
        z.object({ permissions: z.record(z.string(), z.string()) }),
      );
      const permissions: Record<string, string> = { metadata: "read" };
      for (const name of ["contents", "pull_requests"]) {
        const allowed = installation.permissions[name];
        if (allowed !== "write" && (mode === "write" || allowed !== "read")) {
          throw new DeliveryError("auth");
        }
        permissions[name] = mode;
      }
      for (const name of ["checks", "statuses", "deployments"]) {
        if (["read", "write"].includes(installation.permissions[name] ?? ""))
          permissions[name] = "read";
      }
      return mint(value, [id], permissions);
    },
    async revoke(token) {
      await providerRequest(
        fetcher,
        {
          url: `${API}/installation/token`,
          method: "DELETE",
          headers: headers(token),
        },
        z.unknown(),
      );
    },
  };
}
