import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClaudeFontReader, readClaudeFontRoot } from "./claude-fonts.js";

let directory: string;
let root: string;

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "hush-fonts-")));
  root = join(directory, "assets");
  await mkdir(root);
});
afterEach(async () => rm(directory, { recursive: true, force: true }));

const NAMES = ["sans-normal", "sans-italic", "mono-normal", "mono-italic"];
const face = (name: string, source = `/assets/v1/${name}.woff2`) => {
  const [family, style] = name.split("-");
  return `@font-face{font-family:anthropic-${family};src:url(${source})format("woff2");font-weight:300 800;font-style:${style};font-display:swap}`;
};

/** A bounded font container fixture; Chromium separately validates font decoding. */
function fontBytes(): Buffer {
  const bytes = Buffer.alloc(52);
  bytes.write("wOF2");
  bytes.writeUInt32BE(0x00010000, 4);
  bytes.writeUInt32BE(bytes.length, 8);
  bytes.writeUInt16BE(1, 12);
  bytes.writeUInt32BE(64, 16);
  bytes.writeUInt32BE(4, 20);
  return bytes;
}

async function fixture(css = NAMES.map((name) => face(name)).join("")) {
  await writeFile(join(root, "app.css"), css);
  for (const name of NAMES) await writeFile(join(root, `${name}.woff2`), fontBytes());
}

describe("installed Claude font assets", () => {
  it("reads only four named faces as exact standalone arrays, with no paths or other files", async () => {
    await fixture();
    await writeFile(join(root, "ignored.woff2"), "not a font");
    await writeFile(join(root, "ignored.js"), "not stylesheet data");
    const fonts = await readClaudeFontRoot(root);
    expect(fonts.map(({ family, style }) => `${family}-${style}`)).toEqual(NAMES);
    for (const font of fonts) {
      expect(Object.keys(font).sort()).toEqual(["data", "family", "style"]);
      expect(font.data).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(font.data)).toEqual(fontBytes());
      expect(font.data.buffer.byteLength).toBe(font.data.byteLength);
      expect(font.data.byteOffset).toBe(0);
    }
  });

  it("deduplicates identical declarations but refuses conflicting or incomplete sets", async () => {
    await fixture();
    await writeFile(join(root, "second.css"), face("sans-normal"));
    expect(await readClaudeFontRoot(root)).toHaveLength(4);
    await writeFile(join(root, "second.css"), face("sans-normal", "/assets/v1/other.woff2"));
    expect(await readClaudeFontRoot(root)).toEqual([]);
    await rm(join(root, "second.css"));
    await writeFile(join(root, "app.css"), face("sans-normal"));
    expect(await readClaudeFontRoot(root)).toEqual([]);
  });

  it.each([
    "/assets/v1/../../outside.woff2",
    "/assets/v1/a%2Fb.woff2",
    "file:///private/other.woff2",
    "https://example.com/other.woff2",
    "//example.com/other.woff2",
    "/assets/v1/sans-normal.woff2?x=1",
    "/assets/v1/sans-normal.woff2#x",
    "/assets/v1/sub/sans-normal.woff2",
    "/assets/v1/sans-normal.ttf",
  ])("never follows an unsupported font source: %s", async (source) => {
    await fixture(
      NAMES.map((name) => face(name, name === "sans-normal" ? source : undefined)).join(""),
    );
    expect(await readClaudeFontRoot(root)).toEqual([]);
  });

  it("refuses symlinked roots, stylesheets and fonts, including links within the asset root", async () => {
    await fixture();
    const redirected = join(directory, "redirected");
    await symlink(root, redirected);
    expect(await readClaudeFontRoot(redirected)).toEqual([]);
    await writeFile(join(directory, "outside.css"), NAMES.map((name) => face(name)).join(""));
    await rm(join(root, "app.css"));
    await symlink(join(directory, "outside.css"), join(root, "app.css"));
    expect(await readClaudeFontRoot(root)).toEqual([]);
    await rm(join(root, "app.css"));
    await fixture();
    await writeFile(join(directory, "outside.woff2"), fontBytes());
    await rm(join(root, "sans-normal.woff2"));
    await symlink(join(directory, "outside.woff2"), join(root, "sans-normal.woff2"));
    expect(await readClaudeFontRoot(root)).toEqual([]);
    await rm(join(root, "sans-normal.woff2"));
    await symlink(join(root, "mono-normal.woff2"), join(root, "sans-normal.woff2"));
    expect(await readClaudeFontRoot(root)).toEqual([]);
  });

  it("returns empty for missing, non-file or invalid font data", async () => {
    expect(await readClaudeFontRoot(join(directory, "missing"))).toEqual([]);
    await fixture();
    const font = join(root, "sans-normal.woff2");
    await rm(font);
    expect(await readClaudeFontRoot(root)).toEqual([]);
    await mkdir(font);
    expect(await readClaudeFontRoot(root)).toEqual([]);
    await rm(font, { recursive: true });
    await writeFile(font, "a document that must not cross IPC");
    expect(await readClaudeFontRoot(root)).toEqual([]);
    const wrongLength = fontBytes();
    wrongLength.writeUInt32BE(999, 8);
    await writeFile(font, wrongLength);
    expect(await readClaudeFontRoot(root)).toEqual([]);
    const expanded = fontBytes();
    expanded.writeUInt32BE(100 * 1024 * 1024, 16);
    await writeFile(font, expanded);
    expect(await readClaudeFontRoot(root)).toEqual([]);
  });

  it("bounds stylesheet count, individual reads and font bytes", async () => {
    await fixture();
    await writeFile(join(root, "large.css"), " ".repeat(2 * 1024 * 1024 + 1));
    expect(await readClaudeFontRoot(root)).toEqual([]);
    await rm(join(root, "large.css"));
    await writeFile(join(root, "sans-normal.woff2"), Buffer.alloc(1024 * 1024 + 1));
    expect(await readClaudeFontRoot(root)).toEqual([]);
    await fixture();
    for (let i = 0; i < 32; i++) await writeFile(join(root, `extra-${i}.css`), "");
    expect(await readClaudeFontRoot(root)).toEqual([]);
  });

  it("does not read unrelated families or unsupported styles", async () => {
    await fixture(
      NAMES.map((name) => face(name)).join("") +
        "@font-face{font-family:Other;src:url(https://example.com/font.woff2)}",
    );
    expect(await readClaudeFontRoot(root)).toHaveLength(4);
    await writeFile(
      join(root, "app.css"),
      NAMES.map((name) => face(name))
        .join("")
        .replace("font-style:normal", "font-style:oblique"),
    );
    expect(await readClaudeFontRoot(root)).toEqual([]);
  });
});

