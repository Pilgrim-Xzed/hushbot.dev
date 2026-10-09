/**
 * Replaces each build-time placeholder tag with its content. The content comes from a
 * function, so `$` sequences in it (`$&`, `$'`, `$$`) are inserted literally rather
 * than read as replacement patterns. Tags absent from the page are skipped unread.
 */
export function fillPlaceholders(
  html: string,
  fills: readonly (readonly [tag: string, content: () => string])[],
): string {
  let out = html;
  for (const [tag, content] of fills) {
    if (out.includes(tag)) out = out.replace(tag, () => content());
  }
  return out;
}
