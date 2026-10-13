import { describe, expect, it, vi } from "vitest";
import {
  collapseText,
  decodeEntities,
  HTML_LINKS_MAX,
  PAGE_TEXT_MAX_LENGTH,
  pageText,
  parseSitemap,
  summarizeHtml,
  tokenizeHtml,
} from "./html.js";

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <!-- <title>Not this</title> -->
  <meta charset="utf-8">
  <meta NAME="Description" content="A &quot;quiet&quot; product &amp; its story">
  <link rel="stylesheet" href="/app.css">
  <link REL="alternate canonical" href="/pricing/">
  <title> Hush &ndash; quiet
    bots </title>
  <script>document.write("<h1>fake</h1><a href='/js-link'>x</a>");</script>
  <style>h1 { color: red } /* <a href="/css-link"> */</style>
</head>
<body>
  <svg><title>icon label</title></svg>
  <h1>Welcome <em>home</em>&#33;</h1>
  <h1 class=second>Second &#x48;1</h1>
  <a href="/docs#intro">Docs</a>
  <a href="/docs">Docs again</a>
  <a href="https://example.com/pricing/?plan=team">Pricing</a>
  <a href="mailto:hi@example.com">Mail</a>
  <a href="javascript:void(0)">Nope</a>
  <a href="https://other.example.org/">Elsewhere</a>
  <area href="/map">
  <a href=/unquoted>Unquoted</a>
  <p>1 < 2 and 3 > 2</p>
  <img src="/x.png" alt="x"/>
  <br/>
</body>
</html>`;

describe("tokenizeHtml", () => {
  it("yields opens, closes and decoded text while skipping comments, doctype, scripts and styles", () => {
    const tokens = [...tokenizeHtml(PAGE)];
    const names = tokens.filter((t) => t.type === "open").map((t) => t.name);
    expect(names).toEqual([
      "html",
      "head",
      "meta",
      "meta",
      "link",
      "link",
      "title",
      "script",
      "style",
      "body",
      "svg",
      "title",
      "h1",
      "em",
      "h1",
      "a",
      "a",
      "a",
      "a",
      "a",
      "a",
      "area",
      "a",
      "p",
      "img",
      "br",
    ]);
    const text = tokens
      .filter((t) => t.type === "text")
      .map((t) => t.text)
      .join("");
    expect(text).not.toContain("fake");
    expect(text).not.toContain("color: red");
    expect(text).not.toContain("Not this");
    expect(text).toContain("1 < 2 and 3 > 2");
    expect(text).toContain("Welcome home!");
  });

  it("parses attribute quoting styles, self-closing tags and case", () => {
    const [img] = [...tokenizeHtml(`<IMG SRC="a.png" alt='b' data-x=c disabled />`)];
    expect(img).toEqual({
      type: "open",
      name: "img",
      attrs: { src: "a.png", alt: "b", "data-x": "c", disabled: "" },
      selfClosing: true,
    });
  });

  it("survives truncated and malformed markup without throwing", () => {
    const inputs = [
      "<",
      "<a",
      "<a href=",
      '<a href="unterminated',
      "<!--",
      "<!-- never closed",
      "<script>never closed",
      "<title>never closed",
      "</",
      "</>",
      "<>",
      "<1>",
      "<a/",
      "<a //>",
      "&",
      "&#",
      "&#xZZ;",
      "&#99999999;",
      "&#xD800;",
      "<a b='c' b='d'>",
      "<!doctype html",
      "<?xml version='1.0'",
      "<![CDATA[",
      "<![CDATA[never closed",
      "\u0000<p>\u0000</p>",
    ];
    for (const input of inputs) {
      expect(() => [...tokenizeHtml(input)]).not.toThrow();
    }
    expect([...tokenizeHtml("<a b='c' b='d'>")][0]).toMatchObject({ attrs: { b: "c" } });
    expect([...tokenizeHtml("<title>never closed")]).toEqual([
      { type: "open", name: "title", attrs: {}, selfClosing: false },
      { type: "text", text: "never closed" },
    ]);
  });

  it("keeps CDATA content as text, as written", () => {
    expect([...tokenizeHtml("<loc><![CDATA[https://e.com/?a=1&b=2]]></loc>")]).toEqual([
      { type: "open", name: "loc", attrs: {}, selfClosing: false },
      { type: "text", text: "https://e.com/?a=1&b=2" },
      { type: "close", name: "loc" },
    ]);
  });

  it("finds raw-text close tags regardless of case and does not stop at lookalikes", () => {
    const tokens = [...tokenizeHtml("<script>a</scripts>b</SCRIPT >c")];
    expect(tokens).toEqual([
      { type: "open", name: "script", attrs: {}, selfClosing: false },
      { type: "close", name: "script" },
      { type: "text", text: "c" },
    ]);
  });
});

describe("decodeEntities and collapseText", () => {
  it("decodes named, decimal and hex references and leaves unknown ones", () => {
    expect(decodeEntities("a &amp; b &lt;c&gt; &#65;&#x42; &quot;&apos; &nbsp;")).toBe(
      "a & b <c> AB \"'  ",
    );
    expect(decodeEntities("&unknown; & &#; &#x;")).toBe("&unknown; & &#; &#x;");
    expect(decodeEntities("plain")).toBe("plain");
  });

  it("stays linear on a page of ampersands with no semicolon anywhere", () => {
    const text = "&a ".repeat(170_000);
    expect(decodeEntities(text)).toBe(text);
    // Each "&" looks 32 characters ahead for its ";", never the rest of the page:
    // a reference whose ";" lies further stays as written.
    expect(decodeEntities(`&#${"0".repeat(28)}65;`)).toBe("A");
    expect(decodeEntities(`&#${"0".repeat(29)}65;`)).toBe(`&#${"0".repeat(29)}65;`);
  });

  it("collapses whitespace and clamps", () => {
    expect(collapseText("  a \n\t b  ")).toBe("a b");
    expect(collapseText("x".repeat(5000))).toHaveLength(2000);
  });
});

