import { createSignal, onMount, Show } from "solid-js";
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
export function AccessCode(props: AccessCodeProps) {
  const [value, setValue] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<Exclude<AccessOutcome, "created"> | null>(null);
  let input!: HTMLInputElement;
  const code = () => value().trim();

  onMount(() => {
    input.focus();
  });

  return (
    <form
      class="entrance-login"
      aria-busy={busy()}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy() || !code()) return;
        setBusy(true);
        try {
          const outcome = await props.onSubmit(code());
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
        class="text-btn entrance-back"
        aria-label="Back"
        disabled={busy()}
        onClick={() => props.onBack()}
      >
        <EntranceArrow />
        Back
      </button>
      <div class="entrance-heading">
        <h1>Access code required.</h1>
        <p>Enter it to create an account.</p>
      </div>
      <div class="entrance-input-label">
        <label for="access-code">Access code</label>
      </div>
      <div class="entrance-input-wrap">
        <input
          ref={input}
          type="text"
          id="access-code"
          autocomplete="off"
          autocapitalize="none"
          spellcheck={false}
          aria-invalid={failed() === "refused"}
          aria-describedby={failed() ? "access-error" : undefined}
          readonly={busy()}
          value={value()}
          onInput={(event) => {
            setFailed(null);
            setValue(event.currentTarget.value);
          }}
          class="input entrance-input"
        />
      </div>
      <Show when={failed()}>
        {(reason) => (
          <p id="access-error" class="entrance-error" role="alert">
            {FAILURE_LINES[reason()]}
          </p>
        )}
      </Show>
      <button type="submit" class="btn entrance-button" disabled={busy() || !code()}>
        <span>Continue</span>
        <EntranceArrow busy={busy()} />
      </button>
    </form>
  );
}
