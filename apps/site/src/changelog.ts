import type { ChangelogRelease } from "../../desktop/scripts/changelog.mjs";
import { parseChangelog } from "../../desktop/scripts/changelog.mjs";
import { compareVersions, formatSeenVersion } from "../../desktop/src/whats-new.ts";
import { escapeHtml } from "./plans.ts";

/**
 * The changelog page, rendered at build time from the desktop app's curated
 * CHANGELOG.md: the same lines the app shows once after an update and the
 * release notes carry. Imported only by vite.config.ts and tests, never by a
 * module that ships to the browser. Versions and lines only: the file has no
 * dates, so the page never shows any. A section reaches the site before its
 * release is published (the site deploys from dev), so release status comes only
 * from the published version the deploy passes in: newer sections are marked
 * Unreleased, the published one Latest. Without it, the page claims neither.
 */

/** Releases with lines, newest first, as the file lists them. Throws on a file the page can't show truthfully. */
export function readReleases(markdown: string): ChangelogRelease[] {
  const releases = parseChangelog(markdown).releases.filter((release) => release.items.length > 0);
  if (releases.length === 0) throw new Error("CHANGELOG.md has no release with lines.");
  releases.forEach((release, i) => {
    const newer = releases[i - 1];
    if (newer && compareVersions(newer.version, release.version) <= 0) {
      throw new Error("CHANGELOG.md must list releases newest first.");
    }
  });
  return releases;
}

/** A version's anchor, like the repository's vX.Y.Z tags. */
export const versionId = (version: string) => `v${version}`;

type Status = "latest" | "unreleased" | null;

const STATUS_PILLS: Record<"latest" | "unreleased", string> = {
  latest: '<span class="soft-pill">Latest</span>',
  unreleased: '<span class="soft-pill">Unreleased</span>',
};

/**
 * Every release on one timeline in file order. With the published version, each section
 * is marked against it; without one (local builds, before the first release), none is.
 * The current entry, the published one or else the first, also shows the one line the
 * app keeps once it is installed.
 */
export function releaseListHtml(
  releases: readonly ChangelogRelease[],
  published: string | null = null,
): string {
  const status = (version: string): Status => {
    if (published === null) return null;
    const order = compareVersions(version, published);
    return order > 0 ? "unreleased" : order === 0 ? "latest" : null;
  };
  const current =
    published === null
      ? releases[0]?.version
      : releases.find((release) => release.version === published)?.version;
  const entries = releases
    .map(({ version, items }) => {
      const id = versionId(version);
      const state = status(version);
      const isCurrent = version === current;
      const count = `${items.length} ${items.length === 1 ? "change" : "changes"}`;
      const lines = items
        .map(
          (item, n) =>
            `<li><span class="release-index" aria-hidden="true">${String(n + 1).padStart(2, "0")}</span><span>${escapeHtml(item)}</span></li>`,
        )
        .join("");
      const kept = isCurrent
        ? `<p class="release-kept"><span>Once installed, the app keeps one line about it</span><code>${escapeHtml(formatSeenVersion(version))}</code></p>`
        : "";
      const classes = [
        "release",
        isCurrent ? "is-current" : "",
        state === "unreleased" ? "is-unreleased" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `<li class="${classes}" id="${id}">
  <div class="release-meta">
    <h2 class="release-version"><a href="#${id}">${escapeHtml(version)}<span class="release-hash" aria-hidden="true">#</span></a></h2>
    <p class="release-platform">Hush for Mac</p>
    ${state ? STATUS_PILLS[state] : ""}
  </div>
  <div class="release-body">
    <p class="release-count">${count}</p>
    <ol class="release-lines">${lines}</ol>
    ${kept}
  </div>
</li>`;
    })
    .join("\n");
  return `<ol class="release-list">
${entries}
</ol>`;
}
