import type { Me, TeamInvite, TeamMember, TeamSummary } from "@hush/contracts";
import { TEAM_NAME_MAX_LENGTH } from "@hush/contracts";
import type { FormEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { rpc } from "./lib/rpc";

type TeamViewProps = {
  me: Me;
  onChanged: () => void;
  initialTeamId?: string;
};

type TeamDetails = { team: TeamSummary; members: TeamMember[]; invites: TeamInvite[] };
type FreshInvite = { invite: TeamInvite; link: string };
type Confirmation =
  | { kind: "remove"; memberId: string; label: string }
  | { kind: "revoke"; inviteId: string }
  | { kind: "leave" };

function dateLabel(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(value));
}

function memberLabel(member: TeamMember, index: number): string {
  if (member.isYou) return "You";
  if (member.role === "owner") return "Owner";
  return `Member ${index + 1}`;
}

/** Membership management only: selecting a team never changes the bot or billing workspace. */
export function TeamView({ me, onChanged, initialTeamId }: TeamViewProps) {
  const id = useId();
  const [teams, setTeams] = useState<TeamSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const [details, setDetails] = useState<TeamDetails | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  const [listAttempt, setListAttempt] = useState(0);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const [freshInvite, setFreshInvite] = useState<FreshInvite | null>(null);
  const freshInviteRef = useRef(freshInvite);
  freshInviteRef.current = freshInvite;
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const returnToRename = useRef(false);
  const inviteInput = useRef<HTMLInputElement>(null);
  const alive = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: listAttempt is the explicit retry trigger.
  useEffect(() => {
    let cancelled = false;
    setListFailed(false);
    rpc.teams
      .list()
      .then(({ teams: loaded }) => {
        if (cancelled) return;
        setTeams(loaded);
        setSelectedId((current) => {
          const preferred = initialTeamId ?? current ?? me.team?.id;
          return loaded.find((team) => team.id === preferred)?.id ?? loaded[0]?.id ?? null;
        });
      })
      .catch(() => {
        if (!cancelled) setListFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [me.userId, me.team?.id, initialTeamId, listAttempt]);

  // Fresh invite links live only in this selected view's memory, never in browser storage.
  // biome-ignore lint/correctness/useExhaustiveDependencies: detailAttempt is the explicit retry trigger.
  useEffect(() => {
    let cancelled = false;
    setDetails(null);
    setDetailFailed(false);
    setFreshInvite(null);
    setCopyState("idle");
    setRenaming(false);
    setConfirm(null);
    setFailed(false);
    if (selectedId) {
      rpc.teams
        .get({ teamId: selectedId })
        .then((loaded) => {
          if (!cancelled) setDetails(loaded);
        })
        .catch(() => {
          if (!cancelled) setDetailFailed(true);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [selectedId, detailAttempt]);

  useEffect(() => {
    if (renaming) {
      nameInput.current?.focus();
      nameInput.current?.select();
    }
  }, [renaming]);

  useEffect(() => {
    if (!renaming && !busy && returnToRename.current) {
      returnToRename.current = false;
      renameButton.current?.focus();
    }
  }, [renaming, busy]);

  const team = details?.team;
  const owner = team?.role === "owner";

  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    const operationTeamId = selectedIdRef.current;
    setBusy(true);
    setFailed(false);
    try {
      await operation();
    } catch {
      if (alive.current && selectedIdRef.current === operationTeamId) setFailed(true);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const rename = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!team || !owner || !trimmed || trimmed.length > TEAM_NAME_MAX_LENGTH) return;
    void run(async () => {
      const { team: updated } = await rpc.teams.rename({ teamId: team.id, name: trimmed });
      if (!alive.current || selectedIdRef.current !== team.id) return;
      setDetails((current) => (current ? { ...current, team: updated } : current));
      setTeams(
        (current) => current?.map((item) => (item.id === updated.id ? updated : item)) ?? null,
      );
      returnToRename.current = true;
      setRenaming(false);
      onChanged();
    });
  };

  const createInvite = () => {
    if (!team || !owner) return;
    void run(async () => {
      const { invite, token } = await rpc.teams.createInvite({ teamId: team.id });
      if (!alive.current || selectedIdRef.current !== team.id) return;
      const link = `${window.location.origin}${window.location.pathname}#invite=${encodeURIComponent(token)}`;
      setFreshInvite({ invite, link });
      setCopyState("idle");
      setDetails((current) =>
        current ? { ...current, invites: [invite, ...current.invites] } : current,
      );
    });
  };

  const copyInvite = async () => {
    if (!freshInvite) return;
    try {
      await navigator.clipboard.writeText(freshInvite.link);
      if (alive.current && freshInviteRef.current?.link === freshInvite.link)
        setCopyState("copied");
    } catch {
      if (!alive.current || freshInviteRef.current?.link !== freshInvite.link) return;
      setCopyState("failed");
      inviteInput.current?.focus();
      inviteInput.current?.select();
    }
  };

  const confirmAction = () => {
    if (!team || !confirm) return;
    void run(async () => {
      if (confirm.kind === "leave") {
        await rpc.teams.leave({ teamId: team.id });
        if (!alive.current || selectedIdRef.current !== team.id) return;
        const remaining = teams?.filter((item) => item.id !== team.id) ?? [];
        setTeams(remaining);
        setSelectedId(
          remaining.find((item) => item.id === me.team?.id)?.id ?? remaining[0]?.id ?? null,
        );
        setDetails(null);
      } else if (confirm.kind === "remove") {
        await rpc.teams.removeMember({ teamId: team.id, memberId: confirm.memberId });
        if (!alive.current || selectedIdRef.current !== team.id) return;
        const updated = { ...team, memberCount: Math.max(0, team.memberCount - 1) };
        setDetails((current) =>
          current
            ? {
                ...current,
                team: updated,
                members: current.members.filter((member) => member.id !== confirm.memberId),
              }
            : current,
        );
        setTeams(
          (current) => current?.map((item) => (item.id === team.id ? updated : item)) ?? null,
        );
      } else {
        await rpc.teams.revokeInvite({ teamId: team.id, inviteId: confirm.inviteId });
        if (!alive.current || selectedIdRef.current !== team.id) return;
        setDetails((current) =>
          current
            ? {
                ...current,
                invites: current.invites.filter((invite) => invite.id !== confirm.inviteId),
              }
            : current,
        );
        if (freshInvite?.invite.id === confirm.inviteId) setFreshInvite(null);
      }
      setConfirm(null);
      onChanged();
    });
  };

  return (
    <section className="team-view" aria-label="Teams" id={`${id}-view`} tabIndex={-1}>
      {listFailed ? (
        <div className="team-load-error" role="alert">
          <p>Couldn’t load teams.</p>
          <button
            type="button"
            className="btn quiet team-button"
            onClick={() => setListAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      ) : teams === null ? (
        <p className="team-loading" role="status">
          Loading teams…
        </p>
      ) : teams.length === 0 ? (
        <div className="team-empty">
          <TeamGlyph />
          <p>No teams yet.</p>
        </div>
      ) : (
        <div className="team-workspace">
          <div className="team-context">
            <label htmlFor={`${id}-select`}>Team</label>
            <select
              id={`${id}-select`}
              aria-label="Select team"
              value={selectedId ?? ""}
              disabled={busy}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {teams.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
          <div className="team-content" aria-busy={busy}>
            {detailFailed ? (
              <div className="team-load-error" role="alert">
                <p>Couldn’t load this team.</p>
                <button
                  type="button"
                  className="btn quiet team-button"
                  onClick={() => setDetailAttempt((value) => value + 1)}
                >
                  Try again
                </button>
              </div>
            ) : !details || !team ? (
              <p className="team-loading" role="status">
                Loading team…
              </p>
            ) : (
              <>
                <header className="team-profile">
                  <div>
                    <h2>{team.name}</h2>
                    <p>{owner ? "You own this team." : "You’re a member of this team."}</p>
                    <span className="team-created">
                      Created <time dateTime={team.createdAt}>{dateLabel(team.createdAt)}</time>
                    </span>
                  </div>
                  {owner ? (
                    <button
                      type="button"
                      className="btn team-button"
                      disabled={busy}
                      onClick={createInvite}
                    >
                      <PlusGlyph />
                      Create invite
                    </button>
                  ) : null}
                </header>
                {failed && !confirm ? (
                  <p className="team-error" role="alert">
                    Something went wrong. Try again.
                  </p>
                ) : null}
                <div className="team-sections">
                  <section className="team-section" aria-labelledby={`${id}-members`}>
                    <header className="team-section-head">
                      <h3 id={`${id}-members`}>
                        Members <span>{details.members.length}</span>
                      </h3>
                      <span>Anonymous accounts</span>
                    </header>
                    <ul className="team-members">
                      {details.members.map((member, index) => {
                        const label = memberLabel(member, index);
                        return (
                          <li className="team-member" key={member.id}>
                            <span className="team-member-mark" aria-hidden="true">
                              <MemberGlyph />
                            </span>
                            <span className="team-member-info">
                              <strong>{label}</strong>
                              <span>
                                Joined{" "}
                                <time dateTime={member.joinedAt}>{dateLabel(member.joinedAt)}</time>
                              </span>
                            </span>
                            <span className="team-role">
                              {member.role === "owner" ? "Owner" : "Member"}
                            </span>
                            {owner && member.role !== "owner" && !member.isYou ? (
                              <button
                                type="button"
                                className="text-btn team-row-action"
                                aria-label={`Remove ${label}`}
                                disabled={busy}
                                onClick={() => {
                                  setConfirm({ kind: "remove", memberId: member.id, label });
                                  setFailed(false);
                                }}
                              >
                                Remove
                              </button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                    {!owner ? (
                      <p className="team-member-note">
                        The owner manages invitations and membership.
                      </p>
                    ) : null}
                  </section>
                  {owner ? (
                    <section className="team-section" aria-labelledby={`${id}-invites`}>
                      <header className="team-section-head">
                        <div>
                          <h3 id={`${id}-invites`}>
                            Invitations <span>{details.invites.length}</span>
                          </h3>
                          <p>Single-use links, no personal details.</p>
                        </div>
                      </header>
                      {freshInvite ? (
                        <div className="team-fresh-invite">
                          <div className="team-fresh-head">
                            <strong>Invite link ready</strong>
                            <button
                              type="button"
                              className="text-btn"
                              onClick={() => {
                                setFreshInvite(null);
                                setCopyState("idle");
                              }}
                            >
                              Hide link
                            </button>
                          </div>
                          <p>Copy it now. This link won’t be shown again.</p>
                          <div className="team-invite-copy">
                            <input
                              ref={inviteInput}
                              aria-label="Invite link"
                              value={freshInvite.link}
                              readOnly
                              onFocus={(event) => event.target.select()}
                            />
                            <button
                              type="button"
                              className="btn quiet team-button"
                              onClick={() => void copyInvite()}
                            >
                              {copyState === "copied" ? "Copied" : "Copy link"}
                            </button>
                          </div>
                          {copyState === "failed" ? (
                            <p className="team-error" role="alert">
                              Couldn’t copy. Select and copy the link above.
                            </p>
                          ) : (
                            <p role="status">
                              {copyState === "copied"
                                ? "Link copied."
                                : `Expires ${dateLabel(freshInvite.invite.expiresAt)}.`}
                            </p>
                          )}
                        </div>
                      ) : null}
                      {details.invites.length === 0 ? (
                        <p className="team-empty-line">No active invitations.</p>
                      ) : (
                        <ul className="team-invites">
                          {details.invites.map((invite, index) => (
                            <li className="team-invite" key={invite.id}>
                              <span className="team-invite-mark" aria-hidden="true">
                                <LinkGlyph />
                              </span>
                              <span className="team-invite-info">
                                <strong>Invite {index + 1}</strong>
                                <span>
                                  Expires{" "}
                                  <time dateTime={invite.expiresAt}>
                                    {dateLabel(invite.expiresAt)}
                                  </time>
                                </span>
                              </span>
                              <button
                                type="button"
                                className="text-btn team-row-action"
                                aria-label={`Revoke invite ${index + 1}`}
                                disabled={busy}
                                onClick={() => {
                                  setConfirm({ kind: "revoke", inviteId: invite.id });
                                  setFailed(false);
                                }}
                              >
                                Revoke
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  ) : null}
                </div>
                <section className="team-settings" aria-labelledby={`${id}-settings`}>
                  <div className="team-settings-row">
                    <div>
                      <h3 id={`${id}-settings`}>Team settings</h3>
                      {!owner ? <p>You’ll need an invitation to rejoin.</p> : null}
                    </div>
                    {owner ? (
                      <button
                        ref={renameButton}
                        type="button"
                        className="btn quiet team-button"
                        aria-expanded={renaming}
                        aria-controls={renaming ? `${id}-rename` : undefined}
                        disabled={busy}
                        onClick={() => {
                          setName(team.name);
                          setRenaming((current) => !current);
                          setFailed(false);
                        }}
                      >
                        Rename team
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn quiet team-button team-leave"
                        disabled={busy}
                        onClick={() => {
                          setConfirm({ kind: "leave" });
                          setFailed(false);
                        }}
                      >
                        Leave team
                      </button>
                    )}
                  </div>
                  {renaming ? (
                    <form id={`${id}-rename`} className="team-name-form" onSubmit={rename}>
                      <label htmlFor={`${id}-name`}>Team name</label>
                      <div>
                        <input
                          id={`${id}-name`}
                          ref={nameInput}
                          value={name}
                          maxLength={TEAM_NAME_MAX_LENGTH}
                          readOnly={busy}
                          onChange={(event) => setName(event.target.value)}
                        />
                        <button
                          type="button"
                          className="btn quiet team-button"
                          disabled={busy}
                          onClick={() => {
                            returnToRename.current = true;
                            setRenaming(false);
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="btn team-button"
                          disabled={busy || !name.trim() || name.trim() === team.name}
                        >
                          Save name
                        </button>
                      </div>
                    </form>
                  ) : null}
                </section>
              </>
            )}
          </div>
        </div>
      )}
      {confirm && team ? (
        <TeamConfirmation
          confirm={confirm}
          teamName={team.name}
          fallbackFocusId={`${id}-view`}
          busy={busy}
          failed={failed}
          onCancel={() => {
            setConfirm(null);
            setFailed(false);
          }}
          onConfirm={confirmAction}
        />
      ) : null}
    </section>
  );
}

function TeamConfirmation({
  confirm,
  teamName,
  fallbackFocusId,
  busy,
  failed,
  onCancel,
  onConfirm,
}: {
  confirm: Confirmation;
  teamName: string;
  fallbackFocusId: string;
  busy: boolean;
  failed: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    const node = dialog.current;
    if (typeof node?.showModal === "function") node.showModal();
    else node?.setAttribute("open", "");
    cancel.current?.focus();
    return () => {
      if (typeof node?.close === "function") node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      else document.getElementById(fallbackFocusId)?.focus();
    };
  }, [fallbackFocusId]);
  const title =
    confirm.kind === "remove"
      ? `Remove ${confirm.label}?`
      : confirm.kind === "revoke"
        ? "Revoke this invitation?"
        : `Leave ${teamName}?`;
  const description =
    confirm.kind === "remove"
      ? "This account will lose its membership. You can invite it again."
      : confirm.kind === "revoke"
        ? "Anyone holding this link will no longer be able to join."
        : "You’ll need a new invitation to rejoin this team.";
  const action =
    confirm.kind === "remove"
      ? "Remove member"
      : confirm.kind === "revoke"
        ? "Revoke invitation"
        : "Leave team";
  return (
    <dialog
      ref={dialog}
      className="team-confirm"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h3 id={`${id}-title`}>{title}</h3>
      <p id={`${id}-description`}>{description}</p>
      {failed ? (
        <p className="team-error" role="alert">
          Something went wrong. Try again.
        </p>
      ) : null}
      <div>
        <button
          ref={cancel}
          type="button"
          className="btn quiet team-button"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn team-button team-danger"
          disabled={busy}
          onClick={onConfirm}
        >
          {action}
        </button>
      </div>
    </dialog>
  );
}

function TeamGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 8h8v12H3zM13 4h8v16h-8zM6 11h2m-2 3h2m8-7h2m-2 3h2m-2 3h2" />
    </svg>
  );
}
function MemberGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 4h8v8H8zM5 20v-5h14v5" />
    </svg>
  );
}
function PlusGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
function LinkGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m10 14 4-4M8 16l-1 1a4.2 4.2 0 0 1-6-6l4-4a4.2 4.2 0 0 1 6 0m2 2 1-1a4.2 4.2 0 0 1 6 6l-4 4a4.2 4.2 0 0 1-6 0" />
    </svg>
  );
}
