import type { Accessor } from "solid-js";
import { createSignal } from "solid-js";
import { createEventListener } from "./event-listener";

/** Whether the document is visible, updated on every `visibilitychange`. */
export function createDocumentVisibility(): Accessor<boolean> {
  const [visible, setVisible] = createSignal(document.visibilityState !== "hidden");
  createEventListener(document, "visibilitychange", () =>
    setVisible(document.visibilityState !== "hidden"),
  );
  return visible;
}