describe("summarizeHtml", () => {
  it("reads the title, description, canonical, H1s and same-document links", () => {
    const summary = summarizeHtml(PAGE, "https://example.com/start/");
    expect(summary.title).toBe("Hush – quiet bots");
    expect(summary.description).toBe('A "quiet" product & its story');
    expect(summary.canonical).toBe("https://example.com/pricing/");
    expect(summary.h1).toEqual(["Welcome home!", "Second H1"]);
    expect(summary.links).toEqual([
      "https://example.com/docs",
      "https://example.com/pricing/?plan=team",
      "https://other.example.org/",
      "https://example.com/map",
      "https://example.com/unquoted",
    ]);
  });

  it("honours the first <base href> and resolves relative to it", () => {
    const html = `<base href="https://cdn.example.com/x/"><base href="https://ignored.example/">
      <link rel="canonical" href="c"><a href="p">p</a>`;
    const summary = summarizeHtml(html, "https://example.com/");
    expect(summary.canonical).toBe("https://cdn.example.com/x/c");
    expect(summary.links).toEqual(["https://cdn.example.com/x/p"]);
  });

  it("returns nulls and empty lists for a page with nothing to read", () => {
    expect(summarizeHtml("", "https://example.com/")).toEqual({
      title: null,
      description: null,
      canonical: null,
      h1: [],
      links: [],
    });
    expect(
      summarizeHtml("<title>  </title><meta name=description content='  '>", "x"),
    ).toMatchObject({ title: null, description: null });
  });

  it("keeps the first title and description only", () => {
    const summary = summarizeHtml(
      "<title>One</title><title>Two</title><meta name=description content=a><meta name=description content=b>",
      "https://example.com/",
    );
    expect(summary).toMatchObject({ title: "One", description: "a" });
  });

  it("caps the links it keeps", () => {
    const html = Array.from({ length: HTML_LINKS_MAX + 50 }, (_, i) => `<a href="/p${i}">`).join(
      "",
    );
    expect(summarizeHtml(html, "https://example.com/").links).toHaveLength(HTML_LINKS_MAX);
  });

  it("handles a 512 KiB page quickly", () => {
    const html = `<html><head><title>Big</title></head><body>${"<p>x</p><a href='/a'>a</a>".repeat(
      20_000,
    )}</body></html>`;
    const started = performance.now();
    const summary = summarizeHtml(html, "https://example.com/");
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(summary.title).toBe("Big");
    expect(summary.links).toEqual(["https://example.com/a"]);
  });
});

