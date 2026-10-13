import type { DeliveryFailure } from "@hush/contracts";
import type { RepoFile, RepoProvider, RepoSummary, SecretRef, SecretVault } from "@hush/core";
import { DeliveryError, readConnectionToken } from "@hush/core";
import { createReceipts, sha256Hex } from "./publisher-http.js";

/**
 * In-memory code host for tests and the development "fake" provider: one
 * repository, branches that remember their files, pull requests numbered in
 * order. It reads the vault like a real adapter.
 */
export const FAKE_REPO: RepoSummary = { id: "1", fullName: "fake/site", defaultBranch: "main" };
const CREDENTIAL_TTL_MS = 3_600_000;

export interface FakePullRequest {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  headSha: string;
  state: "open" | "merged" | "closed";
}

export interface FakeRepoProvider extends RepoProvider {
  readonly provider: "fake";
  inspect(): { branches: Map<string, RepoFile[]>; pullRequests: FakePullRequest[] };
  setPullRequestState(number: number, state: FakePullRequest["state"]): void;
  failNext(reason: DeliveryFailure): void;
}

export function createFakeRepoProvider(options: {
  vault: SecretVault;
  now?: () => Date;
}): FakeRepoProvider {
  const now = options.now ?? (() => new Date());
  const branches = new Map<string, RepoFile[]>([[FAKE_REPO.defaultBranch, []]]);
  const pullRequests: FakePullRequest[] = [];
  const receipts = createReceipts<{ number: number; headSha: string; fullName: string }>();
  let pendingFailure: DeliveryFailure | null = null;
  async function call(connection: SecretRef): Promise<void> {
    await readConnectionToken(options.vault, connection);
    if (pendingFailure) {
      const reason = pendingFailure;
      pendingFailure = null;
      throw new DeliveryError(reason);
    }
  }
  function requireRepo(repoId: string): void {
    if (repoId !== FAKE_REPO.id) throw new DeliveryError("provider");
  }
  const branchSha = (branch: string) => sha256Hex(JSON.stringify(branches.get(branch) ?? []));
  return {
    provider: "fake",
    installUrl(state) {
      return `https://fake.invalid/install?state=${encodeURIComponent(state)}`;
    },
    async listRepos(connection) {
      await call(connection);
      return [FAKE_REPO];
    },
    async cloneCredential(connection, repoId) {
      await call(connection);
      requireRepo(repoId);
      return { credential: connection, expiresAt: new Date(now().getTime() + CREDENTIAL_TTL_MS) };
    },
    async pushFiles({ connection, repoId, base, branch, files }) {
      await call(connection);
      requireRepo(repoId);
      const from = branches.get(base ?? FAKE_REPO.defaultBranch);
      if (!from) throw new DeliveryError("provider");
      const merged = new Map(from.map((file) => [file.path, file]));
      for (const file of files) merged.set(file.path, file);
      branches.set(branch, [...merged.values()]);
      return { headSha: branchSha(branch) };
    },
    async openPullRequest({ connection, repoId, head, base, title, body, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      await call(connection);
      requireRepo(repoId);
      if (!branches.has(head)) throw new DeliveryError("provider");
      const existing = pullRequests.find((pr) => pr.head === head && pr.state === "open");
      const pr: FakePullRequest = existing ?? {
        number: pullRequests.length + 1,
        head,
        base,
        title,
        body,
        headSha: branchSha(head),
        state: "open",
      };
      if (!existing) pullRequests.push(pr);
      const receipt = { number: pr.number, headSha: pr.headSha, fullName: FAKE_REPO.fullName };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async pullRequestState(connection, repoId, number) {
      await call(connection);
      requireRepo(repoId);
      const pr = pullRequests.find((entry) => entry.number === number);
      if (!pr) throw new DeliveryError("provider");
      return pr.state;
    },
    async label(connection) {
      await call(connection);
      return FAKE_REPO.fullName.split("/")[0] ?? null;
    },
    inspect() {
      return { branches, pullRequests };
    },
    setPullRequestState(number, state) {
      const pr = pullRequests.find((entry) => entry.number === number);
      if (pr) pr.state = state;
    },
    failNext(reason) {
      pendingFailure = reason;
    },
  };
}
