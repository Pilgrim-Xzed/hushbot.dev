import { useState } from "react";
import { EntranceArrow } from "../AuthEntrance";

type WelcomeProps = {
  onNewAccount: () => Promise<void>;
  onHaveNumber: () => void;
  /** The session ended elsewhere (expired, revoked, or signed out in another tab). */
  signedOut?: boolean;
};

export function Welcome({ onNewAccount, onHaveNumber, signedOut = false }: WelcomeProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  return (
    <div className="entrance-actions" aria-busy={busy}>
      <div className="entrance-heading">
        <h1>Your private workspace.</h1>
        <p>A place for your bots, conversations, and work.</p>
      </div>
      {signedOut ? (
        <p className="entrance-notice" role="status">
          You were signed out.
        </p>
      ) : null}
      <button
        type="button"
        className="btn entrance-button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setFailed(false);
          try {
            await onNewAccount();
          } catch {
            setFailed(true);
            setBusy(false);
          }
        }}
      >
        <span>New account</span>
        <EntranceArrow busy={busy} />
      </button>
      <button
        type="button"
        className="btn quiet entrance-button entrance-alternative"
        disabled={busy}
        onClick={onHaveNumber}
      >
        I have a number
      </button>
      <p className="entrance-help">Your account number is your key. Keep it somewhere safe.</p>
      {failed ? (
        <p className="entrance-error" role="alert">
          Couldn’t connect. Try again.
        </p>
      ) : null}
    </div>
  );
}
