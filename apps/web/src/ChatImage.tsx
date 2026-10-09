import type { MessageBlock } from "@hush/contracts";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { createModalDialog } from "./lib/solid";

type ImageBlock = Extract<MessageBlock, { kind: "image" }>;
type ImageState = "loading" | "ready" | "unavailable" | "expired" | "error";

/** Only owned, first-party attachments load here; Markdown never supplies an image URL. */
export function ChatImage(props: { botId: string; image: ImageBlock }) {
  let figure!: HTMLElement;
  let trigger: HTMLButtonElement | undefined;
  const [visible, setVisible] = createSignal(typeof IntersectionObserver === "undefined");
  const [attempt, setAttempt] = createSignal(0);
  const [state, setState] = createSignal<ImageState>("loading");
  const [source, setSource] = createSignal<string | null>(null);
  const [expanded, setExpanded] = createSignal(false);
  // Compared by value: the block swapped for its stored copy at the same URL keeps its bytes.
  const endpoint = createMemo(
    () =>
      `/chat-images/${encodeURIComponent(props.botId)}/${encodeURIComponent(props.image.imageId)}`,
  );

  onMount(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(figure);
    onCleanup(() => observer.disconnect());
  });

  // `attempt` explicitly retries a failed attachment.
  createEffect(
    on([endpoint, visible, attempt], ([endpoint, visible]) => {
      if (!visible) return;
      const controller = new AbortController();
      let objectUrl: string | undefined;
      setState("loading");
      setSource(null);
      void (async () => {
        try {
          const response = await fetch(endpoint, {
            credentials: "include",
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          if (!response.ok) {
            setState(
              response.status === 410
                ? "expired"
                : response.status === 404
                  ? "unavailable"
                  : "error",
            );
            return;
          }
          const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim();
          if (mediaType !== "image/png" && mediaType !== "image/jpeg") {
            setState("error");
            return;
          }
          const blob = await response.blob();
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setSource(objectUrl);
        } catch {
          if (!controller.signal.aborted) setState("error");
        }
      })();
      onCleanup(() => {
        controller.abort();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      });
    }),
  );

  const label = () =>
    props.image.surface === "local" ? "Your computer screenshot" : props.image.alt;
  const failed = () => state() === "unavailable" || state() === "expired" || state() === "error";
  return (
    <figure
      ref={figure}
      class="chat-image"
      style={{ "aspect-ratio": `${props.image.width} / ${props.image.height}` }}
    >
      <Show when={source() && !failed()}>
        <button
          ref={trigger}
          type="button"
          class="chat-image-open"
          aria-label={`Expand ${label().toLowerCase()}`}
          aria-haspopup="dialog"
          disabled={state() !== "ready"}
          onClick={() => setExpanded(true)}
        >
          <img
            src={source() ?? undefined}
            alt={label()}
            width={props.image.width}
            height={props.image.height}
            loading="lazy"
            decoding="async"
            onLoad={() => setState("ready")}
            onError={() => setState("error")}
          />
          <Show when={state() === "ready"}>
            <span class="chat-image-expand" aria-hidden="true">
              ↗
            </span>
          </Show>
        </button>
      </Show>
      <Show when={state() !== "ready"}>
        <div class="chat-image-state" role="status">
          <span>
            {state() === "loading"
              ? "Loading image…"
              : state() === "expired"
                ? "Image expired"
                : state() === "unavailable"
                  ? "Image unavailable"
                  : "Couldn’t load image"}
          </span>
          <Show when={state() === "error"}>
            <button type="button" onClick={() => setAttempt((value) => value + 1)}>
              Retry
            </button>
          </Show>
        </div>
      </Show>
      <Show when={expanded() && state() === "ready" && source()}>
        {(source) => (
          <Portal mount={document.body}>
            <ImageDialog
              source={source()}
              label={label()}
              returnFocus={() => trigger}
              onClose={() => setExpanded(false)}
            />
          </Portal>
        )}
      </Show>
    </figure>
  );
}

function ImageDialog(props: {
  source: string;
  label: string;
  onClose: () => void;
  returnFocus: () => HTMLButtonElement | undefined;
}) {
  let dialog!: HTMLDialogElement;
  let close!: HTMLButtonElement;
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => props.onClose(),
    initialFocus: () => close,
    restoreFocus: false,
  });
  // Runs after the dialog's own cleanup: the native dialog must release its
  // inert background before focus can return.
  onCleanup(() => props.returnFocus()?.focus({ preventScroll: true }));
  return (
    <dialog
      ref={dialog}
      class="chat-image-dialog"
      aria-label={props.label}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          props.onClose();
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <button
        ref={close}
        type="button"
        class="chat-image-close"
        aria-label="Close image"
        onClick={() => props.onClose()}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="m5 5 10 10M15 5 5 15" />
        </svg>
      </button>
      <img src={props.source} alt={props.label} decoding="async" />
    </dialog>
  );
}
