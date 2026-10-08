import { readFileSync } from "node:fs";

/**
 * Reads the build's local token copy. Only the exact opaque paper declaration
 * is accepted; CSS is never evaluated and file failures never change security.
 */
export function readWindowPaper(tokens: URL, prefersDark: boolean): string | undefined {
  try {
    const css = readFileSync(tokens, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = prefersDark
      ? /(?:^|})\s*:root\[data-theme="dark"\]\s*\{([^}]*)\}/
      : /(?:^|})\s*:root\s*\{([^}]*)\}/;
    const declarations = rule.exec(css)?.[1];
    return declarations?.match(/(?:^|;)\s*--paper\s*:\s*(#[0-9a-f]{6})\s*(?:;|$)/i)?.[1];
  } catch {
    // Electron uses its default if the optional appearance asset is unavailable.
    return undefined;
  }
}
