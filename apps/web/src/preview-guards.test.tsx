import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { expect, test } from "vitest";
import { ownSiteIcon, richResultOf, siteIconSrc } from "./lib/serp";
import { PostPreview } from "./PostPreview";
import { SerpModeSwitch, SerpPreview, SiteIcon } from "./SerpPreview";
import styles from "./serp-preview.css?raw";
import tokens from "./tokens.css?raw";

/*
 * What the document previews promise beyond their looks: the browser asks no
 * site for anything, model text stays text, and every control works from the
 * keyboard, in forced colors and with reduced motion.
 */

const OWN = siteIconSrc("bot-1", "https://plume.example/pricing");
const ELSEWHERE = [
  "https://plume.example/favicon.ico",
  "http://plume.example/favicon.ico",
  "//plume.example/favicon.ico",
  "HTTPS://plume.example/favicon.ico",
  "data:image/png;base64,iVBORw0KGgo=",
  "blob:https://plume.example/1",
  "/assets/brand/app-icon.svg",
  "site-icon/bot-1/plume.example",
  " /site-icon/bot-1/plume.example",
];

test("an icon loads only from the app's own icon route; any other address shows the letter", () => {
  expect(OWN).toBe("/site-icon/bot-1/plume.example");
  expect(ownSiteIcon(OWN)).toBe(OWN);
  for (const src of ELSEWHERE) {
    expect([src, ownSiteIcon(src)]).toEqual([src, undefined]);
    const view = render(() => <SiteIcon src={src} name="Plume" />);
    const icon = view.container.querySelector(".site-icon") as HTMLElement;
    expect([src, icon.querySelector("img")]).toEqual([src, null]);
    expect(icon.dataset.state).toBe("none");
    expect(icon.textContent).toBe("P");
    view.unmount();
  }
  const own = render(() => <SiteIcon src={OWN} name="Plume" />);
  const image = own.container.querySelector("img") as HTMLImageElement;
  expect(new URL(image.src, location.href).origin).toBe(location.origin);
});

test("a preview handed another site's address loads nothing from it", () => {
  const view = render(() => (
    <>
      <SerpPreview
        url="https://plume.example/"
        title={{ now: "Old", after: "New" }}
        side="after"
        iconSrc="https://plume.example/favicon.ico"
      />
      <PostPreview
        platform="x"
        title="Launch"
        body="Read https://news.example.org/story today"
        brand="Plume"
        iconSrc="https://plume.example/favicon.ico"
        siteUrl="https://plume.example/"
        linkIconSrc={(url) => `${new URL(url).origin}/favicon.ico`}
      />
    </>
  ));
  expect(view.container.querySelectorAll(".site-icon").length).toBeGreaterThan(2);
  expect(view.container.querySelector("img")).toBeNull();
});

test("model text in a result, its FAQ rows and its site name renders as text", () => {
  const hostile = '<img src="https://example.com/x.png" onerror="alert(1)">';
  const rich = richResultOf(
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "FAQPage",
      mainEntity: [{ name: hostile }, { name: "<script>alert(1)</script>" }],
    })}</script>`,
  );
  expect(rich?.questions).toEqual([hostile, "<script>alert(1)</script>"]);
  const view = render(() => (
    <SerpPreview
      url={`https://plume.example/${encodeURIComponent(hostile)}`}
      siteName={hostile}
      title={{ now: hostile, after: hostile }}
      description={{ now: hostile, after: hostile }}
      side="after"
      rich={rich}
    />
  ));
  expect(view.container.querySelector("img, script, a, iframe")).toBeNull();
  expect(view.container.querySelector(".serp-title")?.textContent).toBe(hostile);
  expect(view.container.querySelector(".serp-faq li span")?.textContent).toBe(hostile);
  // JSON-LD that is not JSON adds nothing; its text is never parsed as markup.
  expect(richResultOf('<script type="application/ld+json"><img onerror=alert(1)></script>')).toBe(
    null,
  );
});

test("no app source renders text as HTML, Solid's innerHTML prop included", () => {
  const sources = import.meta.glob<string>(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}"], {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const files = Object.keys(sources);
  for (const name of ["./SerpPreview.tsx", "./PostPreview.tsx", "./MarketingCard.tsx"]) {
    expect(files).toContain(name);
  }
  for (const file of files) {
    expect(sources[file], file).not.toMatch(
      /\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|createContextualFragment|document\.write|dangerouslySetInnerHTML/,
    );
  }
});

test("see more and more open the rest and leave focus on the text they opened", () => {
  const body = "Line one\nLine two\nLine three\nLine four, the rest";
  for (const [platform, label] of [
    ["linkedin", "see more"],
    ["instagram", "more"],
  ] as const) {
    const view = render(() => (
      <PostPreview platform={platform} title="" body={body} brand="Plume" />
    ));
    const more = within(view.container).getByRole("button", { name: label });
    expect([more.tagName, more.getAttribute("type")]).toEqual(["BUTTON", "button"]);
    more.focus();
    fireEvent.click(more);
    expect(within(view.container).queryByRole("button", { name: label })).toBeNull();
    const text = document.activeElement as HTMLElement;
    expect(text.classList.contains("post-text")).toBe(true);
    expect(text.textContent).toContain("Line four, the rest");
    expect(text.tabIndex).toBe(-1);
    view.unmount();
  }
});

test("the Now / After and Desktop / Mobile switches are real buttons that say which is on", () => {
  render(() => (
    <>
      <SerpPreview
        url="https://plume.example/"
        title={{ now: "Old", after: "New" }}
        side="after"
        onSideChange={() => {}}
      />
      <SerpModeSwitch mode="mobile" onModeChange={() => {}} />
    </>
  ));
  for (const [name, pressed] of [
    ["Now", "false"],
    ["After", "true"],
    ["Desktop", "false"],
    ["Mobile", "true"],
  ] as const) {
    const button = screen.getByRole("button", { name });
    expect([name, button.tagName, button.getAttribute("type")]).toEqual([name, "BUTTON", "button"]);
    expect([name, button.getAttribute("aria-pressed")]).toEqual([name, pressed]);
    expect(button.tabIndex).toBe(0);
  }
});

test("forced colors keep the chosen side and size visible; reduced motion stops the meters", () => {
  const forced = styles.slice(styles.indexOf("@media (forced-colors: active)"));
  expect(forced).toMatch(
    /:is\(\.serp-switch, \.serp-mode-switch\) button\[aria-pressed="true"\] \{\s*forced-color-adjust: none;\s*background: Highlight;\s*color: HighlightText;/,
  );
  expect(styles).toMatch(
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.serp-meter-bar > span \{\s*transition: none;/,
  );
  // The disclosure chevron rides --motion-fast, which reduced motion sets to 0ms.
  expect(tokens).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*--motion-fast: 0ms;/);
});
