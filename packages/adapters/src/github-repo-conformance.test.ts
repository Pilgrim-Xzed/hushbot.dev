import { createHash } from "node:crypto";
import { createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import { createGitHubRepoProvider, GITHUB_API_VERSION } from "./github-repo.js";
import {
  createStubFetch,
  expectFailure,
  repoProviderConformance,
  storeConnection,
  stubSimulation,
} from "./publisher-conformance.js";

const SECRET = "fictional-installation-token";
const API = "https://api.github.com";
const REPO = { id: 42, full_name: "example/site", default_branch: "main" };
const BASE = "a".repeat(40),
  EMPTY = "e".repeat(40);
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 40);
interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
}
interface Commit {
  sha: string;
  tree: { sha: string };
  parents: { sha: string }[];
  message: string;
}
interface Pull {
  number: number;
  head: { sha: string; ref: string };
  base: { ref: string };
  state: "open" | "closed";
  merged_at: string | null;
  merge_commit_sha: string | null;
  draft: boolean;
}
async function make() {
  const vault = createMemoryVault();
  const blob = { accessToken: SECRET, expiresAt: "2026-01-02T01:00:00.000Z", target: "77" };
  const connection = await storeConnection(vault, blob);
  const refs = new Map<string, string>([["main", BASE]]),
    trees = new Map<string, TreeEntry[]>([[EMPTY, []]]),
    blobs = new Map<string, string>(),
    commits = new Map<string, Commit>([
      [BASE, { sha: BASE, tree: { sha: EMPTY }, parents: [], message: "Initial" }],
    ]),
    pulls: Pull[] = [];
  let failBranchCreate = false;
  const stub = createStubFetch((call) => {
    if (call.url.origin !== API) return undefined;
    const path = call.url.pathname;
    const prefix = `/repos/${REPO.full_name}`;
    if (call.method === "GET" && path === "/installation/repositories")
      return { json: { total_count: 1, repositories: [REPO] } };
    if (call.method === "GET" && path === `/repositories/${REPO.id}`) return { json: REPO };
    if (
      call.method === "GET" &&
      path.startsWith(`${prefix}/commits/`) &&
      !/\/(?:status|check-runs)$/.test(path)
    ) {
      const ref = decodeURIComponent(path.slice(`${prefix}/commits/`.length));
      const commit = commits.get(refs.get(ref) ?? ref);
      return commit
        ? { json: { sha: commit.sha, commit: { tree: commit.tree } } }
        : { status: 404, json: {} };
    }
    if (call.method === "GET" && path.startsWith(`${prefix}/git/ref/heads/`)) {
      const branch = decodeURIComponent(path.slice(`${prefix}/git/ref/heads/`.length));
      const sha = refs.get(branch);
      return sha ? { json: { object: { sha } } } : { status: 404, json: {} };
    }
    if (call.method === "GET" && path.startsWith(`${prefix}/git/commits/`)) {
      const commit = commits.get(path.split("/").at(-1)!);
      return commit ? { json: commit } : { status: 404, json: {} };
    }
    if (call.method === "GET" && path.startsWith(`${prefix}/git/trees/`)) {
      const sha = path.split("/").at(-1)!;
      return { json: { sha, truncated: false, tree: trees.get(sha) ?? [] } };
    }
    if (call.method === "GET" && path.startsWith(`${prefix}/git/blobs/`)) {
      const content = blobs.get(path.split("/").at(-1)!) ?? "";
      return {
        json: {
          content: Buffer.from(content).toString("base64"),
          encoding: "base64",
          size: Buffer.byteLength(content),
        },
      };
    }
    if (call.method === "POST" && path === `${prefix}/git/blobs`) {
      const { content } = call.json as { content: string };
      const bytes = Buffer.from(content, "utf8");
      const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
      blobs.set(sha, content);
      return { status: 201, json: { sha } };
    }
    if (call.method === "POST" && path === `${prefix}/git/trees`) {
      const body = call.json as { base_tree: string; tree: TreeEntry[] };
      const entries = new Map(
        (trees.get(body.base_tree) ?? []).map((entry) => [entry.path, entry]),
      );
      for (const entry of body.tree) entries.set(entry.path, entry);
      const tree = [...entries.values()];
      const sha = hash(tree);
      trees.set(sha, tree);
      return { status: 201, json: { sha } };
    }
    if (call.method === "POST" && path === `${prefix}/git/commits`) {
      const body = call.json as { tree: string; parents: string[]; message: string };
      const sha = hash(body);
      commits.set(sha, {
        sha,
        tree: { sha: body.tree },
        parents: body.parents.map((value) => ({ sha: value })),
        message: body.message,
      });
      return { status: 201, json: { sha } };
    }
    if (call.method === "POST" && path === `${prefix}/git/refs`) {
      const body = call.json as { ref: string; sha: string };
      const branch = body.ref.slice(11);
      if (refs.has(branch)) return { status: 422, json: {} };
      if (failBranchCreate) {
        failBranchCreate = false;
        return { status: 500, json: {} };
      }
      refs.set(branch, body.sha);
      return { status: 201, json: { object: { sha: body.sha } } };
    }
    if (call.method === "GET" && path === `${prefix}/pulls`) {
      const head = call.url.searchParams.get("head")?.split(":")[1];
      return {
        json: pulls.filter(
          (pull) => pull.head.ref === head && pull.base.ref === call.url.searchParams.get("base"),
        ),
      };
    }
    if (call.method === "POST" && path === `${prefix}/pulls`) {
      const body = call.json as { head: string; base: string; draft: boolean };
      const pull: Pull = {
        number: pulls.length + 1,
        head: { ref: body.head, sha: refs.get(body.head)! },
        base: { ref: body.base },
        state: "open",
        merged_at: null,
        merge_commit_sha: null,
        draft: body.draft,
      };
      pulls.push(pull);
      return { status: 201, json: pull };
    }
    if (call.method === "GET" && /\/pulls\/\d+$/.test(path)) {
      const pull = pulls.find((entry) => entry.number === Number(path.split("/").at(-1)));
      return pull ? { json: pull } : { status: 404, json: {} };
    }
    if (path.endsWith("/check-runs")) return { json: { total_count: 0, check_runs: [] } };
    if (path.endsWith("/status")) return { json: { total_count: 0, state: "pending" } };
    if (path.endsWith("/deployments")) return { json: [] };
    return undefined;
  });
  const publisher = createGitHubRepoProvider({ vault, appSlug: "hush-test", fetch: stub.fetch });
  return {
    publisher,
    connection,
    secret: SECRET,
    stub,
    refs,
    trees,
    blobs,
    commits,
    pulls,
    vault,
    failBranch: () => {
      failBranchCreate = true;
    },
    writes: () =>
      stub.calls.filter((call) => call.method === "POST" && call.url.pathname.endsWith("/pulls"))
        .length,
    simulate: stubSimulation(stub, new Set()),
    refresh: () => storeConnection(vault, blob),
  };
}
repoProviderConformance("github", make);
const patch = (connection: { id: string }) => ({
  connection,
  repoId: "42",
  base: "main",
  expectedBaseSha: BASE,
  branch: "hush/fix",
  message: "Fix title",
  files: [
    { path: "index.html", content: "<title>Example</title>" },
    { path: "sitemap.xml", content: "<urlset/>" },
  ],
});
describe("GitHub atomic SEO changes", () => {
  it("creates all files in one commit and never updates the base reference", async () => {
    const t = await make();
    const result = await t.publisher.seo!.commitFiles(patch(t.connection));
    expect(t.refs.get("main")).toBe(BASE);
    expect(t.refs.get("hush/fix")).toBe(result.headSha);
    const commit = t.commits.get(result.headSha)!;
    expect(t.trees.get(commit.tree.sha)).toHaveLength(2);
    expect(
      t.stub.calls.filter(
        (call) => call.url.pathname.endsWith("/git/commits") && call.method === "POST",
      ),
    ).toHaveLength(1);
    expect(t.stub.calls.some((call) => call.method === "PUT" || call.method === "PATCH")).toBe(
      false,
    );
    expect(t.stub.calls[0]?.headers.get("x-github-api-version")).toBe(GITHUB_API_VERSION);
  });
  it("recovers an identical branch after restart without adding commits", async () => {
    const t = await make();
    const first = await t.publisher.seo!.commitFiles(patch(t.connection));
    const restarted = createGitHubRepoProvider({
      vault: t.vault,
      appSlug: "hush-test",
      fetch: t.stub.fetch,
    });
    expect(await restarted.seo!.commitFiles(patch(t.connection))).toEqual(first);
    expect(t.commits.size).toBe(2);
  });
  it("never writes a partially completed branch if branch creation fails", async () => {
    const t = await make();
    t.failBranch();
    await expect(t.publisher.seo!.commitFiles(patch(t.connection))).rejects.toThrow();
    expect(t.refs.has("hush/fix")).toBe(false);
    expect(t.refs.get("main")).toBe(BASE);
  });
  it.each(["main", "../main", "foo.lock", "a//b"])(
    "rejects unsafe target branch %s",
    async (branch) => {
      const t = await make();
      await expect(
        t.publisher.seo!.commitFiles({ ...patch(t.connection), branch }),
      ).rejects.toThrow();
      expect(t.refs.get("main")).toBe(BASE);
    },
  );
  it("rejects stale source and unrelated existing branch", async () => {
    const t = await make();
    await expect(
      t.publisher.seo!.commitFiles({ ...patch(t.connection), expectedBaseSha: "f".repeat(40) }),
    ).rejects.toThrow();
    t.refs.set("hush/fix", BASE);
    await expect(t.publisher.seo!.commitFiles(patch(t.connection))).rejects.toThrow();
    expect(t.refs.get("hush/fix")).toBe(BASE);
  });
  it("rejects symlink edits and paths through symlink parents", async () => {
    const t = await make();
    t.trees.set(EMPTY, [{ path: "index.html", mode: "120000", type: "blob", sha: "d".repeat(40) }]);
    await expect(t.publisher.seo!.commitFiles(patch(t.connection))).rejects.toThrow();
    t.trees.set(EMPTY, [{ path: "docs", mode: "120000", type: "blob", sha: "d".repeat(40) }]);
    await expect(
      t.publisher.seo!.commitFiles({
        ...patch(t.connection),
        files: [{ path: "docs/page.html", content: "x" }],
      }),
    ).rejects.toThrow();
  });
  it("reads text at a pinned commit without accepting symlinks", async () => {
    const t = await make();
    const pushed = await t.publisher.seo!.commitFiles(patch(t.connection));
    const source = await t.publisher.seo!.readSource({
      connection: t.connection,
      repoId: "42",
      ref: pushed.headSha,
      paths: ["index.html"],
    });
    expect(source.sourceSha).toBe(pushed.headSha);
    expect(source.files).toEqual([{ path: "index.html", content: "<title>Example</title>" }]);
  });
  it("opens a draft once and does not manufacture a replacement for a closed PR", async () => {
    const t = await make();
    await t.publisher.seo!.commitFiles(patch(t.connection));
    const input = {
      connection: t.connection,
      repoId: "42",
      head: "hush/fix",
      base: "main",
      title: "Fix",
      body: "Review",
      idempotencyKey: "one",
      draft: true,
    };
    await t.publisher.openPullRequest(input);
    expect(t.pulls[0]?.draft).toBe(true);
    await t.publisher.openPullRequest(input);
    expect(t.pulls).toHaveLength(1);
    t.pulls[0]!.state = "closed";
    await expect(t.publisher.openPullRequest(input)).rejects.toThrow();
  });
  it("recovers a merged receipt read-only after the branch is deleted and base advances", async () => {
    const t = await make();
    const pushed = await t.publisher.seo!.commitFiles(patch(t.connection));
    await t.publisher.openPullRequest({
      connection: t.connection,
      repoId: "42",
      head: "hush/fix",
      base: "main",
      title: "Fix title",
      body: "Review",
      idempotencyKey: "one",
    });
    t.pulls[0]!.state = "closed";
    t.pulls[0]!.merged_at = "2026-10-13T12:00:00Z";
    t.refs.delete("hush/fix");
    t.refs.set("main", pushed.headSha);
    const before = t.stub.calls.length;
    expect(await t.publisher.seo!.recoverPullRequest!(patch(t.connection))).toEqual({
      number: 1,
      headSha: pushed.headSha,
      fullName: REPO.full_name,
    });
    expect(t.stub.calls.slice(before).every((call) => call.method === "GET")).toBe(true);
    await expect(
      t.publisher.seo!.recoverPullRequest!({
        ...patch(t.connection),
        files: [{ path: "index.html", content: "different" }],
      }),
    ).rejects.toThrow();
  });
  it("does not claim checks passed when none ran", async () => {
    const t = await make();
    await t.publisher.seo!.commitFiles(patch(t.connection));
    await t.publisher.openPullRequest({
      connection: t.connection,
      repoId: "42",
      head: "hush/fix",
      base: "main",
      title: "Fix",
      body: "Review",
      idempotencyKey: "one",
    });
    expect((await t.publisher.seo!.inspectPullRequest(t.connection, "42", 1)).checks).toBe(
      "pending",
    );
  });
  it("scopes each repo operation and never hands a clone token to callers", async () => {
    const t = await make();
    const calls: string[] = [];
    const scoped = createGitHubRepoProvider({
      vault: t.vault,
      appSlug: "hush-test",
      fetch: t.stub.fetch,
      async withRepositoryToken(connection, repo, mode, work) {
        calls.push(`${repo}:${mode}`);
        return work(connection);
      },
    });
    await scoped.seo!.readSource({
      connection: t.connection,
      repoId: "42",
      ref: "main",
      paths: [],
    });
    await scoped.seo!.commitFiles(patch(t.connection));
    expect(calls).toEqual(["42:read", "42:write"]);
    await expectFailure(scoped.cloneCredential(t.connection, "42"), "provider", SECRET);
  });
});
