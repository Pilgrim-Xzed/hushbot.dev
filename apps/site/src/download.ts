import { isVersion } from "../../desktop/src/whats-new.ts";
import { escapeHtml } from "./plans.ts";

/**
 * Whether a Mac release is out, decided at build time and nowhere else: the deploy passes
 * the app's origin (HUSH_APP_ORIGIN) and the version the release store publishes
 * (HUSH_PUBLISHED_VERSION, empty until the first release), and re-runs after every
 * release. With both, Download for Mac links to the API's stable address, which always
 * serves the newest DMG; without them, it stays a disabled button. The page fetches nothing:
 * no request leaves it until a visitor clicks.
 */

export type PublishedRelease = { origin: string; version: string };

/** The origin to link to, or null for anything that is not a plain http(s) origin. */
export function appOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** A published version as x.y.z, or null while nothing is published. */
export function publishedVersion(value: string | undefined): string | null {
  const version = value?.trim();
  return version && isVersion(version) ? version : null;
}

/** The release a visitor can download, or null while there is none to offer. */
export function publishedRelease(
  origin: string | undefined,
  version: string | undefined,
): PublishedRelease | null {
  const base = appOrigin(origin);
  const published = publishedVersion(version);
  return base && published ? { origin: base, version: published } : null;
}

const downloadUrl = (release: PublishedRelease) =>
  escapeHtml(`${release.origin}/desktop/download/mac`);

const arrow = '<span aria-hidden="true">↗</span>';

/** The landing's Download for Mac control. */
export function macDownloadHtml(release: PublishedRelease | null): string {
  const icon = '<span class="mac-icon" aria-hidden="true"></span>';
  if (release === null) {
    return `<div class="hero-download"><button class="btn btn-secondary mac-download" type="button" disabled>${icon} Download for Mac</button></div>`;
  }
  return `<div class="hero-download"><a class="btn btn-secondary mac-download" href="${downloadUrl(release)}" aria-describedby="mac-download-status">${icon} Download for Mac</a><span class="download-status" id="mac-download-status">v${escapeHtml(release.version)} · macOS 13 or later</span></div>`;
}

/** The landing's answer to "Is Hush available yet?". */
export function availabilityAnswerHtml(release: PublishedRelease | null): string {
  if (release === null) {
    return `<p>Hush is opening soon. Explore the plans while we prepare the Mac app for download.</p>
<a class="text-link" href="/pricing.html">Explore plans ${arrow}</a>`;
  }
  return `<p>Yes, on Mac. Plans open soon; until then, you can explore the workspace.</p>
<a class="text-link" href="${downloadUrl(release)}">Download for Mac ${arrow}</a>`;
}

/** The changelog's answer to "Can I download it yet?". */
export function downloadAnswerHtml(release: PublishedRelease | null): string {
  if (release === null) {
    return `<p>Not yet. The Mac app is coming soon.</p>
<a class="text-link" href="/pricing.html">Explore plans ${arrow}</a>`;
  }
  return `<p>Yes. Version ${escapeHtml(release.version)} is ready for macOS 13 or later, on Apple silicon and Intel.</p>
<a class="text-link" href="${downloadUrl(release)}">Download for Mac ${arrow}</a>`;
}
