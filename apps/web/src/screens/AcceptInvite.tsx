import { ORPCError } from "@orpc/client";
import { useEffect, useRef, useState } from "react";
import { EntranceArrow } from "../AuthEntrance";
import { rpc } from "../lib/rpc";
import { SetupChrome } from "../SetupChrome";

type AcceptInviteProps = {
  token: string;
  onCancel: () => void;
  onJoined: () => void;
};

export function AcceptInvite({ token, onCancel, onJoined }: AcceptInviteProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const join = async () => {
    if (busy || joined !== null) return;
    setBusy(true);
    setError(null);
    try {
      const { team } = await rpc.teams.join({ token });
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
    <div className="invite-accept">
      <SetupChrome onBack={onCancel} backLabel="Not now" busy={busy} />
      <main className="invite-accept-main" aria-labelledby="invite-heading" aria-busy={busy}>
        <span className="entrance-step">Team invitation</span>
        <h1 id="invite-heading" ref={heading} tabIndex={-1}>
          {joined === null ? "Join a team." : "You’re in."}
        </h1>
        <p>
          {joined === null
            ? "Accept this invitation with your current Hush account. Your bots and chats stay private."
            : `You’ve joined ${joined}. Your own workspace stays yours.`}
        </p>
        {error ? (
          <p className="invite-accept-error" role="alert">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          className="btn entrance-button"
          disabled={busy}
          onClick={joined === null ? () => void join() : onJoined}
        >
          <span>{busy ? "Joining…" : joined === null ? "Join team" : "Continue"}</span>
          <EntranceArrow busy={busy} />
        </button>
      </main>
    </div>
  );
}
