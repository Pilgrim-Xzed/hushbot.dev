import type { MarkdownInline, MarkdownList } from "../../../packages/contracts/src/markdown.ts";
import {
  markdownToHtml,
  parseMarkdown,
  parseMarkdownInline,
} from "../../../packages/contracts/src/markdown.ts";
import { escapeHtml } from "./plans.ts";

/**
 * The blog, rendered at build time from apps/site/blog/<slug>.md: the list on
 * /blog.html and one page per post at /blog/<slug>.html, filled into the built
 * blog/post.html template. Imported only by vite.config.ts and tests, never by a
 * module that ships to the browser. A post opens with three fields of frontmatter,
 * then markdown in the subset Space pages use (`markdownToHtml`), headings from `##`:
 *
 *   ---
 *   title: Signing up asks for nothing.
 *   date: 2026-10-14
 *   summary: One random number, shown once.
 *   ---
 *
 * A value may be wrapped in one pair of quotes, double or single; any other quote is
 * text. Links open for https://, mailto: and site paths like /pricing.html.
 */

/** A post's source: its file name in apps/site/blog (`<slug>.md`) and its text. */
export type PostFile = { name: string; text: string };

export type Post = {
  /** The file name without `.md`: the post lives at `/blog/<slug>.html`. */
  slug: string;
  title: string;
  /** YYYY-MM-DD, a real calendar date. */
  date: string;
  summary: string;
  /** The markdown after the frontmatter, never empty. */
  body: string;
};

/** The per-post template's own name; no post may take its address. */
export const POST_TEMPLATE_SLUG = "post";

const FILE_NAME = /^([a-z0-9-]+)\.md$/;
const FIELDS = ["title", "date", "summary"] as const;
type Field = (typeof FIELDS)[number];

const isField = (key: string): key is Field => (FIELDS as readonly string[]).includes(key);

function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** A frontmatter value without the one pair of quotes that may wrap it; nothing is unescaped. */
function unquote(value: string): string {
  const wrapped = /^"([^"]*)"$/.exec(value) ?? /^'([^']*)'$/.exec(value);
  return (wrapped?.[1] ?? value).trim();
}

/**
 * Site paths ("/pricing.html") open from the post: the shared renderer keeps only absolute
 * links, so they go in under this stand-in origin, which the HTML then loses again.
 */
const SITE_ORIGIN = "https://site.invalid";

const withSiteOrigin = (markdown: string) => markdown.replace(/\]\(\/(?!\/)/g, `](${SITE_ORIGIN}/`);

/** A post's markdown as HTML, its site paths kept as site paths. */
function bodyHtml(post: Pick<Post, "title" | "body">): string {
  return markdownToHtml(withSiteOrigin(post.body), { dropTitle: post.title }).replaceAll(
    SITE_ORIGIN,
    "",
  );
}

/** The labels of links in a post that the renderer would show as plain text. */
function closedLinks(body: string): string[] {
  const labels: string[] = [];
  const label = (nodes: readonly MarkdownInline[]): string =>
    nodes
      .map((node) =>
        node.kind === "text" || node.kind === "code" ? node.text : label(node.children),
      )
      .join("");
  const walk = (nodes: readonly MarkdownInline[]) => {
    for (const node of nodes) {
      if (node.kind === "link" && node.href === null) labels.push(label(node.children));
      if (node.kind !== "text" && node.kind !== "code") walk(node.children);
    }
  };
  const inline = (text: string) => walk(parseMarkdownInline(text));
  const list = (items: MarkdownList) => {
    for (const item of items.items) {
      inline(item.text);
      for (const nested of item.lists) list(nested);
    }
  };
  for (const block of parseMarkdown(withSiteOrigin(body))) {
    if (block.kind === "heading" || block.kind === "paragraph") inline(block.text);
    else if (block.kind === "list") list(block.list);
    else if (block.kind === "quote")
      for (const paragraph of block.paragraphs) inline(paragraph.text);
  }
  return labels;
}

