/**
 * A small, linear-time HTML tokenizer for what the site snapshot reads: the
 * title, meta description, canonical link, H1s and links. It walks the text
 * once with index arithmetic (no backtracking regexes), tolerates broken
 * markup, and never throws. Scripts and styles are skipped whole.
 */
export type HtmlToken =
  | { type: "open"; name: string; attrs: Record<string, string>; selfClosing: boolean }
  | { type: "close"; name: string }
  | { type: "text"; text: string };

export interface HtmlSummary {
  title: string | null;
  description: string | null;
  /** Absolute, resolved against the document's base. */
  canonical: string | null;
  h1: string[];
  /** Absolute http(s) links, fragments dropped, in document order without repeats. */
  links: string[];
}

/** Links one document contributes; the rest are ignored. */
export const HTML_LINKS_MAX = 500;
const TEXT_MAX = 2000;
/** Elements whose content is raw text (skipped) or text with entities (kept). */
const RAW_TEXT: ReadonlySet<string> = new Set(["script", "style"]);
const ESCAPABLE_TEXT: ReadonlySet<string> = new Set(["title", "textarea"]);
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  copy: "©",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isNameChar(code: number): boolean {
  return (
    isNameStart(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 95 || // _
    code === 58 || // :
    code === 46 // .
  );
}

/** Replaces the character references the snapshot meets; unknown ones stay as written. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const amp = text.indexOf("&", i);
    if (amp < 0) break;
    out += text.slice(i, amp);
    // A reference is short: look 32 characters ahead, never the whole document per "&".
    const end = text.slice(amp + 1, amp + 33).indexOf(";");
    const body = end >= 0 ? text.slice(amp + 1, amp + 1 + end) : null;
    let decoded: string | null = null;
    if (body) {
      if (body.startsWith("#x") || body.startsWith("#X")) {
        const code = Number.parseInt(body.slice(2), 16);
        decoded = codePoint(code);
      } else if (body.startsWith("#")) {
        const code = Number.parseInt(body.slice(1), 10);
        decoded = codePoint(code);
      } else {
        decoded = NAMED_ENTITIES[body] ?? null;
      }
    }
    if (decoded === null) {
      out += "&";
      i = amp + 1;
    } else {
      out += decoded;
      i = amp + 2 + end;
    }
  }
  return out + text.slice(i);
}

function codePoint(code: number): string | null {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return null;
  if (code >= 0xd800 && code <= 0xdfff) return null;
  return String.fromCodePoint(code);
}

/** Whitespace runs collapsed to one space, trimmed, clamped. */
export function collapseText(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > TEXT_MAX ? collapsed.slice(0, TEXT_MAX) : collapsed;
}

/** The index of the matching `</name` close tag (ASCII case-insensitive), or -1. */
function findCloseTag(html: string, name: string, from: number): number {
  let at = html.indexOf("</", from);
  while (at >= 0) {
    let matched = true;
    for (let k = 0; k < name.length; k += 1) {
      if ((html.charCodeAt(at + 2 + k) | 0x20) !== name.charCodeAt(k)) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const after = html.charCodeAt(at + 2 + name.length);
      if (Number.isNaN(after) || isSpace(after) || after === 62 || after === 47) return at;
    }
    at = html.indexOf("</", at + 2);
  }
  return -1;
}

/** Parses attributes from `from` up to the tag's `>`; returns the index past it. */
function readAttributes(
  html: string,
  from: number,
  attrs: Record<string, string>,
): { end: number; selfClosing: boolean } {
  let i = from;
  let selfClosing = false;
  while (i < html.length) {
    while (i < html.length && isSpace(html.charCodeAt(i))) i += 1;
    const code = html.charCodeAt(i);
    if (Number.isNaN(code)) break;
    if (code === 62) return { end: i + 1, selfClosing }; // >
    if (code === 47) {
      // A slash before > marks self-closing; elsewhere it is noise.
      selfClosing = html.charCodeAt(i + 1) === 62;
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < html.length) {
      const c = html.charCodeAt(i);
      if (isSpace(c) || c === 61 || c === 62 || c === 47) break;
      i += 1;
    }
    const name = html.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }
    let value = "";
    let j = i;
    while (j < html.length && isSpace(html.charCodeAt(j))) j += 1;
    if (html.charCodeAt(j) === 61) {
      j += 1;
      while (j < html.length && isSpace(html.charCodeAt(j))) j += 1;
      const quote = html.charCodeAt(j);
      if (quote === 34 || quote === 39) {
        const close = html.indexOf(String.fromCharCode(quote), j + 1);
        const end = close < 0 ? html.length : close;
        value = html.slice(j + 1, end);
        i = end + 1;
      } else {
        const start = j;
        while (j < html.length) {
          const c = html.charCodeAt(j);
          if (isSpace(c) || c === 62) break;
          j += 1;
        }
        value = html.slice(start, j);
        i = j;
      }
    }
    if (!(name in attrs)) attrs[name] = decodeEntities(value);
  }
  return { end: html.length, selfClosing };
}

