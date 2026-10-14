import type {
  AutopilotScope,
  AutopilotView,
  ConnectionProvider,
  Destination,
} from "@hush/contracts";
import { AI_DISCLOSURE_LINE, NEVER_ON_ITS_OWN } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { AutopilotSheet } from "./AutopilotSheet";
import type { AutopilotRowAction, AutopilotRowLine } from "./lib/autopilot";
import {
  autopilotLive,
  autopilotState,
  blockedLine,
  channelTitle,
  dismissOffer,
  offerDismissed,
  offerText,
  planEnded,
  quietLine,
  rowLine,
  scopesToTurnOn,
} from "./lib/autopilot";
import { rpc } from "./lib/rpc";
import { formatNextRun } from "./lib/schedule-format";
import { effectiveTimeZone } from "./lib/time-zone";
import { ToggleSwitch } from "./ScheduleView";

type AutopilotCardProps = {
  botId: string;
  view: AutopilotView;
  now: Date;
  /** Without a model nothing new is written; queued posts still go out. */
  modelConnected: boolean;
  /** Every destination the bot has, for a blog's name. */
  destinations: readonly Destination[];
  /** The view an owner action returned, or the latest after a conflict. */
  onView: (view: AutopilotView) => void;
  /** Opens Connections: Connect and Reconnect. Without it those rows offer no button. */
  onOpenConnections?: ((provider?: ConnectionProvider) => void) | undefined;
  /** Opens the bot's computer, where a run stopped. */
  onOpenComputer?: (() => void) | undefined;
  /** The existing See plans action. */
  onOpenPlans?: (() => void) | undefined;
};

/** The sheet as opened: which channels, under which title, and whether Turn off shows. */
type SheetRequest = { scopes: AutopilotScope[]; title: string; canTurnOff: boolean };

/** Why the card's last action did not land. */
type CardNote = "failed" | "changed";

const NOTE_COPY: Record<CardNote, string> = {
  failed: "Couldn’t save. Try again.",
  changed: "That changed elsewhere. Showing the latest.",
};

/**
 * The Autopilot card at the top of the Feed (A§2.1): per channel, whether it
 * goes out on its own and within what, with one button for what the row
 * needs next; Pause and Resume for the whole bot; quiet hours and the AI line;
 * and what still needs the owner (no model, a plan that ended, a run stopped
 * on the computer). Publishing details show only for eligible channels;
 * the owner can pause recurring work even without a publishing scope.
 */
