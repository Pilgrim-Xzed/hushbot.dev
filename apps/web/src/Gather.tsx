import type { Bot, Channel, GatherRoom, Me, TeamMember, TeamSummary } from "@hush/contracts";
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { botArt } from "./lib/bot-identity";
import type { GatherCall } from "./lib/gather-call";
import { createGatherCall } from "./lib/gather-call";
import { speakLocally } from "./lib/local-speech";
import { Markdown } from "./lib/markdown";
import { rpc } from "./lib/rpc";

type ChannelDetails = { channel: Channel; members: TeamMember[]; bots: Bot[] };

type GatherProps = { me: Me; bots: readonly Bot[]; onTeams: () => void };

/** A channel's shared audio room; bots answer only the questions deliberately sent here. */
export function Gather(props: GatherProps) {
  const [teams, setTeams] = createSignal<TeamSummary[] | null>(null);
  const [teamId, setTeamId] = createSignal<string | null>(null);
  const [channels, setChannels] = createSignal<Channel[] | null>(null);
  const [channelId, setChannelId] = createSignal<string | null>(null);
  const [details, setDetails] = createSignal<ChannelDetails | null>(null);
  const [room, setRoom] = createSignal<GatherRoom | null>(null);
  const [participantId, setParticipantId] = createSignal<string | null>(null);
  const [joining, setJoining] = createSignal(false);
  const [muted, setMuted] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  const [streams, setStreams] = createSignal<ReadonlyMap<string, MediaStream>>(new Map());
  const [audioBlocked, setAudioBlocked] = createSignal(false);
  const [botId, setBotId] = createSignal("");
  const [question, setQuestion] = createSignal("");
  const [asking, setAsking] = createSignal(false);
  const [speakingId, setSpeakingId] = createSignal<string | null>(null);
  const audios = new Map<string, HTMLAudioElement>();
  let call: GatherCall | null = null;
  let cancelSpeech: (() => void) | null = null;
  let closed = false;
  let askNonce: { botId: string; text: string; value: string } | null = null;

  const stopSpeech = () => {
    cancelSpeech?.();
    cancelSpeech = null;
    setSpeakingId(null);
  };
  const leave = () => {
    const previous = call;
    call = null;
    previous?.leave();
    stopSpeech();
    setRoom(null);
    setParticipantId(null);
    setJoining(false);
    setMuted(false);
    setAsking(false);
    askNonce = null;
    setStreams(new Map());
    setAudioBlocked(false);
  };
  onCleanup(() => {
    closed = true;
    leave();
  });

  createEffect(
    on([() => props.me.userId, attempt], () => {
      let cancelled = false;
      leave();
      setTeamId(null);
      setTeams(null);
      setError("");
      void rpc.teams.list().then(
        ({ teams: loaded }) => {
          if (cancelled) return;
          setTeams(loaded);
          setTeamId((current) =>
            loaded.some((team) => team.id === current)
              ? current
              : (loaded.find((team) => team.id === props.me.team?.id)?.id ?? loaded[0]?.id ?? null),
          );
        },
        () => {
          if (!cancelled) setError("Couldn’t load workspaces. Try again.");
        },
      );
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );
  createEffect(
    on([teamId, attempt], ([id]) => {
      let cancelled = false;
      leave();
      setChannels(null);
      setChannelId(null);
      if (id)
        void rpc.channels.list({ teamId: id }).then(
          ({ channels: loaded }) => {
            if (cancelled) return;
            setChannels(loaded);
            setChannelId(loaded[0]?.id ?? null);
          },
          () => {
            if (!cancelled) setError("Couldn’t load channels. Try again.");
          },
        );
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );
  createEffect(
    on(channelId, (id) => {
      let cancelled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      leave();
      setDetails(null);
      setRoom(null);
      setError("");
      setQuestion("");
      setBotId("");
      askNonce = null;
      setAsking(false);
      setLoading(Boolean(id));
      const refresh = async () => {
        if (!id || cancelled) return;
        if (!call) {
          try {
            const result = await rpc.gather.status({ channelId: id });
            if (!cancelled && !call) setRoom(result.room);
          } catch {
            if (!cancelled && !call) setError("Couldn’t load Gather. Try again.");
          }
        }
        if (!cancelled) timer = setTimeout(() => void refresh(), 3_000);
      };
      if (id)
        void rpc.channels.get({ channelId: id }).then(
          async (loaded) => {
            if (cancelled) return;
            setDetails(loaded);
            await refresh();
            if (!cancelled) setLoading(false);
          },
          () => {
            if (!cancelled) {
              setLoading(false);
              setError("This channel is unavailable.");
            }
          },
        );
      onCleanup(() => {
        cancelled = true;
        clearTimeout(timer);
      });
    }),
  );

  const availableBots = createMemo(() => {
    const owned = new Set(props.bots.map((bot) => bot.id));
    return (details()?.bots ?? []).filter((bot) => owned.has(bot.id));
  });
  const selectedBot = () => availableBots().find((bot) => bot.id === botId()) ?? availableBots()[0];
  const botName = (id: string) =>
    room()?.bots.find((bot) => bot.botId === id)?.name ??
    details()?.bots.find((bot) => bot.id === id)?.name ??
    "Bot";
  const memberLabel = (id: string, memberId: string) => {
    if (id === participantId()) return "You";
    const index = details()?.members.findIndex((member) => member.id === memberId) ?? -1;
    return `Teammate ${index + 1 || 1}`;
  };
  const join = async () => {
    const id = channelId();
    if (!id || !details() || loading() || joining() || call) return;
    setError("");
    setJoining(true);
    const next = createGatherCall({
      channelId: id,
      onRoom: (nextRoom, ownId) => {
        if (closed || call !== next) return;
        setRoom(nextRoom);
        setParticipantId(ownId);
        setJoining(false);
      },
      onRemoteStream: (peerId, stream) => {
        if (closed || call !== next) return;
        setStreams((current) => {
          const nextStreams = new Map(current);
          if (stream) nextStreams.set(peerId, stream);
          else nextStreams.delete(peerId);
          return nextStreams;
        });
      },
      onError: (message) => {
        if (!closed && (call === next || call === null)) setError(message);
      },
      onEnded: () => {
        if (closed || call !== next) return;
        call = null;
        stopSpeech();
        setRoom(null);
        setParticipantId(null);
        setJoining(false);
        setMuted(false);
        setAsking(false);
        askNonce = null;
        setStreams(new Map());
        setAudioBlocked(false);
      },
    });
    call = next;
    await next.join();
  };
  const ask = async () => {
    const current = room();
    const ownId = participantId();
    const selected = selectedBot();
    const text = question().trim();
    if (!current || !ownId || !selected || !text || asking()) return;
    const activeCall = call;
    if (!askNonce || askNonce.botId !== selected.id || askNonce.text !== text)
      askNonce = { botId: selected.id, text, value: crypto.randomUUID() };
    setAsking(true);
    setError("");
    try {
      const result = await rpc.gather.ask({
        channelId: current.channelId,
        roomId: current.id,
        participantId: ownId,
        botId: selected.id,
        text,
        clientNonce: askNonce.value,
      });
      if (closed || call !== activeCall || participantId() !== ownId) return;
      setRoom(result.room);
      if (question().trim() === text) setQuestion("");
      askNonce = null;
    } catch {
      if (!closed && call === activeCall && participantId() === ownId)
        setError("Couldn’t ask the bot. Your question is still here.");
    } finally {
      if (!closed && call === activeCall) setAsking(false);
    }
  };
  const readReply = (reply: GatherRoom["replies"][number]) => {
    if (speakingId() === reply.id) {
      stopSpeech();
      return;
    }
    stopSpeech();
    setError("");
    try {
      setSpeakingId(reply.id);
      cancelSpeech = speakLocally(reply.text, stopSpeech, () => {
        stopSpeech();
        setError("Read-aloud is unavailable on this device.");
      });
    } catch {
      stopSpeech();
      setError("Read-aloud is unavailable on this device.");
    }
  };
  const playAudio = () => {
    setAudioBlocked(false);
    for (const audio of audios.values())
      void audio.play().catch(() => {
        if (!closed) setAudioBlocked(true);
      });
  };

  return (
    <section class="gather" aria-label="Gather">
      <header class="gather-heading">
        <h1>Gather</h1>
        <div class="gather-selectors">
          <Show when={teams()?.length}>
            <select
              aria-label="Gather workspace"
              value={teamId() ?? ""}
              disabled={Boolean(participantId()) || joining()}
              onChange={(event) => setTeamId(event.currentTarget.value)}
            >
              <For each={teams() ?? []}>
                {(team) => <option value={team.id}>{team.name}</option>}
              </For>
            </select>
          </Show>
          <Show when={channels()?.length}>
            <select
              aria-label="Gather channel"
              value={channelId() ?? ""}
              disabled={Boolean(participantId()) || joining()}
              onChange={(event) => setChannelId(event.currentTarget.value)}
            >
              <For each={channels() ?? []}>
                {(channel) => <option value={channel.id}>#{channel.name}</option>}
              </For>
            </select>
          </Show>
        </div>
      </header>
      <div class="gather-content">
        <Show when={error()}>
          <p class="gather-error" role="alert">
            {error()}
            <Show when={!participantId() && !joining()}>
              <button
                type="button"
                class="text-btn"
                onClick={() => setAttempt((value) => value + 1)}
              >
                Retry
              </button>
            </Show>
          </p>
        </Show>
        <Show when={teams() === null && !error()}>
          <p class="gather-state" role="status">
            Loading Gather…
          </p>
        </Show>
        <Show when={teams()?.length === 0}>
          <div class="gather-empty">
            <h2>Make a little room</h2>
            <p>Gather brings your workspace together.</p>
            <button type="button" class="btn primary" onClick={props.onTeams}>
              Set up a workspace
            </button>
          </div>
        </Show>
        <Show when={teamId() && channels()?.length === 0}>
          <p class="gather-state">Create a channel to start a Gather.</p>
        </Show>
        <Show when={channelId()}>
          <div class="gather-room">
            <div class="gather-room-mark" aria-hidden="true">
              <svg viewBox="0 0 32 32" aria-hidden="true">
                <path d="M7 15a9 9 0 0 1 18 0M7 14H4v9h6v-9Zm18 0h3v9h-6v-9ZM22 25c-2 3-4 3-7 3" />
              </svg>
            </div>
            <h2>{participantId() ? "You’re here" : "Talk it through"}</h2>
            <p class="gather-room-caption">
              {room()?.participants.length
                ? `${room()!.participants.length} ${room()!.participants.length === 1 ? "person" : "people"} in #${details()?.channel.name ?? ""}`
                : `A shared call for #${details()?.channel.name ?? ""}.`}
            </p>
            <Show when={loading()}>
              <p role="status">Loading room…</p>
            </Show>
            <Show when={(room()?.participants.length ?? 0) > 0}>
              <ul class="gather-people" aria-label="People in Gather">
                <For each={room()?.participants ?? []}>
                  {(person) => (
                    <li
                      class="gather-person"
                      data-self={person.id === participantId() || undefined}
                    >
                      <span class="gather-person-avatar" aria-hidden="true">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <circle cx="12" cy="8" r="3" />
                          <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
                        </svg>
                      </span>
                      <strong>{memberLabel(person.id, person.memberId)}</strong>
                      <span>{person.muted ? "Muted" : "Mic on"}</span>
                    </li>
                  )}
                </For>
                <For each={room()?.bots ?? []}>
                  {(bot) => (
                    <li class="gather-person gather-person-bot">
                      <img
                        class="gather-person-avatar"
                        src={botArt(
                          details()?.bots.find((item) => item.id === bot.botId) ?? {
                            character: "hush",
                          },
                        )}
                        alt=""
                      />
                      <strong>{bot.name}</strong>
                      <span>
                        {bot.status === "running"
                          ? "Thinking…"
                          : bot.status === "failed"
                            ? "Couldn’t answer"
                            : "Here to help"}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <div class="gather-controls">
              <Show
                when={participantId()}
                fallback={
                  <button
                    type="button"
                    class="btn primary"
                    disabled={loading() || !details() || joining()}
                    onClick={() => void join()}
                  >
                    {joining() ? "Joining…" : "Join Gather"}
                  </button>
                }
              >
                <button
                  type="button"
                  class="btn quiet"
                  aria-pressed={muted()}
                  aria-label={muted() ? "Unmute microphone" : "Mute microphone"}
                  onClick={() => {
                    const next = !muted();
                    setMuted(next);
                    call?.setMuted(next);
                  }}
                >
                  {muted() ? "Unmute" : "Mute"}
                </button>
                <button type="button" class="btn gather-leave" onClick={leave}>
                  Leave
                </button>
              </Show>
              <Show when={joining()}>
                <button type="button" class="text-btn" onClick={leave}>
                  Cancel
                </button>
              </Show>
              <Show when={audioBlocked()}>
                <button type="button" class="btn quiet" onClick={playAudio}>
                  Play audio
                </button>
              </Show>
            </div>
          </div>
          <Show when={participantId() && availableBots().length > 0}>
            <form
              class="gather-ask"
              onSubmit={(event) => {
                event.preventDefault();
                void ask();
              }}
            >
              <label for="gather-bot">Bring a bot in</label>
              <select
                id="gather-bot"
                aria-label="Bot to ask"
                value={selectedBot()?.id ?? ""}
                disabled={asking()}
                onChange={(event) => setBotId(event.currentTarget.value)}
              >
                <For each={availableBots()}>
                  {(bot) => <option value={bot.id}>{bot.name}</option>}
                </For>
              </select>
              <textarea
                aria-label="Question for the bot"
                placeholder="Ask something…"
                rows={2}
                maxlength={10_000}
                value={question()}
                onInput={(event) => setQuestion(event.currentTarget.value)}
              />
              <div class="gather-ask-footer">
                <span>Question and answer are shared in this Gather.</span>
                <button
                  type="submit"
                  class="btn primary"
                  disabled={
                    asking() ||
                    !question().trim() ||
                    room()?.bots.some(
                      (bot) => bot.botId === selectedBot()?.id && bot.status === "running",
                    )
                  }
                >
                  {asking() ? "Asking…" : "Ask bot"}
                </button>
              </div>
            </form>
          </Show>
          <For each={room()?.bots.filter((bot) => bot.status === "running" && bot.question) ?? []}>
            {(bot) => (
              <section class="gather-pending" aria-label={`Question for ${bot.name}`}>
                <p>{bot.question}</p>
                <span role="status">{bot.name} is thinking…</span>
              </section>
            )}
          </For>
          <Show when={(room()?.replies.length ?? 0) > 0}>
            <section class="gather-replies" aria-label="Bot answers" aria-live="polite">
              <For each={room()?.replies ?? []}>
                {(reply) => (
                  <article class="gather-reply" aria-label={`${botName(reply.botId)}’s answer`}>
                    <header>
                      <strong>{botName(reply.botId)}</strong>
                      <button type="button" class="text-btn" onClick={() => readReply(reply)}>
                        {speakingId() === reply.id ? "Stop reading" : "Read aloud"}
                      </button>
                    </header>
                    <Show when={reply.question}>
                      <p class="gather-shared-question">{reply.question}</p>
                    </Show>
                    <Markdown source={reply.text} />
                  </article>
                )}
              </For>
            </section>
          </Show>
        </Show>
      </div>
      <For each={[...streams().keys()]}>
        {(id) => {
          let element: HTMLAudioElement | undefined;
          createEffect(() => {
            const stream = streams().get(id);
            if (!element || !stream) return;
            element.srcObject = stream;
            void element.play().catch(() => {
              if (!closed && streams().has(id)) setAudioBlocked(true);
            });
          });
          onCleanup(() => {
            if (element) {
              element.pause();
              element.srcObject = null;
            }
            audios.delete(id);
          });
          return (
            // biome-ignore lint/a11y/useMediaCaption: This is live peer audio; Gather does not transcribe or record it.
            <audio
              hidden
              ref={(audio) => {
                element = audio;
                audios.set(id, audio);
              }}
            />
          );
        }}
      </For>
    </section>
  );
}