/** Walks the document once, yielding open and close tags and their text. */
export function* tokenizeHtml(html: string): Generator<HtmlToken, void, undefined> {
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      yield { type: "text", text: decodeEntities(html.slice(i)) };
      return;
    }
    if (lt > i) yield { type: "text", text: decodeEntities(html.slice(i, lt)) };
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      const end = html.indexOf("]]>", lt + 9);
      yield { type: "text", text: html.slice(lt + 9, end < 0 ? html.length : end) };
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const next = html.charCodeAt(lt + 1);
    if (next === 33 || next === 63) {
      // <!doctype> and <?xml ...?> carry nothing the snapshot reads.
      const end = html.indexOf(">", lt + 2);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    if (next === 47) {
      let j = lt + 2;
      while (j < html.length && isNameChar(html.charCodeAt(j))) j += 1;
      const name = html.slice(lt + 2, j).toLowerCase();
      const end = html.indexOf(">", j);
      i = end < 0 ? html.length : end + 1;
      if (name) yield { type: "close", name };
      continue;
    }
    if (!isNameStart(next)) {
      // A bare "<" in text.
      yield { type: "text", text: "<" };
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    while (j < html.length && isNameChar(html.charCodeAt(j))) j += 1;
    const name = html.slice(lt + 1, j).toLowerCase();
    const attrs: Record<string, string> = {};
    const { end, selfClosing } = readAttributes(html, j, attrs);
    yield { type: "open", name, attrs, selfClosing };
    i = end;
    if (selfClosing) continue;
    if (RAW_TEXT.has(name) || ESCAPABLE_TEXT.has(name)) {
      const close = findCloseTag(html, name, i);
      const stop = close < 0 ? html.length : close;
      if (ESCAPABLE_TEXT.has(name)) {
        yield { type: "text", text: decodeEntities(html.slice(i, stop)) };
      }
      i = stop;
    }
  }
}

