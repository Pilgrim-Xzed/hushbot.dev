import type { Accessor, JSX } from "solid-js";
import { createMemo, For, Index } from "solid-js";

/*
 * A hand-written renderer for the small markdown subset a Space page supports:
 * headings (# to ###), paragraphs, - / * / 1. lists with one nested level, task
 * items, > quotes, ``` fenced code, `inline code`, **bold**, *italic*, links and
 * --- rules. It builds elements through JSX only, so raw HTML in a page stays text. Links
 * are kept only for http(s) and mailto and open outside the app; images render as
 * their alt text, so a page never makes the app fetch anything. Pages may be
 * bot-written: everything here treats their text as data.
 */

type Inline =
  | { kind: "text"; at: number; text: string }
  | { kind: "code"; at: number; text: string }
  | { kind: "strong"; at: number; children: Inline[] }
  | { kind: "em"; at: number; children: Inline[] }
  | { kind: "link"; at: number; href: string | null; children: Inline[] };

type ListItem = { at: number; text: string; task: boolean | null; lists: List[] };
type List = { at: number; ordered: boolean; start: number; items: ListItem[] };

type Block =
  | { kind: "heading"; at: number; level: number; text: string }
  | { kind: "paragraph"; at: number; text: string }
  | { kind: "list"; at: number; list: List }
  | { kind: "quote"; at: number; paragraphs: { at: number; text: string }[] }
  | { kind: "code"; at: number; text: string }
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

function listItem(at: number, text: string): ListItem {
  const task = TASK.exec(text);
  if (!task) return { at, text, task: null, lists: [] };
  return { at, text: task[2] ?? "", task: task[1] !== " ", lists: [] };
}

/** A list from `start`, with its items' one nested level and indented continuation lines. */
function parseList(lines: readonly string[], start: number): { list: List; next: number } {
  const first = itemOf(lines[start] ?? "");
  const base = first?.indent ?? 0;
  const list: List = {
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

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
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
      blocks.push({ kind: "code", at: index, text: body.join("\n") });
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
function parseInline(text: string, depth = 0): Inline[] {
  const nodes: Inline[] = [];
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
        else
          nodes.push({
            kind: "link",
            at: index,
            href: safeHref(link.destination),
            children: parseInline(link.label, depth + 1),
          });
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

/** Text with its line breaks kept as <br>. */
function lines(text: string): JSX.Element {
  if (!text.includes("\n")) return text;
  const parts: JSX.Element[] = [];
  let first = true;
  for (const line of text.split("\n")) {
    if (!first) parts.push(<br />);
    parts.push(line);
    first = false;
  }
  return parts;
}

function renderNode(node: Inline): JSX.Element {
  if (node.kind === "text") return lines(node.text);
  if (node.kind === "code") return <code>{node.text}</code>;
  const children = renderInline(node.children);
  if (node.kind === "strong") return <strong>{children}</strong>;
  if (node.kind === "em") return <em>{children}</em>;
  return node.href ? (
    <a href={node.href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    children
  );
}

function renderInline(nodes: readonly Inline[]): JSX.Element[] {
  return nodes.map(renderNode);
}

function inline(text: string): JSX.Element[] {
  return renderInline(parseInline(text));
}

function renderList(list: List): JSX.Element {
  const items = list.items.map((item) => (
    <li class={item.task === null ? undefined : "markdown-task"}>
      {item.task === null ? (
        inline(item.text)
      ) : (
        <label>
          <input type="checkbox" checked={item.task} disabled readonly />
          <span>{inline(item.text)}</span>
        </label>
      )}
      {item.lists.map(renderList)}
    </li>
  ));
  return list.ordered ? (
    <ol start={list.start === 1 ? undefined : list.start}>{items}</ol>
  ) : (
    <ul>{items}</ul>
  );
}

/** One block as DOM. Blocks are immutable, so this runs once per block. */
function renderBlock(block: Block): JSX.Element {
  switch (block.kind) {
    // Page headings sit below the app's own: # is the page's top heading, an h2.
    case "heading":
      return block.level === 1 ? (
        <h2>{inline(block.text)}</h2>
      ) : block.level === 2 ? (
        <h3>{inline(block.text)}</h3>
      ) : (
        <h4>{inline(block.text)}</h4>
      );
    case "paragraph":
      return <p>{inline(block.text)}</p>;
    case "list":
      return renderList(block.list);
    case "quote":
      return (
        <blockquote>
          {block.paragraphs.map((paragraph) => (
            <p>{inline(paragraph.text)}</p>
          ))}
        </blockquote>
      );
    case "code":
      return (
        <pre>
          <code>{block.text}</code>
        </pre>
      );
    case "rule":
      return <hr />;
  }
}

/** A page's markdown, rendered from the safe subset above. */
export function Markdown(props: { source: string }) {
  const blocks = createMemo(() => parseBlocks(props.source));
  return (
    <div class="markdown">
      <For each={blocks()}>{(block) => renderBlock(block)}</For>
    </div>
  );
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

/** Equal blocks render the same DOM; where they sat in the source (`at`) is not part of it. */
function sameBlock(previous: Block, next: Block): boolean {
  return previous === next || blockKey(previous) === blockKey(next);
}

function blockKey(block: Block): string {
  return JSON.stringify(block, (key, value) => (key === "at" ? undefined : value));
}

/** A block at a fixed position, re-created only when its content changes. */
function StreamBlock(props: { block: Accessor<Block> }) {
  const block = createMemo(() => props.block(), undefined, { equals: sameBlock });
  return <>{renderBlock(block())}</>;
}

/**
 * Markdown that is still arriving. While `live`, the leading blocks that can
 * no longer change are parsed once, and only the tail after the last block
 * boundary is parsed again as text grows; blocks are keyed by position and
 * kept as long as their content is unchanged, so earlier paragraphs are never
 * re-created. Once `live` ends everything is stable.
 */
export function MarkdownStream(props: { source: string; live: boolean }) {
  const split = createMemo(() =>
    props.live ? splitStableMarkdown(props.source) : { stable: props.source, tail: "" },
  );
  const stable = createMemo(() => parseBlocks(split().stable));
  const blocks = createMemo(() => [...stable(), ...parseBlocks(split().tail)]);
  return (
    <div class="markdown">
      <Index each={blocks()}>{(block) => <StreamBlock block={block} />}</Index>
    </div>
  );
}
