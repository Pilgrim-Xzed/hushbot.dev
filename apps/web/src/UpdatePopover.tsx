import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { UpdateState } from "./lib/desktop";

/** The version this device already answered the popover for; a per-device convenience. */
export const UPDATE_SEEN_KEY = "hush-update-seen";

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
    // Storage may be unavailable; the popover then shows again next launch.
  }
}

type UpdatePopoverProps = {
  update: UpdateState | null;
  /** The bar's "Restart to update" pill, which the popover sits under. */
  anchor: () => HTMLElement | null | undefined;
  onInstall: () => void;
};

const GAP_PX = 6;

/**
 * Once per downloaded version: a small popover under the bar's pill asking
 * whether to restart now. "Later" leaves the pill to say it until then.
 */
export function UpdatePopover(props: UpdatePopoverProps) {
  const [answered, setAnswered] = createSignal(seenUpdateVersion());
  const version = () => (props.update?.status === "ready" ? props.update.version : null);
  const open = createMemo(() => {
    const ready = version();
    return ready !== null && answered() !== ready;
  });
  const [position, setPosition] = createSignal({ top: 0, end: 0 });

  createEffect(() => {
    if (!open()) return;
    const place = () => {
      const rect = props.anchor()?.getBoundingClientRect();
      if (!rect) return;
      setPosition({ top: rect.bottom + GAP_PX, end: Math.max(0, window.innerWidth - rect.right) });
    };
    place();
    window.addEventListener("resize", place);
    onCleanup(() => window.removeEventListener("resize", place));
  });

  const answer = (install: boolean) => {
    const ready = version();
    if (ready !== null) {
      markUpdateSeen(ready);
      setAnswered(ready);
    }
    if (install) props.onInstall();
  };

  return (
    <Show when={open()}>
      <Portal mount={document.body}>
        <div
          class="update-popover"
          role="dialog"
          aria-label="Update ready"
          style={{ top: `${position().top}px`, "inset-inline-end": `${position().end}px` }}
        >
          <span>Update ready</span>
          <div class="update-popover-actions">
            <button type="button" class="btn" onClick={() => answer(true)}>
              Restart
            </button>
            <button type="button" class="btn quiet" onClick={() => answer(false)}>
              Later
            </button>
          </div>
        </div>
      </Portal>
    </Show>
  );
}
