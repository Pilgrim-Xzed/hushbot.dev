import type { Page, PageSummary } from "@hush/contracts";
import { postFenceOf } from "@hush/contracts";
import { createEffect, createSignal, Match, on, onCleanup, Show, Switch } from "solid-js";
import { PostBlock } from "./CmoPreview";
import type { RenderCode } from "./lib/markdown";
import { Markdown } from "./lib/markdown";
import { rpc } from "./lib/rpc";

type PreviewState = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; page: Page };

/** A saved document, read only while its preview is open beside the conversation. */
export function ChatDocumentPreview(props: {
  page: PageSummary;
  changes?: number | undefined;
  botId?: string | undefined;
  onOpenPage: (spaceId: string, pageId: string) => void;
}) {
  const [state, setState] = createSignal<PreviewState>({ phase: "loading" });
  const [retry, setRetry] = createSignal(0);
  createEffect(
    on(
      // A deletion or failed summary refresh must invalidate the open document too.
      () =>
        [props.page.id, props.page.spaceId, props.page.revision, props.changes, retry()] as const,
      ([pageId, spaceId]) => {
        const controller = new AbortController();
        let current = true;
        setState({ phase: "loading" });
        void rpc.pages.get({ spaceId, pageId }, { signal: controller.signal }).then(
          ({ page }) => {
            if (current) setState({ phase: "ready", page });
          },
          () => {
            if (current) setState({ phase: "failed" });
          },
        );
        onCleanup(() => {
          current = false;
          controller.abort();
        });
      },
    ),
  );
  const page = () => {
    const value = state();
    return value.phase === "ready" ? value.page : undefined;
  };
  const renderCode: RenderCode = (block) => {
    const fence = props.botId ? postFenceOf(block) : null;
    return fence ? <PostBlock fence={fence} botId={props.botId} /> : null;
  };
  return (
    <section class="chat-document-preview" aria-label="Document preview">
      <Switch>
        <Match when={state().phase === "loading"}>
          <div class="chat-document-preview-state" role="status">
            Loading document…
          </div>
        </Match>
        <Match when={state().phase === "failed"}>
          <div class="chat-document-preview-state">
            <p role="alert">Couldn’t load this document.</p>
            <button type="button" class="btn quiet" onClick={() => setRetry((value) => value + 1)}>
              Try again
            </button>
          </div>
        </Match>
        <Match when={page()}>
          {(document) => (
            <>
              <header class="chat-document-preview-meta">
                <h2>{document().title}</h2>
                <p>
                  v{document().revision} · Updated by{" "}
                  {document().updatedBy === "bot" ? "bot" : "you"}
                </p>
              </header>
              <div class="chat-document-preview-content">
                <Show
                  when={document().body.trim()}
                  fallback={<p class="chat-document-preview-state">This document is empty.</p>}
                >
                  <Markdown source={document().body} renderCode={renderCode} />
                </Show>
              </div>
            </>
          )}
        </Match>
      </Switch>
      <footer class="chat-document-preview-actions">
        <button
          type="button"
          class="btn quiet"
          onClick={() => props.onOpenPage(props.page.spaceId, props.page.id)}
        >
          Open in Spaces
        </button>
      </footer>
    </section>
  );
}
