import type { RepoProvider, SecretRef, SecretVault } from "@hush/core";
import { DeliveryError, readConnectionToken } from "@hush/core";
import * as z from "zod";
import {
  createReceipts,
  deliveryFailureForStatus,
  expectOk,
  providerFetch,
  providerJson,
} from "./publisher-http.js";

/**
 * GitHub through an installed GitHub App: the blob holds the installation
 * token core refreshes through the app's OAuth client (one hour each) and
 * the installation id. Repos are those the installation covers; a branch
 * and its commits go through the contents API; a pull request opens once
 * per head branch, so a retried delivery finds the one it made. The clone
 * credential is the same installation token (`x-access-token` over https).
 */
export const GITHUB_API_ORIGIN = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
const REPO_ID = /^\d{1,20}$/;
const FULL_NAME = /^[\w.-]+\/[\w.-]+$/;
const BRANCH = /^[\w./-]{1,200}$/;
const CREDENTIAL_TTL_MS = 3_600_000;
const FILES_MAX = 50;
const FILE_PATH_MAX = 500;

/**
 * A repository path as URL segments: no empty, "." or ".." segment, so the
 * contents URL cannot normalise onto another endpoint.
 */
function contentsPath(path: string): string {
  if (path.length === 0 || path.length > FILE_PATH_MAX) throw new DeliveryError("provider");
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new DeliveryError("provider");
  }
  return segments.map(encodeURIComponent).join("/");
}

const RepoSchema = z.object({
  id: z.number().int().min(1),
  full_name: z.string().regex(FULL_NAME),
  default_branch: z.string().regex(BRANCH),
});
const InstallationReposSchema = z.object({ repositories: z.array(RepoSchema).max(100) });
const RefSchema = z.object({ object: z.object({ sha: z.string().min(1).max(64) }) });
const ContentsSchema = z.object({ sha: z.string().min(1).max(64) });
const CommitSchema = z.object({ commit: z.object({ sha: z.string().min(1).max(64) }) });
const PullSchema = z.object({
  number: z.number().int().min(1),
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable().optional(),
  head: z.object({ sha: z.string().min(1).max(64) }),
});
const PullsSchema = z.array(PullSchema);

