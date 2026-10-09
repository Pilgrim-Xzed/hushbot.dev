/**
 * "What's new" after an update: the curated CHANGELOG.md, parsed at build time
 * into dist/changelog.json by scripts/changelog.mjs, sliced here between the
 * last version this install ran and the current one. `whats-new.json` in
 * userData remembers the last version seen and holds `{"version": "x.y.z"}`
 * only. Pure; main.ts does the file reads and writes.
 */

export type Release = { version: string; items: string[] };

/** At most this many lines are ever shown. */
export const WHATS_NEW_CAP = 5;
/** The seen-version file never needs more than this. */
export const MAX_SEEN_BYTES = 64;

const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function isVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION.test(value);
}

/** Numeric major.minor.patch order; prerelease and build tags are ignored. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(/[-+]/)[0]?.split(".").map(Number) ?? [];
  const right = b.split(/[-+]/)[0]?.split(".").map(Number) ?? [];
  for (let i = 0; i < 3; i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}

/** The releases in `changelog.json`; anything malformed is simply absent. */
export function parseChangelogJson(text: string | null): Release[] {
  if (text === null) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof raw !== "object" || raw === null) return [];
  const releases = (raw as { releases?: unknown }).releases;
  if (!Array.isArray(releases)) return [];
  const result: Release[] = [];
  for (const entry of releases) {
    if (typeof entry !== "object" || entry === null) continue;
    const { version, items } = entry as { version?: unknown; items?: unknown };
    if (!isVersion(version) || !Array.isArray(items)) continue;
    const lines = items.filter((item): item is string => typeof item === "string" && item !== "");
    result.push({ version, items: lines });
  }
  return result;
}

/**
 * The lines for every version after `seen` up to and including `current`,
 * newest first, without repeats, capped. Empty on a downgrade or when the
 * changelog says nothing about the versions in between.
 */
export function whatsNewBetween(
  releases: readonly Release[],
  seen: string,
  current: string,
): string[] {
  if (compareVersions(current, seen) <= 0) return [];
  const between = releases
    .filter(
      (release) =>
        compareVersions(release.version, seen) > 0 &&
        compareVersions(release.version, current) <= 0,
    )
    .sort((a, b) => compareVersions(b.version, a.version));
  const lines: string[] = [];
  for (const release of between) {
    for (const item of release.items) {
      if (!lines.includes(item)) lines.push(item);
      if (lines.length === WHATS_NEW_CAP) return lines;
    }
  }
  return lines;
}

/** The seen file's text: the version and nothing else. */
export function formatSeenVersion(version: string): string {
  return JSON.stringify({ version });
}

/** The version read back from the seen file; null for anything else, including no file. */
export function parseSeenVersion(text: string | null): string | null {
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const version = (raw as Record<string, unknown>).version;
  return isVersion(version) ? version : null;
}
