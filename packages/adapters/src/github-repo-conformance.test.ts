import { createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import { createGitHubRepoProvider, GITHUB_API_VERSION } from "./github-repo.js";
import type { StubFetch } from "./publisher-conformance.js";
import {
  createStubFetch,
  expectFailure,
  repoProviderConformance,
  storeConnection,
  stubSimulation,
} from "./publisher-conformance.js";

const SECRET = "ghs_installationtoken0123456789";
const API = "https://api.github.com";
const REPO = { id: 42, full_name: "owner/site", default_branch: "main" };
const now = () => new Date("2026-01-02T00:00:00.000Z");

interface Pull {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  state: "open" | "closed";
  merged_at: string | null;
  headSha: string;
}

/** A tiny GitHub: one installation repo, refs, contents, pulls. */
async function make() {
  const vault = createMemoryVault();
  const blob = { accessToken: SECRET, expiresAt: "2026-01-02T01:00:00.000Z", target: "77" };
  const connection = await storeConnection(vault, blob);
  const refs = new Map<string, string>([["main", "basesha"]]);
  const files = new Map<string, { sha: string; content: string }>();
  const pulls: Pull[] = [];
  let commits = 0;
  const stub: StubFetch = createStubFetch((call) => {
    if (call.url.origin !== API) return undefined;
    const path = call.url.pathname;
    if (call.method === "GET" && path === "/installation/repositories") {
      return { json: { total_count: 1, repositories: [REPO] } };
    }
    if (call.method === "GET" && path === `/repositories/${REPO.id}`) return { json: REPO };
    const prefix = `/repos/${REPO.full_name}`;
    const ref = new RegExp(`^${prefix}/git/ref/heads/(.+)$`).exec(path);
    if (call.method === "GET" && ref) {
      const sha = refs.get(decodeURIComponent(ref[1] ?? ""));
      return sha
        ? { json: { ref: `refs/heads/${ref[1]}`, object: { sha } } }
        : { status: 404, json: {} };
    }
    if (call.method === "POST" && path === `${prefix}/git/refs`) {
      const body = call.json as { ref: string; sha: string };
      const name = body.ref.replace("refs/heads/", "");
      if (refs.has(name)) return { status: 422, json: { message: "Reference already exists" } };
      refs.set(name, body.sha);
      return { status: 201, json: { ref: body.ref, object: { sha: body.sha } } };
    }
    const contents = new RegExp(`^${prefix}/contents/(.+)$`).exec(path);
    if (contents) {
      const branch =
        call.url.searchParams.get("ref") ?? (call.json as { branch?: string })?.branch ?? "";
      const key = `${branch}:${contents[1]}`;
      if (call.method === "GET") {
        const file = files.get(key);
        return file ? { json: { sha: file.sha, content: "" } } : { status: 404, json: {} };
      }
      if (call.method === "PUT") {
        const body = call.json as {
          message: string;
          content: string;
          branch: string;
          sha?: string;
        };
        const existing = files.get(key);
        if (existing && body.sha !== existing.sha) return { status: 409, json: {} };
        commits += 1;
        const sha = `commit${commits}`;
        files.set(key, { sha: `blob${commits}`, content: body.content });
        refs.set(body.branch, sha);
        return { status: existing ? 200 : 201, json: { commit: { sha } } };
      }
    }
    if (call.method === "GET" && path === `${prefix}/pulls`) {
      const head = call.url.searchParams.get("head")?.split(":")[1];
      const state = call.url.searchParams.get("state");
      return {
        json: pulls
          .filter((pr) => pr.head === head && (state === "all" || pr.state === state))
          .map((pr) => ({ ...pr, head: { sha: pr.headSha } })),
      };
    }
    if (call.method === "POST" && path === `${prefix}/pulls`) {
      const body = call.json as { title: string; head: string; base: string; body: string };
      const pull: Pull = {
        number: pulls.length + 1,
        ...body,
        state: "open",
        merged_at: null,
        headSha: refs.get(body.head) ?? "",
      };
      pulls.push(pull);
      return { status: 201, json: { ...pull, head: { sha: pull.headSha } } };
    }
    const one = new RegExp(`^${prefix}/pulls/(\\d+)$`).exec(path);
    if (call.method === "GET" && one) {
      const pull = pulls.find((pr) => pr.number === Number(one[1]));
      return pull ? { json: { ...pull, head: { sha: pull.headSha } } } : { status: 404, json: {} };
    }
    return undefined;
  });
  const publisher = createGitHubRepoProvider({
    vault,
    appSlug: "hush-dev",
    fetch: stub.fetch,
    now,
  });
  return {
    publisher,
    connection,
    secret: SECRET,
    stub,
    refs,
    files,
    pulls,
    writes: () =>
      stub.calls.filter((c) => c.method === "POST" && c.url.pathname.endsWith("/pulls")).length,
    simulate: stubSimulation(stub, new Set()),
    refresh: () => storeConnection(vault, blob),
  };
}

repoProviderConformance("github", make);

describe("github-repo", () => {
  it("names the app's install page", async () => {
    const { publisher } = await make();
    expect(publisher.installUrl("st ate")).toBe(
      "https://github.com/apps/hush-dev/installations/new?state=st%20ate",
    );
  });
  it("branches from the base, commits each file base64-encoded, and tolerates an existing branch", async () => {
    const target = await make();
    const first = await target.publisher.pushFiles({
      connection: target.connection,
      repoId: "42",
      branch: "hush/fix",
      message: "Fix",
      files: [
        { path: "docs/a.md", content: "# A\n" },
        { path: "b.txt", content: "b" },
      ],
    });
    expect(first.headSha).toBe("commit2");
    expect(target.refs.get("hush/fix")).toBe("commit2");
    const put = target.stub.calls.find((c) => c.method === "PUT");
    expect(put?.json).toEqual({
      message: "Fix",
      content: Buffer.from("# A\n").toString("base64"),
      branch: "hush/fix",
    });
    expect(put?.headers.get("accept")).toBe("application/vnd.github+json");
    expect(put?.headers.get("x-github-api-version")).toBe(GITHUB_API_VERSION);
    expect(put?.headers.get("user-agent")).toBe("hush");
    // A retry: the branch exists (422) and the file carries its current sha.
    const second = await target.publisher.pushFiles({
      connection: target.connection,
      repoId: "42",
      branch: "hush/fix",
      message: "Fix again",
      files: [{ path: "docs/a.md", content: "# A2\n" }],
    });
    expect(second.headSha).toBe("commit3");
    const retried = target.stub.calls.filter((c) => c.method === "PUT").at(-1);
    expect(retried?.json).toMatchObject({ sha: "blob1" });
  });
  it("refuses a file path that could leave the contents endpoint, before any call", async () => {
    const target = await make();
    for (const path of ["../secrets", "docs//a.md", "/etc/x", "./a", "a/..", ""]) {
      await expectFailure(
        target.publisher.pushFiles({
          connection: target.connection,
          repoId: "42",
          branch: "hush/fix",
          message: "m",
          files: [{ path, content: "x" }],
        }),
        "provider",
        SECRET,
      );
    }
    expect(target.stub.calls).toHaveLength(0);
  });
  it("reports merged and closed pull requests", async () => {
    const target = await make();
    await target.publisher.pushFiles({
      connection: target.connection,
      repoId: "42",
      branch: "hush/pr",
      message: "m",
      files: [{ path: "x", content: "x" }],
    });
    const pr = await target.publisher.openPullRequest({
      connection: target.connection,
      repoId: "42",
      head: "hush/pr",
      base: "main",
      title: "t",
      body: "b",
      idempotencyKey: "k",
    });
    expect(pr).toEqual({ number: 1, headSha: "commit1", fullName: "owner/site" });
    const created = target.stub.calls.find(
      (c) => c.method === "POST" && c.url.pathname.endsWith("/pulls"),
    );
    expect(created?.json).toEqual({ title: "t", head: "hush/pr", base: "main", body: "b" });
    const stored = target.pulls[0]!;
    stored.state = "closed";
    expect(await target.publisher.pullRequestState(target.connection, "42", 1)).toBe("closed");
    stored.merged_at = "2026-01-03T00:00:00.000Z";
    expect(await target.publisher.pullRequestState(target.connection, "42", 1)).toBe("merged");
  });
  it("hands the installation token's expiry with the clone credential and labels the owner", async () => {
    const target = await make();
    const credential = await target.publisher.cloneCredential(target.connection, "42");
    expect(credential).toEqual({
      credential: target.connection,
      expiresAt: new Date("2026-01-02T01:00:00.000Z"),
    });
    expect(await target.publisher.label(target.connection)).toBe("owner");
    await expectFailure(
      target.publisher.cloneCredential(target.connection, "nope"),
      "provider",
      SECRET,
    );
  });
});
