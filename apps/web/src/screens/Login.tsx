import { createSignal, mergeProps, onMount, Show } from "solid-js";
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

export function Login(rawProps: LoginProps) {
  const props = mergeProps({ resuming: false }, rawProps);
  const [value, setValue] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<Exclude<UnlockOutcome, "unlocked"> | null>(null);
  const [visible, setVisible] = createSignal(false);
  let input!: HTMLInputElement;

  onMount(() => {
    input.focus();
  });

  return (
    <form
      class="entrance-login"
      aria-busy={busy()}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy() || !isCompleteAccountNumber(value())) return;
        setBusy(true);
        try {
          const outcome = await props.onUnlock(value());
          if (outcome !== "unlocked") setFailed(outcome);
        } catch {
          setFailed("unrecognized");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Show when={props.onBack}>
        <button
          type="button"
          class="text-btn entrance-back"
          aria-label="Back"
          disabled={busy()}
          onClick={() => props.onBack?.()}
        >
          <EntranceArrow />
          Back
        </button>
      </Show>
      <div class="entrance-heading">
        <h1>{props.resuming ? "Finish your setup." : "Welcome back."}</h1>
        <p>
          {props.resuming
            ? "Enter your saved account number to finish setup."
            : "Enter your account number to unlock Hush."}
        </p>
      </div>
      <div class="entrance-input-label">
        <label for="account-number">Account number</label>
      </div>
      <div class="entrance-input-wrap">
        <input
          ref={input}
          type={visible() ? "text" : "password"}
          id="account-number"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          placeholder="••••-••••-••••-••••-••••-••••"
          aria-invalid={failed() === "unrecognized"}
          aria-describedby={failed() ? "login-error" : undefined}
          readonly={busy()}
          value={value()}
          onInput={(event) => {
            setFailed(null);
            const next = formatAccountInput(event.currentTarget.value);
            // The formatted text can equal the previous value (a stripped character), in
            // which case the signal does not touch the DOM: write the field back explicitly.
            event.currentTarget.value = next;
            setValue(next);
          }}
          class="input entrance-input"
        />
        <button
          type="button"
          class="icon-btn entrance-visibility"
          aria-label={visible() ? "Hide account number" : "Show account number"}
          aria-pressed={visible()}
          onClick={() => setVisible(!visible())}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
            <circle cx="12" cy="12" r="2.5" />
            <Show when={!visible()}>
              <path d="m4 3 16 18" />
            </Show>
          </svg>
        </button>
      </div>
      <Show when={failed()}>
        {(reason) => (
          <p id="login-error" class="entrance-error" role="alert">
            {FAILURE_LINES[reason()]}
          </p>
        )}
      </Show>
      <button
        type="submit"
        class="btn entrance-button"
        disabled={busy() || !isCompleteAccountNumber(value())}
      >
        <span>Unlock</span>
        <EntranceArrow busy={busy()} />
      </button>
      <p class="entrance-help">No password to reset. Your number is your only sign-in.</p>
    </form>
  );
}
