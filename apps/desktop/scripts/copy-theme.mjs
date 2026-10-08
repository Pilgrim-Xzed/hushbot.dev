import { copyFile, mkdir } from "node:fs/promises";

// The renderer token file is the only source of native product colors too.
await mkdir(new URL("../dist/", import.meta.url), { recursive: true });
await copyFile(
  new URL("../../web/src/tokens.css", import.meta.url),
  new URL("../dist/tokens.css", import.meta.url),
);
