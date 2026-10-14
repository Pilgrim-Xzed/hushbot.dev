import { createGitHubCodingProvider } from "./github-coding.js";
import { createHash } from "node:crypto";
import {
  SEO_FILE_BYTES_MAX,
  SEO_FILES_MAX,
  SEO_PATCH_BYTES_MAX,
  SeoBranchSchema,
  SeoPathSchema,
} from "@hush/contracts";
import type {
  RepoFile,
  RepoProvider,
  RepoPullInspection,
  RepoSeoProvider,
  SecretRef,
  SecretVault,
} from "@hush/core";
import { DeliveryError, readConnectionToken } from "@hush/core";
import * as z from "zod";
import { expectOk, providerFetch, providerJson } from "./publisher-http.js";

export const GITHUB_API_ORIGIN = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
const SHA = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const RepoSchema = z.object({
  id: z.number().int().positive(),
  full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  default_branch: SeoBranchSchema,
});
const ReposSchema = z.object({
  repositories: z.array(RepoSchema).max(100),
  total_count: z.number().optional(),
});
const RefSchema = z.object({ object: z.object({ sha: SHA }) });
const CommitSchema = z.object({
  sha: SHA,
  tree: z.object({ sha: SHA }),
  parents: z.array(z.object({ sha: SHA })),
  message: z.string().optional(),
});
const RestCommitSchema = z.object({ sha: SHA, commit: z.object({ tree: z.object({ sha: SHA }) }) });
const TreeSchema = z.object({
  sha: SHA,
  truncated: z.boolean().optional(),
  tree: z
    .array(
      z.object({
        path: z.string(),
        mode: z.string(),
        type: z.string(),
        sha: SHA,
        size: z.number().optional(),
      }),
    )
    .max(20_000),
});
const BlobSchema = z.object({
  encoding: z.literal("base64"),
  content: z.string().max(150_000),
  size: z.number().int().max(SEO_FILE_BYTES_MAX),
});
const PullSchema = z.object({
  number: z.number().int().positive(),
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable().optional(),
  merge_commit_sha: SHA.nullable().optional(),
  head: z.object({ sha: SHA, ref: z.string().optional() }),
  base: z.object({ ref: z.string() }).optional(),
});
function safeBranch(value: string): void {
  if (
    !SeoBranchSchema.safeParse(value).success ||
    value.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))
  )
    throw new DeliveryError("provider");
}
function safeFiles(files: RepoFile[]): void {
  if (
    files.length === 0 ||
    files.length > SEO_FILES_MAX ||
    new Set(files.map((file) => file.path)).size !== files.length ||
    files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0) > SEO_PATCH_BYTES_MAX
  )
    throw new DeliveryError("provider");
  for (const file of files)
    if (
      !SeoPathSchema.safeParse(file.path).success ||
      file.path.split("/").some((part) => part.startsWith(".")) ||
      Buffer.byteLength(file.content) > SEO_FILE_BYTES_MAX
    )
      throw new DeliveryError("provider");
}
export function createGitHubRepoProvider(options: {
  vault: SecretVault;
  appSlug: string;
  fetch?: typeof fetch;
  now?: () => Date;
  allowedRepositories?: (connection: SecretRef, access: "read" | "write") => Promise<string[]>;
  withRepositoryToken?: <T>(
    connection: SecretRef,
    repoId: string,
    mode: "read" | "write",
    work: (secret: SecretRef) => Promise<T>,
  ) => Promise<T>;
}): RepoProvider {
  const fetcher = options.fetch ?? fetch;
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
  const post = <T>(
    auth: Record<string, string>,
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
  ) =>
    providerJson(
      fetcher,
      { method: "POST", url: `${GITHUB_API_ORIGIN}${path}`, headers: auth, body },
      schema,
    );
  async function repository<T>(
    connection: SecretRef,
    repoId: string,
    mode: "read" | "write",
    work: (auth: Record<string, string>, target: z.infer<typeof RepoSchema>) => Promise<T>,
  ): Promise<T> {
    if (!/^\d{1,20}$/.test(repoId)) throw new DeliveryError("provider");
    const run = async (secret: SecretRef) => {
      const auth = await headers(secret);
      const target = await get(auth, `/repositories/${repoId}`, RepoSchema);
      if (String(target.id) !== repoId) throw new DeliveryError("auth");
      return work(auth, target);
    };
    return options.withRepositoryToken
      ? options.withRepositoryToken(connection, repoId, mode, run)
      : run(connection);
  }
  async function readRef(
    auth: Record<string, string>,
    prefix: string,
    branch: string,
  ): Promise<string | null> {
    const result = await providerFetch(fetcher, {
      method: "GET",
      url: `${GITHUB_API_ORIGIN}${prefix}/git/ref/heads/${encodeURIComponent(branch)}`,
      headers: auth,
    });
    if (result.status === 404) return null;
    expectOk(result);
    try {
      return RefSchema.parse(JSON.parse(result.text)).object.sha;
    } catch {
      throw new DeliveryError("provider");
    }
  }
  const seo: RepoSeoProvider = {
    async recoverPullRequest({
      connection,
      repoId,
      base,
      expectedBaseSha,
      branch,
      message,
      files,
    }) {
      safeBranch(base);
      safeBranch(branch);
      safeFiles(files);
      return repository(connection, repoId, "read", async (auth, target) => {
        const prefix = `/repos/${target.full_name}`;
        const query = new URLSearchParams({
          head: `${target.full_name.split("/")[0]}:${branch}`,
          base,
          state: "all",
          per_page: "10",
        });
        const found = await get(auth, `${prefix}/pulls?${query}`, z.array(PullSchema).max(10));
        const pull = found[0];
        if (!pull) return null;
        if (pull.head.ref !== branch || pull.base?.ref !== base)
          throw new DeliveryError("provider");
        const commit = await get(auth, `${prefix}/git/commits/${pull.head.sha}`, CommitSchema);
        if (
          commit.parents.length !== 1 ||
          commit.parents[0]?.sha !== expectedBaseSha ||
          commit.message !== message
        )
          throw new DeliveryError("provider");
        const baseCommit = await get(
          auth,
          `${prefix}/git/commits/${expectedBaseSha}`,
          CommitSchema,
        );
        const before = await get(
          auth,
          `${prefix}/git/trees/${baseCommit.tree.sha}?recursive=1`,
          TreeSchema,
        );
        const after = await get(
          auth,
          `${prefix}/git/trees/${commit.tree.sha}?recursive=1`,
          TreeSchema,
        );
        if (before.truncated || after.truncated) throw new DeliveryError("provider");
        const expected = new Map(
          before.tree
            .filter((entry) => entry.type !== "tree")
            .map((entry) => [
              entry.path,
              { path: entry.path, type: entry.type, mode: entry.mode, sha: entry.sha },
            ]),
        );
        for (const file of files) {
          const old = expected.get(file.path);
          if (old && (old.type !== "blob" || !["100644", "100755"].includes(old.mode)))
            throw new DeliveryError("provider");
          const bytes = Buffer.from(file.content, "utf8");
          const sha = createHash(expectedBaseSha.length === 64 ? "sha256" : "sha1")
            .update(`blob ${bytes.length}\0`)
            .update(bytes)
            .digest("hex");
          expected.set(file.path, {
            path: file.path,
            type: "blob",
            mode: old?.mode ?? "100644",
            sha,
          });
        }
        const actual = after.tree
          .filter((entry) => entry.type !== "tree")
          .map((entry) => ({
            path: entry.path,
            type: entry.type,
            mode: entry.mode,
            sha: entry.sha,
          }));
        const ordered = (entries: typeof actual) =>
          entries.sort((a, b) => a.path.localeCompare(b.path));
        if (JSON.stringify(ordered([...expected.values()])) !== JSON.stringify(ordered(actual)))
          throw new DeliveryError("provider");
        return { number: pull.number, headSha: pull.head.sha, fullName: target.full_name };
      });
    },
    async readSource({ connection, repoId, ref, paths }) {
      safeBranch(ref);
      if (
        paths.length > SEO_FILES_MAX ||
        paths.some(
          (path) =>
            !SeoPathSchema.safeParse(path).success ||
            path.split("/").some((part) => part.startsWith(".")),
        )
      )
        throw new DeliveryError("provider");
      return repository(connection, repoId, "read", async (auth, target) => {
        const prefix = `/repos/${target.full_name}`;
        const commit = await get(
          auth,
          `${prefix}/commits/${encodeURIComponent(ref)}`,
          RestCommitSchema,
        );
        const tree = await get(
          auth,
          `${prefix}/git/trees/${commit.commit.tree.sha}?recursive=1`,
          TreeSchema,
        );
        if (tree.truncated && paths.some((path) => !tree.tree.some((entry) => entry.path === path)))
          throw new DeliveryError("provider");
        const files: RepoFile[] = [];
        for (const path of paths) {
          const entry = tree.tree.find((entry) => entry.path === path);
          if (!entry) continue;
          if (
            entry.type !== "blob" ||
            !["100644", "100755"].includes(entry.mode) ||
            (entry.size ?? 0) > SEO_FILE_BYTES_MAX
          )
            throw new DeliveryError("provider");
          const blob = await get(auth, `${prefix}/git/blobs/${entry.sha}`, BlobSchema);
          const content = Buffer.from(blob.content.replace(/\s/g, ""), "base64").toString("utf8");
          if (
            Buffer.byteLength(content) > SEO_FILE_BYTES_MAX ||
            content.includes("\u0000") ||
            content.includes("\ufffd")
          )
            throw new DeliveryError("provider");
          files.push({ path, content });
        }
        const available = tree.tree
          .filter(
            (entry) =>
              entry.type === "blob" &&
              ["100644", "100755"].includes(entry.mode) &&
              SeoPathSchema.safeParse(entry.path).success,
          )
          .map((entry) => entry.path);
        return {
          sourceSha: commit.sha,
          paths: available.slice(0, 2000),
          truncated: tree.truncated === true || available.length > 2000,
          files,
        };
      });
    },
    async commitFiles({ connection, repoId, base, expectedBaseSha, branch, message, files }) {
      safeBranch(base);
      safeBranch(branch);
      safeFiles(files);
      if (
        base === branch ||
        !SHA.safeParse(expectedBaseSha).success ||
        !message ||
        message.length > 1000
      )
        throw new DeliveryError("provider");
      return repository(connection, repoId, "write", async (auth, target) => {
        if (branch === target.default_branch) throw new DeliveryError("provider");
        const prefix = `/repos/${target.full_name}`;
        const baseSha = await readRef(auth, prefix, base);
        const baseCommit = await get(
          auth,
          `${prefix}/git/commits/${expectedBaseSha}`,
          CommitSchema,
        );
        const sourceTree = await get(
          auth,
          `${prefix}/git/trees/${baseCommit.tree.sha}?recursive=1`,
          TreeSchema,
        );
        if (sourceTree.truncated) throw new DeliveryError("provider");
        const treeEntries = [];
        for (const file of files) {
          const existing = sourceTree.tree.find((entry) => entry.path === file.path);
          if (
            existing &&
            (existing.type !== "blob" || !["100644", "100755"].includes(existing.mode))
          )
            throw new DeliveryError("provider");
          const parents = file.path.split("/").slice(0, -1);
          for (let index = 1; index <= parents.length; index++) {
            const parent = sourceTree.tree.find(
              (entry) => entry.path === parents.slice(0, index).join("/"),
            );
            if (parent && parent.type !== "tree") throw new DeliveryError("provider");
          }
          const blob = await post(
            auth,
            `${prefix}/git/blobs`,
            { content: file.content, encoding: "utf-8" },
            z.object({ sha: SHA }),
          );
          treeEntries.push({
            path: file.path,
            mode: existing?.mode ?? "100644",
            type: "blob",
            sha: blob.sha,
          });
        }
        const tree = await post(
          auth,
          `${prefix}/git/trees`,
          { base_tree: baseCommit.tree.sha, tree: treeEntries },
          z.object({ sha: SHA }),
        );
        const verifyExisting = async (sha: string) => {
          const existing = await get(auth, `${prefix}/git/commits/${sha}`, CommitSchema);
          if (
            existing.tree.sha !== tree.sha ||
            existing.parents.length !== 1 ||
            existing.parents[0]?.sha !== expectedBaseSha ||
            existing.message !== message
          )
            throw new DeliveryError("provider");
          return { headSha: sha };
        };
        const existing = await readRef(auth, prefix, branch);
        if (existing) return verifyExisting(existing);
        if (baseSha !== expectedBaseSha) throw new DeliveryError("provider");
        const commit = await post(
          auth,
          `${prefix}/git/commits`,
          { message, tree: tree.sha, parents: [expectedBaseSha] },
          z.object({ sha: SHA }),
        );
        if ((await readRef(auth, prefix, base)) !== expectedBaseSha)
          throw new DeliveryError("provider");
        const result = await providerFetch(fetcher, {
          method: "POST",
          url: `${GITHUB_API_ORIGIN}${prefix}/git/refs`,
          headers: auth,
          body: { ref: `refs/heads/${branch}`, sha: commit.sha },
        });
        if (result.status === 422) {
          const raced = await readRef(auth, prefix, branch);
          if (!raced) throw new DeliveryError("provider");
          return verifyExisting(raced);
        }
        expectOk(result);
        return { headSha: commit.sha };
      });
    },
    async inspectPullRequest(connection, repoId, number) {
      if (!Number.isInteger(number) || number < 1) throw new DeliveryError("provider");
      return repository(connection, repoId, "read", async (auth, target) => {
        const prefix = `/repos/${target.full_name}`;
        const pull = await get(auth, `${prefix}/pulls/${number}`, PullSchema);
        let checks: RepoPullInspection["checks"] = "unavailable";
        try {
          const runs = await get(
            auth,
            `${prefix}/commits/${pull.head.sha}/check-runs?per_page=100`,
            z.object({
              total_count: z.number(),
              check_runs: z.array(
                z.object({ status: z.string(), conclusion: z.string().nullable() }),
              ),
            }),
          );
          const statuses = await get(
            auth,
            `${prefix}/commits/${pull.head.sha}/status`,
            z.object({ state: z.string(), total_count: z.number() }),
          );
          if (
            runs.check_runs.some(
              (run) =>
                run.status === "completed" &&
                !["success", "neutral", "skipped"].includes(run.conclusion ?? ""),
            ) ||
            ["failure", "error"].includes(statuses.state)
          )
            checks = "failed";
          else if (
            runs.total_count > runs.check_runs.length ||
            runs.check_runs.some((run) => run.status !== "completed") ||
            (statuses.total_count > 0 && statuses.state !== "success")
          )
            checks = "pending";
          else if (runs.total_count + statuses.total_count > 0) checks = "passed";
          else checks = "pending";
        } catch {
          /* Missing read permissions remain explicitly unavailable. */
        }
        const mergeSha = pull.merged_at ? (pull.merge_commit_sha ?? null) : null;
        let deployment: RepoPullInspection["deployment"] = null;
        if (mergeSha) {
          try {
            const deployments = await get(
              auth,
              `${prefix}/deployments?sha=${mergeSha}&environment=production&per_page=5`,
              z
                .array(
                  z.object({
                    id: z.number().int().positive(),
                    sha: SHA,
                    environment: z.string(),
                    production_environment: z.boolean().optional(),
                  }),
                )
                .max(5),
            );
            for (const candidate of deployments) {
              if (
                candidate.sha !== mergeSha ||
                candidate.environment !== "production" ||
                candidate.production_environment === false
              )
                continue;
              const states = await get(
                auth,
                `${prefix}/deployments/${candidate.id}/statuses?per_page=1`,
                z
                  .array(z.object({ state: z.string(), environment_url: z.string().optional() }))
                  .max(1),
              );
              const latest = states[0];
              if (
                latest?.state === "success" &&
                latest.environment_url &&
                /^https:\/\//.test(latest.environment_url)
              ) {
                deployment = { sha: mergeSha, url: latest.environment_url };
                break;
              }
            }
          } catch {
            /* No confirmed deployment proof. */
          }
        }
        return {
          state: pull.merged_at ? "merged" : pull.state,
          headSha: pull.head.sha,
          mergeSha,
          checks,
          deployment,
        };
      });
    },
  };
  async function listRepositories(connection: SecretRef, access: "read" | "write") {
    const auth = await headers(connection);
    const allowed = options.allowedRepositories ? new Set(await options.allowedRepositories(connection, access)) : null;
    const result = [];
    for (let page = 1; page <= 5; page++) {
      const batch = await get(auth, `/installation/repositories?per_page=100&page=${page}`, ReposSchema);
      result.push(...batch.repositories.filter((entry) => !allowed || allowed.has(String(entry.id))).map((entry) => ({id:String(entry.id),fullName:entry.full_name,defaultBranch:entry.default_branch})));
      if (batch.repositories.length < 100) break;
    }
    return result;
  }
  const provider: RepoProvider = {
    provider: "github_app",
    seo,
    coding: createGitHubCodingProvider({repository,get,post,readRef,list:listRepositories}),
    installUrl(state) {
      return `https://github.com/apps/${encodeURIComponent(options.appSlug)}/installations/new?state=${encodeURIComponent(state)}`;
    },
    listRepos: (connection) => listRepositories(connection, "write"),
    async cloneCredential() {
      throw new DeliveryError("provider");
    },
    async pushFiles(input) {
      safeFiles(input.files);
      safeBranch(input.branch);
      const base =
        input.base ??
        (await provider.listRepos(input.connection)).find((repo) => repo.id === input.repoId)
          ?.defaultBranch;
      if (!base) throw new DeliveryError("auth");
      const source = await seo.readSource({
        connection: input.connection,
        repoId: input.repoId,
        ref: base,
        paths: [],
      });
      return seo.commitFiles({ ...input, base, expectedBaseSha: source.sourceSha });
    },
    async openPullRequest({
      connection,
      repoId,
      head,
      base,
      title,
      body,
      draft,
      expectedBaseSha,
      expectedHeadSha,
    }) {
      safeBranch(head);
      safeBranch(base);
      if (head === base) throw new DeliveryError("provider");
      return repository(connection, repoId, "write", async (auth, target) => {
        if (head === target.default_branch) throw new DeliveryError("provider");
        const prefix = `/repos/${target.full_name}`;
        const owner = target.full_name.split("/")[0] ?? "";
        const query = new URLSearchParams({
          head: `${owner}:${head}`,
          base,
          state: "all",
          per_page: "10",
        });
        const existing = await get(auth, `${prefix}/pulls?${query}`, z.array(PullSchema).max(10));
        if (
          !existing[0] &&
          expectedBaseSha &&
          (await readRef(auth, prefix, base)) !== expectedBaseSha
        )
          throw new DeliveryError("provider");
        if (expectedHeadSha && (await readRef(auth, prefix, head)) !== expectedHeadSha)
          throw new DeliveryError("provider");
        const pull =
          existing[0] ??
          (await post(
            auth,
            `${prefix}/pulls`,
            { title, head, base, body, draft: draft ?? true },
            PullSchema,
          ));
        if (
          pull.state !== "open" ||
          (expectedHeadSha && pull.head.sha !== expectedHeadSha) ||
          (pull.head.ref && pull.head.ref !== head) ||
          (pull.base && pull.base.ref !== base)
        )
          throw new DeliveryError("provider");
        return { number: pull.number, headSha: pull.head.sha, fullName: target.full_name };
      });
    },
    async pullRequestState(connection, repoId, number) {
      return (await seo.inspectPullRequest(connection, repoId, number)).state;
    },
    async label(connection) {
      const result = await get(
        await headers(connection),
        "/installation/repositories?per_page=1",
        ReposSchema,
      );
      return result.repositories[0]?.full_name.split("/")[0] ?? null;
    },
  };
  return provider;
}
