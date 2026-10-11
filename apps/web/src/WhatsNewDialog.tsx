import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { WhatsNew } from "./lib/desktop";
import { createTranslator } from "./lib/i18n";
import { createModalDialog } from "./lib/solid";

/** Whether release notes show after an update; absent means on. */
export const RELEASE_NOTES_KEY = "hush-release-notes";

const WHATS_NEW_MAX = 5;

export function releaseNotesEnabled(): boolean {
  try {
    return localStorage.getItem(RELEASE_NOTES_KEY) !== "off";
  } catch {
    return true;
  }
}

export function storeReleaseNotes(enabled: boolean): void {
  try {
    if (enabled) localStorage.removeItem(RELEASE_NOTES_KEY);
    else localStorage.setItem(RELEASE_NOTES_KEY, "off");
  } catch {
    // Storage may be unavailable; the choice then holds for this session only.
  }
}

type WhatsNewDialogProps = {
  /** The notes to show; null closes the dialog. */
  notes: WhatsNew | null;
  onClose: () => void;
};

/** A short list of what changed, shown once after an update. */
export function WhatsNewDialog(props: WhatsNewDialogProps) {
  // A signal, not a plain ref: the dialog is created on open, after the lifecycle effect first ran.
  const [dialog, setDialog] = createSignal<HTMLDialogElement>();
  const titleId = createUniqueId();
  const t = createTranslator();

  createModalDialog(dialog, {
    open: () => props.notes !== null,
    onRequestClose: () => props.onClose(),
  });

  return (
    <Show when={props.notes}>
      {(notes) => (
        <dialog ref={setDialog} class="whats-new" aria-labelledby={titleId}>
          <h2 id={titleId}>{t("whatsNew.title")}</h2>
          <span class="whats-new-version">v{notes().version}</span>
          <ul>
            <For each={notes().items.slice(0, WHATS_NEW_MAX)}>{(item) => <li>{item}</li>}</For>
          </ul>
          <button type="button" class="btn whats-new-done" onClick={() => props.onClose()}>
            {t("whatsNew.done")}
          </button>
        </dialog>
      )}
    </Show>
  );
}
