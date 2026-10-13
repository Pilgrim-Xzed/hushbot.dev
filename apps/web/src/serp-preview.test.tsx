import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import type { SerpPreviewProps } from "./SerpPreview";
import { SerpMeters, SerpModeSwitch, SerpPreview, SiteIcon } from "./SerpPreview";
import styles from "./serp-preview.css?raw";
import { renderWithProps } from "./test-solid";
import tokens from "./tokens.css?raw";

const URL_ = "https://plume.example/secondary";
const TITLE = {
  now: "Secondary",
  after: "Exam practice: WAEC, NECO, JAMB, GCSE & IGCSE | Plume",
};
const DESCRIPTION = {
  now: "Practice questions.",
  after:
    "Practise WAEC, NECO, JAMB, NABTEB, GCSE and IGCSE questions in the learn, practise, improve loop.",
};

function preview(overrides: Partial<SerpPreviewProps> = {}) {
  return renderWithProps(SerpPreview, {
    url: URL_,
    title: TITLE,
    description: DESCRIPTION,
    side: "after",
    ...overrides,
  });
}

const figure = () => screen.getByRole("figure");

test("a result reads as a results page lists it: site, breadcrumb, title, snippet", () => {
  preview();
  const result = within(figure());
  expect(screen.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();
  expect(figure().dataset.mode).toBe("desktop");
  expect(document.querySelector(".serp-site")?.textContent).toBe("Plume");
  expect(document.querySelector(".serp-url")?.textContent).toBe(
    "https://plume.example › secondary",
  );
  expect(result.getByText(TITLE.after).className).toBe("serp-title");
  expect(result.getByText(DESCRIPTION.after).className).toBe("serp-snippet");
  // The title is text: nothing in the preview navigates.
  expect(result.queryByRole("link")).toBeNull();
  // Without a handler there is no switch: an answered card's side is settled.
  expect(result.queryByRole("button")).toBeNull();
  expect(document.querySelector(".serp-note")).toBeNull();
});

test("the site name may be given, and falls back to the host without a brand", () => {
  const view = preview({ siteName: "Plume" });
  expect(document.querySelector(".serp-site")?.textContent).toBe("Plume");
  view.setProps({ siteName: undefined, title: { now: "Secondary", after: "Exam practice" } });
  expect(document.querySelector(".serp-site")?.textContent).toBe("Plume");
});

test("Now shows the values before the fixes; the switch reports the side it picks", () => {
  const onSideChange = vi.fn();
  const view = preview({ onSideChange });
  const group = screen.getByRole("group", { name: "Search preview version" });
  const now = within(group).getByRole("button", { name: "Now" });
  const after = within(group).getByRole("button", { name: "After" });
  expect(after.getAttribute("aria-pressed")).toBe("true");
  expect(now.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(now);
  expect(onSideChange).toHaveBeenCalledWith("now");
  view.setProps({ side: "now" });
  expect(screen.getByRole("figure", { name: "Search result preview, now" })).toBeTruthy();
  expect(now.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(TITLE.now)).toBeTruthy();
  expect(screen.getByText(DESCRIPTION.now)).toBeTruthy();
  expect(screen.queryByText(TITLE.after)).toBeNull();
  // The brand comes from the after title on either side.
  expect(document.querySelector(".serp-site")?.textContent).toBe("Plume");
  fireEvent.click(after);
  expect(onSideChange).toHaveBeenLastCalledWith("after");
});

test("a field whose fix is unselected shows its old value on After too", () => {
  const view = preview();
  view.setProps({ title: { now: TITLE.now, after: TITLE.now } });
  expect(screen.getByText(TITLE.now)).toBeTruthy();
  expect(screen.getByText(DESCRIPTION.after)).toBeTruthy();
});

test("what no fix touches is a muted placeholder that says so", () => {
  const view = preview({ description: undefined });
  expect(document.querySelector('.serp-skeleton[data-field="description"]')?.children).toHaveLength(
    2,
  );
  expect(document.querySelector(".serp-snippet")).toBeNull();
  expect(screen.getByText("Description unchanged")).toBeTruthy();
  view.setProps({ title: undefined });
  expect(document.querySelector('.serp-skeleton[data-field="title"]')).toBeTruthy();
  expect(screen.getByText("Title and description unchanged")).toBeTruthy();
  view.setProps({ description: DESCRIPTION });
  expect(screen.getByText("Title unchanged")).toBeTruthy();
  // A page that has none now says so on Now.
  view.setProps({ title: TITLE, description: { now: "", after: DESCRIPTION.after }, side: "now" });
  expect(screen.getByText("No description")).toBeTruthy();
  view.setProps({ side: "after" });
  expect(document.querySelector(".serp-note")).toBeNull();
  // The site name still comes from the host without a title.
  view.setProps({ title: undefined });
  expect(document.querySelector(".serp-site")?.textContent).toBe("Plume");
});

test("mobile narrows the result and gives the title two lines and the snippet three", () => {
  const view = preview({ mode: "mobile" });
  expect(figure().dataset.mode).toBe("mobile");
  view.setProps({ mode: "desktop" });
  expect(figure().dataset.mode).toBe("desktop");
  expect(styles).toMatch(
    /\.serp\[data-mode="mobile"\] \.serp-result \{[^}]*inline-size: min\(100%, 360px\);/,
  );
  expect(styles).toMatch(/\.serp-title \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
  expect(styles).toMatch(/\.serp-snippet \{[^}]*-webkit-line-clamp: 2;/);
  expect(styles).toMatch(/\.serp\[data-mode="mobile"\] \.serp-title \{[^}]*-webkit-line-clamp: 2;/);
  expect(styles).toMatch(/\.serp\[data-mode="mobile"\] \.serp-snippet \{\s*-webkit-line-clamp: 3;/);
  expect(styles).toMatch(
    /\.serp\[data-mode="mobile"\] \.serp-source \{\s*grid-template-areas: "icon site" "url url";/,
  );
});

test("an FAQ rich result lists up to three questions; other types name themselves", () => {
  const questions = ["Is it free?", "Which exams?", "Offline?", "An app?"];
  const view = preview({ rich: { type: "FAQPage", questions } });
  const rows = within(screen.getByRole("list")).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual(questions.slice(0, 3));
  expect(rows[0]?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByText(/^Rich result/)).toBeNull();
  view.setProps({ rich: { type: "Product", questions: [] } });
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.getByText("Rich result: Product")).toBeTruthy();
  view.setProps({ rich: { type: "FAQPage", questions: [] } });
  expect(screen.getByText("Rich result: FAQPage")).toBeTruthy();
  view.setProps({ rich: null });
  expect(screen.queryByText(/^Rich result/)).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
  // A long question cuts with an ellipsis inside a phone-wide result, never widening it.
  expect(styles).toMatch(/\.serp-faq \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
});

test("the icon loads from the app's origin behind the monogram, and an error keeps the monogram", () => {
  const view = preview({ iconSrc: "/site-icon/bot/plume.example" });
  const icon = document.querySelector<HTMLElement>(".site-icon");
  const image = icon?.querySelector("img");
  expect(icon?.getAttribute("aria-hidden")).toBe("true");
  expect(image?.getAttribute("src")).toBe("/site-icon/bot/plume.example");
  expect(image?.getAttribute("alt")).toBe("");
  expect(image?.getAttribute("loading")).toBe("lazy");
  expect(image?.getAttribute("decoding")).toBe("async");
  // Until it loads, the monogram shows and the image waits unseen.
  expect(icon?.dataset.state).toBe("loading");
  expect(icon?.querySelector(".site-icon-monogram")?.textContent).toBe("P");
  fireEvent.load(image as HTMLImageElement);
  expect(icon?.dataset.state).toBe("loaded");
  expect(icon?.querySelector(".site-icon-monogram")).toBeNull();
  // A new source waits again; one that fails is gone, never a broken image.
  view.setProps({ iconSrc: "/site-icon/bot/example.com" });
  expect(icon?.dataset.state).toBe("loading");
  expect(icon?.querySelector(".site-icon-monogram")?.textContent).toBe("P");
  fireEvent.error(icon?.querySelector("img") as HTMLImageElement);
  expect(icon?.dataset.state).toBe("none");
  expect(icon?.querySelector("img")).toBeNull();
  expect(icon?.querySelector(".site-icon-monogram")?.textContent).toBe("P");
  expect(styles).toMatch(/\.site-icon\[data-state="loading"\] img \{\s*opacity: 0;/);
});

test("without an icon the monogram stands alone", () => {
  render(() => <SiteIcon name="morrow" />);
  const icon = document.querySelector<HTMLElement>(".site-icon");
  expect(icon?.dataset.state).toBe("none");
  expect(icon?.querySelector("img")).toBeNull();
  expect(icon?.textContent).toBe("M");
});

test("meters count characters against the limits and color by how far over", () => {
  const view = renderWithProps(SerpMeters, {
    title: "a".repeat(54),
    description: "b".repeat(130),
  });
  const title = screen.getByRole("meter", { name: "Title: 54 of 60 characters" });
  const description = screen.getByRole("meter", { name: "Description: 130 of 160 characters" });
  expect(title.textContent).toBe("Title54 / 60");
  expect(title.dataset.state).toBe("ok");
  expect(title.getAttribute("aria-valuenow")).toBe("54");
  expect(title.getAttribute("aria-valuemax")).toBe("60");
  expect(description.dataset.state).toBe("ok");
  expect(title.querySelector<HTMLElement>(".serp-meter-bar > span")?.style.inlineSize).toBe("90%");
  view.setProps({ title: "a".repeat(66) });
  const near = screen.getByRole("meter", { name: "Title: 66 of 60 characters, 6 over" });
  expect(near.dataset.state).toBe("warn");
  expect(near.getAttribute("aria-valuenow")).toBe("60");
  expect(near.querySelector<HTMLElement>(".serp-meter-bar > span")?.style.inlineSize).toBe("100%");
  view.setProps({ description: "b".repeat(177) });
  expect(
    screen.getByRole("meter", { name: "Description: 177 of 160 characters, 17 over" }).dataset
      .state,
  ).toBe("over");
  view.setProps({ description: undefined });
  expect(screen.getAllByRole("meter")).toHaveLength(1);
  view.setProps({ title: "  " });
  expect(document.querySelector(".serp-meters")).toBeNull();
  expect(styles).toMatch(
    /\.serp-meter\[data-state="warn"\] \.serp-meter-bar > span \{\s*background: var\(--warning\);/,
  );
  expect(styles).toMatch(
    /\.serp-meter\[data-state="over"\] \.serp-meter-bar > span \{\s*background: var\(--danger\);/,
  );
  expect(styles).toMatch(/\.serp-meter-bar > span \{[^}]*background: var\(--success\);/);
});

test("the document's size switch says which size is on and asks for the other", () => {
  const onModeChange = vi.fn();
  render(() => <SerpModeSwitch mode="desktop" onModeChange={onModeChange} />);
  const group = within(screen.getByRole("group", { name: "Search preview size" }));
  expect(group.getByRole("button", { name: "Desktop" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(group.getByRole("button", { name: "Mobile" }));
  expect(onModeChange).toHaveBeenCalledWith("mobile");
});

/** The declarations of every rule whose selector is exactly `selector`. */
function blocks(css: string, selector: string): string[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1]?.trim().split("\n").at(-1)?.trim() === selector)
    .map((match) => match[2] ?? "");
}

const PREVIEW_TOKENS = [
  "--serp-surface",
  "--serp-icon-surface",
  "--serp-site",
  "--serp-url",
  "--serp-title",
  "--serp-snippet",
  "--serp-line",
  "--platform-x-link",
  "--platform-linkedin",
  "--platform-reddit",
  "--platform-hn",
  "--platform-instagram-a",
  "--platform-instagram-b",
  "--platform-instagram-c",
  "--platform-threads",
  "--hn-surface",
  "--hn-accent",
  "--hn-ink",
  "--hn-muted",
  "--post-surface",
  "--post-line",
  "--post-muted",
];

test("the preview tokens have a light and a dark value, and no accent touches them", () => {
  const light = blocks(tokens, ":root").join("\n");
  const dark = blocks(tokens, ':root[data-theme="dark"]').join("\n");
  for (const token of PREVIEW_TOKENS) {
    expect(light, token).toMatch(new RegExp(`${token}: #[0-9a-f]{6};`));
    expect(dark, token).toMatch(new RegExp(`${token}: #[0-9a-f]{6};`));
  }
  const accents = [...tokens.matchAll(/([^{}]*data-accent[^{}]*)\{([^{}]*)\}/g)];
  expect(accents.length).toBeGreaterThan(0);
  for (const accent of accents) expect(accent[2]).not.toMatch(/--(serp|platform|hn|post)-/);
  // The link blue reads as one in each theme.
  expect(light).toMatch(/--serp-title: #1a0dab;/);
  expect(dark).toMatch(/--serp-title: #8ab4f8;/);
});

test("the preview's styles use tokens only, Hush's type roles, and no motion when reduced", () => {
  expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  // Hush's faces by role, at the type scale's sizes: no named face, no raw font size.
  expect(styles).not.toMatch(/arial|helvetica|-apple-system|segoe|system-ui|sans-serif/i);
  expect(styles).not.toMatch(/font-size: *\d|font:[^;]*\b\d+px/);
  expect(styles).toMatch(
    /\.serp \{[^}]*font: var\(--type-chat-size\) \/ var\(--type-chat-leading\) var\(--font-sans\);/,
  );
  expect(styles).toMatch(
    /\.serp-title \{[^}]*font: 500 var\(--type-section-size\) \/ var\(--type-section-leading\) var\(--font-display\);/,
  );
  expect(styles).toMatch(
    /\.serp-url \{[^}]*font: var\(--type-caption-size\) \/ var\(--type-caption-leading\) var\(--font\);/,
  );
  expect(styles).toMatch(
    /\.serp \{[^}]*border-radius: var\(--radius-card\);[^}]*background: var\(--serp-surface\);/,
  );
  expect(styles).toMatch(
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.serp-meter-bar > span \{\s*transition: none;/,
  );
  expect(styles).toMatch(/@media \(forced-colors: active\)/);
  expect(styles).not.toMatch(/url\(/);
});
