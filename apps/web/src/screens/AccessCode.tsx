import { useEffect, useRef, useState } from "react";
import { EntranceArrow } from "../AuthEntrance";

/** How creating an account with a code ended. */
export type AccessOutcome = "created" | "refused" | "busy" | "offline";

const FAILURE_LINES: Record<Exclude<AccessOutcome, "created">, string> = {
  refused: "That code didn’t work.",
  busy: "Too many tries. Wait a minute.",
  offline: "Can’t reach Hush.",
};

type AccessCodeProps = {
  onSubmit: (accessCode: string) => Promise<AccessOutcome>;
  onBack: () => void;
};

/** Shown only when the server asks for an access code before creating an account. */
export function AccessCode({ onSubmit, onBack }: AccessCodeProps) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Exclude<AccessOutcome, "created"> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const code = value.trim();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <form
      className="entrance-login"
      aria-busy={busy}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !code) return;
        setBusy(true);
        try {
          const outcome = await onSubmit(code);
          if (outcome !== "created") setFailed(outcome);
        } catch {
          setFailed("offline");
        } finally {
          setBusy(false);
        }
      }}
    >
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
      <div className="entrance-heading">
        <h1>Invite only.</h1>
        <p>Enter your access code to create an account.</p>
      </div>
      <div className="entrance-input-label">
        <label htmlFor="access-code">Access code</label>
      </div>
      <div className="entrance-input-wrap">
        <input
          ref={inputRef}
          type="text"
          id="access-code"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={failed === "refused"}
          aria-describedby={failed ? "access-error" : undefined}
          readOnly={busy}
          value={value}
          onChange={(event) => {
            setFailed(null);
            setValue(event.target.value);
          }}
          className="input entrance-input"
        />
      </div>
      {failed ? (
        <p id="access-error" className="entrance-error" role="alert">
          {FAILURE_LINES[failed]}
        </p>
      ) : null}
      <button type="submit" className="btn entrance-button" disabled={busy || !code}>
        <span>Continue</span>
        <EntranceArrow busy={busy} />
      </button>
    </form>
  );
}
