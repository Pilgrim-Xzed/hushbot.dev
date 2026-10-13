import { fireEvent, screen, within } from "@solidjs/testing-library";
import { expect, test } from "vitest";
import type { PostPlatform } from "./lib/post-preview";
import { siteIconSrc } from "./lib/serp";
import type { PostPreviewProps } from "./PostPreview";
import { PlatformMark, PostPreview } from "./PostPreview";
import styles from "./post-preview.css?raw";
import { renderWithProps } from "./test-solid";
import tokens from "./tokens.css?raw";

const SITE = "https://example.net/";
const ICON = siteIconSrc("bot-1", SITE);

const sentence = (index: number) =>
  `Sentence ${index} says one plain thing about practice papers and exam days.`;
const longBody = (sentences: number) =>
  Array.from({ length: sentences }, (_, index) => sentence(index)).join(" ");

function preview(overrides: Partial<PostPreviewProps> & Pick<PostPreviewProps, "platform">) {
  return renderWithProps(PostPreview, {
    title: "Exam season",
    body: "Practise WAEC questions daily.",
    brand: "Plume",
    iconSrc: ICON,
    siteUrl: SITE,
    ...overrides,
  });
}

const figure = (name: string | RegExp) => screen.getByRole("figure", { name });
const meter = (name: string) => screen.getByRole("meter", { name });

test("an X post: the brand, its handle and now, links short and coloured, a card for the link", () => {
  preview({
    platform: "x",
    body: "Practise daily with @tutor #WAEC at https://example.net/practice/secondary-school-papers",
    pageTitle: (url) => (url.endsWith("/secondary-school-papers") ? "Secondary papers" : undefined),
  });
  const post = within(figure("X post preview"));
  expect(post.getByText("Plume").className).toBe("post-name");
  expect(post.getByText("@plume · now")).toBeTruthy();
  expect(post.getByText("example.net/practice/sec…").className).toBe("post-link");
  expect(post.getByText("@tutor").className).toBe("post-mention");
  expect(post.getByText("#WAEC").className).toBe("post-tag");
  const card = document.querySelector(".post-link-card");
  expect(card?.querySelector(".post-link-card-host")?.textContent).toBe("example.net");
  expect(card?.querySelector(".post-link-card-title")?.textContent).toBe("Secondary papers");
  // A link to the owner's own site cards with the site's icon.
  expect(card?.querySelector("img")?.getAttribute("src")).toBe(ICON);
  // Weighted: 36 characters of text and one link at 23.
  expect(meter("Post: 59 of 280 characters").dataset.state).toBe("ok");
  expect(document.querySelectorAll(".post-thread-line")).toHaveLength(0);
  // A preview: nothing navigates and the drawn actions are hidden.
  expect(post.queryByRole("link")).toBeNull();
  expect(document.querySelector(".post-actions")?.getAttribute("aria-hidden")).toBe("true");
});

test("a link elsewhere cards by its domain with its own icon, or the monogram without one", () => {
  const view = preview({
    platform: "x",
    body: "Read https://www.example.org/report",
    linkIconSrc: (url) => siteIconSrc("bot-1", url),
  });
  const card = document.querySelector(".post-link-card");
  expect(card?.querySelector(".post-link-card-title")?.textContent).toBe("example.org");
  expect(card?.querySelector(".post-link-card-host")).toBeNull();
  expect(card?.querySelector("img")?.getAttribute("src")).toBe("/site-icon/bot-1/www.example.org");
  view.setProps({ linkIconSrc: undefined });
  expect(card?.querySelector("img")).toBeNull();
  expect(card?.querySelector(".site-icon-monogram")?.textContent).toBe("E");
});

