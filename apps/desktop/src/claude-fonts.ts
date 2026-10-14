import { constants } from "node:fs";
import { open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ClaudeFont } from "./bridge.js";

const ASSETS = "Claude.app/Contents/Resources/ion-dist/assets/v1";
const MAX_ENTRIES = 8192;
const MAX_CSS_FILES = 32;
const MAX_CSS_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_CSS_BYTES = 8 * 1024 * 1024;
const MAX_FONT_BYTES = 1024 * 1024;
const MAX_SFNT_BYTES = 8 * 1024 * 1024;
const CSS_FILE = /^[A-Za-z0-9_-]{1,128}\.css$/;
const SOURCE =
  /^url\(\s*["']?\/assets\/v1\/([A-Za-z0-9_-]{1,128}\.woff2)["']?\s*\)\s*format\(\s*["']woff2["']\s*\)$/;

type Face = Pick<ClaudeFont, "family" | "style"> & { file: string };

/** Only the app's own named faces, never a URL supplied by the renderer. */
function faces(css: string): Face[] {
  const result: Face[] = [];
  for (const match of css.matchAll(/@font-face\s*\{([^{}]{1,4096})\}/g)) {
    const properties = new Map<string, string>();
    for (const declaration of match[1]!.split(";")) {
      const colon = declaration.indexOf(":");
      if (colon === -1) continue;
      const name = declaration.slice(0, colon).trim();
      if (properties.has(name)) throw new Error("Ambiguous font face");
      properties.set(name, declaration.slice(colon + 1).trim());
    }
    const family = properties.get("font-family")?.replace(/^(["'])(.*)\1$/, "$2");
    if (family !== "anthropic-sans" && family !== "anthropic-mono") continue;
    const style = properties.get("font-style");
    const source = SOURCE.exec(properties.get("src") ?? "");
    if ((style !== "normal" && style !== "italic") || !source) throw new Error("Invalid font face");
    result.push({ family: family === "anthropic-sans" ? "sans" : "mono", style, file: source[1]! });
  }
  return result;
}

/** A no-follow, bounded regular-file read, including if the file grows during the read. */
async function readAsset(root: string, file: string, maxBytes: number): Promise<Buffer> {
  const path = join(root, file);
  if ((await realpath(path)) !== path) throw new Error("Font asset outside its root");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes || (await realpath(path)) !== path)
      throw new Error("Invalid font asset");
    const bytes = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, length);
      if (read.bytesRead === 0) break;
      length += read.bytesRead;
    }
    if (length > maxBytes || length !== stat.size) throw new Error("Font asset size changed");
    return bytes.subarray(0, length);
  } finally {
    await handle.close();
  }
}

function validFont(bytes: Buffer): boolean {
  if (bytes.length < 48 || bytes.toString("ascii", 0, 4) !== "wOF2") return false;
  const flavor = bytes.readUInt32BE(4);
  return (
    (flavor === 0x00010000 || flavor === 0x4f54544f) &&
    bytes.readUInt32BE(8) === bytes.length &&
    bytes.readUInt16BE(12) > 0 &&
    bytes.readUInt16BE(12) <= 64 &&
    bytes.readUInt16BE(14) === 0 &&
    bytes.readUInt32BE(16) <= MAX_SFNT_BYTES &&
    bytes.readUInt32BE(20) <= bytes.length - 48
  );
}

/** Internal filesystem reader; production supplies only the fixed installation roots below. */
export async function readClaudeFontRoot(directory: string): Promise<ClaudeFont[]> {
  try {
    const root = resolve(directory);
    // Reject redirected installation roots as well as redirected individual assets.
    if ((await realpath(root)) !== root) return [];
    const cssFiles: string[] = [];
    let entries = 0;
    for await (const entry of await opendir(root)) {
      if (++entries > MAX_ENTRIES) return [];
      if (!CSS_FILE.test(entry.name)) continue;
      if (!entry.isFile() || cssFiles.length >= MAX_CSS_FILES) return [];
      cssFiles.push(entry.name);
    }
    const found = new Map<string, Face>();
    let cssBytes = 0;
    for (const file of cssFiles.sort()) {
      const bytes = await readAsset(root, file, MAX_CSS_BYTES);
      cssBytes += bytes.length;
      if (cssBytes > MAX_TOTAL_CSS_BYTES) return [];
      for (const face of faces(bytes.toString("utf8"))) {
        const key = `${face.family}:${face.style}`;
        if (found.has(key) && found.get(key)!.file !== face.file) return [];
        found.set(key, face);
      }
    }
    if (found.size !== 4) return [];
    const result: ClaudeFont[] = [];
    for (const face of found.values()) {
      const bytes = await readAsset(root, face.file, MAX_FONT_BYTES);
      if (!validFont(bytes)) return [];
      // An exact standalone array: no pooled buffer or unused read capacity crosses IPC.
      result.push({ family: face.family, style: face.style, data: new Uint8Array(bytes) });
    }
    return (await realpath(root)) === root ? result : [];
  } catch {
    return [];
  }
}

/** One bounded read per app process; unavailable fonts use the renderer's normal fallback. */
export function createClaudeFontReader(
  options: { platform?: string; home?: string; readRoot?: typeof readClaudeFontRoot } = {},
): () => Promise<ClaudeFont[]> {
  let cached: Promise<ClaudeFont[]> | undefined;
  return () => {
    cached ??= (async () => {
      if ((options.platform ?? process.platform) !== "darwin") return [];
      const readRoot = options.readRoot ?? readClaudeFontRoot;
      for (const root of [
        join("/Applications", ASSETS),
        join(options.home ?? homedir(), "Applications", ASSETS),
      ]) {
        const fonts = await readRoot(root);
        if (fonts.length) return fonts;
      }
      return [];
    })().catch(() => []);
    return cached;
  };
}
