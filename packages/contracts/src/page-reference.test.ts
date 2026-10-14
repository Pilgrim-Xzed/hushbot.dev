import { describe, expect, it } from "vitest";
import { markdownToHtml, parseMarkdownInline, safeHref } from "./markdown.js";
import { pageReferenceId, pageReferenceLink } from "./page-reference.js";

describe("document references", () => {
  it("keeps an internal page identity while external renderers publish only its escaped label", () => {
    const source = pageReferenceLink({ id: "test:page-1", title: "Launch [v2] *notes* <draft>" });
    expect(parseMarkdownInline(source)).toMatchObject([
      {
        kind: "link",
        href: null,
        pageId: "test:page-1",
        children: [{ kind: "text", text: "Launch [v2] *notes* <draft>" }],
      },
    ]);
    expect(markdownToHtml(source)).toBe("<p>Launch &#91;v2&#93; *notes* &lt;draft&gt;</p>");
    expect(safeHref("hush-page:test%3Apage-1")).toBeNull();
  });

  it("does not accept URLs, control characters, malformed escapes or extra parameters as page IDs", () => {
    for (const destination of [
      "hush-page:",
      "hush-page:%",
      "hush-page:%0Apage",
      "hush-page://page",
      "hush-page:a/b",
      "hush-page:a%2Fb",
      "hush-page:a?mode=edit",
      "hush-page:a#x",
      "hush-page:a%20b",
      `hush-page:${"a".repeat(257)}`,
      "https://example.com/page",
    ])
      expect(pageReferenceId(destination), destination).toBeNull();
  });

  it("a title cannot inject another link, image or HTML", () => {
    const title = "draft](https://example.com) ![x](https://example.com/a) <img src=x>";
    const html = markdownToHtml(pageReferenceLink({ id: "test-page", title }));
    expect(html).not.toMatch(/<a |<img /);
    expect(parseMarkdownInline(pageReferenceLink({ id: "test-page", title }))).toHaveLength(1);
  });
});