describe("parseSitemap", () => {
  it("reads a urlset", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc> https://example.com/ </loc><lastmod>2026-01-01</lastmod></url>
        <url><loc>https://example.com/about</loc></url>
        <url><loc>https://example.com/about</loc></url>
      </urlset>`;
    expect(parseSitemap(xml)).toEqual({
      kind: "urlset",
      locs: ["https://example.com/", "https://example.com/about"],
    });
  });

  it("reads a namespaced sitemap index", () => {
    const xml = `<sm:sitemapindex xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sm:sitemap><sm:loc>https://example.com/sitemap-1.xml</sm:loc></sm:sitemap>
      <sm:sitemap><sm:loc>https://example.com/sitemap-2.xml</sm:loc></sm:sitemap>
    </sm:sitemapindex>`;
    expect(parseSitemap(xml)).toEqual({
      kind: "sitemapindex",
      locs: ["https://example.com/sitemap-1.xml", "https://example.com/sitemap-2.xml"],
    });
  });

  it("reads locs wrapped in CDATA", () => {
    const xml = "<urlset><url><loc><![CDATA[https://example.com/a?x=1&y=2]]></loc></url></urlset>";
    expect(parseSitemap(xml)).toEqual({
      kind: "urlset",
      locs: ["https://example.com/a?x=1&y=2"],
    });
  });

  it("reports unknown documents", () => {
    expect(parseSitemap("<html><body>Not found</body></html>")).toEqual({
      kind: "unknown",
      locs: [],
    });
  });
});

describe("pageText", () => {
  const READER_PAGE = `<!DOCTYPE html>
<html>
<head>
  <title>Hush &ndash; quiet bots</title>
  <style>h1 { color: red }</style>
  <script>document.write("<p>injected</p>");</script>
  <template><p>Template text</p></template>
</head>
<body>
  <!-- <p>a comment</p> -->
  <header><nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav></header>
  <svg><title>icon label</title><text>svg text</text></svg>
  <noscript>Enable scripts</noscript>
  <h1>Welcome <em>home</em>&#33;</h1>
  <p>Plans   from
     &quot;nine&quot; dollars &amp; up.</p>
  <h2>Features</h2>
  <ul><li>Fast</li><li>Private</li></ul>
  <table><tr><th>Plan</th><th>Price</th></tr><tr><td>Team</td><td>$9</td></tr></table>
  <p>1 &lt; 2 <b>bold</b>text<br>next line</p>
  <div>Unclosed <span>span
</body>
</html>`;

  it("keeps the visible text one line per block, headings included, and drops the rest", () => {
    expect(pageText(READER_PAGE)).toBe(
      [
        "HomePricing",
        "Welcome home!",
        'Plans from "nine" dollars & up.',
        "Features",
        "Fast",
        "Private",
        "Plan Price",
        "Team $9",
        "1 < 2 boldtext",
        "next line",
        "Unclosed span",
      ].join("\n"),
    );
    const text = pageText(READER_PAGE);
    for (const hidden of [
      "color: red",
      "injected",
      "Template text",
      "a comment",
      "icon label",
      "svg text",
      "Enable scripts",
      "quiet bots",
    ]) {
      expect(text).not.toContain(hidden);
    }
  });

  it("clamps the text and tolerates markup that never closes", () => {
    const long = `<html><body>${"<p>word word word word word</p>".repeat(1000)}`;
    expect(pageText(long).length).toBeLessThanOrEqual(PAGE_TEXT_MAX_LENGTH);
    expect(pageText(long).length).toBeGreaterThan(PAGE_TEXT_MAX_LENGTH - 30);
    expect(pageText(`<p>${"a".repeat(PAGE_TEXT_MAX_LENGTH + 10)}`)).toHaveLength(
      PAGE_TEXT_MAX_LENGTH,
    );
    // The clamp never cuts through a surrogate pair: the text is sent as JSON.
    const straddling = pageText(`<p>${"a".repeat(PAGE_TEXT_MAX_LENGTH - 1)}😀more`);
    expect(straddling).toBe("a".repeat(PAGE_TEXT_MAX_LENGTH - 1));
    expect(JSON.stringify(straddling)).not.toContain("\\ud");
    expect(pageText("<script>never</script><p>after")).toBe("after");
    expect(pageText("<svg><p>inside</svg><p>outside")).toBe("outside");
    expect(pageText("")).toBe("");
    expect(pageText("   \n  ")).toBe("");
    expect(pageText("plain words")).toBe("plain words");
  });

  it("reads a 512 KiB page only as far as the clamp", () => {
    const page = (repeat: number) =>
      `<html><body>${"<p>x</p><a href='/a'>a</a>".repeat(repeat)}</body></html>`;
    const html = page(20_200);
    expect(html.length).toBeGreaterThanOrEqual(512 * 1024);
    expect(pageText(html)).toBe(
      Array.from({ length: PAGE_TEXT_MAX_LENGTH / 2 }, (_, i) => (i % 2 ? "a" : "x")).join("\n"),
    );
    // Counted, not timed: the tokenizer finds each tag with indexOf, and a
    // page twice as long costs not one call more once the clamp is reached.
    const scans = (input: string): number => {
      const indexOf = vi.spyOn(String.prototype, "indexOf");
      try {
        pageText(input);
        return indexOf.mock.calls.length;
      } finally {
        indexOf.mockRestore();
      }
    };
    const read = scans(html);
    expect(read).toBeGreaterThan(0);
    expect(scans(page(40_400))).toBe(read);
  });
});