test("a long X body or a numbered one becomes a thread joined by a line, a meter per post", () => {
  const view = preview({ platform: "x", body: longBody(9), estimateCents: 5 });
  expect(figure("X thread preview, 3 posts")).toBeTruthy();
  expect(document.querySelectorAll(".post-thread-item")).toHaveLength(3);
  expect(document.querySelectorAll(".post-thread-line")).toHaveLength(2);
  expect(screen.getAllByRole("meter").map((element) => element.getAttribute("aria-label"))).toEqual(
    [
      expect.stringMatching(/^Post 1: \d+ of 280 characters$/),
      expect.stringMatching(/^Post 2: \d+ of 280 characters$/),
      expect.stringMatching(/^Post 3: \d+ of 280 characters$/),
    ],
  );
  expect(screen.getByText("About $0.05")).toBeTruthy();
  view.setProps({
    body: "1/ Practise daily.\n2/ Time yourself: https://example.net/timer\n3/ Review.",
    estimateCents: 23,
  });
  expect(figure("X thread preview, 3 posts")).toBeTruthy();
  expect(document.querySelector(".post-thread-item:nth-child(2) .post-text")?.textContent).toBe(
    "2/ Time yourself: example.net/timer",
  );
  expect(screen.getByText("About $0.23 · a post with a link costs more")).toBeTruthy();
});

test("the avatar is the site icon from the app's origin, with the monogram until it loads", () => {
  preview({ platform: "x" });
  const avatar = document.querySelector(".post-avatar .site-icon") as HTMLElement;
  const image = avatar.querySelector("img") as HTMLImageElement;
  expect(image.getAttribute("src")).toBe("/site-icon/bot-1/example.net");
  expect(new URL(image.src, location.href).origin).toBe(location.origin);
  expect(image.getAttribute("alt")).toBe("");
  expect(avatar.dataset.state).toBe("loading");
  expect(avatar.querySelector(".site-icon-monogram")?.textContent).toBe("P");
  fireEvent.error(image);
  expect(avatar.querySelector("img")).toBeNull();
  expect(avatar.querySelector(".site-icon-monogram")?.textContent).toBe("P");
});

test("without an icon the monogram stands alone", () => {
  preview({ platform: "linkedin", iconSrc: undefined });
  expect(document.querySelector(".post-avatar img")).toBeNull();
  expect(document.querySelector(".post-avatar .site-icon-monogram")?.textContent).toBe("P");
});

test("Threads posts run to 500 characters and thread the same way", () => {
  const view = preview({ platform: "threads", body: longBody(6) });
  expect(figure("Threads post preview")).toBeTruthy();
  expect(document.querySelector(".post-head .post-name")?.textContent).toBe("plume");
  expect(meter(`Post: ${longBody(6).length} of 500 characters`)).toBeTruthy();
  view.setProps({ body: longBody(9) });
  expect(figure("Threads thread preview, 2 posts")).toBeTruthy();
  expect(document.querySelectorAll(".post-thread-line")).toHaveLength(1);
});

test("LinkedIn folds after three lines behind a real see more button", () => {
  const body = "Line one\nLine two\nLine three\nLine four, the rest";
  const view = preview({ platform: "linkedin", body, pitch: "Exam practice for every student" });
  const post = within(figure("LinkedIn post preview"));
  expect(post.getByText("Exam practice for every student")).toBeTruthy();
  const text = document.querySelector(".post-linkedin-text");
  expect(text?.textContent).toBe("Line one\nLine two\nLine three…see more");
  fireEvent.click(post.getByRole("button", { name: "see more" }));
  expect(text?.textContent).toBe(body);
  expect(post.queryByRole("button", { name: "see more" })).toBeNull();
  expect(meter(`Post: ${body.length} of 3000 characters`)).toBeTruthy();
  view.setProps({ pitch: undefined, body: "Short." });
  expect(post.getByText("Company")).toBeTruthy();
  expect(post.queryByRole("button", { name: "see more" })).toBeNull();
});

