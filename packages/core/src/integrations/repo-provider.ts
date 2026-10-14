import type { CodingRepoProvider } from "./coding-repo-provider.js";
import type { SecretRef } from "../secret-vault.js";

export interface RepoSummary {
  id: string;
  fullName: string;
  defaultBranch: string;
}

export interface RepoFile {
  path: string;
  content: string;
}

/**
 * Opens pull requests on the owner's own repositories through a code host's
 * official API. Legacy clone credentials are opaque vault refs; a scoped
 * provider may refuse to issue one entirely. Every rejection is a DeliveryError.
 */
export interface RepoProvider {
  readonly provider: "github_app" | "fake";
  readonly seo?: RepoSeoProvider;
  readonly coding?: CodingRepoProvider;
  installUrl(state: string): string;
  listRepos(connection: SecretRef): Promise<RepoSummary[]>;
  cloneCredential(
    connection: SecretRef,
    repoId: string,
  ): Promise<{ credential: SecretRef; expiresAt: Date }>;
  /** Creates `branch` from `base` (the default branch when absent) and commits `files` onto it. */
  pushFiles(input: {
    connection: SecretRef;
    repoId: string;
    base?: string;
    branch: string;
    message: string;
    files: RepoFile[];
  }): Promise<{ headSha: string }>;
  openPullRequest(input: {
    connection: SecretRef;
    repoId: string;
    head: string;
    base: string;
    title: string;
    body: string;
    idempotencyKey: string;
    draft?: boolean;
    expectedBaseSha?: string;
    expectedHeadSha?: string;
  }): Promise<{ number: number; headSha: string; fullName: string }>;
  pullRequestState(
    connection: SecretRef,
    repoId: string,
    number: number,
  ): Promise<"open" | "merged" | "closed">;
  /** One read call: the installation's account name; returned, never stored. */
  label(connection: SecretRef): Promise<string | null>;
}

/** Source and lifecycle capabilities used by the bounded SEO workflow. */
export interface RepoSourceSnapshot {
  sourceSha: string;
  paths: string[];
  truncated: boolean;
  files: RepoFile[];
}
export interface RepoPullInspection {
  state: "open" | "merged" | "closed";
  headSha: string;
  mergeSha: string | null;
  checks: "passed" | "failed" | "pending" | "unavailable";
  deployment: { sha: string; url: string } | null;
}
export interface RepoSeoProvider {
  /** Read-only reconciliation after an interrupted write, including a closed/merged PR. */
  recoverPullRequest?(input: {
    connection: SecretRef;
    repoId: string;
    base: string;
    expectedBaseSha: string;
    branch: string;
    message: string;
    files: RepoFile[];
  }): Promise<{ number: number; headSha: string; fullName: string } | null>;
  readSource(input: {
    connection: SecretRef;
    repoId: string;
    ref: string;
    paths: string[];
  }): Promise<RepoSourceSnapshot>;
  /** One commit on a new bot branch. Reject a moved base or an unrelated existing branch. */
  commitFiles(input: {
    connection: SecretRef;
    repoId: string;
    base: string;
    expectedBaseSha: string;
    branch: string;
    message: string;
    files: RepoFile[];
  }): Promise<{ headSha: string }>;
  inspectPullRequest(
    connection: SecretRef,
    repoId: string,
    number: number,
  ): Promise<RepoPullInspection>;
}
