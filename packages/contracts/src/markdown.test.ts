import { describe, expect, it } from "vitest";
import type { MarkdownBlock, MarkdownInline, MarkdownList } from "./markdown.js";
import {
  escapeHtml,
  markdownToHtml,
  parseMarkdown,
  parseMarkdownInline,
  safeHref,
  splitStableMarkdown,
} from "./markdown.js";
import { PAGE_BODY_MAX_LENGTH } from "./spaces.js";

/** What a reader sees of inline nodes: line breaks render as <br>, which has no text. */
function inlineText(nodes: readonly MarkdownInline[]): string {
  return nodes
    .map((node) =>
      node.kind === "text"
        ? node.text.replaceAll("\n", "")
        : node.kind === "code"
          ? node.text
          : inlineText(node.children),
    )
    .join("");
}

const textOf = (text: string) => inlineText(parseMarkdownInline(text));

function listText(list: MarkdownList): string {
  return list.items.map((item) => textOf(item.text) + item.lists.map(listText).join("")).join("");
}

/** One block as the web renderer outlines it: `tag: textContent`, with # as h2. */
function outlineOf(block: MarkdownBlock): string {
  switch (block.kind) {
    case "heading":
      return `h${block.level + 1}: ${textOf(block.text)}`;
    case "paragraph":
      return `p: ${textOf(block.text)}`;
    case "list":
      return `${block.list.ordered ? "ol" : "ul"}: ${listText(block.list)}`;
    case "quote":
      return `blockquote: ${block.paragraphs.map((paragraph) => textOf(paragraph.text)).join("")}`;
    case "code":
      return `pre: ${block.text}`;
    case "rule":
      return "hr: ";
  }
}

/** The same strings apps/web/src/lib/markdown.test.tsx expects of its rendered DOM. */
function webOutline(blocks: readonly MarkdownBlock[]): string[] {
  return blocks.map(outlineOf);
}

describe("parseMarkdown", () => {
  it("parses the web renderer's fixtures to the outlines it renders", () => {
    for (const [source, outline] of [
      [
        "# Soup\n## Stock\n### Salt\n#### Pepper\n#hashtag",
        ["h2: Soup", "h3: Stock", "h4: Salt", "p: #### Pepper#hashtag"],
      ],
      [
        "First line\nsecond line\n\n\nNext paragraph",
        ["p: First linesecond line", "p: Next paragraph"],
      ],
      [
        "- one\n* two\n  - nested\n    - deeper\n\n3. three\n4. four",
        ["ul: onetwonesteddeeper", "ol: threefour"],
      ],
      [
        "> quoted\n> still quoted\n>\n> second\n\n```js\nconst a = **1**;\n# not a heading\n```\n\n---",
        ["blockquote: quotedstill quotedsecond", "pre: const a = **1**;\n# not a heading", "hr: "],
      ],
      ["```\nopen code", ["pre: open code"]],
      ["Notes:\n- salt\nMore\n# Title", ["p: Notes:", "ul: salt", "p: More", "h2: Title"]],
      ["  \n\n", []],
    ] as const) {
      expect(webOutline(parseMarkdown(source)), source).toEqual(outline);
    }
  });

  it("keeps one nested list level, numbered starts and task states", () => {
    const [bullets, numbers] = parseMarkdown(
      "- one\n* two\n  - nested\n    - deeper\n\n3. three\n4. four",
    );
    expect(bullets?.kind === "list" && bullets.list.items[1]?.lists[0]?.items).toHaveLength(2);
    expect(bullets?.kind === "list" && bullets.list.items[1]?.lists[0]?.items[1]?.lists).toEqual(
      [],
    );
    expect(numbers?.kind === "list" && numbers.list).toMatchObject({ ordered: true, start: 3 });
    const [tasks] = parseMarkdown("- [ ] buy salt\n- [x] boil water\n- [X] stir\n- plain");
    expect(
      tasks?.kind === "list" && tasks.list.items.map((item) => [item.text, item.task]),
    ).toEqual([
      ["buy salt", false],
      ["boil water", true],
      ["stir", true],
      ["plain", null],
    ]);
  });

  it("parses inline markup as the web renders it", () => {
    const nodes = parseMarkdownInline("**bold** and *italic* with `**code**`, *a **b** c*");
    expect(nodes.map((node) => node.kind)).toEqual([
      "strong",
      "text",
      "em",
      "text",
      "code",
      "text",
      "em",
    ]);
    expect(textOf("2 * 3 * 4 and **open and `tick")).toBe("2 * 3 * 4 and **open and `tick");
    expect(textOf("\\*not italic\\* and \\[not](https://example.com)")).toBe(
      "*not italic* and [not](https://example.com)",
    );
    const [link] = parseMarkdownInline("[Example](https://example.com/a_(b))");
    expect(link).toMatchObject({ kind: "link", href: "https://example.com/a_(b)" });
    const [unsafe] = parseMarkdownInline("[a](javascript:alert(1))");
    expect(unsafe).toMatchObject({ kind: "link", href: null });
    expect(textOf("![a cat](https://example.com/cat.png)")).toBe("a cat");
  });
});

