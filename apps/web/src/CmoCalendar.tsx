import { marketingNeedLabel } from "@hush/contracts";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { ItemMark } from "./CmoPreview";
import type { CalendarEntry, CalendarItem } from "./lib/cmo-calendar";
import {
  addDays,
  CALENDAR_WEEKS_AHEAD,
  CALENDAR_WEEKS_BACK,
  calendarEntries,
  dayLabel,
  dayName,
  dayOf,
  timeLabel,
  unplacedCount,
  weekDays,
  weekRangeLabel,
  weekStart,
} from "./lib/cmo-calendar";
import type { CmoSpaceData } from "./lib/cmo-space-data";
import type { CmoView } from "./lib/cmo-space-view";
import { receiptBadge } from "./lib/feed";
import { effectiveTimeZone } from "./lib/time-zone";
import { LoadFailure, LoadingState } from "./SpacesParts";

export type CmoCalendarProps = {
  data: CmoSpaceData;
  /** The entry open in the item pane, by key. */
  selected: string | null;
  onOpen: (key: string) => void;
  /** Without a model nothing new is written, so no run is shown as if it would. */
  modelConnected: boolean;
  /** Switches the Space to another marketing view: `{n} need you` opens the Library's Needs you. */
  onView?: ((view: CmoView) => void) | undefined;
};

/**
 * The CMO Space's Calendar: one week at a time, Monday first, in the
 * reader's zone. What went out sits when it went out, with whether it is
 * still up; what is going out sits when it goes; what waits on the owner
 * sits at the time it carries; the slot runs ahead sit muted between them.
 * It reaches from last week to two weeks ahead, the span the ledger and the
 * runs it holds cover. What waits with no time (or one past that span)
 * counts in `{n} need you`, which opens the Library's Needs you. Below
 * 760px of width the week becomes an agenda of the days that hold anything,
 * and today.
 */
export function CmoCalendar(props: CmoCalendarProps) {
  const headingId = createUniqueId();
  const timeZone = () => effectiveTimeZone();
  const now = () => props.data.now();
  const [offset, setOffset] = createSignal(0);
  const today = () => dayOf(now(), timeZone());
  const start = createMemo(() => addDays(weekStart(now(), timeZone()), offset() * 7));
  const days = createMemo(() => weekDays(start()));
  const range = createMemo(() => weekRangeLabel(start(), { now: now(), timeZone: timeZone() }));
  const space = () => props.data.space();
  /** Runs show only while one would happen: a model is connected and the plan hasn't ended. */
  const blocked = () => space()?.runsBlocked === "needs_plan";
  const runs = () => (props.modelConnected && !blocked() ? (space()?.runs ?? []) : []);
  const entries = createMemo(() => {
    const feed = props.data.feed();
    return feed ? calendarEntries(feed, runs(), { now: now(), timeZone: timeZone() }) : [];
  });
  const byDay = createMemo(() => {
    const map = new Map<string, CalendarEntry[]>();
    for (const entry of entries()) {
      const list = map.get(entry.day);
      if (list) list.push(entry);
      else map.set(entry.day, [entry]);
    }
    return map;
  });
  const empty = () => days().every((day) => !byDay().has(day));
  const waiting = createMemo(() => {
    const feed = props.data.feed();
    return feed ? unplacedCount(feed, { now: now(), timeZone: timeZone() }) : 0;
  });
  const loading = () =>
    props.data.state() === "loading" ||
    (props.data.state() === "ready" && props.data.spaceState() === "loading");

  let heading: HTMLHeadingElement | undefined;
  let previous: HTMLButtonElement | undefined;
  let next: HTMLButtonElement | undefined;
  /** Moves a week; at either end, focus goes to the way back, since the pressed button disables. */
  const step = (by: -1 | 1) => {
    const target = Math.min(CALENDAR_WEEKS_AHEAD, Math.max(-CALENDAR_WEEKS_BACK, offset() + by));
    setOffset(target);
    if (target === CALENDAR_WEEKS_AHEAD) previous?.focus();
    if (target === -CALENDAR_WEEKS_BACK) next?.focus();
  };
  const toToday = () => {
    setOffset(0);
    heading?.focus();
  };
  const openNeeds = () => {
    props.data.setFilter({ status: "needs", channel: "all" });
    props.onView?.("library");
  };

  return (
    <div class="cmo-calendar">
      <Switch>
        <Match when={props.data.state() === "failed"}>
          <LoadFailure copy="Couldn’t load the calendar." onRetry={() => props.data.reload()} />
        </Match>
        <Match when={loading()}>
          <LoadingState copy="Loading the calendar…" />
        </Match>
        <Match when={true}>
          <div class="cmo-calendar-head">
            <div class="cmo-calendar-nav">
              <button
                ref={previous}
                type="button"
                class="spaces-icon-btn"
                aria-label="Previous week"
                disabled={offset() <= -CALENDAR_WEEKS_BACK}
                onClick={() => step(-1)}
              >
                <StepGlyph direction="back" />
              </button>
              <button
                ref={next}
                type="button"
                class="spaces-icon-btn"
                aria-label="Next week"
                disabled={offset() >= CALENDAR_WEEKS_AHEAD}
                onClick={() => step(1)}
              >
                <StepGlyph direction="forward" />
              </button>
            </div>
            <h2 ref={heading} id={headingId} class="cmo-calendar-range" tabindex="-1">
              {range()}
            </h2>
            <Show when={offset() !== 0}>
              <button type="button" class="btn quiet cmo-calendar-today" onClick={toToday}>
                Today
              </button>
            </Show>
            <Show when={waiting() > 0}>
              <Show
                when={props.onView}
                fallback={<span class="cmo-calendar-needs">{needYou(waiting())}</span>}
              >
                <button type="button" class="text-btn cmo-calendar-needs" onClick={openNeeds}>
                  {needYou(waiting())}
                </button>
              </Show>
            </Show>
          </div>
          <Show when={!props.modelConnected}>
            <p class="spaces-notice" role="status">
              No model connected.
            </p>
          </Show>
          <Show when={blocked()}>
            <p class="spaces-notice" role="status">
              Needs a plan
            </p>
          </Show>
          <Show when={empty()}>
            <p class="cmo-week-empty">Nothing this week.</p>
          </Show>
          <ol class="cmo-week" aria-labelledby={headingId} data-empty={empty() || undefined}>
            <For each={days()}>
              {(day) => {
                const shown = () => byDay().get(day) ?? [];
                return (
                  <li
                    class="cmo-day"
                    data-today={day === today() || undefined}
                    data-empty={shown().length === 0 || undefined}
                  >
                    <h3 class="cmo-day-name">
                      <span aria-hidden="true">{dayLabel(day)}</span>
                      <span class="sr-only">
                        {dayName(day)}
                        {day === today() ? ", today" : ""}
                      </span>
                    </h3>
                    <Show when={shown().length > 0}>
                      <ol class="cmo-day-entries">
                        <For each={shown()}>
                          {(entry) => (
                            <Show
                              when={entry.kind === "item" ? entry : null}
                              fallback={<RunRow entry={entry} timeZone={timeZone()} />}
                            >
                              {(item) => (
                                <ItemEntry
                                  entry={item()}
                                  now={now()}
                                  timeZone={timeZone()}
                                  selected={props.selected === item().key}
                                  onOpen={props.onOpen}
                                />
                              )}
                            </Show>
                          )}
                        </For>
                      </ol>
                    </Show>
                  </li>
                );
              }}
            </For>
          </ol>
        </Match>
      </Switch>
    </div>
  );
}