test("a Reddit post names its community, quotes the rule under it and says it was checked", () => {
  const view = preview({
    platform: "reddit",
    title: "How we cut revision time in half",
    body: "Long-time lurker in r/GetStudying. Here is what worked.",
    rule: "r/SaaS: no direct self-promotion; share lessons.",
  });
  const post = within(figure("Reddit post preview in r/SaaS"));
  expect(post.getByText("r/SaaS").className).toBe("post-name");
  expect(post.getByText("u/plume · now")).toBeTruthy();
  expect(post.getByRole("heading", { name: "How we cut revision time in half" })).toBeTruthy();
  expect(post.getByText("r/GetStudying").className).toBe("post-mention");
  const rule = document.querySelector("blockquote.post-rule");
  expect(rule?.textContent).toBe("Community ruler/SaaS: no direct self-promotion; share lessons.");
  expect(post.getByText("Rule checked")).toBeTruthy();
  expect(meter("Title: 32 of 300 characters")).toBeTruthy();
  view.setProps({ rule: undefined, title: "T".repeat(301) });
  expect(figure("Reddit post preview in r/GetStudying")).toBeTruthy();
  expect(document.querySelector("blockquote.post-rule")).toBeNull();
  expect(screen.queryByText("Rule checked")).toBeNull();
  expect(meter("Title: 301 of 300 characters, 1 over").dataset.state).toBe("over");
});

test("an item's own community heads a Reddit post over any its text names", () => {
  const view = preview({
    platform: "reddit",
    title: "Answer in r/other",
    body: "Long-time lurker in r/GetStudying.",
    rule: "r/SaaS: share lessons.",
    community: "r/startups",
  });
  expect(
    within(figure("Reddit post preview in r/startups")).getByText("r/startups").className,
  ).toBe("post-name");
  view.setProps({ community: undefined });
  expect(figure("Reddit post preview in r/SaaS")).toBeTruthy();
});

test("a Reddit comment answers in its community: no title, the poster beside the text, the rule kept", () => {
  const view = preview({
    platform: "reddit",
    comment: true,
    brand: "Example Co",
    title: "Answer on launch checklists",
    body: "I work on Example Co. One page per launch helped most; r/startups agrees.",
    rule: "No links in the first comment.",
    community: "r/SaaS",
  });
  const post = figure("Reddit comment preview in r/SaaS");
  const comment = within(post);
  // The thread it answers in, as a line above it; never the title of a new post.
  expect(post.querySelector(".post-reddit-context > span:last-child")?.textContent).toBe(
    "Replying in r/SaaS",
  );
  expect(comment.queryByRole("heading")).toBeNull();
  expect(comment.queryByText("Answer on launch checklists")).toBeNull();
  expect(screen.queryByRole("meter")).toBeNull();
  // The poster's avatar, name and time, then the text, laid out as a Reddit comment.
  const item = post.querySelector(".post-reddit-comment-item") as HTMLElement;
  expect(item.querySelector(".post-avatar img")?.getAttribute("src")).toBe(ICON);
  expect(within(item).getByText("u/exampleco").className).toBe("post-name");
  expect(within(item).getByText("· now").className).toBe("post-meta");
  expect(within(item).getByText("r/startups").className).toBe("post-mention");
  const actions = item.querySelector(".post-reddit-comment-actions");
  expect(actions?.getAttribute("aria-hidden")).toBe("true");
  expect(actions?.textContent).toBe("1ReplyShare");
  // The rule stays under it, and the note that it was checked.
  expect(document.querySelector("blockquote.post-rule")?.textContent).toBe(
    "Community ruleNo links in the first comment.",
  );
  expect(comment.getByText("Rule checked")).toBeTruthy();
  // The same item as a new thread is a post with its title and title meter.
  view.setProps({ comment: false });
  expect(
    within(figure("Reddit post preview in r/SaaS")).getByRole("heading", {
      name: "Answer on launch checklists",
    }),
  ).toBeTruthy();
  expect(meter("Title: 27 of 300 characters")).toBeTruthy();
});

test("Hacker News lists the title with its domain, and a Show HN without a link gets a hint", () => {
  const view = preview({
    platform: "hacker_news",
    title: "Show HN: Plume, exam practice for West Africa",
    body: "We built a practice loop for WAEC students.",
  });
  const post = within(figure("Hacker News post preview"));
  expect(post.getByText("1 point by plume just now | discuss")).toBeTruthy();
  expect(post.getByText("Show HN is for something people can try: add its link.")).toBeTruthy();
  expect(document.querySelector(".post-hn-domain")).toBeNull();
  expect(meter("Title: 45 of 80 characters")).toBeTruthy();
  view.setProps({ body: "Try it: https://www.example.org/try" });
  expect(document.querySelector(".post-hn-domain")?.textContent).toBe(" (example.org)");
  expect(screen.queryByText(/Show HN is for something/)).toBeNull();
});