describe("cached fixed-root font reader", () => {
  it("does no filesystem work off macOS", async () => {
    const readRoot = vi.fn();
    for (const platform of ["linux", "win32"])
      expect(await createClaudeFontReader({ platform, readRoot })()).toEqual([]);
    expect(readRoot).not.toHaveBeenCalled();
  });

  it("uses only the two installation locations and coalesces concurrent calls", async () => {
    const readRoot = vi.fn().mockResolvedValue([]);
    const read = createClaudeFontReader({ platform: "darwin", home: "/test-home", readRoot });
    expect(await Promise.all([read(), read(), read()])).toEqual([[], [], []]);
    expect(readRoot.mock.calls).toEqual([
      ["/Applications/Claude.app/Contents/Resources/ion-dist/assets/v1"],
      ["/test-home/Applications/Claude.app/Contents/Resources/ion-dist/assets/v1"],
    ]);
    await read();
    expect(readRoot).toHaveBeenCalledTimes(2);
  });

  it("stops at the first available installation and caches failures without logging", async () => {
    await fixture();
    const fonts = await readClaudeFontRoot(root);
    const readRoot = vi.fn().mockResolvedValue(fonts);
    const read = createClaudeFontReader({ platform: "darwin", readRoot });
    expect(await read()).toEqual(fonts);
    expect(await read()).toEqual(fonts);
    expect(readRoot).toHaveBeenCalledOnce();
    const broken = vi.fn().mockRejectedValue(new Error("Private path must not escape"));
    const failing = createClaudeFontReader({ platform: "darwin", readRoot: broken });
    expect(await failing()).toEqual([]);
    expect(await failing()).toEqual([]);
    expect(broken).toHaveBeenCalledOnce();
  });
});
