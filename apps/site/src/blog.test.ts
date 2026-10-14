import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { Post, PostFile } from "./blog";
import {
  postArticleHtml,
  postDate,
  postListHtml,
  postPage,
  readingMinutes,
  readPosts,
  requestedSlug,
} from "./blog";

const file = (name: string, title: string, date: string, body = "Some text.\n"): PostFile => ({
  name,
  text: `---\ntitle: ${title}\ndate: ${date}\nsummary: About ${title}.\n---\n\n${body}`,
});

const TEMPLATE = `<!doctype html>
<html><head>
<meta name="description" content="Notes from Hush." />
<title>Hush · Blog</title>
<link rel="stylesheet" href="/assets/blog-post-AbCd1234.css">
</head><body><main><blog-post></blog-post></main></body></html>`;

const POST: Post = {
  slug: "hello",
  title: 'Less is "more" <b>',
  date: "2026-10-14",
  summary: "One & done.",
  body: "## First\n\nText.",
};

test("posts are read from frontmatter and listed newest first, same-day by name", () => {
  const posts = readPosts([
    file("older.md", "Older", "2026-09-01"),
    file("b-same-day.md", "B", "2026-10-14"),
    file("a-same-day.md", "A", "2026-10-14"),
  ]);
  expect(posts.map((post) => post.slug)).toEqual(["a-same-day", "b-same-day", "older"]);
  expect(posts[2]).toEqual({
    slug: "older",
    title: "Older",
    date: "2026-09-01",
    summary: "About Older.",
    body: "Some text.",
  });
});

test("frontmatter tolerates quotes, blank lines and Windows line ends", () => {
  const [post] = readPosts([
    {
      name: "quoted.md",
      text: '---\r\ntitle: "Colons: fine"\r\n\r\ndate: 2026-10-14\r\nsummary: Short.\r\n---\r\nBody.\r\n',
    },
  ]);
  expect(post?.title).toBe("Colons: fine");
  expect(post?.body).toBe("Body.");
});

test("one pair of wrapping quotes comes off; any other quote is the author's", () => {
  const titleOf = (value: string) =>
    readPosts([
      { name: "q.md", text: `---\ntitle: ${value}\ndate: 2026-10-14\nsummary: S.\n---\nBody.` },
    ])[0]?.title;
  expect(titleOf('"Quoted"')).toBe("Quoted");
  expect(titleOf("'Single'")).toBe("Single");
  expect(titleOf('"It\'s fine"')).toBe("It's fine");
  expect(titleOf('"Ship it" said the bot, "now"')).toBe('"Ship it" said the bot, "now"');
  expect(titleOf("'90s and '00s")).toBe("'90s and '00s");
  expect(titleOf('"Half open')).toBe('"Half open');
});

test("a byte-order mark or spaces after a fence still read as frontmatter", () => {
  const [bom] = readPosts([
    { name: "bom.md", text: "\uFEFF---\ntitle: T\ndate: 2026-10-14\nsummary: S.\n---\nBody." },
  ]);
  expect(bom?.title).toBe("T");
  const [spaced] = readPosts([
    { name: "spaced.md", text: "--- \ntitle: T\ndate: 2026-10-14\nsummary: S.\n---\t\nBody." },
  ]);
  expect(spaced?.body).toBe("Body.");
});

