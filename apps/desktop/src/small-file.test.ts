import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSmallFile, writeSmallFile } from "./small-file.js";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hush-small-file-"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("readSmallFile", () => {
  it("reads a regular file within the size cap", () => {
    const file = join(directory, "a.json");
    writeFileSync(file, '{"cx":1}');
    expect(readSmallFile(file, 64)).toBe('{"cx":1}');
    expect(readSmallFile(file, 8)).toBe('{"cx":1}');
  });

  it("returns null for a missing file, a directory, or a file over the cap", () => {
    expect(readSmallFile(join(directory, "missing"), 64)).toBeNull();
    mkdirSync(join(directory, "dir"));
    expect(readSmallFile(join(directory, "dir"), 64)).toBeNull();
    const big = join(directory, "big");
    writeFileSync(big, "x".repeat(65));
    expect(readSmallFile(big, 64)).toBeNull();
  });
});

describe("writeSmallFile", () => {
  it("replaces the file atomically and leaves no temp file behind", () => {
    const file = join(directory, "b.json");
    expect(writeSmallFile(file, "one")).toBe(true);
    expect(writeSmallFile(file, "two")).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("two");
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });

  it("reports failure instead of throwing", () => {
    expect(writeSmallFile(join(directory, "no", "such", "dir", "c.json"), "x")).toBe(false);
  });
});
