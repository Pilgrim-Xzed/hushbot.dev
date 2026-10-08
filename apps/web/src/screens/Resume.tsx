import { useState } from "react";
import type { UnlockOutcome } from "./Login";
import { Login } from "./Login";

type ResumeProps = {
  /** Proves the number was saved; any other outcome keeps the step open. */
  onUnlock: (accountNumber: string) => Promise<UnlockOutcome>;
  onStartOver: () => Promise<void>;
};

/** A new account left before confirming its number: entering it finishes the step. */
export function Resume({ onUnlock, onStartOver }: ResumeProps) {
  const [leaving, setLeaving] = useState(false);
  return (
    <div className="entrance-resume">
      <Login onUnlock={onUnlock} resuming />
      <div className="entrance-restart">
        <span>Lost your number?</span>
        <button
          type="button"
          className="text-btn entrance-secondary"
          disabled={leaving}
          onClick={async () => {
            setLeaving(true);
            try {
              await onStartOver();
            } finally {
              setLeaving(false);
            }
          }}
        >
          Start over
        </button>
      </div>
    </div>
  );
}
