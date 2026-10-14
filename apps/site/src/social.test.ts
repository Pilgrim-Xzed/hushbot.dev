import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { SOCIAL_LINKS, socialLinksHtml } from "./social";

const icons = readFileSync(new URL("./partials/icons.html", import.meta.url), "utf8");

test("the row links X, Discord, LinkedIn, Instagram and Threads, in that order", () => {
  expect(SOCIAL_LINKS.map((link) => link.name)).toEqual([
    "X",
    "Discord",
    "LinkedIn",
    "Instagram",
    "Threads",
  ]);
  const html = socialLinksHtml();
  const labels = [...html.matchAll(/aria-label="([^"]+)"/g)].map((match) => match[1]);
  expect(labels).toEqual(SOCIAL_LINKS.map((link) => `Hush on ${link.name}`));
  for (const link of SOCIAL_LINKS) expect(html).toContain(`href="${link.href}"`);
});

test("every link is a plain https link with no referrer and an existing glyph", () => {
  const html = socialLinksHtml();
  expect(html.match(/<a /g)).toHaveLength(SOCIAL_LINKS.length);
  expect(html.match(/rel="me noopener noreferrer"/g)).toHaveLength(SOCIAL_LINKS.length);
  for (const link of SOCIAL_LINKS) {
    expect(new URL(link.href).protocol).toBe("https:");
    expect(html).toContain(`<use href="#i-${link.id}"/>`);
    expect(icons).toContain(`<symbol id="i-${link.id}" viewBox="0 0 24 24"><path d="`);
  }
  // Links only: nothing on the page fetches from a platform.
  expect(html).not.toMatch(/<(img|script|iframe)|src=|target=/);
});

test("names and addresses are escaped, so a link can never inject markup", () => {
  const html = socialLinksHtml([{ id: "x", name: 'X <b>"', href: "https://x.com/?a=1&b=2" }]);
  expect(html).toContain('aria-label="Hush on X &lt;b&gt;&quot;"');
  expect(html).toContain('href="https://x.com/?a=1&amp;b=2"');
  expect(html).not.toContain("<b>");
});