export function AutopilotCard(props: AutopilotCardProps) {
  const id = createUniqueId();
  const [busy, setBusy] = createSignal(false);
  const [note, setNote] = createSignal<CardNote | null>(null);
  const [sheet, setSheet] = createSignal<SheetRequest | null>(null);
  // Not now on an offer this session; an earlier one is read from this device's storage.
  const [dismissed, setDismissed] = createSignal<ReadonlySet<AutopilotScope>>(new Set());
  const timeZone = () => effectiveTimeZone();
  const live = () => autopilotLive(props.view);
  const state = () =>
    props.view.settings.workPausedAt
      ? "Paused"
      : (props.view.work?.enabledSchedules ?? 0) > 0
        ? "On"
        : autopilotState(props.view);
  const botPaused = () => props.view.settings.pausedAt !== undefined;
  const workPaused = () => props.view.settings.workPausedAt !== undefined;
  /*
   * Rows, offers and notes are keyed by scope or key, and each reads its words
   * anew: the minute's tick and every read of the view change the words, never
   * the elements, so a focused button keeps its focus.
   */
  const lines = createMemo(
    () =>
      new Map(
        props.view.rows.map((row) => [
          row.scope,
          rowLine(row, {
            now: props.now,
            timeZone: timeZone(),
            live: live(),
            destinations: props.destinations,
          }),
        ]),
      ),
  );
  const scopes = () => props.view.rows.map((row) => row.scope);
  const articles = () => props.view.rows.some((row) => row.scope === "cms_publish");
  const offers = createMemo(
    () =>
      new Map(
        props.view.rows.flatMap((row) => {
          const text = offerText(row);
          const hidden = dismissed().has(row.scope) || offerDismissed(props.botId, row.scope);
          return text && !hidden ? [[row.scope, text] as const] : [];
        }),
      ),
  );
  const blocked = createMemo(
    () =>
      new Map(
        props.view.blocked.flatMap((entry) => {
          const text = blockedLine(entry);
          return text ? [[`${entry.slot}:${entry.at}`, text] as const] : [];
        }),
      ),
  );
  let heading: HTMLHeadingElement | undefined;
  const turnOnScopes = () => scopesToTurnOn(props.view);

  /** Runs one owner action on the view; a stale version re-reads it and says so. */
  const run = async (call: () => Promise<AutopilotView>) => {
    if (busy()) return;
    // A busy card disables the pressed button, which drops focus to the page: it comes back.
    const pressed = document.activeElement;
    setBusy(true);
    setNote(null);
    try {
      props.onView(await call());
    } catch (error) {
      if (error instanceof ORPCError && error.code === "CONFLICT") {
        setNote("changed");
        try {
          props.onView(await rpc.autopilot.get({ botId: props.botId }));
        } catch {
          // The view stays as it was; the note already says it moved.
        }
      } else setNote("failed");
    } finally {
      setBusy(false);
      refocus(pressed);
    }
  };

  /** Focus the card lost on the way: back to what had it, or to the card's heading once that is gone. */
  const refocus = (pressed: Element | null) => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (pressed instanceof HTMLElement && pressed.isConnected && !pressed.matches(":disabled"))
      pressed.focus({ preventScroll: true });
    else heading?.focus({ preventScroll: true });
  };

  const pause = () => run(() => rpc.autopilot.pause({ botId: props.botId }));
  const toggleWork = () =>
    run(() =>
      workPaused()
        ? rpc.autopilot.resume({ botId: props.botId, work: "all" })
        : rpc.autopilot.pause({ botId: props.botId, work: "all" }),
    );
  const resume = (scope?: AutopilotScope) =>
    run(() => rpc.autopilot.resume({ botId: props.botId, ...(scope ? { scope } : {}) }));
  const toggleAi = () =>
    run(() =>
      rpc.autopilot.set({
        botId: props.botId,
        version: props.view.settings.version,
        discloseAi: !props.view.settings.discloseAi,
      }),
    );

  const openSheet = (scopes: AutopilotScope[], change: boolean) => {
    const first = scopes[0];
    if (!first) return;
    setNote(null);
    setSheet({
      scopes,
      title: change ? channelTitle(first) : "Turn on autopilot",
      canTurnOff:
        change &&
        props.view.rows.some(
          (row) => row.scope === first && (row.state === "on" || row.state === "paused"),
        ),
    });
  };

  /** The row's one button, by what it needs next. */
  const rowButton = (line: () => AutopilotRowLine) => (
    <Show
      when={rowAct(line().action, line().scope) ? buttonLabel(line().action, line().scope) : null}
    >
      {(label) => (
        <button
          type="button"
          class="btn quiet"
          disabled={busy()}
          onClick={() => rowAct(line().action, line().scope)?.()}
        >
          {label()}
        </button>
      )}
    </Show>
  );
  const rowAct = (action: AutopilotRowAction | null, scope: AutopilotScope) => {
    switch (action) {
      case "connect":
      case "reconnect":
        return props.onOpenConnections
          ? () => {
              const row = props.view.rows.find((entry) => entry.scope === scope);
              const destination = props.destinations.find(
                (entry) => entry.id === row?.mandate?.destinationId,
              );
              props.onOpenConnections?.(scope === "x_posts" ? "x" : destination?.provider);
            }
          : null;
      case "turn_on":
        return () => openSheet([scope], false);
      case "change":
      case "renew":
      case "allow":
        return () => openSheet([scope], true);
      case "resume":
        return () => void resume(scope);
      default:
        return null;
    }
  };

  return (
    <section class="autopilot-card" aria-labelledby={`${id}-title`} aria-busy={busy()}>
      <header class="autopilot-head">
        <h3 id={`${id}-title`} ref={heading} tabindex={-1}>
          Autopilot
          <Show when={state()}>{(word) => <span class="autopilot-state"> · {word()}</span>}</Show>
        </h3>
        <button type="button" class="btn quiet" disabled={busy()} onClick={() => void toggleWork()}>
          {workPaused() ? "Resume all work" : "Pause all work"}
        </button>
      </header>
      <Show when={(props.view.work?.enabledSchedules ?? 0) > 0 && !workPaused()}>
        <p class="autopilot-intro">
          Preparing on schedule
          <Show when={props.view.work?.nextRunAt}>
            {(at) => (
              <>
                {" "}
                · Next{" "}
                {formatNextRun(new Date(at()), {
                  timeZone: props.view.settings.timeZone,
                  now: props.now,
                })}
              </>
            )}
          </Show>
          .
          <Show when={!live()}>
            {" "}
            Publishing stays off until you allow a destination and limits.
          </Show>
        </p>
      </Show>
      <Show when={workPaused()}>
        <p class="autopilot-banner">
          Scheduled work and automatic publishing are paused. In-flight actions may finish.
        </p>
      </Show>
      <div class="autopilot-publishing-control">
        {/* Publishing can stay paused when other work resumes. */}
        <Show when={botPaused() || live()}>
          <button
            type="button"
            class="btn quiet"
            disabled={busy() || workPaused()}
            onClick={() => void (botPaused() ? resume() : pause())}
          >
            {botPaused() ? "Resume publishing" : "Pause publishing"}
          </button>
        </Show>
      </div>
      <Show when={botPaused()}>
        <p class="autopilot-banner">
          {workPaused()
            ? "Resume all work first."
            : "Publishing paused. Nothing goes out on its own."}
        </p>
      </Show>
      <Show when={!live() && props.view.rows.length > 0}>
        <p class="autopilot-intro">
          Posts go out on their own within your limits. Each waits in Going out first, so you can
          stop it.
        </p>
      </Show>
      <ul class="autopilot-rows">
        <For each={scopes()}>
          {(scope) => (
            <Show when={lines().get(scope)}>
              {(line) => (
                <li class="autopilot-row" data-scope={scope}>
                  <span class="autopilot-row-name">{line().name}</span>
                  <span class="autopilot-row-text">{line().text}</span>
                  {rowButton(line)}
                </li>
              )}
            </Show>
          )}
        </For>
      </ul>
      <Show when={live()}>
        <div class="autopilot-quiet">
          <span>{quietLine(props.view, timeZone())}</span>
          <Show when={articles()}>
            <span class="autopilot-sep" aria-hidden="true">
              ·
            </span>
            <label class="autopilot-ai" for={`${id}-ai`}>
              <span>Articles end with “{AI_DISCLOSURE_LINE}”</span>
              <ToggleSwitch
                id={`${id}-ai`}
                checked={props.view.settings.discloseAi}
                disabled={busy()}
                onChange={() => void toggleAi()}
              />
            </label>
          </Show>
        </div>
      </Show>
      <Show when={!live() && props.view.rows.length > 0}>
        <p class="autopilot-aside">LinkedIn, Reddit and Hacker News always wait for you.</p>
        <p class="autopilot-aside">Never on its own: {NEVER_ON_ITS_OWN}.</p>
        <Show when={turnOnScopes().length > 0}>
          <div class="autopilot-turn-on">
            <button
              type="button"
              class="btn"
              disabled={busy()}
              onClick={() => openSheet(turnOnScopes(), false)}
            >
              Turn on
            </button>
          </div>
        </Show>
      </Show>
      <For each={[...offers().keys()]}>
        {(scope) => (
          <div class="autopilot-offer">
            <p>{offers().get(scope)}</p>
            <button
              type="button"
              class="btn quiet"
              disabled={busy()}
              onClick={() => openSheet([scope], false)}
            >
              Turn on
            </button>
            <button
              type="button"
              class="text-btn"
              onClick={() => {
                dismissOffer(props.botId, scope);
                setDismissed((current) => new Set([...current, scope]));
                // The offer is gone with the button that had focus: the card keeps it.
                heading?.focus({ preventScroll: true });
              }}
            >
              Not now
            </button>
          </div>
        )}
      </For>
      <Show when={!props.modelConnected || planEnded(props.view) || blocked().size > 0 || note()}>
        <ul class="autopilot-notes">
          <Show when={!props.modelConnected}>
            <li>
              {workPaused() || botPaused()
                ? "No model is connected. Publishing is paused."
                : "No model is connected, so nothing new is written. Queued posts still go out."}
            </li>
          </Show>
          <Show when={planEnded(props.view)}>
            <li>
              <span>Runs are paused: your plan ended.</span>
              <Show when={props.onOpenPlans}>
                {(open) => (
                  <button type="button" class="text-btn" onClick={() => open()()}>
                    See plans
                  </button>
                )}
              </Show>
            </li>
          </Show>
          <For each={[...blocked().keys()]}>
            {(key) => (
              <li>
                <span>{blocked().get(key)}</span>
                <Show when={props.onOpenComputer}>
                  {(open) => (
                    <button type="button" class="text-btn" onClick={() => open()()}>
                      Open computer
                    </button>
                  )}
                </Show>
              </li>
            )}
          </For>
          <Show when={note()}>
            {(which) => (
              <li class="autopilot-note-failure" role="alert">
                {NOTE_COPY[which()]}
              </li>
            )}
          </Show>
        </ul>
      </Show>
      <Show when={sheet()}>
        {(request) => (
          <AutopilotSheet
            botId={props.botId}
            view={props.view}
            scopes={request().scopes}
            title={request().title}
            canTurnOff={request().canTurnOff}
            now={props.now}
            timeZone={timeZone()}
            onView={props.onView}
            onClose={() => {
              setSheet(null);
              // An Allow can take away the button that opened the sheet (Turn on): the card keeps focus.
              refocus(null);
            }}
          />
        )}
      </Show>
    </section>
  );
}

/** The words on a row's one button. */
function buttonLabel(action: AutopilotRowAction | null, scope: AutopilotScope): string | null {
  switch (action) {
    case "connect":
      return "Connect";
    case "turn_on":
      return "Turn on";
    case "change":
      return "Change";
    case "renew":
      return "Renew";
    case "resume":
      return "Resume";
    case "reconnect":
      return scope === "x_posts" ? "Reconnect X" : "Reconnect blog";
    case "allow":
      return "Allow";
    default:
      return null;
  }
}
