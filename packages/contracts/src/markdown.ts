/*
 * The small markdown subset a Space page supports, parsed once for every
 * surface: headings (# to ###), paragraphs, - / * / 1. lists with one nested
 * level, task items, > quotes, ``` fenced code, `inline code`, **bold**,
 * *italic*, links and --- rules. The web renders the parse as elements; a CMS
 * gets it as HTML from `markdownToHtml`, so what the owner previews is what
 * publishes, except post blocks (`post-fence.ts`), which never publish. Links
 * are kept only for http(s) and mailto; images become their alt text, so
 * nothing is ever fetched. Pages may be bot-written: everything here treats
 * their text as data.
 */

import { pageReferenceId } from "./page-reference.js";
import { isPostInfo } from "./post-fence.js";

export type MarkdownInline =
  | { kind: "text"; at: number; text: string }
  | { kind: "code"; at: number; text: string }
  | { kind: "strong"; at: number; children: MarkdownInline[] }
  | { kind: "em"; at: number; children: MarkdownInline[] }
  | {
      kind: "link";
      at: number;
      href: string | null;
      /** App-only reference: external renderers keep the label and never emit a URL. */
      pageId?: string;
      children: MarkdownInline[];
    };

export type MarkdownListItem = {
  at: number;
  text: string;
  task: boolean | null;
  lists: MarkdownList[];
};
export type MarkdownList = {
  at: number;
  ordered: boolean;
  start: number;
  items: MarkdownListItem[];
};

export type MarkdownBlock =
  | { kind: "heading"; at: number; level: number; text: string }
  | { kind: "paragraph"; at: number; text: string }
  | { kind: "list"; at: number; list: MarkdownList }
  | { kind: "quote"; at: number; paragraphs: { at: number; text: string }[] }
  /** `info` is the fence's info string ("js", "post channel=…"), trimmed; absent when empty. */
  | { kind: "code"; at: number; text: string; info?: string }
  | { kind: "rule"; at: number };

const FENCE = /^ {0,3}(`{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,3})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}-{3,}[ \t]*$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const ITEM = /^([ \t]*)([-*]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const TASK = /^\[([ xX])\](?:[ \t]+(.*))?$/;
const PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const SPACE = /\s/;
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
/** Nesting deeper than this renders as text; it bounds the work a hostile page can cause. */
const MAX_INLINE_DEPTH = 8;
/** Longest link destination considered; a longer one stays text. */
const MAX_DESTINATION_LENGTH = 2048;

/** The parsed href when a link may open (http, https or mailto); null keeps it text. */
export function safeHref(destination: string): string | null {
  try {
    const url = new URL(destination);
    return SAFE_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** Leading whitespace as columns, a tab counting four. */
function indentOf(line: string): number {
  let columns = 0;
  for (const char of line) {
    if (char === " ") columns += 1;
    else if (char === "\t") columns += 4;
    else break;
  }
  return columns;
}

function fenceOf(line: string): number {
  const match = FENCE.exec(line);
  // A backtick in the info string makes it inline code, not a fence.
  return match?.[1] && !match[2]?.includes("`") ? match[1].length : 0;
}