describe("fence info", () => {
  it("keeps a fence's info string, trimmed, and none when it is empty", () => {
    expect(parseMarkdown("```js\nconst a = 1;\n```")).toEqual([
      { kind: "code", at: 0, text: "const a = 1;", info: "js" },
    ]);
    expect(parseMarkdown('Intro\n\n````  post channel="x" title="Hi"  \nHello\n````')).toEqual([
      { kind: "paragraph", at: 0, text: "Intro" },
      { kind: "code", at: 2, text: "Hello", info: 'post channel="x" title="Hi"' },
    ]);
    const [plain] = parseMarkdown("```\ncode\n```");
    expect(plain).toEqual({ kind: "code", at: 0, text: "code" });
    expect(plain).not.toHaveProperty("info");
    expect(parseMarkdown("```   \ncode")[0]).not.toHaveProperty("info");
  });
});

describe("splitStableMarkdown", () => {
  it("cuts at the last blank line outside a fence", () => {
    expect(splitStableMarkdown("First\n\nSecond\n\nThird still")).toEqual({
      stable: "First\n\nSecond\n",
      tail: "Third still",
    });
    expect(splitStableMarkdown("Just a para\ngrowing")).toEqual({
      stable: "",
      tail: "Just a para\ngrowing",
    });
    const open = "Intro\n\n```js\nconst a = 1;\n\nconst b = 2;";
    expect(splitStableMarkdown(open)).toEqual({
      stable: "Intro\n",
      tail: "```js\nconst a = 1;\n\nconst b = 2;",
    });
    const source = "# Title\n\n- one\n- two\n\n> quote\n\n```\ncode\n\nmore\n```\n\nLast";
    const { stable, tail } = splitStableMarkdown(source);
    expect(webOutline(parseMarkdown(`${stable}\n${tail}`))).toEqual(
      webOutline(parseMarkdown(source)),
    );
  });
});

describe("safeHref", () => {
  it("keeps only http, https and mailto destinations", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com/");
    expect(safeHref("HTTPS://EXAMPLE.COM/A")).toBe("https://example.com/A");
    expect(safeHref("mailto:owner@example.com")).toBe("mailto:owner@example.com");
    for (const bad of [
      " javascript:alert(1)",
      "data:text/plain,hi",
      "blob:https://example.com/id",
      "//example.com",
      "",
    ]) {
      expect(safeHref(bad)).toBeNull();
    }
  });
});

describe("escapeHtml", () => {
  it("turns plain text into HTML that reads the same and runs nothing", () => {
    // A model-written title a CMS stores as HTML: no tag, attribute or shortcode survives.
    expect(
      escapeHtml(`Launch <img src=x onerror="alert('1')"> & [embed]https://example.org[/embed]`),
    ).toBe(
      "Launch &lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt; &amp; &#91;embed&#93;https://example.org&#91;/embed&#93;",
    );
    expect(escapeHtml("Plain title")).toBe("Plain title");
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
  });
});

