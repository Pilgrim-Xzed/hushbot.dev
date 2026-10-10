import { createMemo, createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { UpdateState } from "./lib/desktop";
import { createTranslator } from "./lib/i18n";

/** The version this device already answered the toast for; a per-device convenience. */
export const UPDATE_SEEN_KEY = "hush-update-seen";
/** The toast lists this many of the update's notes at most. */
const NOTES_SHOWN = 3;

export function seenUpdateVersion(): string | null {
  try {
    return localStorage.getItem(UPDATE_SEEN_KEY);
  } catch {
    return null;
  }
}

export function markUpdateSeen(version: string): void {
  try {
    localStorage.setItem(UPDATE_SEEN_KEY, version);
  } catch {
    // Storage may be unavailable; the toast then shows again next launch.
  }
}

type UpdateToastProps = {
  update: UpdateState | null;
  onInstall: () => void;
};

/**
 * Once per downloaded version: a toast in the bottom corner naming the version
 * and what is new, asking whether to restart now. "Later" leaves the bar's
 * pill to say it until then.
 */
export function UpdateToast(props: UpdateToastProps) {
  const t = createTranslator();
  const [answered, setAnswered] = createSignal(seenUpdateVersion());
  const ready = () => (props.update?.status === "ready" ? props.update : null);
  const open = createMemo(() => {
    const version = ready()?.version ?? null;
    return version !== null && answered() !== version;
  });
  const notes = () => ready()?.notes?.slice(0, NOTES_SHOWN) ?? [];

  const answer = (install: boolean) => {
    const version = ready()?.version;
    if (version !== undefined) {
      markUpdateSeen(version);
      setAnswered(version);
    }
    if (install) props.onInstall();
  };

  return (
    <Show when={open()}>
      <Portal mount={document.body}>
        <div class="update-toast" role="dialog" aria-label={t("toast.updateReady")}>
          <div class="update-toast-head">
            <img src="/assets/hush.png" alt="" width="32" height="32" />
            <div class="update-toast-copy">
              <strong>{t("toast.app", { version: ready()?.version ?? "" })}</strong>
              <span>{t("toast.updateReady")}</span>
            </div>
          </div>
          <Show when={notes().length > 0}>
            <ul class="update-toast-notes">
              <For each={notes()}>{(note) => <li>{note}</li>}</For>
            </ul>
          </Show>
          <div class="update-toast-actions">
            <button type="button" class="btn quiet" onClick={() => answer(false)}>
              {t("toast.later")}
            </button>
            <button type="button" class="btn" onClick={() => answer(true)}>
              {t("toast.restart")}
            </button>
          </div>
        </div>
      </Portal>
    </Show>
  );
}
