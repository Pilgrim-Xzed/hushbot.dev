/**
 * Builds the E2B template the cloud computer boots from:
 *
 *   pnpm computer:e2b-template [<image>] [<template>]
 *
 * E2B cannot build the multi-stage infra/computer/Dockerfile, so the template
 * starts from the published desktop image and overlays the control service
 * from this checkout. It has no start command: E2B
 * snapshots a start command's process into the template, which would bake one
 * control token into every sandbox, so the adapter boots each sandbox's
 * desktop itself with that machine's own token. Every sandbox gets the
 * template's resources, and one sandbox serves all of an owner's cloud bots,
 * a screen and a browser each. Rerunning the script rebuilds the template;
 * sandboxes created afterwards get the new resources. Reads E2B_API_KEY (and
 * the optional E2B_DOMAIN) from the environment and prints only the
 * template's id and name.
 */
import { fileURLToPath } from "node:url";
import { Template } from "e2b";
import { COMPUTER_IMAGE } from "./computer-image.ts";

const DEFAULT_TEMPLATE = "hush-computer";
// Room for several bots' screens and browsers at once; 8 GiB is the most a
// Hobby team may give a template.
const CPU_COUNT = 4;
const MEMORY_MB = 8192;

const [image = COMPUTER_IMAGE, name = DEFAULT_TEMPLATE] = process.argv.slice(2);
const apiKey = process.env.E2B_API_KEY;
if (!apiKey) {
  console.error("Set E2B_API_KEY to build the template.");
  process.exit(1);
}

// Copy only these public runtime files, never the repository or environment.
// Otherwise rebuilding the template silently keeps the published image's old
// control protocol even after the app and adapters have been upgraded. 90-hush
// passes each screen's egress port to Chromium, so it travels with egress.py.
// The overlay is the image's own install step (install.sh) run again over this
// checkout's files, so a published image built from this checkout makes it a
// no-op: same files, same contents, same modes. The SDK tars the context like
// Docker's COPY and honours infra/computer/.dockerignore.
const template = Template({
  fileContextPath: fileURLToPath(new URL("../../../infra/computer/", import.meta.url)),
})
  .fromImage(image)
  .setUser("root")
  .copy(
    [
      "start.sh",
      "install.sh",
      "control.py",
      "browser.py",
      "cookies.py",
      "cookie-host.py",
      "egress.py",
    ],
    "/opt/hush/",
    { user: "root" },
  )
  .copy("desktop/", "/opt/hush/desktop/", { user: "root" })
  .runCmd("sed -i 's/\\r$//' /opt/hush/install.sh && bash /opt/hush/install.sh", { user: "root" })
  .setUser("hush")
  .setWorkdir("/home/hush");

try {
  const build = await Template.build(template, name, {
    apiKey,
    logger: {},
    ...(process.env.E2B_DOMAIN ? { domain: process.env.E2B_DOMAIN } : {}),
    cpuCount: CPU_COUNT,
    memoryMB: MEMORY_MB,
  });
  console.log(`${build.templateId} ${build.name}`);
} catch {
  // SDK errors may include private endpoints or upload credentials.
  console.error("The template build failed. Check its status in the E2B dashboard.");
  process.exit(1);
}