describe("markdownToHtml", () => {
  it("renders headings h1 to h3, paragraphs with their line breaks, and rules", () => {
    expect(markdownToHtml("# Soup\n## Stock\n### Salt\n#### Pepper\n#hashtag")).toBe(
      "<h1>Soup</h1>\n<h2>Stock</h2>\n<h3>Salt</h3>\n<p>#### Pepper<br>#hashtag</p>",
    );
    expect(markdownToHtml("First line\nsecond line\n\n\nNext paragraph\n\n---")).toBe(
      "<p>First line<br>second line</p>\n<p>Next paragraph</p>\n<hr>",
    );
    expect(markdownToHtml("  \n\n")).toBe("");
  });

  it("renders lists with one nested level, numbered starts and task states", () => {
    expect(markdownToHtml("- one\n* two\n  - nested\n    - deeper\n\n3. three\n4. four")).toBe(
      '<ul><li>one</li><li>two<ul><li>nested</li><li>deeper</li></ul></li></ul>\n<ol start="3"><li>three</li><li>four</li></ol>',
    );
    expect(markdownToHtml("1. first\n   1. inner\n2. second")).toBe(
      "<ol><li>first<ol><li>inner</li></ol></li><li>second</li></ol>",
    );
    expect(markdownToHtml("- [ ] buy salt\n- [x] boil water")).toBe(
      "<ul><li>☐ buy salt</li><li>☑ boil water</li></ul>",
    );
  });

  it("renders quotes and fenced code, keeping code exactly and escaped", () => {
    expect(
      markdownToHtml(
        "> quoted\n> still quoted\n>\n> second\n\n```js\nconst a = **1** < 2;\n\n# not a heading\n```",
      ),
    ).toBe(
      "<blockquote><p>quoted<br>still quoted</p><p>second</p></blockquote>\n<pre><code>const a = **1** &lt; 2;\n\n# not a heading</code></pre>",
    );
    expect(markdownToHtml("```\nopen code")).toBe("<pre><code>open code</code></pre>");
  });

  it("renders bold, italic, inline code and safe links", () => {
    expect(markdownToHtml("**bold** and *italic* with `**code**`, *a **b** c*")).toBe(
      "<p><strong>bold</strong> and <em>italic</em> with <code>**code**</code>, <em>a <strong>b</strong> c</em></p>",
    );
    expect(
      markdownToHtml(
        "[Example](https://example.com/a_(b)?x=1&y='2') [plain](http://example.org) [mail](mailto:owner@example.com) [**bold**](https://example.com/b)",
      ),
    ).toBe(
      '<p><a href="https://example.com/a_(b)?x=1&amp;y=%272%27" rel="noopener">Example</a> <a href="http://example.org/" rel="noopener">plain</a> <a href="mailto:owner@example.com" rel="noopener">mail</a> <a href="https://example.com/b" rel="noopener"><strong>bold</strong></a></p>',
    );
    expect(markdownToHtml("2 * 3 * 4 and **open and `tick")).toBe(
      "<p>2 * 3 * 4 and **open and `tick</p>",
    );
  });

  it("escapes every text, links only http(s) and mailto, and turns images into alt text", () => {
    const html = markdownToHtml(
      [
        "<script>alert(1)</script> & \"quotes\" 'too'",
        "",
        "# <b>bold</b>",
        "",
        "- <style>*{}</style>",
        "",
        "[run](javascript:alert(1)) [d](data:text/html,<script>alert(1)</script>) [f](file:///etc/hosts) [rel](/settings) [top](#top)",
        "",
        '![a "cat"](https://example.com/cat.png) ![](https://example.com/x.png?d=1)',
      ].join("\n"),
    );
    expect(html).toBe(
      [
        "<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; &#39;too&#39;</p>",
        "<h1>&lt;b&gt;bold&lt;/b&gt;</h1>",
        "<ul><li>&lt;style&gt;*{}&lt;/style&gt;</li></ul>",
        "<p>run d f rel top</p>",
        "<p>a &quot;cat&quot; </p>",
      ].join("\n"),
    );
    expect(html).not.toMatch(/<(script|style|img|iframe|b)\b/);
    expect(html).not.toContain("javascript:");
    expect(html.match(/<a /g)).toBeNull();
  });

  it("drops a leading heading that repeats the article's title, and nothing else", () => {
    const body = "# Launch Day\n\nThe intro.\n\n## Why it matters";
    expect(markdownToHtml(body, { dropTitle: "Launch Day" })).toBe(
      "<p>The intro.</p>\n<h2>Why it matters</h2>",
    );
    expect(markdownToHtml("\n\n## **Launch**  day\nText", { dropTitle: " launch DAY " })).toBe(
      "<p>Text</p>",
    );
    for (const dropTitle of ["Launch", "Why it matters", "", "   "]) {
      expect(markdownToHtml(body, { dropTitle })).toBe(markdownToHtml(body));
    }
    expect(markdownToHtml(body)).toBe(
      "<h1>Launch Day</h1>\n<p>The intro.</p>\n<h2>Why it matters</h2>",
    );
    // Only a heading at the very top is the title; the same words later stay.
    expect(markdownToHtml("Intro first.\n\n# Launch Day", { dropTitle: "Launch Day" })).toBe(
      "<p>Intro first.</p>\n<h1>Launch Day</h1>",
    );
    expect(markdownToHtml("Launch Day\n\nText", { dropTitle: "Launch Day" })).toBe(
      "<p>Launch Day</p>\n<p>Text</p>",
    );
  });

  it("stays fast on hostile input as long as a page may be", () => {
    // Openers that never close: a naive scanner would rescan the rest of the page for each.
    const unit = "*a [b ![c **d (e) ";
    const page = unit
      .repeat(Math.ceil(PAGE_BODY_MAX_LENGTH / unit.length))
      .slice(0, PAGE_BODY_MAX_LENGTH);
    const started = performance.now();
    const html = markdownToHtml(page);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(html).toBe(`<p>${page.trim().replaceAll("[", "&#91;")}</p>`);
  });

  it("keeps a CMS's bracket macros as text, wherever they sit", () => {
    // WordPress expands shortcodes in a post's HTML, inside <pre> and attributes too.
    const html = markdownToHtml(
      [
        "# [embed]https://example.org/x[/embed]",
        "",
        "Plain [gallery ids=1] and **[audio src=https://example.org/a.mp3]** and `[php]`",
        "",
        "- [contact-form id=1]",
        "",
        "```",
        "[insert_php]echo 1;[/insert_php]",
        "```",
        "",
        "[docs](https://example.com/c[d]) [[e]]",
      ].join("\n"),
    );
    expect(html).toBe(
      [
        "<h1>&#91;embed&#93;https://example.org/x&#91;/embed&#93;</h1>",
        "<p>Plain &#91;gallery ids=1&#93; and <strong>&#91;audio src=https://example.org/a.mp3&#93;</strong> and <code>&#91;php&#93;</code></p>",
        "<ul><li>&#91;contact-form id=1&#93;</li></ul>",
        "<pre><code>&#91;insert_php&#93;echo 1;&#91;/insert_php&#93;</code></pre>",
        '<p><a href="https://example.com/c&#91;d&#93;" rel="noopener">docs</a> &#91;&#91;e&#93;&#93;</p>',
      ].join("\n"),
    );
    expect(html).not.toMatch(/[[\]]/);
  });
});

