import { PAGE_BODY_MAX_LENGTH } from "@hush/contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown, safeHref } from "./markdown";

afterEach(cleanup);

function show(source: string): HTMLElement {
  const { container } = render(<Markdown source={source} />);
  const root = container.firstElementChild;
  if (!(root instanceof HTMLElement)) throw new Error("Markdown rendered nothing");
  return root;
}

/** Each child element of the rendered page as `tag: text`, to compare structure at a glance. */
function outline(root: HTMLElement): string[] {
  return [...root.children].map((child) => `${child.tagName.toLowerCase()}: ${child.textContent}`);
}

describe("blocks", () => {
  it("renders # to ### as headings one level below the page's own", () => {
    show("# Soup\n## Stock\n### Salt\n#### Pepper\n#hashtag");
    expect(screen.getByRole("heading", { level: 2, name: "Soup" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Stock" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "Salt" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /Pepper|hashtag/ })).toBeNull();
    expect(screen.getByText(/#### Pepper/).tagName).toBe("P");
  });

  it("splits paragraphs on blank lines and keeps line breaks inside them", () => {
    const root = show("First line\nsecond line\n\n\nNext paragraph");
    expect(outline(root)).toEqual(["p: First linesecond line", "p: Next paragraph"]);
    expect(root.querySelectorAll("p")[0]?.querySelectorAll("br")).toHaveLength(1);
  });

  it("renders - and * bullets and numbered lists with one nested level", () => {
    const root = show("- one\n* two\n  - nested\n    - deeper\n\n3. three\n4. four");
    expect(outline(root)).toEqual(["ul: onetwonesteddeeper", "ol: threefour"]);
    const [bullets, numbers] = root.children;
    const nested = bullets?.querySelector("li ul");
    expect(nested?.querySelectorAll("li")).toHaveLength(2);
    expect(nested?.querySelector("ul")).toBeNull();
    expect(numbers?.getAttribute("start")).toBe("3");
  });

  it("starts a numbered list at 1 without a start attribute and nests a numbered list", () => {
    const root = show("1. first\n   1. inner\n2. second");
    const list = root.querySelector("ol");
    expect(list?.hasAttribute("start")).toBe(false);
    expect(list?.querySelector("li ol")?.textContent).toBe("inner");
  });

  it("renders task items as disabled checkboxes named by their text", () => {
    show("- [ ] buy salt\n- [x] boil water\n- [X] stir");
    const open = screen.getByRole("checkbox", { name: "buy salt" });
    const done = screen.getByRole("checkbox", { name: "boil water" });
    expect(open).toHaveProperty("checked", false);
    expect(done).toHaveProperty("checked", true);
    expect(screen.getByRole("checkbox", { name: "stir" })).toHaveProperty("checked", true);
    for (const box of screen.getAllByRole("checkbox")) expect(box).toHaveProperty("disabled", true);
  });

  it("renders quotes, fenced code and rules", () => {
    const root = show(
      "> quoted\n> still quoted\n>\n> second\n\n```js\nconst a = **1**;\n# not a heading\n```\n\n---",
    );
    expect(outline(root)).toEqual([
      "blockquote: quotedstill quotedsecond",
      "pre: const a = **1**;\n# not a heading",
      "hr: ",
    ]);
    expect(root.querySelector("blockquote")?.querySelectorAll("p")).toHaveLength(2);
    expect(root.querySelector("pre code")?.children).toHaveLength(0);
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("closes an unterminated fence at the end of the page", () => {
    const root = show("```\nopen code");
    expect(outline(root)).toEqual(["pre: open code"]);
  });

  it("lets a heading, list or quote interrupt a paragraph", () => {
    const root = show("Notes:\n- salt\nMore\n# Title");
    expect(outline(root)).toEqual(["p: Notes:", "ul: salt", "p: More", "h2: Title"]);
  });

  it("renders nothing for an empty page", () => {
    expect(show("  \n\n").children).toHaveLength(0);
  });
});

describe("inline", () => {
  it("renders bold, italic and inline code", () => {
    const root = show("**bold** and *italic* with `**code**`, *a **b** c*");
    expect(root.querySelector("strong")?.textContent).toBe("bold");
    expect(root.querySelector("em")?.textContent).toBe("italic");
    expect(root.querySelector("code")?.textContent).toBe("**code**");
    expect(root.querySelectorAll("em")[1]?.querySelector("strong")?.textContent).toBe("b");
  });

  it("leaves unmatched markers and spaced asterisks as text", () => {
    const root = show("2 * 3 * 4 and **open and `tick");
    expect(root.textContent).toBe("2 * 3 * 4 and **open and `tick");
    expect(root.querySelector("em, strong, code")).toBeNull();
  });

  it("escapes markup with a backslash", () => {
    const root = show("\\*not italic\\* and \\[not](https://example.com)");
    expect(root.textContent).toBe("*not italic* and [not](https://example.com)");
    expect(root.querySelector("em, a")).toBeNull();
  });

  it("opens http, https and mailto links in a new window without an opener", () => {
    show(
      "[Hush](https://example.com/a_(b)) [plain](http://example.com) [mail](mailto:owner@example.com) [**bold**](https://example.com/b)",
    );
    const link = screen.getByRole("link", { name: "Hush" });
    expect(link.getAttribute("href")).toBe("https://example.com/a_(b)");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByRole("link", { name: "plain" }).getAttribute("href")).toBe(
      "http://example.com/",
    );
    expect(screen.getByRole("link", { name: "mail" }).getAttribute("href")).toBe(
      "mailto:owner@example.com",
    );
    expect(within(screen.getByRole("link", { name: "bold" })).getByText("bold").tagName).toBe(
      "STRONG",
    );
  });

  it("never makes a link of javascript:, data:, file: or relative destinations", () => {
    const root = show(
      [
        "[a](javascript:alert(1))",
        "[b](JavaScript:alert(1))",
        "[c](java\tscript:alert(1))",
        "[d](data:text/html,<script>alert(1)</script>)",
        "[e](file:///etc/hosts)",
        "[f](/settings)",
        "[g](#top)",
        "[h](vbscript:x)",
      ].join("\n"),
    );
    expect(root.querySelector("a")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    for (const label of ["a", "d", "f", "h"]) expect(root.textContent).toContain(label);
    expect(root.textContent).not.toContain("javascript:");
  });

  it("renders an image as its alt text and loads nothing", () => {
    const root = show("![a cat](https://example.com/cat.png) ![](https://example.com/x.png?d=1)");
    expect(root.querySelector("img, picture, source, iframe")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(root.textContent).toBe("a cat ");
  });

  it("renders raw HTML as text", () => {
    const html =
      '<script>alert(1)</script><img src=x onerror="alert(1)"><a href="javascript:x">x</a><iframe src="https://example.com"></iframe>';
    const root = show(`${html}\n\n# <b>bold</b>\n\n- <style>*{}</style>`);
    expect(root.querySelector("script, img, iframe, style, b, a")).toBeNull();
    expect(root.textContent).toContain(html);
    expect(screen.getByRole("heading", { name: "<b>bold</b>" })).toBeTruthy();
  });

  it("stays fast on hostile input as long as a page may be", () => {
    // Openers that never close: a naive scanner would rescan the rest of the page for each.
    const unit = "*a [b ![c **d (e) ";
    const hostile = unit.repeat(Math.ceil(PAGE_BODY_MAX_LENGTH / unit.length));
    const started = performance.now();
    const page = hostile.slice(0, PAGE_BODY_MAX_LENGTH);
    const root = show(page);
    expect(root.textContent).toBe(page.trim());
    expect(root.querySelector("em, strong, a")).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("safeHref", () => {
  it("keeps only http, https and mailto destinations", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com/");
    expect(safeHref("HTTPS://EXAMPLE.COM/A")).toBe("https://example.com/A");
    expect(safeHref("mailto:owner@example.com")).toBe("mailto:owner@example.com");
    expect(safeHref(" javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/plain,hi")).toBeNull();
    expect(safeHref("blob:https://example.com/id")).toBeNull();
    expect(safeHref("//example.com")).toBeNull();
    expect(safeHref("")).toBeNull();
  });
});

it("no source file renders raw HTML", () => {
  // Every app source, tests excluded, read as text at build time.
  const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}"], {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const files = Object.keys(sources);
  expect(
    files.some((file) => file.endsWith("/lib/markdown.tsx") || file === "./markdown.tsx"),
  ).toBe(true);
  expect(files.some((file) => file.endsWith("/SpacesView.tsx"))).toBe(true);
  for (const file of files) {
    expect(sources[file], file).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=/);
  }
});
