import type { MarkdownInline, PageSummary } from "@hush/contracts";
import type { JSX } from "solid-js";
import { createContext, createMemo, createResource, For, Show, useContext } from "solid-js";
import { ChatDocumentPreview } from "./ChatDocumentPreview";
import type { RenderInline, RenderListItem } from "./lib/markdown";
import { rpc } from "./lib/rpc";
import { useMarketingReview } from "./MarketingReview";
import { PageIcon } from "./SpacesParts";

type DocumentIndex = {
  find: (id: string) => PageSummary | undefined;
  open: (page: PageSummary, trigger: HTMLElement) => void;
  expanded: (page: PageSummary) => boolean;
};
const Documents = createContext<DocumentIndex>();

/** One summary read for the conversation, refreshed by actual Space changes. */
export function ChatDocuments(props: {
  scope: string;
  spaceId?: string | undefined;
  changes?: number | undefined;
  onOpenPage: (spaceId: string, pageId: string) => void;
  children: JSX.Element;
}) {
  const review = useMarketingReview();
  const [listing] = createResource(
    () => ({ scope: props.scope, spaceId: props.spaceId, changes: props.changes }),
    async ({ scope, spaceId }) => {
      try {
        const { pages } = spaceId ? await rpc.pages.list({ spaceId }) : await rpc.pages.all({});
        return { scope, spaceId, pages };
      } catch {
        // Unavailable documents remain plain text; never guess a destination.
        return { scope, spaceId, pages: [] };
      }
    },
  );
  const pages = createMemo(() => {
    const value = listing();
    return new Map(
      (value?.scope === props.scope && value.spaceId === props.spaceId ? value.pages : []).map(
        (page) => [page.id, page],
      ),
    );
  });
  const value: DocumentIndex = {
    find: (id) => pages().get(id),
    expanded: (page) => review?.activeId() === `page:${page.id}`,
    open(page, trigger) {
      if (!review) return props.onOpenPage(page.spaceId, page.id);
      const id = `page:${page.id}`;
      if (review.activeId() === id) return;
      const thread = trigger.closest<HTMLElement>(".thread");
      const offset = thread
        ? trigger.getBoundingClientRect().top - thread.getBoundingClientRect().top
        : 0;
      review.open({
        id,
        eyebrow: "Preview",
        closeLabel: "Close preview",
        get title() {
          return pages().get(page.id)?.title ?? page.title;
        },
        trigger,
        content: () => (
          <ChatDocumentPreview
            page={pages().get(page.id) ?? page}
            changes={props.changes}
            botId={review.cmoId()}
            onOpenPage={(spaceId, pageId) => {
              review.close(id);
              props.onOpenPage(spaceId, pageId);
            }}
          />
        ),
      });
      // The narrower chat rewraps older messages. Keep this title where the
      // owner clicked it instead of retaining an unrelated pixel offset.
      queueMicrotask(() => {
        if (!thread || !trigger.isConnected || review.activeId() !== id) return;
        thread.scrollTop +=
          trigger.getBoundingClientRect().top - thread.getBoundingClientRect().top - offset;
      });
    },
  };
  return <Documents.Provider value={value}>{props.children}</Documents.Provider>;
}

function DocumentLink(props: { page: PageSummary; index: DocumentIndex; row?: boolean }) {
  return (
    <button
      type="button"
      class="chat-document-link"
      classList={{ "chat-document-link-row": props.row }}
      title={`Preview ${props.page.title}`}
      aria-expanded={props.index.expanded(props.page)}
      onClick={(event) => props.index.open(props.page, event.currentTarget)}
    >
      <PageIcon />
      <span class="chat-document-link-title">{props.page.title}</span>
      <span class="chat-document-link-arrow" aria-hidden="true">
        ↗
      </span>
    </button>
  );
}

