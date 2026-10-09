import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Asserts that the packaged app.asar carries what the shell needs at runtime,
// electron-updater above all (a dependency pnpm symlinks, which packaging must
// have followed), without depending on the asar tooling being resolvable.
//
//   node scripts/check-asar.mjs <app.asar> <path>...      exit 1 naming any missing path
//   node scripts/check-asar.mjs <app.asar> --print <path>  the file's bytes on stdout
//
// The archive starts with a Pickle: a uint32 (always 4), the header pickle
// size, the header string's payload size, the string length, then the JSON
// header listing every file with its offset into the data that follows.

function header(archive) {
  const length = archive.readUInt32LE(12);
  return JSON.parse(archive.subarray(16, 16 + length).toString("utf8"));
}

/** Every file path in the archive's header, as `dir/file`. */
export function asarEntries(archive) {
  const entries = [];
  const walk = (node, prefix) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (child.files) walk(child, path);
      else entries.push(path);
    }
  };
  walk(header(archive), "");
  return entries;
}

/** One file's bytes, or null when the path is missing, a directory, or unpacked. */
export function asarFile(archive, path) {
  let node = header(archive);
  for (const name of path.split("/")) {
    node = node.files?.[name];
    if (!node) return null;
  }
  if (node.files || node.unpacked || node.offset === undefined) return null;
  const start = 8 + archive.readUInt32LE(4) + Number(node.offset);
  return archive.subarray(start, start + node.size);
}

/** An archive for tests, from `{ "dir/file": "content" }`: the same layout @electron/asar writes. */
export function asarArchive(files) {
  const root = { files: {} };
  const chunks = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      node.files[part] ??= { files: {} };
      node = node.files[part];
    }
    const data = Buffer.from(content, "utf8");
    node.files[parts.at(-1)] = { size: data.length, offset: String(offset) };
    chunks.push(data);
    offset += data.length;
  }
  const json = Buffer.from(JSON.stringify(root), "utf8");
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  json.copy(head, 16);
  return Buffer.concat([head, ...chunks]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [file, ...rest] = process.argv.slice(2);
  const printAt = rest.indexOf("--print");
  if (!file || rest.length === 0 || (printAt !== -1 && rest.length !== 2)) {
    process.stderr.write("usage: check-asar.mjs <app.asar> (<path>... | --print <path>)\n");
    process.exit(2);
  }
  const archive = readFileSync(file);
  if (printAt !== -1) {
    const content = asarFile(archive, rest[1 - printAt]);
    if (content === null) {
      process.stderr.write(`check-asar: no file ${rest[1 - printAt]} in ${file}\n`);
      process.exit(1);
    }
    process.stdout.write(content);
  } else {
    const entries = new Set(asarEntries(archive));
    const missing = rest.filter((path) => !entries.has(path));
    if (missing.length > 0) {
      process.stderr.write(`check-asar: missing from ${file}: ${missing.join(", ")}\n`);
      process.exit(1);
    }
    process.stdout.write(
      `check-asar: ${rest.length} required files present (${entries.size} in all)\n`,
    );
  }
}
