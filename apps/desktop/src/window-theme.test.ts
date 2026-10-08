import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { readWindowPaper } from "./window-theme.js";

let directory: string;
let tokens: URL;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hush-window-theme-"));
  tokens = pathToFileURL(join(directory, "tokens.css"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

test("reads each paper color from its own root rule without using other declarations", () => {
  writeFileSync(
    tokens,
    `
    /* :root { --paper: #999999; } */
    :root { --paper-document-bg: #445566; --paper: #112233; }
    :root[data-theme="dark"] { --paper: #aabbcc; }
    .card { --paper: #778899; }
  `,
  );
  expect(readWindowPaper(tokens, false)).toBe("#112233");
  expect(readWindowPaper(tokens, true)).toBe("#aabbcc");
});

test("a local copy of the actual web tokens supplies distinct light and dark backgrounds", () => {
  const source = new URL("../../web/src/tokens.css", import.meta.url);
  copyFileSync(source, tokens);
  expect(readFileSync(tokens, "utf8")).toBe(readFileSync(source, "utf8"));
  const light = readWindowPaper(tokens, false);
  const dark = readWindowPaper(tokens, true);
  expect(light).toMatch(/^#[0-9a-f]{6}$/i);
  expect(dark).toMatch(/^#[0-9a-f]{6}$/i);
  expect(light).not.toBe(dark);
});

test("missing or unsupported declarations leave appearance unset", () => {
  expect(readWindowPaper(tokens, false)).toBeUndefined();
  writeFileSync(tokens, ":root { --paper: url(./not-a-color); }");
  expect(readWindowPaper(tokens, false)).toBeUndefined();
  expect(readWindowPaper(tokens, true)).toBeUndefined();
  writeFileSync(tokens, ":root { --paper: #112233; }");
  expect(readWindowPaper(tokens, true)).toBeUndefined();
});
