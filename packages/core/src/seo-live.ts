import type { SeoLiveExpectation } from "@hush/contracts";
import { SeoLiveExpectationSchema, SeoSiteUrlSchema } from "@hush/contracts";
import { collapseText, tokenizeHtml } from "./html.js";
import type { SafeFetch } from "./safe-fetch.js";
import { parseAllowedUrl } from "./url-policy.js";

/** true: matched; false: observed a difference; null: unavailable. Never proves search performance. */
export interface SeoLiveVerifier {
  verify(siteUrl: string, expectations: readonly SeoLiveExpectation[]): Promise<boolean | null>;
}

const PAGE_BYTES = 512 * 1024;
const EXCLUDED = new Set([
  "script",
  "style",
  "template",
  "noscript",
  "svg",
  "math",
  "iframe",
  "object",
  "embed",
  "canvas",
  "textarea",
  "xmp",
  "plaintext",
  "noframes",
  "noembed",
]);
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const HEAD_ELEMENTS = new Set([
  "base",
  "basefont",
  "bgsound",
  "link",
  "meta",
  "title",
  "noscript",
  "noframes",
  "style",
  "template",
  "script",
]);

function observed(html: string, url: string, expectation: SeoLiveExpectation): boolean {
  const titles: string[] = [];
  const descriptions: string[] = [];
  const canonicals: string[] = [];
  const robots: string[] = [];
  const omitted: string[] = [];
  let heads = 0;
  let closedHeads = 0;
  let inHead = false;
  let bodySeen = false;
  let invalidHead = false;
  let title: string | null = null;
  let base: string | null = null;
  let visible = "";
  for (const token of tokenizeHtml(html)) {
    if (token.type === "open") {
      const excluded =
        omitted.length > 0 || EXCLUDED.has(token.name) || (!inHead && token.name === "title");
      const hidden =
        "hidden" in token.attrs ||
        token.attrs["aria-hidden"]?.toLowerCase() === "true" ||
        /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i.test(
          token.attrs.style ?? "",
        );
      if (excluded || (hidden && !inHead)) {
        // In HTML, /> does not close a non-void element. Keeping it omitted is safer.
        if (!VOID.has(token.name)) omitted.push(token.name);
        continue;
      }
      if (token.name === "head") {
        if (inHead || bodySeen || token.selfClosing) invalidHead = true;
        heads += 1;
        inHead = true;
      } else if (inHead && !HEAD_ELEMENTS.has(token.name)) invalidHead = true;
      if (token.name === "body") bodySeen = true;
      if (inHead && token.name === "title") {
        if (title !== null || token.selfClosing) invalidHead = true;
        title = "";
      }
      if (inHead && token.name === "base" && base === null && token.attrs.href !== undefined)
        base = token.attrs.href;
      if (inHead && token.name === "meta") {
        const name = token.attrs.name?.toLowerCase();
        if (name === "description") descriptions.push(token.attrs.content ?? "");
        if (name === "robots") robots.push(token.attrs.content ?? "");
      }
      if (
        inHead &&
        token.name === "link" &&
        token.attrs.rel?.toLowerCase().split(/\s+/).includes("canonical")
      ) {
        canonicals.push(token.attrs.href ?? "");
      }
    } else if (token.type === "close") {
      if (omitted.length > 0) {
        const at = omitted.lastIndexOf(token.name);
        if (at >= 0) omitted.splice(at);
        continue;
      }
      if (token.name === "title" && title !== null) {
        titles.push(collapseText(title));
        title = null;
      }
      if (token.name === "head") {
        if (!inHead) invalidHead = true;
        closedHeads += 1;
        inHead = false;
      }
    } else if (omitted.length === 0) {
      if (title !== null) title += token.text;
      else if (!inHead) visible += ` ${token.text}`;
    }
  }
  const value = collapseText(expectation.value);
  if (!value) return false;
  if (expectation.kind === "contains") return visible.replace(/\s+/g, " ").includes(value);
  if (invalidHead || heads !== 1 || closedHeads !== 1 || inHead || title !== null) return false;
  switch (expectation.kind) {
    case "title":
      return titles.length === 1 && titles[0] === value;
    case "description":
      return descriptions.length === 1 && collapseText(descriptions[0] ?? "") === value;
    case "canonical": {
      if (canonicals.length !== 1 || !canonicals[0]?.trim()) return false;
      try {
        const canonical = new URL(canonicals[0], base === null ? url : new URL(base, url));
        return ["http:", "https:"].includes(canonical.protocol) && canonical.href === value;
      } catch {
        return false;
      }
    }
    case "robots":
      return (
        robots.length === 1 && collapseText(robots[0] ?? "").toLowerCase() === value.toLowerCase()
      );
  }
}

/** Same-origin, exact-page reads. Redirects to login, a homepage or another deployment never verify. */
export function createSeoLiveVerifier(fetch: SafeFetch): SeoLiveVerifier {
  return {
    async verify(siteUrl, expectations) {
      if (!SeoSiteUrlSchema.safeParse(siteUrl).success || !parseAllowedUrl(siteUrl)) return null;
      if (expectations.length === 0 || expectations.length > 12) return null;
      const site = new URL(siteUrl);
      const pages = new Map<string, string>();
      for (const expectation of expectations) {
        if (!SeoLiveExpectationSchema.safeParse(expectation).success) return null;
        const target = new URL(expectation.path, site);
        if (
          target.origin !== site.origin ||
          target.search ||
          target.hash ||
          !parseAllowedUrl(target.href) ||
          (site.pathname !== "/" &&
            target.pathname !== site.pathname &&
            !target.pathname.startsWith(`${site.pathname.replace(/\/$/, "")}/`))
        )
          return null;
        let html = pages.get(target.href);
        if (html === undefined) {
          try {
            const response = await fetch.fetchText(target.href, {
              maxBytes: PAGE_BYTES,
              timeoutMs: 10_000,
            });
            if (
              response.status !== 200 ||
              new URL(response.finalUrl).href !== target.href ||
              !["text/html", "application/xhtml+xml"].includes(response.contentType) ||
              Buffer.byteLength(response.text, "utf8") >= PAGE_BYTES
            )
              return null;
            html = response.text;
            pages.set(target.href, html);
          } catch {
            return null;
          }
        }
        if (!observed(html, target.href, expectation)) return false;
      }
      return true;
    },
  };
}
