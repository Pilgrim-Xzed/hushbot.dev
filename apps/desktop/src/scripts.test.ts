import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseChangelog } from "../scripts/changelog.mjs";
import { asarArchive, asarEntries, asarFile } from "../scripts/check-asar.mjs";
import { parseChangelogJson, whatsNewBetween } from "./whats-new.js";

const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
const changelogScript = join(scripts, "changelog.mjs");
const asarScript = join(scripts, "check-asar.mjs");
const rendererScript = join(scripts, "copy-renderer.mjs");

function run(script: string, args: string[]) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const SAMPLE = `# Hush bot desktop

Intro text with - a dash that is not an item.

## 0.2.0

- Two a
* Two b

Stray prose.

## 0.1.0
- One
## not-a-version
- Dropped
`;

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hush-scripts-"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("changelog.mjs", () => {
  it("parses version sections and their lines, in file order", () => {
    expect(parseChangelog(SAMPLE)).toEqual({
      releases: [
        { version: "0.2.0", items: ["Two a", "Two b"] },
        { version: "0.1.0", items: ["One"] },
      ],
    });
  });

  it("writes dist/changelog.json in the shape the shell reads", () => {
    const input = join(directory, "CHANGELOG.md");
    const output = join(directory, "out", "changelog.json");
    writeFileSync(input, SAMPLE);
    const result = run(changelogScript, ["--in", input, "--out", output]);
    expect(result.status, result.stderr).toBe(0);
    const releases = parseChangelogJson(readFileSync(output, "utf8"));
    expect(releases.map((release) => release.version)).toEqual(["0.2.0", "0.1.0"]);
    expect(whatsNewBetween(releases, "0.1.0", "0.2.0")).toEqual(["Two a", "Two b"]);
  });

  it("prints a release's notes as Markdown and fails when the section is missing", () => {
    const input = join(directory, "CHANGELOG.md");
    writeFileSync(input, SAMPLE);
    const found = run(changelogScript, ["--in", input, "--notes", "0.2.0"]);
    expect(found.status).toBe(0);
    expect(found.stdout).toBe("- Two a\n- Two b\n");
    const missing = run(changelogScript, ["--in", input, "--notes", "0.3.0"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('no "## 0.3.0" section');
  });

  it("lists the versions that have lines", () => {
    const input = join(directory, "CHANGELOG.md");
    writeFileSync(input, `${SAMPLE}\n## 0.0.1\n`);
    const result = run(changelogScript, ["--in", input, "--versions"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("0.2.0\n0.1.0\n");
  });

  it("has a section with lines for the version in package.json", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const changelog = parseChangelog(
      readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8"),
    );
    const release = changelog.releases.find((entry) => entry.version === manifest.version);
    expect(release?.items.length).toBeGreaterThan(0);
    for (const item of release?.items ?? []) expect(item.length).toBeLessThanOrEqual(80);
  });
});

describe("check-asar.mjs", () => {
  const files = {
    "package.json": '{"hushUpdateUrl":"https://app.example/desktop/updates"}',
    "dist/main.js": "main",
    "dist/renderer/index.html": "<!doctype html>",
    "node_modules/electron-updater/package.json": "{}",
  };

  it("lists every file in the archive header and reads one back", () => {
    const archive = asarArchive(files);
    expect(asarEntries(archive).sort()).toEqual(Object.keys(files).sort());
    expect(asarFile(archive, "dist/renderer/index.html")?.toString("utf8")).toBe("<!doctype html>");
    expect(asarFile(archive, "package.json")?.toString("utf8")).toBe(files["package.json"]);
    expect(asarFile(archive, "dist")).toBeNull();
    expect(asarFile(archive, "dist/missing.js")).toBeNull();
  });

  it("passes when the required files are present and fails naming what is missing", () => {
    const archive = join(directory, "app.asar");
    writeFileSync(archive, asarArchive(files));
    const ok = run(asarScript, [
      archive,
      "dist/main.js",
      "node_modules/electron-updater/package.json",
    ]);
    expect(ok.status, ok.stderr).toBe(0);
    const bad = run(asarScript, [archive, "dist/main.js", "dist/changelog.json"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("dist/changelog.json");
    expect(bad.stderr).not.toContain("dist/main.js");
    expect(run(asarScript, [archive]).status).toBe(2);
  });

  it("prints a packaged file, which the workflow reads the baked feed from", () => {
    const archive = join(directory, "app.asar");
    writeFileSync(archive, asarArchive(files));
    const printed = run(asarScript, [archive, "--print", "package.json"]);
    expect(printed.status).toBe(0);
    expect(JSON.parse(printed.stdout).hushUpdateUrl).toBe("https://app.example/desktop/updates");
    expect(run(asarScript, [archive, "--print", "nope.json"]).status).toBe(1);
    expect(run(asarScript, [archive, "--print"]).status).toBe(2);
  });
});

describe("copy-renderer.mjs", () => {
  it("copies a web build into the renderer directory, replacing what was there", () => {
    const from = join(directory, "web-dist");
    const to = join(directory, "renderer");
    mkdirSync(join(from, "assets"), { recursive: true });
    writeFileSync(join(from, "index.html"), "<!doctype html>");
    writeFileSync(join(from, "assets", "a.js"), "1");
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, "stale.js"), "old");
    const result = run(rendererScript, ["--from", from, "--to", to]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(to, "index.html"), "utf8")).toBe("<!doctype html>");
    expect(readFileSync(join(to, "assets", "a.js"), "utf8")).toBe("1");
    expect(existsSync(join(to, "stale.js"))).toBe(false);
  });

  it("fails clearly when the web build is missing", () => {
    const result = run(rendererScript, [
      "--from",
      join(directory, "nothing"),
      "--to",
      join(directory, "r"),
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no web build");
    expect(result.stderr).toContain("pnpm --filter @hush/web build");
    expect(existsSync(join(directory, "r"))).toBe(false);
  });
});
