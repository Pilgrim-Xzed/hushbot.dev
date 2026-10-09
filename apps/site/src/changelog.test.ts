import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { formatSeenVersion } from "../../desktop/src/whats-new";
import { readReleases, releaseListHtml } from "./changelog";
import { escapeHtml } from "./plans";

const ONE = `# Hush bot desktop

Curated by hand.

## 0.1.0

- First line.
- Second line.
- Third line.
`;

const THREE = `# Hush bot desktop

## 0.1.0

- Newest a.
- Newest b.

## 0.0.9

- Middle a.
- Middle b.

## 0.0.8

- Oldest.
`;

test("one release renders as the first entry, with the app's seen file", () => {
  const releases = readReleases(ONE);
  const list = releaseListHtml(releases);
  expect(list.match(/<li class="release/g)).toHaveLength(1);
  expect(list).toContain('<li class="release is-current" id="v0.1.0">');
  expect(list).toContain(
    '<a href="#v0.1.0">0.1.0<span class="release-hash" aria-hidden="true">#</span></a>',
  );
  expect(list).toContain("3 changes");
  for (const [n, line] of ["First line.", "Second line.", "Third line."].entries()) {
    expect(list).toContain(`>${String(n + 1).padStart(2, "0")}</span><span>${line}</span>`);
  }
  expect(list).toContain(escapeHtml(formatSeenVersion("0.1.0")));
  // The site can deploy a section before its release is out, so nothing claims one is.
  expect(list).not.toMatch(/newest|latest/i);
});

test("lines are escaped, so a release can never inject markup", () => {
  const list = releaseListHtml(readReleases(`## 0.1.0\n\n- Uses <b>bold</b> & "quotes"\n`));
  expect(list).toContain("Uses &lt;b&gt;bold&lt;/b&gt; &amp; &quot;quotes&quot;");
  expect(list).not.toContain("<b>bold</b>");
});

test("every release is on the timeline in file order, only the first marked", () => {
  const list = releaseListHtml(readReleases(THREE));
  const ids = [...list.matchAll(/<li class="release[^"]*" id="([^"]+)"/g)].map((match) => match[1]);
  expect(ids).toEqual(["v0.1.0", "v0.0.9", "v0.0.8"]);
  expect(list.match(/is-current/g)).toHaveLength(1);
  expect(list.match(/release-kept/g)).toHaveLength(1);
  expect(list).toContain("2 changes");
  expect(list).toContain("1 change<");
});

test("with a published version, newer sections are Unreleased and the published one is Latest", () => {
  const list = releaseListHtml(readReleases(THREE), "0.0.9");
  const entry = (id: string) =>
    list.slice(list.indexOf(`id="${id}"`), list.indexOf("</li>\n", list.indexOf(`id="${id}"`)));
  expect(entry("v0.1.0")).toContain("Unreleased");
  expect(list).toContain('<li class="release is-unreleased" id="v0.1.0">');
  expect(entry("v0.0.9")).toContain("Latest");
  expect(list).toContain('<li class="release is-current" id="v0.0.9">');
  expect(entry("v0.0.9")).toContain(escapeHtml(formatSeenVersion("0.0.9")));
  expect(entry("v0.0.8")).not.toMatch(/Latest|Unreleased|release-kept/);
  expect(list.match(/release-kept/g)).toHaveLength(1);
});

test("before anything is published, no section claims a status", () => {
  expect(releaseListHtml(readReleases(THREE), null)).not.toMatch(/Latest|Unreleased/);
});

test("empty sections are dropped and a file without lines is refused", () => {
  expect(readReleases(`## 0.2.0\n\n## 0.1.0\n\n- Only.\n`).map((r) => r.version)).toEqual([
    "0.1.0",
  ]);
  expect(() => readReleases("")).toThrow("no release with lines");
  expect(() => readReleases("# Title\n\n## 0.1.0\n")).toThrow("no release with lines");
});

test("releases out of order or repeated are refused", () => {
  expect(() => readReleases(`## 0.1.0\n\n- A.\n\n## 0.2.0\n\n- B.\n`)).toThrow("newest first");
  expect(() => readReleases(`## 0.1.0\n\n- A.\n\n## 0.1.0\n\n- B.\n`)).toThrow("newest first");
});

test("the desktop app's CHANGELOG.md renders", () => {
  const markdown = readFileSync(new URL("../../desktop/CHANGELOG.md", import.meta.url), "utf8");
  const releases = readReleases(markdown);
  expect(releases.length).toBeGreaterThan(0);
  expect(releaseListHtml(releases)).toContain(`id="v${releases[0]?.version}"`);
});
