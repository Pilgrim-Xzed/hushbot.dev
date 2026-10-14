import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import type { PostFile } from "./src/blog.ts";
import { postListHtml, postPage, readPosts, requestedSlug } from "./src/blog.ts";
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
import { skillListHtml, templateListHtml } from "./src/resources.ts";
import { socialLinksHtml } from "./src/social.ts";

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

/** The blog's posts, one markdown file each, and the page every post is filled into. */
const blogDir = fileURLToPath(new URL("./blog", import.meta.url));
const postTemplate = "blog/post.html";
const postTemplatePath = fileURLToPath(new URL(`./${postTemplate}`, import.meta.url));

/** Every post file, read fresh, so an edit shows on the next reload in dev. */
const readPostFiles = (): PostFile[] =>
  existsSync(blogDir)
    ? readdirSync(blogDir)
        .filter((name) => name.endsWith(".md"))
        .map((name) => ({ name, text: readFileSync(join(blogDir, name), "utf8") }))
    : [];

const partial = (name: string) =>
  readFileSync(new URL(`./src/partials/${name}.html`, import.meta.url), "utf8");

const page = (path: string) => fileURLToPath(new URL(`./${path}`, import.meta.url));

export default defineConfig({
  // The site shares the app's brand and character art; one copy lives in apps/web.
  publicDir: "../web/public",
  plugins: [
    {
      name: "hush-site-html",
      // Shared partials, the Mac download control, the changelog from the desktop
      // CHANGELOG.md, plan cards, picker, receipt and notes from src/plans.ts (over the
      // shared catalog in @hush/contracts/plans), the blog list, skills and templates,
      // then pixel type as inline SVG: all resolved before the page is served, with no
      // runtime cost. A post's own content is filled later, by hush-blog-posts.
      transformIndexHtml: (html, context) => {
        const path = context.path.replace(/^\//, "") || "index.html";
        // A post marks Blog as the current page.
        const current = path.startsWith("blog/") ? "blog.html" : path;
        const filled = fillPlaceholders(html, [
          ["<site-header></site-header>", () => partial("header")],
          ["<site-footer></site-footer>", () => partial("footer")],
          // Inside the footer partial, so after it.
          ["<social-links></social-links>", () => socialLinksHtml()],
          ["<site-icons></site-icons>", () => partial("icons")],
          ["<mac-download></mac-download>", () => macDownloadHtml(release)],
          ["<availability-answer></availability-answer>", () => availabilityAnswerHtml(release)],
          ["<download-answer></download-answer>", () => downloadAnswerHtml(release)],
          // Read on every transform, so an edit shows on the next reload in dev.
          [
            "<release-list></release-list>",
            () => releaseListHtml(readReleases(readFileSync(changelogPath, "utf8")), published),
          ],
          ["<post-list></post-list>", () => postListHtml(readPosts(readPostFiles()))],
          ["<skill-list></skill-list>", () => skillListHtml()],
          ["<template-list></template-list>", () => templateListHtml()],
          ["<plan-cards></plan-cards>", planCardsHtml],
          ["<plans-note></plans-note>", plansNoteHtml],
          ["<plan-picker></plan-picker>", planPickerHtml],
          ["<bill-receipt></bill-receipt>", billReceiptHtml],
          ["<every-plan-computers></every-plan-computers>", everyPlanComputersHtml],
        ]);
        return filled
          .replaceAll("<term-toggle></term-toggle>", termToggleHtml)
          .replaceAll(`<a href="/${current}">`, () => `<a href="/${current}" aria-current="page">`)
          .replace(/<pixel-text>([^<]*)<\/pixel-text>/g, (_, text: string) => pixelSvg(text));
      },
      configureServer(server) {
        server.watcher.add([changelogPath, blogDir]);
        server.watcher.on("all", (_, file) => {
          if (file === changelogPath || dirname(file) === blogDir) {
            server.ws.send({ type: "full-reload" });
          }
        });
      },
    },
    {
      // One page per post from blog/post.html: served on request in dev, emitted from the
      // built template in a build (hashed asset links intact), with the bare template
      // left out. After Vite's own HTML plugin, which emits the built pages.
      name: "hush-blog-posts",
      enforce: "post",
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          const slug = requestedSlug(req.url ?? "");
          if (slug === null || (req.method !== "GET" && req.method !== "HEAD")) return next();
          // As nginx answers in production (infra/site/nginx.conf): blog/ has no index.
          if (slug === "") {
            res.statusCode = 301;
            res.setHeader("Location", "/blog.html");
            res.end();
            return;
          }
          try {
            const post = readPosts(readPostFiles()).find((candidate) => candidate.slug === slug);
            if (!post) {
              res.statusCode = 404;
              res.end("Not found");
              return;
            }
            const template = await server.transformIndexHtml(
              `/blog/${slug}.html`,
              readFileSync(postTemplatePath, "utf8"),
              req.originalUrl,
            );
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.end(postPage(template, post));
          } catch (error) {
            next(error);
          }
        });
      },
      generateBundle(_, bundle) {
        const template = bundle[postTemplate];
        if (template?.type !== "asset") return this.error(`${postTemplate} was not built.`);
        const html =
          typeof template.source === "string"
            ? template.source
            : new TextDecoder().decode(template.source);
        delete bundle[postTemplate];
        for (const post of readPosts(readPostFiles())) {
          this.emitFile({
            type: "asset",
            fileName: `blog/${post.slug}.html`,
            source: postPage(html, post),
          });
        }
      },
    },
  ],
  build: {
    rollupOptions: {
      // Shared stylesheets are linked in the order their pages first appear here, so the
      // post template comes before the blog list: prose.css, then blog.css, as in dev.
      input: {
        main: page("index.html"),
        pricing: page("pricing.html"),
        changelog: page("changelog.html"),
        "blog-post": page(postTemplate),
        blog: page("blog.html"),
        skills: page("skills.html"),
        templates: page("templates.html"),
        privacy: page("privacy.html"),
        terms: page("terms.html"),
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: sitePort,
    strictPort: true,
  },
});
