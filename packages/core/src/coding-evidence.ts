import { createHash } from "node:crypto";
import type { CodingConfig, CodingFileChange, CodingMode, CodingResult } from "@hush/contracts";
import { CODING_FILE_BYTES_MAX, CODING_SOURCE_BYTES_MAX, CodingResultSchema } from "@hush/contracts";
import type { CodingSource } from "./coding-runner.js";

/** One canonical digest shared by collection, verification and delivery. */
export function codingPatchDigest(files: readonly CodingFileChange[]): string {
  return createHash("sha256").update(JSON.stringify([...files]
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(({ path, before, after, mode }) => ({ path, before, after, mode })))).digest("hex");
}

export const codingReadOnly = (mode: CodingMode): boolean => mode === "review" || mode === "investigate";
const below = (path: string, root: string) => root === "" || path === root || path.startsWith(`${root}/`);

/** The source snapshot is authoritative; no model claim can substitute for its exact bytes. */
export function validateCodingResult(raw: CodingResult, source: CodingSource, config: CodingConfig, mode: CodingMode): CodingResult {
  const result = CodingResultSchema.parse(raw);
  const expectedKind = mode === "review" ? "review" : mode === "investigate" ? "investigation" : "patch";
  if (result.kind !== expectedKind || (codingReadOnly(mode) && result.files.length > 0)) throw new Error("Invalid coding result");
  const paths = new Set<string>();
  let bytes = 0;
  for (const file of result.files) {
    if (paths.has(file.path) || !below(file.path, config.workingDirectory) ||
      (config.allowedPaths.length > 0 && !config.allowedPaths.some((root) => below(file.path, root)))) throw new Error("Invalid coding scope");
    paths.add(file.path);
    const original = source.files.find((entry) => entry.path === file.path);
    if ((original?.content ?? null) !== file.before || (file.before === null && file.after === null) ||
      (file.before === file.after && original?.mode === file.mode)) throw new Error("Invalid coding patch");
    for (const content of [file.before, file.after]) {
      const size = Buffer.byteLength(content ?? "");
      if (size > CODING_FILE_BYTES_MAX) throw new Error("Invalid coding patch");
      bytes += size;
    }
  }
  if (bytes > CODING_SOURCE_BYTES_MAX || result.patchDigest !== codingPatchDigest(result.files)) throw new Error("Invalid coding evidence");
  for (const finding of result.findings) {
    const reviewed = source.reviewFiles.find((file) => file.path === finding.path);
    const text = source.review
      ? (finding.side === "base" ? reviewed?.before : reviewed?.after)
      : source.files.find((file) => file.path === finding.path)?.content;
    if (typeof text !== "string" || finding.line > text.split("\n").length) throw new Error("Invalid coding finding");
  }
  return result;
}
