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
 * official API. A clone credential is short-lived and comes back as a vault
 * ref, never as text. Every rejection is a DeliveryError.
 */
export interface RepoProvider {
  readonly provider: "github_app" | "fake";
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
  }): Promise<{ number: number; headSha: string; fullName: string }>;
  pullRequestState(
    connection: SecretRef,
    repoId: string,
    number: number,
  ): Promise<"open" | "merged" | "closed">;
  /** One read call: the installation's account name; returned, never stored. */
  label(connection: SecretRef): Promise<string | null>;
}