function readPost({ name, text }: PostFile): Post {
  const slug = FILE_NAME.exec(name)?.[1];
  if (slug === undefined) throw new Error(`blog/${name}: name posts like my-post.md.`);
  if (slug === POST_TEMPLATE_SLUG) throw new Error(`blog/${name}: "post" is the template's name.`);
  // An editor's byte-order mark, or spaces after a fence, change nothing the file says.
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const isFence = (line: string | undefined) => line?.trimEnd() === "---";
  const end = lines.findIndex((line, index) => index > 0 && isFence(line));
  if (!isFence(lines[0]) || end === -1) throw new Error(`blog/${name}: open with frontmatter.`);
  const fields: Partial<Record<Field, string>> = {};
  for (const line of lines.slice(1, end)) {
    if (line.trim() === "") continue;
    const match = /^([a-z]+):\s*(.*)$/.exec(line);
    const key = match?.[1] ?? "";
    if (!match || !isField(key)) throw new Error(`blog/${name}: unknown frontmatter "${line}".`);
    if (fields[key] !== undefined) throw new Error(`blog/${name}: ${key} is set twice.`);
    fields[key] = unquote((match[2] ?? "").trim());
  }
  const missing = FIELDS.find((field) => !fields[field]);
  if (missing) throw new Error(`blog/${name}: ${missing} is missing.`);
  const { title = "", date = "", summary = "" } = fields;
  if (!isCalendarDate(date)) throw new Error(`blog/${name}: date must be YYYY-MM-DD.`);
  const body = lines
    .slice(end + 1)
    .join("\n")
    .trim();
  if (body === "") throw new Error(`blog/${name}: the post has no text.`);
  // The title is the page's only h1; a heading repeating it is dropped, any other refused.
  const html = bodyHtml({ title, body });
  if (html.includes("<h1>")) throw new Error(`blog/${name}: start headings at ##.`);
  if (html === "") throw new Error(`blog/${name}: the post has no text.`);
  const [closed] = closedLinks(body);
  if (closed !== undefined) {
    throw new Error(
      `blog/${name}: the link "${closed}" can't open; use https://, mailto: or a path like /pricing.html.`,
    );
  }
  return { slug, title, date, summary, body };
}

/** Every post, newest first (same day: by slug). Throws on a file the blog can't show truthfully. */
export function readPosts(files: readonly PostFile[]): Post[] {
  const posts = files.map(readPost);
  const slugs = new Set(posts.map((post) => post.slug));
  if (slugs.size !== posts.length) throw new Error("Two blog posts share a name.");
  return posts.sort((a, b) =>
    a.date === b.date ? a.slug.localeCompare(b.slug) : a.date < b.date ? 1 : -1,
  );
}

/** A post's address. */
export const postHref = (slug: string) => `/blog/${slug}.html`;

/**
 * The slug a dev-server request under /blog/ asks for (`/blog/<slug>` or
 * `/blog/<slug>.html`), else null. The slug is unchecked: anything under /blog/ that no
 * post answers is a 404, as in production. Vite's own requests (html-proxy and friends)
 * carry a query and are left alone.
 */
