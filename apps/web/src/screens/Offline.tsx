import { useState } from "react";
import { EntranceArrow } from "../AuthEntrance";

type OfflineProps = {
  onRetry: () => Promise<void>;
};

export function Offline({ onRetry }: OfflineProps) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="entrance-actions" aria-busy={busy}>
      <div className="entrance-heading">
        <span className="entrance-step">Connection</span>
        <h1>Let’s reconnect.</h1>
        <p>Check your connection, then try again.</p>
      </div>
      <p className="entrance-notice" role="alert">
        Can’t reach Hush.
      </p>
      <button
        type="button"
        className="btn entrance-button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onRetry();
          } finally {
            setBusy(false);
          }
        }}
      >
        <span>Try again</span>
        <EntranceArrow busy={busy} />
      </button>
    </div>
  );
}
