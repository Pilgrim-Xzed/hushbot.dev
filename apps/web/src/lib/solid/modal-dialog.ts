import type { Accessor } from "solid-js";
import { createEffect, onCleanup, untrack } from "solid-js";

export type ModalDialogOptions = {
  open: Accessor<boolean>;
  /** Escape (the native `cancel`) or a close the browser did on its own; the owner decides. */
  onRequestClose: () => void;
  /** Focused after opening; defaults to the browser's choice. */
  initialFocus?: () => HTMLElement | null | undefined;
  /** Return focus to what had it before opening (default true). */
  restoreFocus?: boolean;
};

/**
 * The native `<dialog>` lifecycle: `showModal()` while `open()` holds (the
 * `open` attribute where jsdom has no `showModal`), `close()` once it stops or
 * the owner is disposed, `cancel` turned into `onRequestClose` so Escape never
 * closes it behind the owner's state, and focus handed back afterwards. The
 * dialog is read inside an effect, so a ref assigned during render is seen.
 */
export function createModalDialog(
  dialog: () => HTMLDialogElement | undefined,
  options: ModalDialogOptions,
): void {
  createEffect(() => {
    const node = dialog();
    if (!node || !options.open()) return;
    const previous = document.activeElement;
    const onCancel = (event: Event) => {
      event.preventDefault();
      options.onRequestClose();
    };
    // The UA can close a modal regardless of `cancel`; the owner must follow.
    const onClose = () => {
      if (!node.hasAttribute("open")) options.onRequestClose();
    };
    node.addEventListener("cancel", onCancel);
    node.addEventListener("close", onClose);
    // Native modality makes the page behind inert and contains assistive-technology focus.
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    untrack(() => options.initialFocus?.())?.focus();
    onCleanup(() => {
      node.removeEventListener("cancel", onCancel);
      node.removeEventListener("close", onClose);
      // Close before refocusing: a modal dialog blocks focus outside itself.
      if (typeof node.close === "function") node.close();
      else node.removeAttribute("open");
      if (options.restoreFocus !== false && previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    });
  });
}