export function requestedSlug(url: string): string | null {
  const path = url.split("#")[0] ?? "";
  const at = path.indexOf("?");
  const pathname = at === -1 ? path : path.slice(0, at);
  const query = at === -1 ? "" : path.slice(at + 1);
  if (/(^|&)(html-proxy|import|raw|url|direct)(&|=|$)/.test(query)) return null;
  const match = /^\/blog\/(.*?)(?:\.html)?$/.exec(pathname);
  return match ? (match[1] ?? "") : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A post date's parts, read from the string alone: no locale, no time zone. */
function dateParts(date: string): { dayMonth: string; year: string } {
  const [year = "", month = "", day = ""] = date.split("-");
  return { dayMonth: `${Number(day)} ${MONTHS[Number(month) - 1] ?? ""}`, year };
}

/** A post's date as the page shows it: "14 Oct 2026". */
export function postDate(date: string): string {
  const { dayMonth, year } = dateParts(date);
  return `${dayMonth} ${year}`;
}

/** Minutes to read at about 200 words a minute, never less than one. */
export function readingMinutes(body: string): number {
  const words = body.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  return Math.max(1, Math.round(words / 200));
}

const readingLine = (post: Post) => `${readingMinutes(post.body)} min read`;

const MASCOT = '<img src="/assets/hush.png" width="254" height="280" alt="" loading="lazy" />';

/**
 * The list on /blog.html, on the changelog's timeline: dates on the left, a hairline rail
 * with a node per post (the newest filled), each post's title and summary on the right,
 * and Hush where the rail begins. With no posts, Hush alone says so.
 */
export function postListHtml(posts: readonly Post[]): string {
  if (posts.length === 0) {
    return `<section class="posts" id="posts" aria-label="Posts">
  <div class="wrap posts-empty">
    ${MASCOT}
    <p>Nothing declassified yet.</p>
  </div>
</section>`;
  }
  const entries = posts
    .map((post, i) => {
      const { dayMonth, year } = dateParts(post.date);
      return `<li class="post-entry${i === 0 ? " is-newest" : ""}">
  <div class="entry-meta">
    <time class="entry-date" datetime="${post.date}"><span class="entry-day">${dayMonth}</span> <span class="entry-year">${year}</span></time>
  </div>
  <div class="entry-body">
    <p class="entry-length">${readingLine(post)}</p>
    <h2 class="entry-title"><a href="${postHref(post.slug)}">${escapeHtml(post.title)}</a></h2>
    <p class="entry-summary">${escapeHtml(post.summary)}</p>
  </div>
</li>`;
    })
    .join("\n");
  return `<section class="posts" id="posts" aria-label="Posts">
  <div class="wrap posts-wrap">
    <ol class="post-list">
${entries}
    </ol>
    <div class="posts-start">
      ${MASCOT}
      <p>The beginning.</p>
    </div>
  </div>
</section>`;
}

/**
 * A post's page content: its hero (a way back to the blog, the title, the summary, the
 * date and length) and the article, closed by Hush and a link to every post.
 */
export function postArticleHtml(post: Post): string {
  return `<section class="launch-hero post-hero" aria-labelledby="post-title">
  <div class="wrap hero-content">
    <a class="hero-kicker" href="/blog.html"><svg class="icon" aria-hidden="true"><use href="#i-arrow"/></svg> Blog</a>
    <h1 id="post-title">${escapeHtml(post.title)}</h1>
    <p class="hero-description">${escapeHtml(post.summary)}</p>
    <p class="post-facts"><time class="soft-pill" datetime="${post.date}">${postDate(post.date)}</time><span class="soft-pill">${readingLine(post)}</span></p>
  </div>
</section>
<section class="prose-section">
  <div class="wrap">
    <article class="prose">${bodyHtml(post)}</article>
    <div class="post-end">
      ${MASCOT}
      <p>End of file.</p>
      <a class="text-link" href="/blog.html">All posts <span aria-hidden="true">↗</span></a>
    </div>
  </div>
</section>`;
}

const TITLE = /<title>[^<]*<\/title>/;
const DESCRIPTION = /<meta name="description" content="[^"]*"\s*\/?>/;
const ARTICLE = "<blog-post></blog-post>";

function fillOnce(html: string, pattern: RegExp | string, content: string, what: string): string {
  const count =
    typeof pattern === "string"
      ? html.split(pattern).length - 1
      : (html.match(new RegExp(pattern.source, "g")) ?? []).length;
  if (count !== 1) throw new Error(`blog/post.html needs exactly one ${what}.`);
  return html.replace(pattern, () => content);
}

/**
 * A post's finished page: the template (already through the site's HTML transform, and
 * in a build already pointing at hashed assets) with the post's article, title and
 * description filled in. Throws if the template lost a slot, so no post ships as "Blog".
 */
export function postPage(templateHtml: string, post: Post): string {
  let html = fillOnce(templateHtml, ARTICLE, postArticleHtml(post), ARTICLE);
  // A headline's closing period reads as noise in a tab: "Hush · Meet the CMO bot".
  const tabTitle = post.title.replace(/\.$/, "");
  html = fillOnce(html, TITLE, `<title>Hush · ${escapeHtml(tabTitle)}</title>`, "<title>");
  return fillOnce(
    html,
    DESCRIPTION,
    `<meta name="description" content="${escapeHtml(post.summary)}" />`,
    "meta description",
  );
}
