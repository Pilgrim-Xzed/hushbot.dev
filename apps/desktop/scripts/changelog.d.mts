export type ChangelogRelease = { version: string; items: string[] };

/** `{ releases }` in file order; lines outside a `## <version>` section are ignored. */
export function parseChangelog(markdown: string): { releases: ChangelogRelease[] };