test("Instagram frames the picture to come and folds the caption after 125 characters", () => {
  const body = `${"Practise daily and track progress. ".repeat(5)}#study #WAEC #exams`;
  preview({ platform: "instagram", body });
  const post = within(figure("Instagram post preview"));
  expect(post.getByText("Image to add")).toBeTruthy();
  expect(document.querySelector(".post-instagram-monogram")?.textContent).toBe("P");
  expect(document.querySelector(".post-instagram-ring .post-avatar img")).toBeTruthy();
  const caption = document.querySelector(".post-instagram-caption");
  expect(caption?.querySelector(".post-name")?.textContent).toBe("plume ");
  expect(caption?.querySelector(".post-tag")).toBeNull();
  fireEvent.click(post.getByRole("button", { name: "more" }));
  expect(caption?.textContent).toBe(`plume ${body}`);
  expect(caption?.querySelectorAll(".post-tag")).toHaveLength(3);
  expect(meter(`Caption: ${body.length} of 2200 characters`)).toBeTruthy();
  expect(meter("Hashtags: 3 of 30 hashtags")).toBeTruthy();
});

test("an email shows as its inbox row, then opened; a long subject may be cut", () => {
  const view = preview({
    platform: "mail",
    title: "Your exam plan for June",
    body: "\n**Hi there,** here is the plan.\n\nWeek one: past papers.",
  });
  const mail = within(figure("Email preview"));
  const row = document.querySelector(".post-mail-row") as HTMLElement;
  expect(within(row).getByText("Plume")).toBeTruthy();
  expect(within(row).getByText("Your exam plan for June")).toBeTruthy();
  expect(within(row).getByText("— Hi there, here is the plan.")).toBeTruthy();
  expect(mail.getByRole("heading", { name: "Your exam plan for June" })).toBeTruthy();
  expect(mail.getByText("to me")).toBeTruthy();
  expect(meter("Subject: 23 of 60 characters").dataset.state).toBe("ok");
  expect(screen.queryByText("May be cut in inboxes")).toBeNull();
  view.setProps({ title: "S".repeat(64) });
  expect(meter("Subject: 64 of 60 characters, 4 over").dataset.state).toBe("warn");
  expect(screen.getByText("May be cut in inboxes")).toBeTruthy();
  view.setProps({ title: "S".repeat(70) });
  expect(meter("Subject: 70 of 60 characters, 10 over").dataset.state).toBe("over");
});

test("an article lists as a search result under the site, then opens as a blog card", () => {
  preview({
    platform: "article",
    title: "Exam tips that work",
    body: "# Exam tips that work\n\nPractise daily. Rest well.\n\nThen review your mistakes.",
  });
  const article = figure("Article preview");
  const result = within(article).getByRole("figure", {
    name: "Search result preview, after fixes",
  });
  expect(within(result).getByText("Exam tips that work").className).toBe("serp-title");
  expect(within(result).getByText("Practise daily.").className).toBe("serp-snippet");
  expect(document.querySelector(".serp-site")?.textContent).toBe("Plume");
  expect(document.querySelector(".serp-url")?.textContent).toBe("https://example.net");
  expect(document.querySelector(".serp .site-icon img")?.getAttribute("src")).toBe(ICON);
  expect(meter("Title: 19 of 60 characters")).toBeTruthy();
  expect(meter("Description: 15 of 160 characters")).toBeTruthy();
  expect(
    [...document.querySelectorAll(".post-article-opening")].map(
      (paragraph) => paragraph.textContent,
    ),
  ).toEqual(["Practise daily. Rest well.", "Then review your mistakes."]);
});

test("hostile copy renders as text", () => {
  const hostile =
    '<img src="https://example.com/x.png" onerror="alert(1)"><a href="javascript:1">x</a>';
  for (const platform of ["x", "linkedin", "reddit", "hacker_news", "instagram", "mail"] as const) {
    const view = preview({ platform, title: hostile, body: hostile, iconSrc: undefined });
    expect(view.container.querySelector("a, script, img")).toBeNull();
    expect(view.container.textContent).toContain('onerror="alert(1)"');
    view.unmount();
  }
  const comment = preview({ platform: "reddit", comment: true, body: hostile, iconSrc: undefined });
  expect(comment.container.querySelector("a, script, img")).toBeNull();
  expect(comment.container.textContent).toContain('onerror="alert(1)"');
});