test("a file the blog can't show truthfully stops the build", () => {
  const bad: [PostFile, RegExp][] = [
    [file("Upper.md", "T", "2026-10-14"), /name posts like/],
    [file("under_score.md", "T", "2026-10-14"), /name posts like/],
    [file("notes.txt", "T", "2026-10-14"), /name posts like/],
    [file("post.md", "T", "2026-10-14"), /template's name/],
    [file("bad-date.md", "T", "2026-02-30"), /YYYY-MM-DD/],
    [file("short-date.md", "T", "2026-1-4"), /YYYY-MM-DD/],
    [file("empty.md", "T", "2026-10-14", "\n\n"), /no text/],
    [{ name: "bare.md", text: "Just text." }, /frontmatter/],
    [{ name: "open.md", text: "---\ntitle: T\n" }, /frontmatter/],
    [{ name: "missing.md", text: "---\ntitle: T\ndate: 2026-10-14\n---\nBody" }, /summary/],
    [{ name: "extra.md", text: "---\ntitle: T\nauthor: Me\n---\nBody" }, /unknown/],
    [{ name: "twice.md", text: "---\ntitle: A\ntitle: B\n---\nBody" }, /twice/],
    // The title is the page's only h1: another one in the text is refused.
    [
      file("second-title.md", "T", "2026-10-14", "# Another title\n\nText."),
      /start headings at ##/,
    ],
    [file("title-only.md", "T", "2026-10-14", "# T\n"), /no text/],
    // A link that would show as plain text is refused, not silently dropped.
    [file("relative.md", "T", "2026-10-14", "See [pricing](pricing.html)."), /link "pricing"/],
    [file("anchor.md", "T", "2026-10-14", "- See [below](#below)."), /link "below"/],
    [file("script.md", "T", "2026-10-14", "> [x](javascript:alert(1))"), /link "x"/],
  ];
  for (const [input, message] of bad) expect(() => readPosts([input])).toThrow(message);
  expect(() =>
    readPosts([file("same.md", "A", "2026-10-14"), file("same.md", "B", "2026-10-13")]),
  ).toThrow(/share a name/);
  expect(readPosts([])).toEqual([]);
});

test("dev requests for a post are recognized, and Vite's own requests are left alone", () => {
  expect(requestedSlug("/blog/hello")).toBe("hello");
  expect(requestedSlug("/blog/hello.html")).toBe("hello");
  expect(requestedSlug("/blog/hello.html?ref=x#top")).toBe("hello");
  expect(requestedSlug("/blog/Nope.html")).toBe("Nope");
  expect(requestedSlug("/blog/")).toBe("");
  expect(requestedSlug("/blog/post.html?html-proxy&index=0.css")).toBeNull();
  expect(requestedSlug("/blog.html")).toBeNull();
  expect(requestedSlug("/blog")).toBeNull();
  expect(requestedSlug("/blog/a/b.html")).toBe("a/b");
  expect(requestedSlug("/src/blog.ts")).toBeNull();
});

test("a post page carries its own title, description and article, escaped", () => {
  const html = postPage(TEMPLATE, POST);
  expect(html).toContain("<title>Hush · Less is &quot;more&quot; &lt;b&gt;</title>");
  expect(html).toContain('<meta name="description" content="One &amp; done." />');
  expect(html).not.toContain("<blog-post>");
  expect(html).not.toContain("Notes from Hush.");
  expect(html).not.toContain("<b>");
  expect(postPage(TEMPLATE, { ...POST, title: "Meet the CMO bot." })).toContain(
    "<title>Hush · Meet the CMO bot</title>",
  );
  // The built template's hashed links are kept as they are.
  expect(html).toContain('href="/assets/blog-post-AbCd1234.css"');
});

test("a template that lost or doubled a slot is refused", () => {
  expect(() => postPage(TEMPLATE.replace("<blog-post></blog-post>", ""), POST)).toThrow(
    /<blog-post>/,
  );
  expect(() => postPage(TEMPLATE.replace(/<title>.*<\/title>/, ""), POST)).toThrow(/<title>/);
  expect(() => postPage(`${TEMPLATE}<title>x</title>`, POST)).toThrow(/<title>/);
  expect(() => postPage(TEMPLATE.replace(/<meta name="description"[^>]*>/, ""), POST)).toThrow(
    /description/,
  );
});

test("a post's markdown can never inject markup or a script link", () => {
  const html = postArticleHtml({
    ...POST,
    body: "## Hi\n\n<script>alert(1)</script> [click](javascript:alert(1)) [ok](https://example.com)",
  });
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("javascript:");
  expect(html).toContain('href="https://example.com/" rel="noopener"');
});

test("site paths link within the site, and code shows them as written", () => {
  const [post] = readPosts([
    file(
      "links.md",
      "T",
      "2026-10-14",
      "See [pricing](/pricing.html), [skills](/skills.html#seo), [mail](mailto:a@example.com) and `[x](/y)`.",
    ),
  ]);
  const html = post ? postArticleHtml(post) : "";
  expect(html).toContain('<a href="/pricing.html" rel="noopener">pricing</a>');
  expect(html).toContain('<a href="/skills.html#seo" rel="noopener">skills</a>');
  expect(html).toContain('<a href="mailto:a@example.com" rel="noopener">mail</a>');
  expect(html).toContain("<code>&#91;x&#93;(/y)</code>");
  expect(html).not.toContain("site.invalid");
  // Protocol-relative links are not site paths.
  expect(() => readPosts([file("other.md", "T", "2026-10-14", "[x](//example.com/a)")])).toThrow(
    /link "x"/,
  );
});

test("the list links every post at its address, newest first", () => {
  const posts = readPosts([
    file("older.md", "Older", "2026-09-01"),
    file("newer.md", "Newer <i>", "2026-10-01"),
  ]);
  const html = postListHtml(posts);
  expect(html.indexOf('href="/blog/newer.html"')).toBeLessThan(
    html.indexOf('href="/blog/older.html"'),
  );
  expect(html).toContain("Newer &lt;i&gt;");
  expect(html).not.toContain("<i>");
});

test("a heading that repeats the title is dropped, so the page keeps one h1", () => {
  const [post] = readPosts([file("same.md", "Same title", "2026-10-14", "# Same title\n\nText.")]);
  expect(post && postArticleHtml(post).match(/<h1[ >]/g)).toHaveLength(1);
});

test("dates read the same in every locale and time zone", () => {
  expect(postDate("2026-10-14")).toBe("14 Oct 2026");
  expect(postDate("2026-01-01")).toBe("1 Jan 2026");
  expect(postDate("2024-02-29")).toBe("29 Feb 2024");
  expect(postDate("2026-12-31")).toBe("31 Dec 2026");
});

test("reading time counts words, not markup, and never says zero", () => {
  expect(readingMinutes("Hi.")).toBe(1);
  expect(readingMinutes(`## Heading\n\n- ${"word ".repeat(400)}`)).toBe(2);
  expect(readingMinutes(`${"word ".repeat(500)}\n\n- - - ## **`)).toBe(3);
});

test("each entry carries its date, length, title and summary; only the newest is marked", () => {
  const html = postListHtml(
    readPosts([file("older.md", "Older", "2026-09-01"), file("newer.md", "Newer", "2026-10-01")]),
  );
  expect(html).toContain('id="posts"');
  expect(html.match(/<li class="post-entry/g)).toHaveLength(2);
  expect(html.match(/is-newest/g)).toHaveLength(1);
  expect(html).toContain('<li class="post-entry is-newest">');
  expect(html).toContain(
    '<time class="entry-date" datetime="2026-10-01"><span class="entry-day">1 Oct</span> <span class="entry-year">2026</span></time>',
  );
  expect(html).toContain('<p class="entry-length">1 min read</p>');
  expect(html).toContain('<h2 class="entry-title"><a href="/blog/newer.html">Newer</a></h2>');
  expect(html).toContain('<p class="entry-summary">About Newer.</p>');
  expect(html).toContain("The beginning.");
});

test("with no posts, the list says so instead of showing an empty timeline", () => {
  const html = postListHtml([]);
  expect(html).toContain('id="posts"');
  expect(html).toContain("Nothing declassified yet.");
  expect(html).toContain('src="/assets/hush.png"');
  expect(html).not.toContain("<ol");
});

test("a post's hero leads back to the blog and shows its date and length", () => {
  const html = postArticleHtml(POST);
  expect(html).toContain('<a class="hero-kicker" href="/blog.html">');
  expect(html).toContain('<h1 id="post-title">Less is &quot;more&quot; &lt;b&gt;</h1>');
  expect(html).toContain('<p class="hero-description">One &amp; done.</p>');
  expect(html).toContain('<time class="soft-pill" datetime="2026-10-14">14 Oct 2026</time>');
  expect(html).toContain('<span class="soft-pill">1 min read</span>');
  expect(html).toContain('<article class="prose"><h2>First</h2>');
  expect(html).toContain('<a class="text-link" href="/blog.html">All posts');
  // The title names one landmark, the hero, not every section on the page.
  expect(html.match(/aria-labelledby="post-title"/g)).toHaveLength(1);
});

// The real posts: they parse, fill the template, and claim only what Hush does today.
const blogDir = new URL("../blog/", import.meta.url);
const realFiles: PostFile[] = readdirSync(blogDir)
  .filter((name) => name.endsWith(".md"))
  .map((name) => ({ name, text: readFileSync(new URL(name, blogDir), "utf8") }));

test("the posts in apps/site/blog parse and fill the template", () => {
  const posts = readPosts(realFiles);
  expect(posts).toHaveLength(realFiles.length);
  for (const post of posts) {
    const html = postPage(TEMPLATE, post);
    expect(html).toContain(`<title>Hush · ${post.title.replace(/\.$/, "")}</title>`);
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
  }
});

test("no post claims confidential AI, self-hosting or open source", () => {
  for (const { name, text } of realFiles) {
    expect(text, name).not.toMatch(
      /confidential|trusted execution|private inference|self-host|open[- ]source/i,
    );
    expect(text, name).not.toMatch(/\bTEEs?\b|\bNEAR\b/);
  }
});
