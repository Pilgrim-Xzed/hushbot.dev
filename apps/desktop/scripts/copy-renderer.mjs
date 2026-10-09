import { cp, rm, stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

// The built web app (apps/web/dist) becomes dist/renderer, which the shell
// serves under the app origin when packaged (see src/renderer-bundle.ts).
// `pnpm build:renderer` builds the web app first; this script only copies.
//
//   node scripts/copy-renderer.mjs [--from <dir>] [--to <dir>]

function option(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function directory(value, fallback) {
  return value === undefined ? fallback : pathToFileURL(value.endsWith("/") ? value : `${value}/`);
}

const source = directory(option("--from"), new URL("../../web/dist/", import.meta.url));
const target = directory(option("--to"), new URL("../dist/renderer/", import.meta.url));

async function isFile(url) {
  try {
    return (await stat(url)).isFile();
  } catch {
    return false;
  }
}

if (!(await isFile(new URL("index.html", source)))) {
  process.stderr.write(
    `copy-renderer: no web build at ${fileURLToPath(source)} (missing index.html).\n` +
      "Run `pnpm --filter @hush/web build` first, or `pnpm --filter @hush/desktop build:renderer`.\n",
  );
  process.exit(1);
}

await rm(target, { recursive: true, force: true });
await cp(source, target, { recursive: true });
