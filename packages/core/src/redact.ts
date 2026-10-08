import { RUN_ERROR_MAX_LENGTH } from "@hush/contracts";

/**
 * Strips credential-shaped substrings from text that may be persisted or
 * shown (run errors, provider failures). Patterns over inventory: the API
 * key itself additionally joins `extraSecrets` so exact values never leak
 * even when they match no pattern.
 */
export function sanitizeSensitiveText(text: string, extraSecrets: readonly string[] = []): string {
  let out = text;
  for (const secret of extraSecrets) {
    if (secret.length >= 8) {
      out = out.split(secret).join("[redacted]");
    }
  }
  return out
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bvck_[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\b(Bearer|bearer)\s+[A-Za-z0-9._~+/-]{8,}=*/g, "$1 [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, "[redacted]")
    .replace(
      /\b(api[_-]?key|token|secret|password)(["']?\s*[:=]\s*["']?)[^\s"'&]{6,}/gi,
      "$1$2[redacted]",
    );
}

/** One displayable line, sanitized and clamped for wire/storage. */
export function clampRunError(message: string, extraSecrets: readonly string[] = []): string {
  const sanitized = sanitizeSensitiveText(message, extraSecrets).replace(/\s+/g, " ").trim();
  if (sanitized.length === 0) return "Something went wrong.";
  return sanitized.length <= RUN_ERROR_MAX_LENGTH
    ? sanitized
    : `${sanitized.slice(0, RUN_ERROR_MAX_LENGTH - 1)}…`;
}
