import { escapeHtml } from "./plans.ts";

/**
 * Where Hush is elsewhere: the one list the footer's icon row is rendered from, at
 * build time. Imported only by vite.config.ts and tests, never by a module that ships
 * to the browser. Plain links only, so a visit makes no request to any platform until
 * someone follows one.
 *
 * Each glyph is a `<symbol id="i-…">` in partials/icons.html, path data unchanged from
 * Simple Icons (CC0-1.0): X, Discord, Instagram and Threads from simple-icons@16.33.0,
 * LinkedIn from simple-icons@13.21.0, the last release that ships it. The names are
 * trademarks of their owners.
 */

export type SocialLink = {
  /** The glyph's symbol in partials/icons.html is `i-${id}`. */
  id: string;
  name: string;
  href: string;
};

// Placeholders: each platform's root URL. Replace with Hush's own profiles before launch.
export const SOCIAL_LINKS: readonly SocialLink[] = [
  { id: "x", name: "X", href: "https://x.com/" },
  { id: "discord", name: "Discord", href: "https://discord.com/" },
  { id: "linkedin", name: "LinkedIn", href: "https://www.linkedin.com/" },
  { id: "instagram", name: "Instagram", href: "https://www.instagram.com/" },
  { id: "threads", name: "Threads", href: "https://www.threads.com/" },
];

/** The footer's row of icon links, one per platform, each named for screen readers. */
export function socialLinksHtml(links: readonly SocialLink[] = SOCIAL_LINKS): string {
  const items = links
    .map(
      ({ id, name, href }) =>
        `<a href="${escapeHtml(href)}" rel="me noopener noreferrer" aria-label="Hush on ${escapeHtml(name)}"><svg class="icon icon-brand" aria-hidden="true"><use href="#i-${escapeHtml(id)}"/></svg></a>`,
    )
    .join("");
  return `<div class="social-links">${items}</div>`;
}