function closesFence(line: string, length: number): boolean {
  const match = /^ {0,3}(`+)[ \t]*$/.exec(line);
  return match?.[1] !== undefined && match[1].length >= length;
}

function itemOf(line: string) {
  const match = ITEM.exec(line);
  if (!match) return null;
  const marker = match[2] ?? "-";
  const ordered = marker !== "-" && marker !== "*";
  return {
    indent: indentOf(match[1] ?? ""),
    ordered,
    start: ordered ? Number.parseInt(marker, 10) : 1,
    text: match[3] ?? "",
  };
}

function startsBlock(line: string): boolean {
  return (
    fenceOf(line) > 0 ||
    RULE.test(line) ||
    HEADING.test(line) ||
    QUOTE.test(line) ||
    itemOf(line) !== null
  );
}

function listItem(at: number, text: string): MarkdownListItem {
  const task = TASK.exec(text);
  if (!task) return { at, text, task: null, lists: [] };
  return { at, text: task[2] ?? "", task: task[1] !== " ", lists: [] };
}

/** A list from `start`, with its items' one nested level and indented continuation lines. */
function parseList(lines: readonly string[], start: number): { list: MarkdownList; next: number } {
  const first = itemOf(lines[start] ?? "");
  const base = first?.indent ?? 0;
  const list: MarkdownList = {
    at: start,
    ordered: first?.ordered ?? false,
    start: first?.start ?? 1,
    items: [],
  };
  let index = start;
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "") break;
    const entry = itemOf(line);
    const last = list.items.at(-1);
    if (entry && entry.indent < base + 2) {
      if (entry.ordered !== list.ordered) break;
      list.items.push(listItem(index, entry.text));
      continue;
    }
    if (!last) break;
    if (entry) {
      // Deeper items all join the one nested level under the item above them.
      const nested = last.lists.at(-1);
      if (nested && nested.ordered === entry.ordered)
        nested.items.push(listItem(index, entry.text));
      else
        last.lists.push({
          at: index,
          ordered: entry.ordered,
          start: entry.start,
          items: [listItem(index, entry.text)],
        });
      continue;
    }
    if (indentOf(line) < base + 2) break;
    const target = last.lists.at(-1)?.items.at(-1) ?? last;
    target.text = `${target.text}\n${line.trim()}`;
  }
  return { list, next: index };
}

/** A page's markdown as blocks; inline markup stays text until `parseMarkdownInline`. */
export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    const fence = fenceOf(line);
    if (fence > 0) {
      const body: string[] = [];
      let end = index + 1;
      while (end < lines.length && !closesFence(lines[end] ?? "", fence)) {
        body.push(lines[end] ?? "");
        end += 1;
      }
      const info = FENCE.exec(line)?.[2]?.trim();
      blocks.push(
        info
          ? { kind: "code", at: index, text: body.join("\n"), info }
          : { kind: "code", at: index, text: body.join("\n") },
      );
      index = end + 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ kind: "rule", at: index });
      index += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        kind: "heading",
        at: index,
        level: heading[1]?.length ?? 1,
        text: heading[2] ?? "",
      });
      index += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const start = index;
      const paragraphs: { at: number; text: string }[] = [];
      let open: { at: number; text: string } | null = null;
      for (; index < lines.length; index += 1) {
        const quoted = QUOTE.exec(lines[index] ?? "");
        if (!quoted) break;
        const content = (quoted[1] ?? "").trim();
        if (content === "") open = null;
        else if (open) open.text = `${open.text}\n${content}`;
        else {
          open = { at: index, text: content };
          paragraphs.push(open);
        }
      }
      blocks.push({ kind: "quote", at: start, paragraphs });
      continue;
    }
    if (itemOf(line)) {
      const { list, next } = parseList(lines, index);
      blocks.push({ kind: "list", at: index, list });
      index = next;
      continue;
    }
    const start = index;
    const text: string[] = [];
    while (index < lines.length) {
      const next = lines[index] ?? "";
      if (next.trim() === "" || (index > start && startsBlock(next))) break;
      text.push(next.trim());
      index += 1;
    }
    blocks.push({ kind: "paragraph", at: start, text: text.join("\n") });
  }
  return blocks;
}

/** The index of the next run of exactly `length` backticks at or after `from`, or -1. */
function closingRun(text: string, from: number, length: number): number {
  let index = text.indexOf("`", from);
  while (index !== -1) {
    let end = index;
    while (text[end] === "`") end += 1;
    if (end - index === length) return index;
    index = text.indexOf("`", end);
  }
  return -1;
}

function closingStrong(text: string, from: number): number {
  for (let index = from + 1; index < text.length - 1; index += 1) {
    if (text[index] === "\\") index += 1;
    else if (text[index] === "*" && text[index + 1] === "*" && !SPACE.test(text[index - 1] ?? " "))
      return index;
  }
  return -1;
}

function closingEm(text: string, from: number): number {
  for (let index = from + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") index += 1;
    else if (char === "*" && text[index + 1] === "*") index += 1;
    else if (char === "*" && !SPACE.test(text[index - 1] ?? " ")) return index;
  }
  return -1;
}

/** `[label](destination)` starting at `open`; `failed` remembers that no "]" follows. */
function linkAt(text: string, open: number, failed: Set<string>) {
  if (failed.has("]")) return null;
  let close = open + 1;
  while (close < text.length && text[close] !== "]" && text[close] !== "[") {
    close += text[close] === "\\" ? 2 : 1;
  }
  if (close >= text.length) {
    failed.add("]");
    return null;
  }
  if (text[close] !== "]" || text[close + 1] !== "(") return null;
  const limit = Math.min(text.length, close + 2 + MAX_DESTINATION_LENGTH);
  let end = close + 2;
  let depth = 0;
  for (; end < limit; end += 1) {
    const char = text[end] ?? "";
    if (SPACE.test(char)) return null;
    if (char === "(") depth += 1;
    else if (char === ")") {
      if (depth === 0) break;
      depth -= 1;
    }
  }
  if (text[end] !== ")") return null;
  return {
    label: text.slice(open + 1, close),
    destination: text.slice(close + 2, end),
    end: end + 1,
  };
}

/**
 * Inline markup to nodes. Every scan is bounded: a search that finds no closer is
 * remembered (`failed`) so the next opener of that kind gives up at once.
 */
function parseInline(text: string, depth = 0): MarkdownInline[] {
  const nodes: MarkdownInline[] = [];
  const failed = new Set<string>();
  let buffer = "";
  let bufferAt = 0;
  const append = (chunk: string, at: number) => {
    if (buffer === "") bufferAt = at;
    buffer += chunk;
  };
  const flush = () => {
    if (buffer !== "") nodes.push({ kind: "text", at: bufferAt, text: buffer });
    buffer = "";
  };
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    const next = text[index + 1];
    if (char === "\\" && next !== undefined && PUNCTUATION.test(next)) {
      append(next, index);
      index += 2;
      continue;
    }
    if (char === "`") {
      let run = 0;
      while (text[index + run] === "`") run += 1;
      const close = failed.has(`code${run}`) ? -1 : closingRun(text, index + run, run);
      if (close === -1) {
        failed.add(`code${run}`);
        append("`".repeat(run), index);
        index += run;
        continue;
      }
      flush();
      const code = text.slice(index + run, close).replaceAll("\n", " ");
      const padded = code.length > 1 && code.startsWith(" ") && code.endsWith(" ");
      nodes.push({ kind: "code", at: index, text: padded ? code.slice(1, -1) : code });
      index = close + run;
      continue;
    }
    if (depth < MAX_INLINE_DEPTH && (char === "[" || (char === "!" && next === "["))) {
      const image = char === "!";
      const link = linkAt(text, image ? index + 1 : index, failed);
      if (link) {
        flush();
        // An image is only ever its alt text: nothing is fetched.
        if (image) nodes.push({ kind: "text", at: index, text: link.label });
        else {
          const pageId = pageReferenceId(link.destination);
          nodes.push({
            kind: "link",
            at: index,
            href: safeHref(link.destination),
            ...(pageId === null ? {} : { pageId }),
            children: parseInline(link.label, depth + 1),
          });
        }
        index = link.end;
        continue;
      }
    }
    if (char === "*" && depth < MAX_INLINE_DEPTH) {
      const strong = next === "*";
      const width = strong ? 2 : 1;
      const kind = strong ? "strong" : "em";
      const first = text[index + width];
      if (first !== undefined && !SPACE.test(first) && !failed.has(kind)) {
        const close = strong ? closingStrong(text, index + 2) : closingEm(text, index + 1);
        if (close !== -1) {
          flush();
          nodes.push({
            kind,
            at: index,
            children: parseInline(text.slice(index + width, close), depth + 1),
          });
          index = close + width;
          continue;
        }
        failed.add(kind);
      }
      append(strong ? "**" : "*", index);
      index += width;
      continue;
    }
    append(char, index);
    index += 1;
  }
  flush();
  return nodes;
}