test("the previews' styles use the post tokens only, Hush's type roles, and no motion", () => {
  expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  expect(styles).not.toMatch(/url\(/);
  expect(styles).not.toMatch(/transition|animation/);
  // Hush's faces by role, at the type scale's sizes: no named face, no local stack, no raw font size.
  expect(styles).not.toMatch(/arial|verdana|geneva|-apple-system|segoe|system-ui|sans-serif/i);
  expect(styles).not.toMatch(/--post-face/);
  expect(styles).not.toMatch(/font-size: *\d|font:[^;]*\b\d+px/);
  expect(styles).toMatch(
    /\.post-preview \{[^}]*font: var\(--type-body-size\) \/ var\(--type-body-leading\) var\(--font-sans\);/,
  );
  expect(styles).toMatch(
    /\.post-meta \{[^}]*font: var\(--type-caption-size\) \/ var\(--type-caption-leading\) var\(--font\);/,
  );
  expect(styles).toMatch(
    /\.post-reddit-title \{[^}]*font: 600 var\(--type-section-size\) \/ var\(--type-section-leading\) var\(--font-display\);/,
  );
  // A comment's context line is a meta line, in the meta role.
  expect(styles).toMatch(
    /\.post-reddit-context \{[^}]*font: var\(--type-caption-size\) \/ var\(--type-caption-leading\) var\(--font\);/,
  );
  expect(styles).toMatch(/@media \(forced-colors: active\)/);
  const used = new Set(
    [...styles.matchAll(/var\((--(?:post|platform|hn|serp)-[a-z-]+)\)/g)].map((match) => match[1]),
  );
  const defined = (name: string) => new RegExp(`${name}:`).test(tokens);
  for (const name of used)
    if (name !== "--post-accent") expect([name, defined(name ?? "")]).toEqual([name, true]);
});

test("a post that went out shows when in every header, where one yet to go says now", () => {
  const headers: Record<PostPlatform, string[]> = {
    x: ["@plume · Oct 12"],
    threads: ["Oct 12"],
    linkedin: ["Oct 12 · "],
    reddit: ["u/plume · Oct 12"],
    hacker_news: ["1 point by plume Oct 12 | discuss"],
    instagram: ["· Oct 12"],
    mail: ["Oct 12", "Oct 12"],
    article: ["· Oct 12"],
  };
  const metasOf = (view: ReturnType<typeof preview>) =>
    [...view.container.querySelectorAll(".post-meta, .post-hn-sub")].map(
      (element) => element.textContent,
    );
  for (const [platform, texts] of Object.entries(headers) as [PostPlatform, string[]][]) {
    const view = preview({ platform, timeLabel: "Oct 12" });
    const metas = metasOf(view);
    for (const text of texts) expect(metas, platform).toContain(text);
    expect(metas.join(" "), platform).not.toMatch(/\bnow\b/);
    view.unmount();
    // Without a time, every header reads exactly as it always has.
    const unset = preview({ platform });
    const now = metasOf(unset);
    for (const text of texts) {
      const before = platform === "hacker_news" ? text.replace("Oct 12", "just now") : text;
      expect(now, platform).toContain(before.replace("Oct 12", "now"));
    }
    unset.unmount();
  }
});

test("a Reddit comment shows when it went out too", () => {
  const view = preview({ platform: "reddit", comment: true, timeLabel: "Oct 12" });
  expect(within(view.container).getByText("· Oct 12").className).toBe("post-meta");
});

test("the network's mark is shared, drawn and hidden from assistive tech", () => {
  const view = renderWithProps(PlatformMark, { platform: "x" });
  const mark = view.container.querySelector(".post-mark");
  expect(mark?.getAttribute("data-platform")).toBe("x");
  expect(mark?.getAttribute("aria-hidden")).toBe("true");
  expect(mark?.textContent).toBe("X");
});
