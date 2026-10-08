import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { pixelSvg } from "./src/pixel-font.ts";
import { planCardsHtml, plansNoteHtml, termToggleHtml } from "./src/plans.ts";

const sitePort = Number(process.env.SITE_PORT ?? 5186);

const partial = (name: string) =>
  readFileSync(new URL(`./src/partials/${name}.html`, import.meta.url), "utf8");

export default defineConfig({
  // The site shares the app's brand and character art; one copy lives in apps/web.
  publicDir: "../web/public",
  plugins: [
    {
      name: "hush-site-html",
      // Shared header and footer, plan cards, term toggles and the price note from
      // src/plans.ts (over the shared catalog in @hush/contracts/plans), then pixel type as
      // inline SVG: all resolved before the page is served, with no runtime cost.
      transformIndexHtml: (html, context) => {
        const page = context.path.replace(/^\//, "") || "index.html";
        return html
          .replace("<site-header></site-header>", partial("header"))
          .replace("<site-footer></site-footer>", partial("footer"))
          .replace("<plan-cards></plan-cards>", planCardsHtml())
          .replace("<plans-note></plans-note>", plansNoteHtml())
          .replaceAll("<term-toggle></term-toggle>", termToggleHtml())
          .replace(`<a href="/${page}">`, `<a href="/${page}" aria-current="page">`)
          .replace(/<pixel-text>([^<]*)<\/pixel-text>/g, (_, text: string) => pixelSvg(text));
      },
    },
  ],
  build: {
    rollupOptions: {
      input: {
        main: new URL("./index.html", import.meta.url).pathname,
        pricing: new URL("./pricing.html", import.meta.url).pathname,
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: sitePort,
    strictPort: true,
  },
});
