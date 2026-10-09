import { createSignal, mergeProps, Show } from "solid-js";
import { EntranceArrow } from "../AuthEntrance";

type WelcomeProps = {
  onNewAccount: () => Promise<void>;
  onHaveNumber: () => void;
  /** The session ended elsewhere (expired, revoked, or signed out in another tab). */
  signedOut?: boolean;
};

export function Welcome(rawProps: WelcomeProps) {
  const props = mergeProps({ signedOut: false }, rawProps);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);

  return (
    <div class="entrance-actions" aria-busy={busy()}>
      <div class="entrance-heading">
        <h1>Your private workspace.</h1>
        <p>A place for your bots, conversations, and work.</p>
      </div>
      <Show when={props.signedOut}>
        <p class="entrance-notice" role="status">
          You were signed out.
        </p>
      </Show>
      <button
        type="button"
        class="btn entrance-button"
        disabled={busy()}
        onClick={async () => {
          setBusy(true);
          setFailed(false);
          try {
            await props.onNewAccount();
          } catch {
            setFailed(true);
            setBusy(false);
          }
        }}
      >
        <span>New account</span>
        <EntranceArrow busy={busy()} />
      </button>
      <button
        type="button"
        class="btn quiet entrance-button entrance-alternative"
        disabled={busy()}
        onClick={() => props.onHaveNumber()}
      >
        I have a number
      </button>
      <p class="entrance-help">Your account number is your key. Keep it somewhere safe.</p>
      <Show when={failed()}>
        <p class="entrance-error" role="alert">
          Couldn’t connect. Try again.
        </p>
      </Show>
    </div>
  );
}