function resolve(base: URL | null, href: string): string | null {
  const raw = href.trim();
  if (!raw) return null;
  try {
    const url = base ? new URL(raw, base) : new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function tokens(value: string | undefined): string[] {
  return (value ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/** What a crawler would record about one page. `baseUrl` is where it was fetched from. */
export function summarizeHtml(html: string, baseUrl: string): HtmlSummary {
  let base: URL | null = null;
  try {
    base = new URL(baseUrl);
  } catch {
    base = null;
  }
  let title: string | null = null;
  let description: string | null = null;
  let canonical: string | null = null;
  let baseSeen = false;
  const h1: string[] = [];
  const links: string[] = [];
  const seen = new Set<string>();
  let svgDepth = 0;
  let h1Depth = 0;
  let h1Text = "";
  let titleText: string | null = null;
  let inTitle = false;

  for (const token of tokenizeHtml(html)) {
    if (token.type === "text") {
      if (inTitle && titleText !== null) titleText += token.text;
      if (h1Depth > 0) h1Text += token.text;
      continue;
    }
    if (token.type === "close") {
      if (token.name === "svg" && svgDepth > 0) svgDepth -= 1;
      else if (token.name === "title" && inTitle) {
        inTitle = false;
        if (title === null && titleText !== null) title = collapseText(titleText) || null;
        titleText = null;
      } else if (token.name === "h1" && h1Depth > 0) {
        h1Depth -= 1;
        if (h1Depth === 0) {
          h1.push(collapseText(h1Text));
          h1Text = "";
        }
      }
      continue;
    }
    const { name, attrs } = token;
    switch (name) {
      case "svg":
        svgDepth += 1;
        break;
      case "title":
        // An SVG's <title> is a label, not the document's.
        if (svgDepth === 0 && title === null) {
          inTitle = true;
          titleText = "";
        }
        break;
      case "h1":
        if (svgDepth === 0) h1Depth += 1;
        break;
      case "base":
        // Only the first <base href> counts, as in browsers.
        if (!baseSeen && attrs.href !== undefined) {
          baseSeen = true;
          const resolved = resolve(base, attrs.href);
          if (resolved) base = new URL(resolved);
        }
        break;
      case "meta":
        if (description === null && tokens(attrs.name).includes("description")) {
          description = collapseText(attrs.content ?? "") || null;
        }
        break;
      case "link":
        if (canonical === null && tokens(attrs.rel).includes("canonical") && attrs.href) {
          canonical = resolve(base, attrs.href);
        }
        break;
      case "a":
      case "area":
        if (attrs.href !== undefined && links.length < HTML_LINKS_MAX) {
          const resolved = resolve(base, attrs.href);
          if (resolved && !seen.has(resolved)) {
            seen.add(resolved);
            links.push(resolved);
          }
        }
        break;
    }
  }
  if (inTitle && title === null && titleText !== null) title = collapseText(titleText) || null;
  if (h1Depth > 0) h1.push(collapseText(h1Text));
  return { title, description, canonical, h1, links };
}

/** What a page's text is cut to for one model prompt. */
export const PAGE_TEXT_MAX_LENGTH = 3000;
/** Elements whose content is never visible text. */
const DROPPED_TEXT: ReadonlySet<string> = new Set([
  "script",
  "style",
  "svg",
  "template",
  "noscript",
  "title",
  "iframe",
  "object",
]);
/** Elements that start a line of their own: headings, paragraphs, list items and the like. */
const LINE_BREAKING: ReadonlySet<string> = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "div",
  "li",
  "ul",
  "ol",
  "dl",
  "dt",
  "dd",
  "br",
  "hr",
  "tr",
  "table",
  "thead",
  "tbody",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "nav",
  "main",
  "blockquote",
  "pre",
  "figure",
  "figcaption",
  "form",
  "fieldset",
  "legend",
  "address",
  "details",
  "summary",
  "option",
  "body",
]);
/** Cells are separated by a space, not a line. */
const CELLS: ReadonlySet<string> = new Set(["td", "th"]);

/**
 * A page as a reader sees it, for one model prompt: its visible text, one
 * line per heading, paragraph or list item, entities decoded and whitespace
 * collapsed; scripts, styles, SVGs, templates and noscript blocks dropped;
 * cut to PAGE_TEXT_MAX_LENGTH. Linear, tolerant of broken markup, never
 * throws.
 */
export function pageText(html: string): string {
  const lines: string[] = [];
  let total = 0;
  let current = "";
  const dropped: string[] = [];
  const flush = (): void => {
    const line = current.replace(/\s+/g, " ").trim();
    current = "";
    if (!line) return;
    lines.push(line);
    total += line.length + 1;
  };
  for (const token of tokenizeHtml(html)) {
    if (total > PAGE_TEXT_MAX_LENGTH) break;
    if (token.type === "text") {
      if (dropped.length === 0) current += token.text;
      continue;
    }
    if (DROPPED_TEXT.has(token.name)) {
      if (token.type === "open") {
        if (!token.selfClosing) dropped.push(token.name);
      } else {
        const at = dropped.lastIndexOf(token.name);
        if (at >= 0) dropped.splice(at);
      }
      continue;
    }
    if (dropped.length > 0) continue;
    if (LINE_BREAKING.has(token.name)) flush();
    else if (CELLS.has(token.name)) current += " ";
  }
  flush();
  const text = lines.join("\n");
  if (text.length <= PAGE_TEXT_MAX_LENGTH) return text;
  // Never cut through a surrogate pair: the text is sent as JSON.
  const cut = text.slice(0, PAGE_TEXT_MAX_LENGTH);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trimEnd();
}

export interface SitemapSummary {
  /** urlset lists pages; sitemapindex lists further sitemaps. */
  kind: "urlset" | "sitemapindex" | "unknown";
  /** Every <loc> in document order, trimmed, without repeats. */
  locs: string[];
}

/** The <loc> entries of a sitemap or sitemap index; tolerant of namespaces and noise. */
export function parseSitemap(xml: string): SitemapSummary {
  let kind: SitemapSummary["kind"] = "unknown";
  const locs: string[] = [];
  const seen = new Set<string>();
  let locDepth = 0;
  let locText = "";
  for (const token of tokenizeHtml(xml)) {
    if (token.type === "text") {
      if (locDepth > 0) locText += token.text;
      continue;
    }
    const local = token.name.includes(":")
      ? token.name.slice(token.name.indexOf(":") + 1)
      : token.name;
    if (token.type === "open") {
      if (kind === "unknown" && (local === "urlset" || local === "sitemapindex")) kind = local;
      if (local === "loc" && !token.selfClosing) {
        locDepth += 1;
        locText = "";
      }
      continue;
    }
    if (local === "loc" && locDepth > 0) {
      locDepth -= 1;
      const loc = locText.trim();
      if (loc && !seen.has(loc) && locs.length < HTML_LINKS_MAX) {
        seen.add(loc);
        locs.push(loc);
      }
      locText = "";
    }
  }
  return { kind, locs };
}
