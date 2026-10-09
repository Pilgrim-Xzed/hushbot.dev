import { ORPCError } from "@orpc/client";
import { createSignal, onMount, Show } from "solid-js";
import { EntranceArrow } from "../AuthEntrance";
import { rpc } from "../lib/rpc";
import { SetupChrome } from "../SetupChrome";

type AcceptInviteProps = {
  token: string;
  onCancel: () => void;
  onJoined: () => void;
};

export function AcceptInvite(props: AcceptInviteProps) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [joined, setJoined] = createSignal<string | null>(null);
  let heading!: HTMLHeadingElement;
  onMount(() => {
    heading.focus();
  });

  const join = async () => {
    if (busy() || joined() !== null) return;
    setBusy(true);
    setError(null);
    try {
      const { team } = await rpc.teams.join({ token: props.token });
      setJoined(team.name);
    } catch (failure) {
      setError(
        failure instanceof ORPCError &&
          (failure.code === "NOT_FOUND" ||
            failure.code === "CONFLICT" ||
            failure.code === "BAD_REQUEST")
          ? "This invitation is no longer available. Ask for a new link."
          : "Couldn’t join the team. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="invite-accept">
      <SetupChrome onBack={() => props.onCancel()} backLabel="Not now" busy={busy()} />
      <main class="invite-accept-main" aria-labelledby="invite-heading" aria-busy={busy()}>
        <span class="entrance-step">Team invitation</span>
        <h1 id="invite-heading" ref={heading} tabindex={-1}>
          {joined() === null ? "Join a team." : "You’re in."}
        </h1>
        <p>
          {joined() === null
            ? "Accept this invitation with your current Hush account. Your bots and chats stay private."
            : `You’ve joined ${joined()}. Your own workspace stays yours.`}
        </p>
        <Show when={error()}>
          <p class="invite-accept-error" role="alert">
            {error()}
          </p>
        </Show>
        <button
          type="button"
          class="btn entrance-button"
          disabled={busy()}
          onClick={() => {
            if (joined() === null) void join();
            else props.onJoined();
          }}
        >
          <span>{busy() ? "Joining…" : joined() === null ? "Join team" : "Continue"}</span>
          <EntranceArrow busy={busy()} />
        </button>
      </main>
    </div>
  );
}
