import { createHash } from "node:crypto";
import type { CodingFile, CodingRepository } from "@hush/contracts";
import { CODING_FILE_BYTES_MAX, CODING_FILES_MAX, CODING_PATCH_FILES_MAX, CODING_SOURCE_BYTES_MAX, CodingBranchSchema, CodingFileChangeSchema, CodingPathSchema, CodingShaSchema } from "@hush/contracts";
import type { CodingRepoProvider, SecretRef } from "@hush/core";
import { codingPatchDigest, DeliveryError } from "@hush/core";
import * as z from "zod";

interface Target { id: number; full_name: string; default_branch: string }
interface Client {
  repository<T>(connection: SecretRef, repoId: string, mode: "read" | "write", work: (auth: Record<string, string>, target: Target) => Promise<T>): Promise<T>;
  get<T>(auth: Record<string, string>, path: string, schema: z.ZodType<T>): Promise<T>;
  post<T>(auth: Record<string, string>, path: string, body: unknown, schema: z.ZodType<T>): Promise<T>;
  readRef(auth: Record<string, string>, prefix: string, branch: string): Promise<string | null>;
  list(connection: SecretRef, mode: "read" | "write"): Promise<CodingRepository[]>;
}
const Sha = CodingShaSchema;
const Commit = z.object({ sha: Sha, tree: z.object({ sha: Sha }), parents: z.array(z.object({ sha: Sha })), message: z.string() });
const Tree = z.object({ sha: Sha, truncated: z.boolean().optional(), tree: z.array(z.object({ path: z.string(), mode: z.string(), type: z.string(), sha: Sha, size: z.number().optional() })).max(20_000) });
const Blob = z.object({ encoding: z.literal("base64"), content: z.string().max(CODING_FILE_BYTES_MAX * 2), size: z.number().int().max(CODING_FILE_BYTES_MAX) });
const Pull = z.object({ number: z.number().int().positive(), state: z.enum(["open", "closed"]), head: z.object({ sha: Sha, ref: z.string() }), base: z.object({ sha: Sha, ref: z.string() }) });
type Entry = z.infer<typeof Tree>["tree"][number];
const fail = (): never => { throw new DeliveryError("provider"); };
const regular = (entry: Entry) => entry.type === "blob" && ["100644", "100755"].includes(entry.mode);
const blobSha = (text: string) => { const bytes = Buffer.from(text); return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"); };
const excluded = (path: string) => !CodingPathSchema.safeParse(path).success;

/** Trusted code-host operations. No GitHub token is exported into the coding workspace. */
export function createGitHubCodingProvider(client: Client): CodingRepoProvider {
  const { get, post, readRef, repository } = client;
  async function treeAt(auth: Record<string, string>, prefix: string, sha: string) {
    const commit = await get(auth, `${prefix}/git/commits/${sha}`, Commit);
    const tree = await get(auth, `${prefix}/git/trees/${commit.tree.sha}?recursive=1`, Tree);
    if (tree.truncated) fail();
    return { commit, entries: tree.tree };
  }
  async function textAt(auth: Record<string, string>, prefix: string, entry: Entry): Promise<string | null> {
    if (!regular(entry) || (entry.size ?? 0) > CODING_FILE_BYTES_MAX) return null;
    const blob = await get(auth, `${prefix}/git/blobs/${entry.sha}`, Blob);
    const bytes = Buffer.from(blob.content.replace(/\s/g, ""), "base64");
    if (bytes.length !== blob.size || bytes.length > CODING_FILE_BYTES_MAX || bytes.includes(0)) return null;
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
  }
  return {
    listRepositories: client.list,
    async source({ connection, repoId, baseBranch, pullRequestNumber }) {
      if (!CodingBranchSchema.safeParse(baseBranch).success) fail();
      return repository(connection, repoId, "read", async (auth, target) => {
        const prefix = `/repos/${target.full_name}`;
        const base = await readRef(auth, prefix, baseBranch);
        if (!base) return fail();
        let sourceSha = base;
        let review = null;
        if (pullRequestNumber !== undefined) {
          if (!Number.isSafeInteger(pullRequestNumber) || pullRequestNumber < 1) fail();
          const pull = await get(auth, `${prefix}/pulls/${pullRequestNumber}`, Pull);
          if (pull.state !== "open" || pull.base.ref !== baseBranch) fail();
          const comparison = await get(auth, `${prefix}/compare/${pull.base.sha}...${pull.head.sha}`, z.object({ merge_base_commit: z.object({ sha: Sha }) }));
          sourceSha = pull.head.sha;
          review = { number: pull.number, baseSha: pull.base.sha, headSha: pull.head.sha, mergeBaseSha: comparison.merge_base_commit.sha };
        }
        const { entries } = await treeAt(auth, prefix, sourceSha);
        const eligible = entries.filter((entry) => entry.type !== "tree" && !excluded(entry.path));
        if (eligible.length > CODING_FILES_MAX) fail();
        const files: CodingFile[] = [];
        let bytes = 0;
        let omitted = entries.filter((entry) => entry.type !== "tree" && excluded(entry.path)).length;
        for (const entry of eligible) {
          const content = await textAt(auth, prefix, entry);
          if (content === null) { omitted++; continue; }
          bytes += Buffer.byteLength(content);
          if (bytes > CODING_SOURCE_BYTES_MAX) fail();
          files.push({ path: entry.path, content, mode: entry.mode === "100755" ? "100755" : "100644" });
        }
        const reviewFiles: { path: string; before: string | null; after: string | null }[] = [];
        if (review) {
          const before = (await treeAt(auth, prefix, review.mergeBaseSha)).entries;
          const old = new Map(before.filter((entry) => entry.type !== "tree").map((entry) => [entry.path, entry]));
          const current = new Map(entries.filter((entry) => entry.type !== "tree").map((entry) => [entry.path, entry]));
          const changed = [...new Set([...old.keys(), ...current.keys()])].filter((path) => !excluded(path) && old.get(path)?.sha !== current.get(path)?.sha);
          if (changed.length > 100) fail();
          for (const path of changed) {
            const previous = old.get(path);
            const next = current.get(path);
            const beforeText = previous ? await textAt(auth, prefix, previous) : null;
            const afterText = next ? files.find((file) => file.path === path)?.content ?? null : null;
            if ((previous && beforeText === null) || (next && afterText === null)) { omitted++; continue; }
            reviewFiles.push({ path, before: beforeText, after: afterText });
          }
        }
        return { sourceSha, files, review, reviewFiles, limitations: omitted ? [`${omitted} binary, excluded, oversized, or special files were not included. Checks may require files outside this bounded source snapshot.`] : [] };
      });
    },
    async assertCurrent({ connection, repoId, baseBranch, source }) {
      return repository(connection, repoId, "read", async (auth, target) => {
        const prefix = `/repos/${target.full_name}`;
        if (source.review) {
          const pull = await get(auth, `${prefix}/pulls/${source.review.number}`, Pull);
          if (pull.state !== "open" || pull.base.ref !== baseBranch || pull.base.sha !== source.review.baseSha || pull.head.sha !== source.review.headSha) fail();
        } else if (await readRef(auth, prefix, baseBranch) !== source.sourceSha) fail();
      });
    },
    async deliver(input) {
      const { connection, repoId, baseBranch, sourceSha, taskId, title, summary, patchDigest } = input;
      const files = z.array(CodingFileChangeSchema).min(1).max(CODING_PATCH_FILES_MAX).parse(input.files);
      if (!CodingBranchSchema.safeParse(baseBranch).success || !Sha.safeParse(sourceSha).success ||
        !/^[a-zA-Z0-9-]{1,64}$/.test(taskId) || title.length > 160 || summary.length > 8000 ||
        files.reduce((sum, f) => sum + Buffer.byteLength(f.before ?? "") + Buffer.byteLength(f.after ?? ""), 0) > CODING_SOURCE_BYTES_MAX ||
        new Set(files.map((f) => f.path)).size !== files.length || codingPatchDigest(files) !== patchDigest) fail();
      return repository(connection, repoId, "write", async (auth, target) => {
        const prefix = `/repos/${target.full_name}`;
        const branch = `hush/code-${taskId}`;
        if (branch === baseBranch || branch === target.default_branch) fail();
        const message = `${title}\n\nHush task: ${taskId}\nPatch: ${patchDigest}`;
        const { commit: baseCommit, entries } = await treeAt(auth, prefix, sourceSha);
        const expected = new Map(entries.filter((entry) => entry.type !== "tree").map((entry) => [entry.path, { path: entry.path, type: entry.type, mode: entry.mode, sha: entry.sha }]));
        for (const file of files) {
          const old = entries.find((entry) => entry.path === file.path);
          if (old && !regular(old)) fail();
          if ((old ? await textAt(auth, prefix, old) : null) !== file.before || (file.before === null && file.after === null)) fail();
          const parts = file.path.split("/");
          for (let n = 1; n < parts.length; n++) {
            const parent = entries.find((entry) => entry.path === parts.slice(0, n).join("/"));
            if (parent && parent.type !== "tree") fail();
          }
          if (file.after === null) expected.delete(file.path);
          else expected.set(file.path, { path: file.path, type: "blob", mode: file.mode, sha: blobSha(file.after) });
        }
        const verify = async (sha: string) => {
          const actual = await treeAt(auth, prefix, sha);
          if (actual.commit.message !== message || actual.commit.parents.length !== 1 || actual.commit.parents[0]?.sha !== sourceSha) fail();
          const canonical = (items: {path:string;type:string;mode:string;sha:string}[]) => JSON.stringify(items.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
          if (canonical([...expected.values()]) !== canonical(actual.entries.filter((e) => e.type !== "tree").map(({path,type,mode,sha}) => ({path,type,mode,sha})))) fail();
        };
        const query = new URLSearchParams({ head: `${target.full_name.split("/")[0]}:${branch}`, base: baseBranch, state: "all", per_page: "100" });
        const existing = await get(auth, `${prefix}/pulls?${query}`, z.array(Pull).max(100));
        const recovered = existing.find((pull) => pull.head.ref === branch && pull.base.ref === baseBranch);
        if (recovered) {
          await verify(recovered.head.sha);
          return { number: recovered.number, url: `https://github.com/${target.full_name}/pull/${recovered.number}`, headSha: recovered.head.sha };
        }
        let head = await readRef(auth, prefix, branch);
        if (head) await verify(head);
        else {
          if (await readRef(auth, prefix, baseBranch) !== sourceSha) fail();
          const tree = [];
          for (const file of files) {
            const sha = file.after === null ? null : (await post(auth, `${prefix}/git/blobs`, { content: file.after, encoding: "utf-8" }, z.object({ sha: Sha }))).sha;
            tree.push({ path: file.path, type: "blob", mode: file.mode, sha });
          }
          const written = await post(auth, `${prefix}/git/trees`, { base_tree: baseCommit.tree.sha, tree }, z.object({ sha: Sha }));
          const commit = await post(auth, `${prefix}/git/commits`, { message, tree: written.sha, parents: [sourceSha] }, z.object({ sha: Sha }));
          if (await readRef(auth, prefix, baseBranch) !== sourceSha) fail();
          try { await post(auth, `${prefix}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha }, z.unknown()); }
          catch (error) { const raced = await readRef(auth, prefix, branch); if (!raced) throw error; await verify(raced); head = raced; }
          head ??= commit.sha;
        }
        if (await readRef(auth, prefix, baseBranch) !== sourceSha || await readRef(auth, prefix, branch) !== head) fail();
        const pull = await post(auth, `${prefix}/pulls`, { title, head: branch, base: baseBranch, body: `${summary}\n\nPatch digest: \`${patchDigest}\``, draft: true }, Pull);
        if (pull.head.sha !== head || pull.head.ref !== branch || pull.base.ref !== baseBranch) fail();
        return { number: pull.number, url: `https://github.com/${target.full_name}/pull/${pull.number}`, headSha: pull.head.sha };
      });
    },
  };
}
