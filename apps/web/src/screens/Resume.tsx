import { createSignal } from "solid-js";
import type { UnlockOutcome } from "./Login";
import { Login } from "./Login";

type ResumeProps = {
  /** Proves the number was saved; any other outcome keeps the step open. */
  onUnlock: (accountNumber: string) => Promise<UnlockOutcome>;
  onStartOver: () => Promise<void>;
};

/** A new account left before confirming its number: entering it finishes the step. */
export function Resume(props: ResumeProps) {
  const [leaving, setLeaving] = createSignal(false);
  return (
    <div class="entrance-resume">
      <Login onUnlock={props.onUnlock} resuming />
      <div class="entrance-restart">
        <span>Lost your number?</span>
        <button
          type="button"
          class="text-btn entrance-secondary"
          disabled={leaving()}
          onClick={async () => {
            setLeaving(true);
            try {
              await props.onStartOver();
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