describe("markdownToHtml and post blocks", () => {
  const article = [
    "# Launch week",
    "",
    "We shipped offline sync.",
    "",
    "```js",
    "const synced = true;",
    "```",
    "",
    "- Works on planes",
    "",
    "Read the [guide](https://example.com/guide).",
  ].join("\n");
  const post =
    '```post channel="x" title="Launch week, day 1"\nWe shipped offline sync today.\n```';

  it("leaves post blocks out of the HTML, valid or not, and changes nothing else", () => {
    const html = markdownToHtml(article);
    const blocks = article.split("\n\n");
    const withPosts = [
      post,
      ...blocks.slice(0, 2),
      '````post channel="linkedin" title="Day 2" status="approved"\nAnother ``` draft\n````',
      ...blocks.slice(2),
      "```post\nA draft with no channel or title\n```",
      "``` post channel=x stray\nMalformed but still a draft",
    ].join("\n\n");
    expect(markdownToHtml(withPosts)).toBe(html);
    expect(markdownToHtml(withPosts, { dropTitle: "Launch week" })).toBe(
      markdownToHtml(article, { dropTitle: "Launch week" }),
    );
    expect(html).toContain("<pre><code>const synced = true;</code></pre>");
    expect(markdownToHtml(withPosts)).not.toContain("offline sync today");
    expect(markdownToHtml(withPosts)).not.toContain("draft");
  });

  it("keeps fences that only look like post blocks", () => {
    expect(markdownToHtml("```postgres\nselect 1;\n```")).toBe("<pre><code>select 1;</code></pre>");
    expect(markdownToHtml("```js post\nlet a;\n```")).toBe("<pre><code>let a;</code></pre>");
    expect(markdownToHtml("    ```post\nindented four is text")).toBe(
      "<p>```post<br>indented four is text</p>",
    );
  });
});
