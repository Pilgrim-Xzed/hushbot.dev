import type { MarkdownBlock, MarkdownInline, MarkdownList } from "@hush/contracts";
import { parseMarkdown, parseMarkdownInline, safeHref, splitStableMarkdown } from "@hush/contracts";
import type { Accessor, JSX } from "solid-js";
import { createMemo, For, Index } from "solid-js";

/*
 * The renderer for the small markdown subset a Space page supports: headings
 * (# to ###), paragraphs, - / * / 1. lists with one nested level, task items,
 * > quotes, ``` fenced code, `inline code`, **bold**, *italic*, links and ---
 * rules. The parse is the contract's (`parseMarkdown`), shared with the HTML a
 * CMS receives, so what the owner previews is what publishes. It builds
 * elements through JSX only, so raw HTML in a page stays text. Links are kept
 * only for http(s) and mailto and open outside the app; images render as their
 * alt text, so a page never makes the app fetch anything. Pages may be
 * bot-written: everything here treats their text as data.
 */

export { safeHref, splitStableMarkdown };

type Inline = MarkdownInline;
type List = MarkdownList;
type Block = MarkdownBlock;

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
  return renderInline(parseMarkdownInline(text));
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

/**
 * Draws a fenced block that carries an info string ("post channel=…") its own
 * way; null leaves it the plain code block every other fence is.
 */
export type RenderCode = (block: { info: string; text: string }) => JSX.Element | null;

/** One block as DOM. Blocks are immutable, so this runs once per block. */
function renderBlock(block: Block, renderCode?: RenderCode): JSX.Element {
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
    case "code": {
      const own =
        renderCode && block.info !== undefined
          ? renderCode({ info: block.info, text: block.text })
          : null;
      return (
        own ?? (
          <pre>
            <code>{block.text}</code>
          </pre>
        )
      );
    }
    case "rule":
      return <hr />;
  }
}

/**
 * A page's markdown, rendered from the safe subset above. `renderCode` may
 * draw a fence with an info string itself, as a Space page draws its post
 * blocks; anything it returns null for stays code.
 */
export function Markdown(props: { source: string; renderCode?: RenderCode | undefined }) {
  const blocks = createMemo(() => parseMarkdown(props.source));
  return (
    <div class="markdown">
      <For each={blocks()}>{(block) => renderBlock(block, props.renderCode)}</For>
    </div>
  );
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
  const stable = createMemo(() => parseMarkdown(split().stable));
  const blocks = createMemo(() => [...stable(), ...parseMarkdown(split().tail)]);
  return (
    <div class="markdown">
      <Index each={blocks()}>{(block) => <StreamBlock block={block} />}</Index>
    </div>
  );
}
