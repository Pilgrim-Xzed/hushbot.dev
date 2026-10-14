import type { CodingCheck, CodingConfig, CodingFile, CodingInput, CodingMode, CodingResult } from "@hush/contracts";

/** Repository evidence comes from the trusted host adapter, never model text. */
export interface CodingSource {
  sourceSha: string;
  files: CodingFile[];
  review: { number: number; baseSha: string; headSha: string; mergeBaseSha: string } | null;
  reviewFiles: { path: string; before: string | null; after: string | null }[];
  limitations: string[];
}
export interface CodingRunnerHandle {
  workspaceId: string;
  sessionId: string;
}
export interface CodingRunnerRequest {
  taskId: string;
  mode: CodingMode;
  source: CodingSource;
  config: CodingConfig;
}
export interface CodingRunnerSnapshot {
  state: "not_submitted" | "running" | "waiting" | "completed" | "failed" | "cancelled" | "unknown";
  progress: string;
  pendingInput: CodingInput | null;
}
export interface CodingVerification {
  state: "running" | "completed";
  checks: CodingCheck[];
}
/** One optional execution boundary. References are opaque; secrets stay in adapters. */
export interface CodingRunner {
  open(request: CodingRunnerRequest): Promise<CodingRunnerHandle>;
  submit(handle: CodingRunnerHandle, input: { taskId: string; submissionId: string; instruction: string }): Promise<void>;
  inspect(handle: CodingRunnerHandle, submissionId: string): Promise<CodingRunnerSnapshot>;
  respond(handle: CodingRunnerHandle, input: { inputId: string; decision?: "once" | "reject"; answers?: string[][] }): Promise<void>;
  cancel(handle: CodingRunnerHandle): Promise<void>;
  collect(handle: CodingRunnerHandle, request: CodingRunnerRequest): Promise<CodingResult>;
  /** Idempotent by task + patch digest. Starts or polls independent bounded verification. */
  verify(handle: CodingRunnerHandle, request: CodingRunnerRequest, result: CodingResult): Promise<CodingVerification>;
  close(handle: CodingRunnerHandle): Promise<void>;
}
