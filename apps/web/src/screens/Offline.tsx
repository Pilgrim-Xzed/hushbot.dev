import { createSignal, Show } from "solid-js";
import { EntranceArrow } from "../AuthEntrance";
import type { UpdateState } from "../lib/desktop";

type OfflineProps = {
  onRetry: () => Promise<void>;
  /** The desktop updater's state; absent (or null) outside the desktop, so no button shows. */
  update?: UpdateState | null;
  onCheckForUpdates?: () => void;
  onInstallUpdate?: () => void;
};

/** What the one update button says for a state; null hides it. */
function updateAction(update: UpdateState): { label: string; disabled: boolean } | null {
  switch (update.status) {
    case "disabled":
      return null;
    case "checking":
    case "downloading":
      return { label: "Checking…", disabled: true };
    case "ready":
      return { label: "Restart to update", disabled: false };
    case "installing":
      return { label: "Restart to update", disabled: true };
    default:
      return { label: "Check for updates", disabled: false };
  }
}

export function Offline(props: OfflineProps) {
  const [busy, setBusy] = createSignal(false);
  const action = () => {
    const update = props.update;
    return update ? updateAction(update) : null;
  };
  return (
    <div class="entrance-actions" aria-busy={busy()}>
      <div class="entrance-heading">
        <span class="entrance-step">Connection</span>
        <h1>Let’s reconnect.</h1>
        <p>Check your connection, then try again.</p>
      </div>
      <p class="entrance-notice" role="alert">
        Can’t reach Hush.
      </p>
      <button
        type="button"
        class="btn entrance-button"
        disabled={busy()}
        onClick={async () => {
          setBusy(true);
          try {
            await props.onRetry();
          } finally {
            setBusy(false);
          }
        }}
      >
        <span>Try again</span>
        <EntranceArrow busy={busy()} />
      </button>
      <Show when={action()}>
        {(current) => (
          <button
            type="button"
            class="text-btn entrance-secondary"
            disabled={current().disabled}
            onClick={() => {
              if (props.update?.status === "ready") props.onInstallUpdate?.();
              else props.onCheckForUpdates?.();
            }}
          >
            {current().label}
          </button>
        )}
      </Show>
    </div>
  );
}
