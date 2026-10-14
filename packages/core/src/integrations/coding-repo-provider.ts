import type { CodingFileChange, CodingRepository } from "@hush/contracts";
import type { CodingSource } from "../coding-runner.js";
import type { SecretRef } from "../secret-vault.js";

export interface CodingRepoProvider {
  listRepositories(connection: SecretRef, access: "read" | "write"): Promise<CodingRepository[]>;
  source(input: { connection: SecretRef; repoId: string; baseBranch: string; pullRequestNumber?: number }): Promise<CodingSource>;
  /** Reject stale base or reviewed head. No mutation. */
  assertCurrent(input: { connection: SecretRef; repoId: string; baseBranch: string; source: CodingSource }): Promise<void>;
  /** Exact patch, deterministic branch, recover before retry. Draft only. */
  deliver(input: {
    connection: SecretRef; repoId: string; baseBranch: string; sourceSha: string;
    taskId: string; title: string; summary: string; files: CodingFileChange[]; patchDigest: string;
  }): Promise<{ number: number; url: string; headSha: string }>;
}
