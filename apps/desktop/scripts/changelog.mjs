import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// CHANGELOG.md, curated by hand, as `## <version>` sections of `- ` lines.
//
//   node scripts/changelog.mjs                  CHANGELOG.md → dist/changelog.json
//   node scripts/changelog.mjs --notes 0.1.0    the section's lines, as Markdown, on stdout
//                                               (exit 1 when the section is missing or empty)
//   node scripts/changelog.mjs --versions       the versions that have lines, one per line
//   --in <file> and --out <file> override the paths.
//
// The shell reads dist/changelog.json for "What's new" (src/whats-new.ts);
// desktop-mac.yml uses --notes for the release body and the feed's releaseNotes,
// and --versions to find the sections added since the latest release.

const VERSION = /^\d+\.\d+\.\d+$/;

/** `{ releases: [{ version, items }] }` in file order. Lines outside a section are ignored. */
export function parseChangelog(markdown) {
  const releases = [];
  let current = null;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^##\s+v?(\S+)\s*$/.exec(line);
    if (heading) {
      current = VERSION.test(heading[1]) ? { version: heading[1], items: [] } : null;
      if (current) releases.push(current);
      continue;
    }
    if (line.startsWith("# ")) {
      current = null;
      continue;
    }
    const item = /^[-*]\s+(.+)$/.exec(line);
    if (item && current) current.items.push(item[1].trim());
  }
  return { releases };
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const here = dirname(fileURLToPath(import.meta.url));
const input = option("--in") ?? `${here}/../CHANGELOG.md`;
const output = option("--out") ?? `${here}/../dist/changelog.json`;
const notesFor = option("--notes");

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const changelog = parseChangelog(readFileSync(input, "utf8"));
  if (process.argv.includes("--versions")) {
    for (const release of changelog.releases) {
      if (release.items.length > 0) process.stdout.write(`${release.version}\n`);
    }
  } else if (notesFor !== undefined) {
    const release = changelog.releases.find((entry) => entry.version === notesFor);
    if (!release || release.items.length === 0) {
      process.stderr.write(`changelog: CHANGELOG.md has no "## ${notesFor}" section with lines.\n`);
      process.exit(1);
    }
    process.stdout.write(`${release.items.map((item) => `- ${item}`).join("\n")}\n`);
  } else {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, `${JSON.stringify(changelog, null, 2)}\n`);
  }
}