/** A block's text (a paragraph, heading or list item) as inline nodes. */
export function parseMarkdownInline(text: string): MarkdownInline[] {
  return parseInline(text);
}

/**
 * A growing source as the part that can no longer change and the part that
 * still can. Blocks end at a blank line, except inside a fenced code block, so
 * the cut is the last blank line outside a fence; each half parses on its own
 * to the blocks it would have in the whole.
 */
export function splitStableMarkdown(source: string): { stable: string; tail: string } {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let fence = 0;
  let cut = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (fence > 0) {
      if (closesFence(line, fence)) fence = 0;
      continue;
    }
    const opened = fenceOf(line);
    if (opened > 0) fence = opened;
    else if (line.trim() === "") cut = index;
  }
  if (cut === -1) return { stable: "", tail: source };
  return { stable: lines.slice(0, cut + 1).join("\n"), tail: lines.slice(cut + 1).join("\n") };
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  // A CMS expands its own bracket macros (WordPress shortcodes such as [embed]) in a
  // post's HTML, even inside <pre> and attributes; as entities they read the same and run nothing.
  "[": "&#91;",
  "]": "&#93;",
};

/**
 * Plain text as HTML that reads the same and runs nothing, for any field a CMS
 * treats as HTML (a WordPress post title is one); `markdownToHtml` escapes
 * every text with it.
 */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"'[\]]/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** Escaped text with its line breaks kept as <br>; no raw newline, so a CMS adds no breaks of its own. */
