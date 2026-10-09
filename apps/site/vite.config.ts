import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { readReleases, releaseListHtml } from "./src/changelog.ts";
import {
  availabilityAnswerHtml,
  downloadAnswerHtml,
  macDownloadHtml,
  publishedRelease,
  publishedVersion,
} from "./src/download.ts";
import { fillPlaceholders } from "./src/fill.ts";
import { pixelSvg } from "./src/pixel-font.ts";
import {
  billReceiptHtml,
  everyPlanComputersHtml,
  planCardsHtml,
  planPickerHtml,
  plansNoteHtml,
  termToggleHtml,
} from "./src/plans.ts";

const sitePort = Number(process.env.SITE_PORT ?? 5186);

/**
 * What the deploy knows about the Mac app: the version the release store publishes
 * (empty until the first release) and the app's origin. Both are needed to offer the
 * download; the version alone marks which changelog sections are out.
 */
const published = publishedVersion(process.env.HUSH_PUBLISHED_VERSION);
const release = publishedRelease(process.env.HUSH_APP_ORIGIN, process.env.HUSH_PUBLISHED_VERSION);

/** The desktop app's curated release notes: the changelog page's only source. */
const changelogPath = fileURLToPath(new URL("../desktop/CHANGELOG.md", import.meta.url));

const partial = (name: string) =>
  readFileSync(new URL(`./src/partials/${name}.html`, import.meta.url), "utf8");

export default defineConfig({
  // The site shares the app's brand and character art; one copy lives in apps/web.
  publicDir: "../web/public",
  plugins: [
    {
      name: "hush-site-html",
      // Shared partials, the Mac download control, the changelog from the desktop
      // CHANGELOG.md, plan cards, picker, receipt and notes from src/plans.ts (over the
      // shared catalog in @hush/contracts/plans), then pixel type as inline SVG: all
      // resolved before the page is served, with no runtime cost.
      transformIndexHtml: (html, context) => {
        const page = context.path.replace(/^\//, "") || "index.html";
        const filled = fillPlaceholders(html, [
          ["<site-header></site-header>", () => partial("header")],
          ["<site-footer></site-footer>", () => partial("footer")],
          ["<site-icons></site-icons>", () => partial("icons")],
          ["<mac-download></mac-download>", () => macDownloadHtml(release)],
          ["<availability-answer></availability-answer>", () => availabilityAnswerHtml(release)],
          ["<download-answer></download-answer>", () => downloadAnswerHtml(release)],
          // Read on every transform, so an edit shows on the next reload in dev.
          [
            "<release-list></release-list>",
            () => releaseListHtml(readReleases(readFileSync(changelogPath, "utf8")), published),
          ],
          ["<plan-cards></plan-cards>", planCardsHtml],
          ["<plans-note></plans-note>", plansNoteHtml],
          ["<plan-picker></plan-picker>", planPickerHtml],
          ["<bill-receipt></bill-receipt>", billReceiptHtml],
          ["<every-plan-computers></every-plan-computers>", everyPlanComputersHtml],
        ]);
        return filled
          .replaceAll("<term-toggle></term-toggle>", termToggleHtml)
          .replaceAll(`<a href="/${page}">`, () => `<a href="/${page}" aria-current="page">`)
          .replace(/<pixel-text>([^<]*)<\/pixel-text>/g, (_, text: string) => pixelSvg(text));
      },
      configureServer(server) {
        server.watcher.add(changelogPath);
        server.watcher.on("change", (file) => {
          if (file === changelogPath) server.ws.send({ type: "full-reload" });
        });
      },
    },
  ],
  build: {
    rollupOptions: {
      input: {
        main: new URL("./index.html", import.meta.url).pathname,
        pricing: new URL("./pricing.html", import.meta.url).pathname,
        changelog: new URL("./changelog.html", import.meta.url).pathname,
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: sitePort,
    strictPort: true,
  },
});
