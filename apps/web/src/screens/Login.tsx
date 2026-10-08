import { useEffect, useRef, useState } from "react";
import { EntranceArrow } from "../AuthEntrance";
import { formatAccountInput, isCompleteAccountNumber } from "../lib/account-format";

/** How an unlock ended: a refused number reads differently from a busy or unreachable server. */
export type UnlockOutcome = "unlocked" | "unrecognized" | "busy" | "offline";

const FAILURE_LINES: Record<Exclude<UnlockOutcome, "unlocked">, string> = {
  unrecognized: "Not recognized. Try again.",
  busy: "Too many tries. Wait a minute.",
  offline: "Can’t reach Hush.",
};

type LoginProps = {
  onUnlock: (accountNumber: string) => Promise<UnlockOutcome>;
  onBack?: () => void;
  resuming?: boolean;
};

export function Login({ onUnlock, onBack, resuming = false }: LoginProps) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Exclude<UnlockOutcome, "unlocked"> | null>(null);
  const [visible, setVisible] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <form
      className="entrance-login"
      aria-busy={busy}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !isCompleteAccountNumber(value)) return;
        setBusy(true);
        try {
          const outcome = await onUnlock(value);
          if (outcome !== "unlocked") setFailed(outcome);
        } catch {
          setFailed("unrecognized");
        } finally {
          setBusy(false);
        }
      }}
    >
      {onBack ? (
        <button
          type="button"
          className="text-btn entrance-back"
          aria-label="Back"
          disabled={busy}
          onClick={onBack}
        >
          <EntranceArrow />
          Back
        </button>
      ) : null}
      <div className="entrance-heading">
        <h1>{resuming ? "Finish your setup." : "Welcome back."}</h1>
        <p>
          {resuming
            ? "Enter your saved account number to finish setup."
            : "Enter your account number to unlock Hush."}
        </p>
      </div>
      <div className="entrance-input-label">
        <label htmlFor="account-number">Account number</label>
      </div>
      <div className="entrance-input-wrap">
        <input
          ref={inputRef}
          type={visible ? "text" : "password"}
          id="account-number"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="••••-••••-••••-••••-••••-••••"
          aria-invalid={failed === "unrecognized"}
          aria-describedby={failed ? "login-error" : undefined}
          readOnly={busy}
          value={value}
          onChange={(event) => {
            setFailed(null);
            setValue(formatAccountInput(event.target.value));
          }}
          className="input entrance-input"
        />
        <button
          type="button"
          className="icon-btn entrance-visibility"
          aria-label={visible ? "Hide account number" : "Show account number"}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
            <circle cx="12" cy="12" r="2.5" />
            {!visible ? <path d="m4 3 16 18" /> : null}
          </svg>
        </button>
      </div>
      {failed ? (
        <p id="login-error" className="entrance-error" role="alert">
          {FAILURE_LINES[failed]}
        </p>
      ) : null}
      <button
        type="submit"
        className="btn entrance-button"
        disabled={busy || !isCompleteAccountNumber(value)}
      >
        <span>Unlock</span>
        <EntranceArrow busy={busy} />
      </button>
      <p className="entrance-help">No password to reset. Your number is your only sign-in.</p>
    </form>
  );
}
