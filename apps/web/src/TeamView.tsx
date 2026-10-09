import type { Me, TeamInvite, TeamMember, TeamSummary } from "@hush/contracts";
import { TEAM_NAME_MAX_LENGTH } from "@hush/contracts";
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { rpc } from "./lib/rpc";
import { createModalDialog } from "./lib/solid";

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
export function TeamView(props: TeamViewProps) {
  const id = createUniqueId();
  const [teams, setTeams] = createSignal<TeamSummary[] | null>(null);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [details, setDetails] = createSignal<TeamDetails | null>(null);
  const [listFailed, setListFailed] = createSignal(false);
  const [detailFailed, setDetailFailed] = createSignal(false);
  const [listAttempt, setListAttempt] = createSignal(0);
  const [detailAttempt, setDetailAttempt] = createSignal(0);
  const [renaming, setRenaming] = createSignal(false);
  const [name, setName] = createSignal("");
  const [freshInvite, setFreshInvite] = createSignal<FreshInvite | null>(null);
  const [copyState, setCopyState] = createSignal<"idle" | "copied" | "failed">("idle");
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [confirm, setConfirm] = createSignal<Confirmation | null>(null);
  let nameInput: HTMLInputElement | undefined;
  let renameButton: HTMLButtonElement | undefined;
  let returnToRename = false;
  let inviteInput: HTMLInputElement | undefined;

  // listAttempt is the explicit retry trigger.
  createEffect(
    on(
      [() => props.me.userId, () => props.me.team?.id, () => props.initialTeamId, listAttempt],
      () => {
        let cancelled = false;
        setListFailed(false);
        rpc.teams
          .list()
          .then(({ teams: loaded }) => {
            if (cancelled) return;
            setTeams(loaded);
            setSelectedId((current) => {
              const preferred = props.initialTeamId ?? current ?? props.me.team?.id;
              return loaded.find((team) => team.id === preferred)?.id ?? loaded[0]?.id ?? null;
            });
          })
          .catch(() => {
            if (!cancelled) setListFailed(true);
          });
        onCleanup(() => {
          cancelled = true;
        });
      },
    ),
  );

  // Fresh invite links live only in this selected view's memory, never in browser storage.
  // detailAttempt is the explicit retry trigger.
  createEffect(
    on([selectedId, detailAttempt], ([teamId]) => {
      let cancelled = false;
      setDetails(null);
      setDetailFailed(false);
      setFreshInvite(null);
      setCopyState("idle");
      setRenaming(false);
      setConfirm(null);
      setFailed(false);
      if (teamId) {
        rpc.teams
          .get({ teamId })
          .then((loaded) => {
            if (!cancelled) setDetails(loaded);
          })
          .catch(() => {
            if (!cancelled) setDetailFailed(true);
          });
      }
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  createEffect(
    on(renaming, (value) => {
      if (value) {
        nameInput?.focus();
        nameInput?.select();
      }
    }),
  );

  createEffect(
    on([renaming, busy], ([isRenaming, isBusy]) => {
      if (!isRenaming && !isBusy && returnToRename) {
        returnToRename = false;
        renameButton?.focus();
      }
    }),
  );

  const team = () => details()?.team;
  const owner = () => team()?.role === "owner";
  let teamSelect: HTMLSelectElement | undefined;
  // A renamed team's option is a new element, so the selection is re-applied after the list changes.
  createEffect(
    on(
      teams,
      () => {
        if (teamSelect) teamSelect.value = untrack(selectedId) ?? "";
      },
      { defer: true },
    ),
  );

  const run = async (operation: () => Promise<void>) => {
    if (untrack(busy)) return;
    const operationTeamId = untrack(selectedId);
    setBusy(true);
    setFailed(false);
    try {
      await operation();
    } catch {
      if (untrack(selectedId) === operationTeamId) setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const rename = (event: Event) => {
    event.preventDefault();
    const trimmed = name().trim();
    const current = team();
    if (!current || !owner() || !trimmed || trimmed.length > TEAM_NAME_MAX_LENGTH) return;
    void run(async () => {
      const { team: updated } = await rpc.teams.rename({ teamId: current.id, name: trimmed });
      if (untrack(selectedId) !== current.id) return;
      setDetails((existing) => (existing ? { ...existing, team: updated } : existing));
      setTeams(
        (existing) => existing?.map((item) => (item.id === updated.id ? updated : item)) ?? null,
      );
      returnToRename = true;
      setRenaming(false);
      props.onChanged();
    });
  };

  const createInvite = () => {
    const current = team();
    if (!current || !owner()) return;
    void run(async () => {
      const { invite, token } = await rpc.teams.createInvite({ teamId: current.id });
      if (untrack(selectedId) !== current.id) return;
      const link = `${window.location.origin}${window.location.pathname}#invite=${encodeURIComponent(token)}`;
      setFreshInvite({ invite, link });
      setCopyState("idle");
      setDetails((existing) =>
        existing ? { ...existing, invites: [invite, ...existing.invites] } : existing,
      );
    });
  };

  const copyInvite = async () => {
    const fresh = untrack(freshInvite);
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh.link);
      if (untrack(freshInvite)?.link === fresh.link) setCopyState("copied");
    } catch {
      if (untrack(freshInvite)?.link !== fresh.link) return;
      setCopyState("failed");
      inviteInput?.focus();
      inviteInput?.select();
    }
  };

  const confirmAction = () => {
    const current = team();
    const pending = confirm();
    if (!current || !pending) return;
    void run(async () => {
      if (pending.kind === "leave") {
        await rpc.teams.leave({ teamId: current.id });
        if (untrack(selectedId) !== current.id) return;
        const remaining = untrack(teams)?.filter((item) => item.id !== current.id) ?? [];
        setTeams(remaining);
        setSelectedId(
          remaining.find((item) => item.id === props.me.team?.id)?.id ?? remaining[0]?.id ?? null,
        );
        setDetails(null);
      } else if (pending.kind === "remove") {
        await rpc.teams.removeMember({ teamId: current.id, memberId: pending.memberId });
        if (untrack(selectedId) !== current.id) return;
        const updated = { ...current, memberCount: Math.max(0, current.memberCount - 1) };
        setDetails((existing) =>
          existing
            ? {
                ...existing,
                team: updated,
                members: existing.members.filter((member) => member.id !== pending.memberId),
              }
            : existing,
        );
        setTeams(
          (existing) => existing?.map((item) => (item.id === current.id ? updated : item)) ?? null,
        );
      } else {
        await rpc.teams.revokeInvite({ teamId: current.id, inviteId: pending.inviteId });
        if (untrack(selectedId) !== current.id) return;
        setDetails((existing) =>
          existing
            ? {
                ...existing,
                invites: existing.invites.filter((invite) => invite.id !== pending.inviteId),
              }
            : existing,
        );
        if (untrack(freshInvite)?.invite.id === pending.inviteId) setFreshInvite(null);
      }
      setConfirm(null);
      props.onChanged();
    });
  };

  return (
    <section class="team-view" aria-label="Teams" id={`${id}-view`} tabindex={-1}>
      <Switch
        fallback={
          <div class="team-workspace">
            <div class="team-context">
              <label for={`${id}-select`}>Team</label>
              <select
                id={`${id}-select`}
                ref={teamSelect}
                aria-label="Select team"
                value={selectedId() ?? ""}
                disabled={busy()}
                onChange={(event) => setSelectedId(event.currentTarget.value)}
              >
                <For each={teams()}>{(item) => <option value={item.id}>{item.name}</option>}</For>
              </select>
            </div>
            <div class="team-content" aria-busy={busy()}>
              <Switch
                fallback={
                  <p class="team-loading" role="status">
                    Loading team…
                  </p>
                }
              >
                <Match when={detailFailed()}>
                  <div class="team-load-error" role="alert">
                    <p>Couldn’t load this team.</p>
                    <button
                      type="button"
                      class="btn quiet team-button"
                      onClick={() => setDetailAttempt((value) => value + 1)}
                    >
                      Try again
                    </button>
                  </div>
                </Match>
                <Match when={details()}>
                  {(details) => (
                    <>
                      <header class="team-profile">
                        <div>
                          <h2>{details().team.name}</h2>
                          <p>{owner() ? "You own this team." : "You’re a member of this team."}</p>
                          <span class="team-created">
                            Created{" "}
                            <time datetime={details().team.createdAt}>
                              {dateLabel(details().team.createdAt)}
                            </time>
                          </span>
                        </div>
                        <Show when={owner()}>
                          <button
                            type="button"
                            class="btn team-button"
                            disabled={busy()}
                            onClick={createInvite}
                          >
                            <PlusGlyph />
                            Create invite
                          </button>
                        </Show>
                      </header>
                      <Show when={failed() && !confirm()}>
                        <p class="team-error" role="alert">
                          Something went wrong. Try again.
                        </p>
                      </Show>
                      <div class="team-sections">
                        <section class="team-section" aria-labelledby={`${id}-members`}>
                          <header class="team-section-head">
                            <h3 id={`${id}-members`}>
                              Members <span>{details().members.length}</span>
                            </h3>
                            <span>Anonymous accounts</span>
                          </header>
                          <ul class="team-members">
                            <For each={details().members}>
                              {(member, index) => {
                                const label = () => memberLabel(member, index());
                                return (
                                  <li class="team-member">
                                    <span class="team-member-mark" aria-hidden="true">
                                      <MemberGlyph />
                                    </span>
                                    <span class="team-member-info">
                                      <strong>{label()}</strong>
                                      <span>
                                        Joined{" "}
                                        <time datetime={member.joinedAt}>
                                          {dateLabel(member.joinedAt)}
                                        </time>
                                      </span>
                                    </span>
                                    <span class="team-role">
                                      {member.role === "owner" ? "Owner" : "Member"}
                                    </span>
                                    <Show
                                      when={owner() && member.role !== "owner" && !member.isYou}
                                    >
                                      <button
                                        type="button"
                                        class="text-btn team-row-action"
                                        aria-label={`Remove ${label()}`}
                                        disabled={busy()}
                                        onClick={() => {
                                          setConfirm({
                                            kind: "remove",
                                            memberId: member.id,
                                            label: label(),
                                          });
                                          setFailed(false);
                                        }}
                                      >
                                        Remove
                                      </button>
                                    </Show>
                                  </li>
                                );
                              }}
                            </For>
                          </ul>
                          <Show when={!owner()}>
                            <p class="team-member-note">
                              The owner manages invitations and membership.
                            </p>
                          </Show>
                        </section>
                        <Show when={owner()}>
                          <section class="team-section" aria-labelledby={`${id}-invites`}>
                            <header class="team-section-head">
                              <div>
                                <h3 id={`${id}-invites`}>
                                  Invitations <span>{details().invites.length}</span>
                                </h3>
                                <p>Single-use links, no personal details.</p>
                              </div>
                            </header>
                            <Show when={freshInvite()}>
                              {(fresh) => (
                                <div class="team-fresh-invite">
                                  <div class="team-fresh-head">
                                    <strong>Invite link ready</strong>
                                    <button
                                      type="button"
                                      class="text-btn"
                                      onClick={() => {
                                        setFreshInvite(null);
                                        setCopyState("idle");
                                      }}
                                    >
                                      Hide link
                                    </button>
                                  </div>
                                  <p>Copy it now. This link won’t be shown again.</p>
                                  <div class="team-invite-copy">
                                    <input
                                      ref={inviteInput}
                                      aria-label="Invite link"
                                      value={fresh().link}
                                      readonly
                                      onFocus={(event) => event.currentTarget.select()}
                                    />
                                    <button
                                      type="button"
                                      class="btn quiet team-button"
                                      onClick={() => void copyInvite()}
                                    >
                                      {copyState() === "copied" ? "Copied" : "Copy link"}
                                    </button>
                                  </div>
                                  <Show
                                    when={copyState() === "failed"}
                                    fallback={
                                      <p role="status">
                                        {copyState() === "copied"
                                          ? "Link copied."
                                          : `Expires ${dateLabel(fresh().invite.expiresAt)}.`}
                                      </p>
                                    }
                                  >
                                    <p class="team-error" role="alert">
                                      Couldn’t copy. Select and copy the link above.
                                    </p>
                                  </Show>
                                </div>
                              )}
                            </Show>
                            <Show
                              when={details().invites.length > 0}
                              fallback={<p class="team-empty-line">No active invitations.</p>}
                            >
                              <ul class="team-invites">
                                <For each={details().invites}>
                                  {(invite, index) => (
                                    <li class="team-invite">
                                      <span class="team-invite-mark" aria-hidden="true">
                                        <LinkGlyph />
                                      </span>
                                      <span class="team-invite-info">
                                        <strong>Invite {index() + 1}</strong>
                                        <span>
                                          Expires{" "}
                                          <time datetime={invite.expiresAt}>
                                            {dateLabel(invite.expiresAt)}
                                          </time>
                                        </span>
                                      </span>
                                      <button
                                        type="button"
                                        class="text-btn team-row-action"
                                        aria-label={`Revoke invite ${index() + 1}`}
                                        disabled={busy()}
                                        onClick={() => {
                                          setConfirm({ kind: "revoke", inviteId: invite.id });
                                          setFailed(false);
                                        }}
                                      >
                                        Revoke
                                      </button>
                                    </li>
                                  )}
                                </For>
                              </ul>
                            </Show>
                          </section>
                        </Show>
                      </div>
                      <section class="team-settings" aria-labelledby={`${id}-settings`}>
                        <div class="team-settings-row">
                          <div>
                            <h3 id={`${id}-settings`}>Team settings</h3>
                            <Show when={!owner()}>
                              <p>You’ll need an invitation to rejoin.</p>
                            </Show>
                          </div>
                          <Show
                            when={owner()}
                            fallback={
                              <button
                                type="button"
                                class="btn quiet team-button team-leave"
                                disabled={busy()}
                                onClick={() => {
                                  setConfirm({ kind: "leave" });
                                  setFailed(false);
                                }}
                              >
                                Leave team
                              </button>
                            }
                          >
                            <button
                              ref={renameButton}
                              type="button"
                              class="btn quiet team-button"
                              aria-expanded={renaming()}
                              aria-controls={renaming() ? `${id}-rename` : undefined}
                              disabled={busy()}
                              onClick={() => {
                                setName(details().team.name);
                                setRenaming((current) => !current);
                                setFailed(false);
                              }}
                            >
                              Rename team
                            </button>
                          </Show>
                        </div>
                        <Show when={renaming()}>
                          <form id={`${id}-rename`} class="team-name-form" onSubmit={rename}>
                            <label for={`${id}-name`}>Team name</label>
                            <div>
                              <input
                                id={`${id}-name`}
                                ref={nameInput}
                                value={name()}
                                maxlength={TEAM_NAME_MAX_LENGTH}
                                readonly={busy()}
                                onInput={(event) => setName(event.currentTarget.value)}
                              />
                              <button
                                type="button"
                                class="btn quiet team-button"
                                disabled={busy()}
                                onClick={() => {
                                  returnToRename = true;
                                  setRenaming(false);
                                }}
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                class="btn team-button"
                                disabled={
                                  busy() || !name().trim() || name().trim() === details().team.name
                                }
                              >
                                Save name
                              </button>
                            </div>
                          </form>
                        </Show>
                      </section>
                    </>
                  )}
                </Match>
              </Switch>
            </div>
          </div>
        }
      >
        <Match when={listFailed()}>
          <div class="team-load-error" role="alert">
            <p>Couldn’t load teams.</p>
            <button
              type="button"
              class="btn quiet team-button"
              onClick={() => setListAttempt((value) => value + 1)}
            >
              Try again
            </button>
          </div>
        </Match>
        <Match when={teams() === null}>
          <p class="team-loading" role="status">
            Loading teams…
          </p>
        </Match>
        <Match when={teams()?.length === 0}>
          <div class="team-empty">
            <TeamGlyph />
            <p>No teams yet.</p>
          </div>
        </Match>
      </Switch>
      <Show when={confirm()}>
        {(confirm) => (
          <Show when={team()}>
            {(team) => (
              <TeamConfirmation
                confirm={confirm()}
                teamName={team().name}
                fallbackFocusId={`${id}-view`}
                busy={busy()}
                failed={failed()}
                onCancel={() => {
                  setConfirm(null);
                  setFailed(false);
                }}
                onConfirm={confirmAction}
              />
            )}
          </Show>
        )}
      </Show>
    </section>
  );
}

function TeamConfirmation(props: {
  confirm: Confirmation;
  teamName: string;
  fallbackFocusId: string;
  busy: boolean;
  failed: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const id = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  let cancel: HTMLButtonElement | undefined;
  // Focus returns to the opener, or to the view when the opener's row is gone.
  const opener = document.activeElement;
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => {
      if (!props.busy) props.onCancel();
    },
    initialFocus: () => cancel,
    restoreFocus: false,
  });
  onCleanup(() => {
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    else document.getElementById(props.fallbackFocusId)?.focus();
  });
  const title = () =>
    props.confirm.kind === "remove"
      ? `Remove ${props.confirm.label}?`
      : props.confirm.kind === "revoke"
        ? "Revoke this invitation?"
        : `Leave ${props.teamName}?`;
  const description = () =>
    props.confirm.kind === "remove"
      ? "This account will lose its membership. You can invite it again."
      : props.confirm.kind === "revoke"
        ? "Anyone holding this link will no longer be able to join."
        : "You’ll need a new invitation to rejoin this team.";
  const action = () =>
    props.confirm.kind === "remove"
      ? "Remove member"
      : props.confirm.kind === "revoke"
        ? "Revoke invitation"
        : "Leave team";
  return (
    <dialog
      ref={dialog}
      class="team-confirm"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
    >
      <h3 id={`${id}-title`}>{title()}</h3>
      <p id={`${id}-description`}>{description()}</p>
      <Show when={props.failed}>
        <p class="team-error" role="alert">
          Something went wrong. Try again.
        </p>
      </Show>
      <div>
        <button
          ref={cancel}
          type="button"
          class="btn quiet team-button"
          disabled={props.busy}
          onClick={() => props.onCancel()}
        >
          Cancel
        </button>
        <button
          type="button"
          class="btn team-button team-danger"
          disabled={props.busy}
          onClick={() => props.onConfirm()}
        >
          {action()}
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