// Old replies used a bare UUID or fixed-page hash before the title. Only an exact known
// page token becomes a control; IDs in URLs, larger identifiers and fences stay text.
const PAGE_TOKEN =
  /(?<![A-Za-z0-9_/:?=#%@.-])(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{64})(?![A-Za-z0-9_/@-]|[.:][A-Za-z0-9_])/gi;

function withoutRepeatedTitle(text: string, page: PageSummary | undefined): string {
  if (!page) return text;
  const repeated = /^\s*[-–—]\s*["“]([^"”]+)["”]/.exec(text);
  return repeated?.[1] === page.title ? text.slice(repeated[0].length) : text;
}

function leadingDocument(nodes: readonly MarkdownInline[], index: DocumentIndex) {
  const first = nodes[0];
  if (!first) return undefined;
  const token = first.kind === "text" ? [...first.text.matchAll(PAGE_TOKEN)][0] : undefined;
  const id =
    first.kind === "link"
      ? first.pageId
      : first.kind === "code"
        ? first.text
        : token?.index === 0
          ? token[0]
          : undefined;
  const page = id ? index.find(id) : undefined;
  if (!page) return undefined;
  const rest =
    first.kind === "text" && token
      ? [{ ...first, text: first.text.slice(token[0].length) }, ...nodes.slice(1)]
      : nodes.slice(1);
  const next = rest[0];
  if (next?.kind === "text" && first.kind !== "link")
    rest[0] = { ...next, text: withoutRepeatedTitle(next.text, page) };
  return { page, rest };
}

function DocumentListItem(props: {
  nodes: readonly MarkdownInline[];
  render: (nodes: readonly MarkdownInline[]) => JSX.Element;
  index: DocumentIndex;
}) {
  const entry = createMemo(() => leadingDocument(props.nodes, props.index));
  return (
    <Show when={entry()} fallback={props.render(props.nodes)}>
      {(value) => (
        <div class="chat-document-entry">
          <DocumentLink page={value().page} index={props.index} row />
          <Show when={value().rest.some((node) => node.kind !== "text" || node.text.trim())}>
            <div class="chat-document-description">{props.render(value().rest)}</div>
          </Show>
        </div>
      )}
    </Show>
  );
}

/** Leading references read as documents with descriptions; sentence mentions stay inline. */
export function useChatDocumentItems(): RenderListItem | undefined {
  const index = useContext(Documents);
  return index
    ? (nodes, render) => <DocumentListItem nodes={nodes} render={render} index={index} />
    : undefined;
}

function DocumentText(props: {
  text: string;
  previous: MarkdownInline | undefined;
  index: DocumentIndex;
}) {
  const parts = createMemo(() => {
    const previous = props.previous;
    const text = withoutRepeatedTitle(
      props.text,
      previous?.kind === "code" ? props.index.find(previous.text) : undefined,
    );
    const result: (string | PageSummary)[] = [];
    const urls = [...text.matchAll(/\b(?:https?:\/\/|mailto:)\S+/gi)];
    let end = 0;
    for (const match of text.matchAll(PAGE_TOKEN)) {
      if (
        match.index < end ||
        urls.some((url) => match.index >= url.index && match.index < url.index + url[0].length)
      )
        continue;
      const page = props.index.find(match[0]);
      if (!page) continue;
      result.push(text.slice(end, match.index), page);
      end = match.index + match[0].length;
      const remainder = text.slice(end);
      end += remainder.length - withoutRepeatedTitle(remainder, page).length;
    }
    result.push(text.slice(end));
    return result;
  });
  return (
    <For each={parts()}>
      {(part) =>
        typeof part === "string" ? (
          <For each={part.split("\n")}>
            {(line, index) => (
              <>
                {index() > 0 && <br />}
                {line}
              </>
            )}
          </For>
        ) : (
          <DocumentLink page={part} index={props.index} />
        )
      }
    </For>
  );
}

/** A shared inline renderer for settled and streaming bot prose, never executable content. */
export function useChatDocuments(): RenderInline | undefined {
  const index = useContext(Documents);
  if (!index) return undefined;
  return (node, previous) => {
    if (node.kind === "link" && node.pageId) {
      const label = (nodes: readonly MarkdownInline[]): string =>
        nodes
          .map((child) =>
            child.kind === "text" || child.kind === "code" ? child.text : label(child.children),
          )
          .join("");
      return (
        <Show when={index.find(node.pageId)} fallback={label(node.children)}>
          {(page) => <DocumentLink page={page()} index={index} />}
        </Show>
      );
    }
    if (node.kind === "code")
      return (
        <Show when={index.find(node.text)} fallback={<code>{node.text}</code>}>
          {(page) => <DocumentLink page={page()} index={index} />}
        </Show>
      );
    if (node.kind === "text")
      return <DocumentText text={node.text} previous={previous} index={index} />;
    return null;
  };
}
