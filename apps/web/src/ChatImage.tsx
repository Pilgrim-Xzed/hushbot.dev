import type { MessageBlock } from "@hush/contracts";
import type { RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type ImageBlock = Extract<MessageBlock, { kind: "image" }>;
type ImageState = "loading" | "ready" | "unavailable" | "expired" | "error";

/** Only owned, first-party attachments load here; Markdown never supplies an image URL. */
export function ChatImage({ botId, image }: { botId: string; image: ImageBlock }) {
  const figure = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ImageState>("loading");
  const [source, setSource] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const endpoint = `/chat-images/${encodeURIComponent(botId)}/${encodeURIComponent(image.imageId)}`;

  useEffect(() => {
    const node = figure.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt explicitly retries a failed attachment.
  useEffect(() => {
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
            response.status === 410 ? "expired" : response.status === 404 ? "unavailable" : "error",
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
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [endpoint, visible, attempt]);

  const label = image.surface === "local" ? "Your computer screenshot" : image.alt;
  const failed = state === "unavailable" || state === "expired" || state === "error";
  return (
    <figure
      ref={figure}
      className="chat-image"
      style={{ aspectRatio: `${image.width} / ${image.height}` }}
    >
      {source && !failed ? (
        <button
          ref={trigger}
          type="button"
          className="chat-image-open"
          aria-label={`Expand ${label.toLowerCase()}`}
          aria-haspopup="dialog"
          disabled={state !== "ready"}
          onClick={() => setExpanded(true)}
        >
          <img
            src={source}
            alt={label}
            width={image.width}
            height={image.height}
            loading="lazy"
            decoding="async"
            onLoad={() => setState("ready")}
            onError={() => setState("error")}
          />
          {state === "ready" ? (
            <span className="chat-image-expand" aria-hidden="true">
              ↗
            </span>
          ) : null}
        </button>
      ) : null}
      {state !== "ready" ? (
        <div className="chat-image-state" role="status">
          <span>
            {state === "loading"
              ? "Loading image…"
              : state === "expired"
                ? "Image expired"
                : state === "unavailable"
                  ? "Image unavailable"
                  : "Couldn’t load image"}
          </span>
          {state === "error" ? (
            <button type="button" onClick={() => setAttempt((value) => value + 1)}>
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
      {expanded && source && state === "ready"
        ? createPortal(
            <ImageDialog
              source={source}
              label={label}
              returnFocus={trigger}
              onClose={() => setExpanded(false)}
            />,
            document.body,
          )
        : null}
    </figure>
  );
}

function ImageDialog({
  source,
  label,
  onClose,
  returnFocus,
}: {
  source: string;
  label: string;
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    close.current?.focus();
    return () => {
      if (typeof node.close === "function") node.close();
      // The native dialog must release its inert background before focus can return.
      returnFocus.current?.focus({ preventScroll: true });
    };
  }, [returnFocus]);
  return (
    <dialog
      ref={dialog}
      className="chat-image-dialog"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        ref={close}
        type="button"
        className="chat-image-close"
        aria-label="Close image"
        onClick={onClose}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="m5 5 10 10M15 5 5 15" />
        </svg>
      </button>
      <img src={source} alt={label} decoding="async" />
    </dialog>
  );
}