function textHtml(text: string): string {
  return escapeHtml(text).replaceAll("\n", "<br>");
}

function inlineHtml(nodes: readonly MarkdownInline[]): string {
  let html = "";
  for (const node of nodes) {
    if (node.kind === "text") html += textHtml(node.text);
    else if (node.kind === "code") html += `<code>${escapeHtml(node.text)}</code>`;
    else if (node.kind === "strong") html += `<strong>${inlineHtml(node.children)}</strong>`;
    else if (node.kind === "em") html += `<em>${inlineHtml(node.children)}</em>`;
    else if (node.href)
      html += `<a href="${escapeHtml(node.href)}" rel="noopener">${inlineHtml(node.children)}</a>`;
    // A link that may not open keeps only its label.
    else html += inlineHtml(node.children);
  }
  return html;
}

function listHtml(list: MarkdownList): string {
  const items = list.items
    .map((item) => {
      // A task item keeps its state as a glyph: a CMS strips form controls.
      const box = item.task === null ? "" : item.task ? "☑ " : "☐ ";
      const nested = item.lists.map(listHtml).join("");
      return `<li>${box}${inlineHtml(parseInline(item.text))}${nested}</li>`;
    })
    .join("");
  if (!list.ordered) return `<ul>${items}</ul>`;
  return list.start === 1 ? `<ol>${items}</ol>` : `<ol start="${list.start}">${items}</ol>`;
}

function blockHtml(block: MarkdownBlock): string {
  switch (block.kind) {
    case "heading":
      return `<h${block.level}>${inlineHtml(parseInline(block.text))}</h${block.level}>`;
    case "paragraph":
      return `<p>${inlineHtml(parseInline(block.text))}</p>`;
    case "list":
      return listHtml(block.list);
    case "quote":
      return `<blockquote>${block.paragraphs
        .map((paragraph) => `<p>${inlineHtml(parseInline(paragraph.text))}</p>`)
        .join("")}</blockquote>`;
    case "code":
      return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
    case "rule":
      return "<hr>";
  }
}

/** Inline nodes as the words a reader sees, for comparing a heading with a title. */
function plainText(nodes: readonly MarkdownInline[]): string {
  return nodes
    .map((node) =>
      node.kind === "text" || node.kind === "code" ? node.text : plainText(node.children),
    )
    .join("");
}

const comparable = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * A page's markdown as HTML for a CMS, from the same parse the page preview
 * renders: # to ### as h1 to h3, every text escaped (square brackets too, so
 * no CMS shortcode runs), links only for http(s) and mailto, images as their
 * alt text. Post blocks are drafts, not article text: they are left out.
 * `dropTitle` drops a leading heading that repeats the article's title (the
 * CMS shows its own), ignoring case, spacing and inline markup.
 */
export function markdownToHtml(markdown: string, options: { dropTitle?: string } = {}): string {
  const blocks = parseMarkdown(markdown).filter(
    (block) => block.kind !== "code" || !isPostInfo(block.info),
  );
  const [first] = blocks;
  const title = options.dropTitle === undefined ? "" : comparable(options.dropTitle);
  if (
    first?.kind === "heading" &&
    title !== "" &&
    comparable(plainText(parseInline(first.text))) === title
  )
    blocks.shift();
  return blocks.map(blockHtml).join("\n");
}
