import type { PageSummary } from "@hush/contracts";
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";

/** A noninteractive sample inside a document card; the card supplies its label. */
export function SpacePagePreview(props: {
  page: PageSummary;
  read: (page: PageSummary, signal?: AbortSignal) => Promise<string>;
}) {
  let root!: HTMLDivElement;
  const [visible, setVisible] = createSignal(typeof IntersectionObserver === "undefined");
  const [sample, setSample] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);

  onMount(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible(entries.some((entry) => entry.isIntersecting));
      },
      { rootMargin: "160px" },
    );
    observer.observe(root);
    onCleanup(() => observer.disconnect());
  });

  createEffect(() => {
    if (!visible()) return;
    const page = { ...props.page };
    const controller = new AbortController();
    let current = true;
    setSample(undefined);
    setFailed(false);
    void props.read(page, controller.signal).then(
      (text) => {
        if (current) setSample(text);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    onCleanup(() => {
      current = false;
      controller.abort();
    });
  });

  return (
    <div ref={root} class="spaces-card-preview" aria-hidden="true">
      <Show
        when={sample() !== undefined || failed()}
        fallback={
          <span class="spaces-card-preview-loading">
            <i />
            <i />
            <i />
            <i />
          </span>
        }
      >
        <Show
          when={sample()}
          fallback={
            <span class="spaces-card-preview-empty">
              {failed() ? "Open to read" : "A blank page"}
            </span>
          }
        >
          <span class="spaces-card-excerpt">{sample()}</span>
        </Show>
      </Show>
    </div>
  );
}
