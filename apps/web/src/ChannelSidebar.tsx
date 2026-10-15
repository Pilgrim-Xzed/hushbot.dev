import type { Bot, Channel, Me, TeamMember, TeamSummary } from "@hush/contracts";
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import { CreateChannelDialog } from "./CreateChannelDialog";
import { rpc } from "./lib/rpc";

type ChannelSidebarProps = {
  me: Me;
  selectedChannelId?: string;
  refreshKey?: number;
  onSelect: (channel: Channel) => void;
  onTeams: () => void;
  onWorkspaceChange?: (teamId: string | null) => void;
};
type ChannelList = {
  team: TeamSummary | null;
  channels: Channel[];
  members: TeamMember[];
  bots: Bot[];
};

export function ChannelSidebar(props: ChannelSidebarProps) {
  const id = createUniqueId();
  const [teams, setTeams] = createSignal<TeamSummary[] | null>(null);
  const [teamId, setTeamId] = createSignal<string | null>(null);
  const [data, setData] = createSignal<ChannelList | null>(null);
  const [teamsFailed, setTeamsFailed] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [listAttempt, setListAttempt] = createSignal(0);
  const [creating, setCreating] = createSignal(false);
  const [expanded, setExpanded] = createSignal(true);
  let teamSelect: HTMLSelectElement | undefined;

  createEffect(
    on(
      teams,
      () => {
        if (teamSelect) teamSelect.value = untrack(teamId) ?? "";
      },
      { defer: true },
    ),
  );

  createEffect(
    on([() => props.me.userId, () => props.me.team?.id, () => props.refreshKey, attempt], () => {
      let cancelled = false;
      setTeamsFailed(false);
      setData(null);
      setCreating(false);
      void (async () => {
        try {
          const { teams: loaded } = await rpc.teams.list();
          if (cancelled) return;
          setTeams(loaded);
          const previous = untrack(teamId);
          const next =
            loaded.find((team) => team.id === previous)?.id ??
            loaded.find((team) => team.id === props.me.team?.id)?.id ??
            loaded[0]?.id ??
            null;
          setTeamId(next);
          if (next !== previous) props.onWorkspaceChange?.(next);
          else setListAttempt((value) => value + 1);
        } catch {
          if (!cancelled) {
            setTeamsFailed(true);
            setTeams(null);
          }
        }
      })();
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  createEffect(
    on([teamId, listAttempt, () => props.me.userId, () => props.refreshKey], ([selectedTeam]) => {
      let cancelled = false;
      setData(null);
      setFailed(false);
      setCreating(false);
      if (selectedTeam)
        void (async () => {
          try {
            const loaded = await rpc.channels.list({ teamId: selectedTeam });
            if (!cancelled) setData(loaded);
          } catch {
            if (!cancelled) setFailed(true);
          }
        })();
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  const chooseTeam = (next: string) => {
    if (next === teamId()) return;
    setTeamId(next);
    props.onWorkspaceChange?.(next);
  };
  const created = (channel: Channel) => {
    setData((current) =>
      current ? { ...current, channels: [...current.channels, channel] } : current,
    );
    setCreating(false);
    setExpanded(true);
    props.onSelect(channel);
  };

  return (
    <section class="channel-sidebar" aria-label="Workspace channels">
      <Show when={teams() && teams()!.length > 0}>
        <select
          ref={teamSelect}
          class="channel-workspace-select"
          aria-label="Channel workspace"
          value={teamId() ?? ""}
          onChange={(event) => chooseTeam(event.currentTarget.value)}
        >
          <For each={teams() ?? []}>{(team) => <option value={team.id}>{team.name}</option>}</For>
        </select>
      </Show>
      <div class="channel-section-head">
        <button
          type="button"
          class="channel-section-toggle"
          aria-expanded={expanded()}
          aria-controls={`${id}-list`}
          onClick={() => setExpanded((value) => !value)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" data-expanded={expanded() || undefined}>
            <path d="m6 3 5 5-5 5" />
          </svg>
          <span>Channels</span>
        </button>
        <button
          type="button"
          class="channel-icon-button"
          aria-label="Create channel"
          disabled={!data()?.team}
          onClick={() => setCreating(true)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>
      <div id={`${id}-list`} hidden={!expanded()}>
        <Show when={teamsFailed()}>
          <p class="channel-sidebar-state">
            Couldn’t load workspaces.{" "}
            <button
              type="button"
              aria-label="Retry channel workspaces"
              onClick={() => setAttempt((value) => value + 1)}
            >
              Try again
            </button>
          </p>
        </Show>
        <Show when={!teamsFailed() && teams() === null}>
          <p class="channel-sidebar-state" role="status">
            Loading channels…
          </p>
        </Show>
        <Show when={teams()?.length === 0}>
          <button type="button" class="channel-setup" onClick={() => props.onTeams()}>
            Set up a workspace
          </button>
        </Show>
        <Show when={teams() !== null && teamId() && !data() && !failed() && !teamsFailed()}>
          <p class="channel-sidebar-state" role="status">
            Loading channels…
          </p>
        </Show>
        <Show when={failed()}>
          <p class="channel-sidebar-state">
            Couldn’t load channels.{" "}
            <button
              type="button"
              aria-label="Retry channels"
              onClick={() => setListAttempt((value) => value + 1)}
            >
              Try again
            </button>
          </p>
        </Show>
        <nav class="channel-list" aria-label="Channels">
          <For each={data()?.channels ?? []}>
            {(channel) => (
              <button
                type="button"
                class="channel-row"
                aria-current={props.selectedChannelId === channel.id ? "page" : undefined}
                aria-label={`${channel.name}, ${channel.visibility} channel`}
                onClick={() => props.onSelect(channel)}
              >
                <Show
                  when={channel.visibility === "private"}
                  fallback={
                    <span class="channel-hash" aria-hidden="true">
                      #
                    </span>
                  }
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="6" y="10" width="12" height="10" rx="2" />
                    <path d="M8 10V7a4 4 0 0 1 8 0v3" />
                  </svg>
                </Show>
                <span>{channel.name}</span>
              </button>
            )}
          </For>
        </nav>
      </div>
      <Show when={creating() && data()?.team}>
        {(team) => (
          <CreateChannelDialog
            team={team()}
            members={data()!.members}
            bots={data()!.bots}
            onCreated={created}
            onClose={() => setCreating(false)}
          />
        )}
      </Show>
    </section>
  );
}