/** "3 need you", "1 needs you". */
const needYou = (count: number) => `${count} ${count === 1 ? "needs" : "need"} you`;

/**
 * A ledger row on its day: its mark, its time, its title and, once it went
 * out, whether it is still up. Its state is its fill and its edge (dashed
 * while going out, solid while it waits on the owner); one that failed or
 * was removed also says so under its title, so it never rests on its red
 * alone. A screen reader hears the status word every other view of the
 * ledger shows, any hold, and whether it is still up, after the title.
 */
function ItemEntry(props: {
  entry: CalendarItem;
  now: Date;
  timeZone: string;
  selected: boolean;
  onOpen: (key: string) => void;
}) {
  const item = () => props.entry.item;
  const check = () => {
    if (props.entry.state !== "shipped") return null;
    const last = item().checks.at(-1)?.state;
    return last === "live" || last === "removed" ? last : null;
  };
  /** The status word shown under the title, for a row that failed or came down. */
  const flag = () =>
    item().status === "failed" || item().status === "removed"
      ? receiptBadge(item(), { now: props.now, timeZone: props.timeZone })
      : null;
  const status = () => {
    const word = receiptBadge(item(), { now: props.now, timeZone: props.timeZone });
    const code = item().status === "proposed" ? item().needs : undefined;
    const chip = code ? marketingNeedLabel(code) : null;
    const up = check() === "live" ? "Live" : check() === "removed" ? "Removed" : null;
    return [word, chip, up].filter(Boolean).join(" · ");
  };
  return (
    <li
      class="cmo-entry"
      data-state={props.entry.state}
      data-status={item().takenDownAt ? "taken_down" : item().status}
    >
      <button
        type="button"
        class="cmo-card-open cmo-entry-open"
        data-item={props.entry.key}
        aria-current={props.selected ? "true" : undefined}
        onClick={() => props.onOpen(props.entry.key)}
      >
        <span class="cmo-entry-head">
          <ItemMark item={item()} />
          <time datetime={props.entry.at}>
            {timeLabel(props.entry.at, { timeZone: props.timeZone })}
          </time>
          <Show when={flag() ? null : check()}>
            {(state) => <span class="cmo-entry-dot" data-check={state()} aria-hidden="true" />}
          </Show>
        </span>
        <span class="cmo-entry-title">{item().title}</span>
        <Show when={flag()}>
          {(word) => (
            <span class="cmo-entry-flag" aria-hidden="true">
              {word()}
            </span>
          )}
        </Show>
        <Show when={status()}>{(text) => <span class="sr-only">, {text()}</span>}</Show>
      </button>
    </li>
  );
}

/** A slot run ahead: muted, its time and its name. */
function RunRow(props: { entry: CalendarEntry; timeZone: string }) {
  const name = () => (props.entry.kind === "run" ? props.entry.run.name : "");
  return (
    <li class="cmo-run">
      <time datetime={props.entry.at}>
        {timeLabel(props.entry.at, { timeZone: props.timeZone })}
      </time>{" "}
      <span>{name()} run</span>
    </li>
  );
}

function StepGlyph(props: { direction: "back" | "forward" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={props.direction === "back" ? "m14.5 6-6 6 6 6" : "m9.5 6 6 6-6 6"} />
    </svg>
  );
}