export function createGitHubRepoProvider(options: {
  vault: SecretVault;
  /** The app's slug, which names its install page. */
  appSlug: string;
  fetch?: typeof fetch;
  now?: () => Date;
}): RepoProvider {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const receipts = createReceipts<{ number: number; headSha: string; fullName: string }>();
  async function headers(connection: SecretRef): Promise<Record<string, string>> {
    const blob = await readConnectionToken(options.vault, connection);
    return {
      Authorization: `Bearer ${blob.accessToken}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": "hush",
    };
  }
  const get = <T>(auth: Record<string, string>, path: string, schema: z.ZodType<T>) =>
    providerJson(
      fetcher,
      { method: "GET", url: `${GITHUB_API_ORIGIN}${path}`, headers: auth },
      schema,
    );
  async function repo(auth: Record<string, string>, repoId: string) {
    if (!REPO_ID.test(repoId)) throw new DeliveryError("provider");
    return get(auth, `/repositories/${repoId}`, RepoSchema);
  }
  return {
    provider: "github_app",
    installUrl(state) {
      return `https://github.com/apps/${encodeURIComponent(options.appSlug)}/installations/new?state=${encodeURIComponent(state)}`;
    },
    async listRepos(connection) {
      const result = await get(
        await headers(connection),
        "/installation/repositories?per_page=100",
        InstallationReposSchema,
      );
      return result.repositories.map((entry) => ({
        id: String(entry.id),
        fullName: entry.full_name,
        defaultBranch: entry.default_branch,
      }));
    },
    async cloneCredential(connection, repoId) {
      const blob = await readConnectionToken(options.vault, connection);
      if (!REPO_ID.test(repoId)) throw new DeliveryError("provider");
      const expiry = blob.expiresAt ? Date.parse(blob.expiresAt) : Number.NaN;
      return {
        credential: connection,
        expiresAt: new Date(Number.isNaN(expiry) ? now().getTime() + CREDENTIAL_TTL_MS : expiry),
      };
    },
    async pushFiles({ connection, repoId, base, branch, message, files }) {
      if (!BRANCH.test(branch) || files.length === 0 || files.length > FILES_MAX) {
        throw new DeliveryError("provider");
      }
      const paths = files.map((file) => contentsPath(file.path));
      const auth = await headers(connection);
      const target = await repo(auth, repoId);
      const from = base ?? target.default_branch;
      if (!BRANCH.test(from)) throw new DeliveryError("provider");
      const prefix = `/repos/${target.full_name}`;
      const baseRef = await get(
        auth,
        `${prefix}/git/ref/heads/${encodeURIComponent(from)}`,
        RefSchema,
      );
      const created = await providerFetch(fetcher, {
        method: "POST",
        url: `${GITHUB_API_ORIGIN}${prefix}/git/refs`,
        headers: auth,
        body: { ref: `refs/heads/${branch}`, sha: baseRef.object.sha },
      });
      // 422: the branch already exists, which a retried delivery expects.
      if (created.status !== 422) expectOk(created);
      let headSha = baseRef.object.sha;
      for (const [index, file] of files.entries()) {
        const path = paths[index] ?? "";
        const current = await providerFetch(fetcher, {
          method: "GET",
          url: `${GITHUB_API_ORIGIN}${prefix}/contents/${path}?ref=${encodeURIComponent(branch)}`,
          headers: auth,
        });
        let sha: string | undefined;
        if (current.status !== 404) {
          const failure = deliveryFailureForStatus(current.status);
          if (failure) throw new DeliveryError(failure);
          try {
            sha = ContentsSchema.parse(JSON.parse(current.text)).sha;
          } catch {
            throw new DeliveryError("provider");
          }
        }
        const commit = await providerJson(
          fetcher,
          {
            method: "PUT",
            url: `${GITHUB_API_ORIGIN}${prefix}/contents/${path}`,
            headers: auth,
            body: {
              message,
              content: Buffer.from(file.content, "utf8").toString("base64"),
              branch,
              ...(sha === undefined ? {} : { sha }),
            },
          },
          CommitSchema,
        );
        headSha = commit.commit.sha;
      }
      return { headSha };
    },
    async openPullRequest({ connection, repoId, head, base, title, body, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      if (!BRANCH.test(head) || !BRANCH.test(base)) throw new DeliveryError("provider");
      const auth = await headers(connection);
      const target = await repo(auth, repoId);
      const prefix = `/repos/${target.full_name}`;
      const owner = target.full_name.split("/")[0] ?? "";
      const query = new URLSearchParams({ head: `${owner}:${head}`, state: "open", per_page: "1" });
      const existing = await get(auth, `${prefix}/pulls?${query}`, PullsSchema);
      const pull =
        existing[0] ??
        (await providerJson(
          fetcher,
          {
            method: "POST",
            url: `${GITHUB_API_ORIGIN}${prefix}/pulls`,
            headers: auth,
            body: { title, head, base, body },
          },
          PullSchema,
        ));
      const receipt = { number: pull.number, headSha: pull.head.sha, fullName: target.full_name };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async pullRequestState(connection, repoId, number) {
      if (!Number.isInteger(number) || number < 1) throw new DeliveryError("provider");
      const auth = await headers(connection);
      const target = await repo(auth, repoId);
      const pull = await get(auth, `/repos/${target.full_name}/pulls/${number}`, PullSchema);
      if (pull.merged_at) return "merged";
      return pull.state;
    },
    async label(connection) {
      const result = await get(
        await headers(connection),
        "/installation/repositories?per_page=1",
        InstallationReposSchema,
      );
      return result.repositories[0]?.full_name.split("/")[0] ?? null;
    },
  };
}
