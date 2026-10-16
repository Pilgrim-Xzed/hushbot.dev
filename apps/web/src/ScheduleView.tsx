import type { Bot, ModelOption, Schedule, ScheduleDay, ScheduleEffort } from "@hush/contracts";
import {
  findCmoSlot,
  SCHEDULE_DAYS,
  SCHEDULE_EFFORTS,
  SCHEDULE_INSTRUCTION_MAX_LENGTH,
  SCHEDULE_OPTION_DEFAULTS,
  SCHEDULES_PER_BOT_MAX,
  TimeOfDaySchema,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { rpc } from "./lib/rpc";
import type { Repeat } from "./lib/schedule-format";
import {
  DAY_NAMES,
  daysFor,
  nextRunLabel,
  outcomeLabel,
  REPEAT_NAMES,
  REPEATS,
  recurrenceLabel,
  repeatOf,
  sortDays,
  zoneLabel,
} from "./lib/schedule-format";
import { createModalDialog, Keyed } from "./lib/solid";
import { subscriptionRefusal } from "./lib/subscription";
import { effectiveTimeZone } from "./lib/time-zone";

type ScheduleViewProps = {
  bot: Bot;
  /** Every bot needs an active subscription to enable or create tasks. */
  locked: boolean;
  /** The models the owner may pick for a task, default first; empty hides the choice. */
  models?: readonly ModelOption[];
  onPlans: () => void;
  onCount: (count: number) => void;
};

const REPEAT_OPTIONS = REPEATS.map((repeat) => [repeat, REPEAT_NAMES[repeat]] as const);
const DAY_OPTIONS = SCHEDULE_DAYS.map((day) => [day, DAY_NAMES[day].name] as const);
const EFFORT_NAMES: Record<ScheduleEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};
const EFFORT_OPTIONS = SCHEDULE_EFFORTS.map((effort) => [effort, EFFORT_NAMES[effort]] as const);

const GATE_COPY = "Subscribe to run schedules.";
const LIMIT_COPY = `A bot can have ${SCHEDULES_PER_BOT_MAX} tasks.`;
/** The model choice's first row: the server's default. */
const DEFAULT_MODEL = "";

/** What a Run now press came to: a run started, or the bot was busy. */
type RunNowOutcome = "started" | "busy";

/** The bot's recurring tasks. Instructions are user content: shown here, never logged. */
export function ScheduleView(props: ScheduleViewProps) {
  const headingId = createUniqueId();
  let heading: HTMLHeadingElement | undefined;
  let newButton: HTMLButtonElement | undefined;
  // Null while loading; the count is never reported until the list is known.
  const [schedules, setSchedules] = createSignal<Schedule[] | null>(null);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [editing, setEditing] = createSignal<Schedule | "new" | null>(null);
  // A plan refusal (402) shows the gate even when the plan looked live here.
  const [refused, setRefused] = createSignal(false);
  const [pending, setPending] = createSignal<ReadonlySet<string>>(new Set());
  const [rowFailed, setRowFailed] = createSignal<string | null>(null);
  const [ran, setRan] = createSignal<Readonly<Record<string, RunNowOutcome>>>({});
  let opener: Element | null = null;
  let wasEditing = false;

  // attempt re-runs the effect to retry a failed load
  createEffect(
    on([() => props.bot.id, attempt], ([botId]) => {
      let cancelled = false;
      setLoadFailed(false);
      rpc.schedules
        .list({ botId })
        .then(({ schedules: loaded }) => {
          if (!cancelled) setSchedules(loaded);
        })
        .catch(() => {
          if (!cancelled) setLoadFailed(true);
        });
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  const count = createMemo(() => schedules()?.length ?? null);
  createEffect(
    on(count, (value) => {
      if (value !== null) props.onCount(value);
    }),
  );

  // A closed dialog hands focus back to whatever opened it; when that is gone (a deleted
  // row) or disabled, New task or the heading takes it.
  createEffect(
    on(editing, (value) => {
      if (value !== null) {
        wasEditing = true;
        return;
      }
      if (!wasEditing) return;
      wasEditing = false;
      const previous = opener;
      opener = null;
      if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) {
        previous.focus();
        if (document.activeElement === previous) return;
      }
      if (newButton && !newButton.disabled) newButton.focus();
      else heading?.focus();
    }),
  );

  const open = (target: Schedule | "new") => {
    opener = document.activeElement;
    setRowFailed(null);
    setEditing(target);
  };

  const replace = (saved: Schedule) =>
    setSchedules((current) =>
      current ? current.map((schedule) => (schedule.id === saved.id ? saved : schedule)) : current,
    );

  const toggle = async (schedule: Schedule) => {
    if (props.locked && !schedule.enabled) return;
    setRowFailed(null);
    setPending((current) => new Set(current).add(schedule.id));
    try {
      const { schedule: saved } = await rpc.schedules.update({
        botId: props.bot.id,
        scheduleId: schedule.id,
        enabled: !schedule.enabled,
      });
      replace(saved);
      if (saved.enabled) setRefused(false);
    } catch (error) {
      if (subscriptionRefusal(error)) setRefused(true);
      else setRowFailed(schedule.id);
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(schedule.id);
        return next;
      });
    }
  };

  // Fires the task now; a busy bot says so on the row instead of queueing.
  const runNow = async (schedule: Schedule) => {
    if (props.locked) return;
    setRowFailed(null);
    setRan((current) => {
      const { [schedule.id]: _, ...rest } = current;
      return rest;
    });
    setPending((current) => new Set(current).add(schedule.id));
    try {
      const { runId } = await rpc.schedules.runNow({
        botId: props.bot.id,
        scheduleId: schedule.id,
      });
      setRan((current) => ({ ...current, [schedule.id]: runId ? "started" : "busy" }));
      setRefused(false);
    } catch (error) {
      if (subscriptionRefusal(error)) setRefused(true);
      else setRowFailed(schedule.id);
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(schedule.id);
        return next;
      });
    }
  };

  const gated = () => props.locked || refused();
  const full = () => {
    const value = count();
    return value !== null && value >= SCHEDULES_PER_BOT_MAX;
  };
  const activeCount = () => schedules()?.filter((schedule) => schedule.enabled).length;
  // Re-read whenever the list changes, as a render did.
  const now = createMemo(on(schedules, () => new Date()));
  // Rows are keyed by id, so an edited or toggled task keeps its row (and the focus on it).
  const ids = createMemo(() => schedules()?.map((schedule) => schedule.id));
  const byId = (id: string) => schedules()?.find((schedule) => schedule.id === id);
  const editingSchedule = () => {
    const value = editing();
    return value === "new" ? null : value;
  };

  return (
    <section class="schedule-view" aria-labelledby={headingId}>
      <header class="schedule-head">
        <div class="schedule-heading">
          <h2 id={headingId} ref={heading} tabindex={-1}>
            Schedule
          </h2>
          <Show when={count() !== null && (count() ?? 0) > 0}>
            <span class="schedule-summary">{activeCount()} active</span>
          </Show>
        </div>
        <button
          ref={newButton}
          type="button"
          class="btn schedule-new"
          disabled={schedules() === null || props.locked || full()}
          onClick={() => open("new")}
        >
          <PlusGlyph />
          New task
        </button>
      </header>
      <div class="schedule-body">
        <div class="schedule-content">
          <Switch>
            <Match when={gated()}>
              <p class="schedule-note">
                {GATE_COPY}
                <button type="button" class="text-btn" onClick={() => props.onPlans()}>
                  See plans
                </button>
              </p>
            </Match>
            <Match when={full()}>
              <p class="schedule-note">{LIMIT_COPY}</p>
            </Match>
          </Switch>
          <Switch>
            <Match when={loadFailed()}>
              <div class="schedule-load-error" role="alert">
                <p>Couldn’t load tasks.</p>
                <button
                  type="button"
                  class="btn quiet"
                  onClick={() => setAttempt((current) => current + 1)}
                >
                  Try again
                </button>
              </div>
            </Match>
            <Match when={schedules() === null}>
              <p class="schedule-loading" role="status">
                Loading tasks…
              </p>
            </Match>
            <Match when={schedules()?.length === 0}>
              <div class="schedule-empty">
                <ClockGlyph />
                <div>
                  <p>No tasks yet.</p>
                  <span>Give your bot a routine.</span>
                </div>
              </div>
            </Match>
            <Match when={ids()}>
              {(ids) => (
                <table class="schedule-table">
                  <thead>
                    <tr>
                      <th scope="col">Task</th>
                      <th scope="col" class="schedule-col-repeat">
                        Repeat
                      </th>
                      <th scope="col">Next run</th>
                      <td class="schedule-col-switch" />
                    </tr>
                  </thead>
                  <tbody>
                    <For each={ids()}>
                      {(id) => (
                        <Show when={byId(id)}>
                          {(schedule) => (
                            <ScheduleRow
                              schedule={schedule()}
                              now={now()}
                              busy={pending().has(id)}
                              failed={rowFailed() === id}
                              ran={ran()[id] ?? null}
                              // Turning a task off never needs a plan; turning one on does.
                              canEnable={!props.locked}
                              onOpen={() => open(schedule())}
                              onToggle={() => void toggle(schedule())}
                              onRunNow={() => void runNow(schedule())}
                            />
                          )}
                        </Show>
                      )}
                    </For>
                  </tbody>
                </table>
              )}
            </Match>
          </Switch>
        </div>
      </div>
      <Show when={editing()}>
        {(editing) => (
          <Keyed
            by={() => {
              const value = editing();
              return value === "new" ? "new" : value.id;
            }}
          >
            {() => (
              <TaskDialog
                bot={props.bot}
                schedule={editingSchedule()}
                locked={props.locked}
                gated={gated()}
                models={props.models ?? []}
                onSaved={(saved, created) => {
                  if (created) setSchedules((current) => [...(current ?? []), saved]);
                  else replace(saved);
                  if (saved.enabled) setRefused(false);
                  setEditing(null);
                }}
                onDeleted={(id) => {
                  setSchedules((current) =>
                    current ? current.filter((schedule) => schedule.id !== id) : current,
                  );
                  setEditing(null);
                }}
                onRefused={() => setRefused(true)}
                onPlans={() => {
                  // A modal left open under the plans page would keep it inert.
                  setEditing(null);
                  props.onPlans();
                }}
                onCancel={() => setEditing(null)}
              />
            )}
          </Keyed>
        )}
      </Show>
    </section>
  );
}

type ScheduleRowProps = {
  schedule: Schedule;
  now: Date;
  busy: boolean;
  failed: boolean;
  /** What the last Run now press came to, until the row changes again. */
  ran: RunNowOutcome | null;
  canEnable: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onRunNow: () => void;
};

function ScheduleRow(props: ScheduleRowProps) {
  const id = createUniqueId();
  const repeat = createMemo(() => recurrenceLabel(props.schedule));
  const next = createMemo(() => nextRunLabel(props.schedule, { now: props.now }));
  const outcome = createMemo(() => outcomeLabel(props.schedule.lastOutcome, props.schedule.slot));
  // A template-owned slot: the CMO's own daily task, named after its slot.
  const slot = () => (props.schedule.slot ? findCmoSlot(props.schedule.slot) : null);
  return (
    <tr class="schedule-row" data-off={props.schedule.enabled ? undefined : ""}>
      <td class="schedule-cell-task">
        {/* The button stretches over the whole row; the switch sits above it. */}
        <Show when={props.schedule.slot}>
          <span id={`${id}-slot`} class="schedule-slot-badge">
            CMO{slot() ? ` · ${slot()?.name}` : ""}
          </span>
        </Show>
        <button
          type="button"
          class="schedule-row-open"
          aria-describedby={`${props.schedule.slot ? `${id}-slot ` : ""}${id}-repeat ${id}-next`}
          onClick={() => props.onOpen()}
        >
          <span class="schedule-row-text">{props.schedule.instruction}</span>
        </button>
        {/* Narrow stages drop the Repeat column and show it here; the cell still describes. */}
        <span class="schedule-row-sub" aria-hidden="true">
          {repeat()}
        </span>
        <Show when={props.failed}>
          <p class="schedule-row-error" role="alert">
            Something went wrong.
          </p>
        </Show>
      </td>
      <td id={`${id}-repeat`} class="schedule-cell-repeat">
        {repeat()}
      </td>
      <td id={`${id}-next`} class="schedule-cell-next">
        <span class="schedule-next-value">{next() ?? "—"}</span>{" "}
        <Show when={outcome()}>
          <span class="schedule-row-outcome">{outcome()}</span>
        </Show>
        <Show when={props.ran}>
          {(ran) => (
            <span class="schedule-row-ran" role="status">
              {ran() === "started" ? "Started" : "Busy"}
            </span>
          )}
        </Show>
      </td>
      <td class="schedule-cell-switch">
        <button
          type="button"
          class="icon-btn schedule-run-now"
          aria-label="Run now"
          title="Run now"
          disabled={props.busy || !props.canEnable}
          onClick={() => props.onRunNow()}
        >
          <PlayGlyph />
        </button>
        <ToggleSwitch
          label="Run this task"
          checked={props.schedule.enabled}
          disabled={props.busy || (!props.schedule.enabled && !props.canEnable)}
          onChange={() => props.onToggle()}
        />
      </td>
    </tr>
  );
}

type TaskDialogProps = {
  bot: Bot;
  /** Null for a new task. */
  schedule: Schedule | null;
  locked: boolean;
  /** The plan gate, or a plan refusal already seen here. */
  gated: boolean;
  models: readonly ModelOption[];
  onSaved: (schedule: Schedule, created: boolean) => void;
  onDeleted: (scheduleId: string) => void;
  onRefused: () => void;
  onPlans: () => void;
  onCancel: () => void;
};

function TaskDialog(props: TaskDialogProps) {
  const id = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  let input: HTMLTextAreaElement | undefined;
  let deleteOpen: HTMLButtonElement | undefined;
  let confirmCancel: HTMLButtonElement | undefined;
  let wasConfirming = false;
  // The task this dialog opened on; a new key remounts it, so these are read once.
  const schedule = props.schedule;
  // A browser slot's text holds the platforms its owner approved: a new plan changes it, not this dialog.
  const fixedText = Boolean(schedule?.slot && findCmoSlot(schedule.slot)?.browserExecution);
  const [instruction, setInstruction] = createSignal(schedule?.instruction ?? "");
  const [repeat, setRepeat] = createSignal<Repeat>(schedule ? repeatOf(schedule.days) : "daily");
  const [day, setDay] = createSignal<ScheduleDay>(
    (schedule && sortDays(schedule.days)[0]) || "mon",
  );
  const [custom, setCustom] = createSignal<ScheduleDay[]>(schedule ? sortDays(schedule.days) : []);
  const [time, setTime] = createSignal(schedule?.time ?? "09:00");
  // The owner's zone (a Settings choice, else this device's); it travels only with the saved task.
  const timeZone = effectiveTimeZone();
  const zone = zoneLabel(timeZone);
  const options = schedule ?? SCHEDULE_OPTION_DEFAULTS;
  const [useComputer, setUseComputer] = createSignal(options.useComputer);
  const [freshStart, setFreshStart] = createSignal(options.freshStart);
  const [effort, setEffort] = createSignal<ScheduleEffort>(options.effort);
  // The task's own model, or the server's default; a model the server no longer lists reads as default.
  const listedModel = (id: string | undefined) =>
    id && props.models.some((model) => model.id === id) ? id : DEFAULT_MODEL;
  const [model, setModel] = createSignal(listedModel(schedule?.model));
  const modelOptions = createMemo(() => [
    [DEFAULT_MODEL, "Default"] as const,
    ...props.models.map((option) => [option.id, option.name] as const),
  ]);
  // Closed for a new task; open when an edited task strays from the defaults.
  const [advanced, setAdvanced] = createSignal(
    options.useComputer !== SCHEDULE_OPTION_DEFAULTS.useComputer ||
      options.freshStart !== SCHEDULE_OPTION_DEFAULTS.freshStart ||
      options.effort !== SCHEDULE_OPTION_DEFAULTS.effort ||
      model() !== DEFAULT_MODEL,
  );
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal<"limit" | "failed" | null>(null);
  const [confirming, setConfirming] = createSignal(false);

  // Native modal dialogs contain focus and make the view behind them inert. The owner
  // restores focus (to the row, or New task when that row is gone), not the dialog.
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => {
      // The browser may close it on its own (a repeated Escape); follow along.
      if (dialog && !dialog.hasAttribute("open")) {
        props.onCancel();
        return;
      }
      // Escape steps back out of the confirmation before it closes the dialog.
      if (busy()) return;
      if (confirming()) setConfirming(false);
      else props.onCancel();
    },
    initialFocus: () => input,
    restoreFocus: false,
  });

  // The confirmation takes focus on its safe choice and gives it back to Delete task.
  createEffect(
    on(confirming, (value) => {
      if (value) {
        wasConfirming = true;
        confirmCancel?.focus();
      } else if (wasConfirming) {
        wasConfirming = false;
        deleteOpen?.focus();
      }
    }),
  );

  const days = createMemo(() => daysFor(repeat(), { day: day(), custom: custom() }));
  const text = () => instruction().trim();
  // A new task starts on, and an edited one keeps its state: on needs a plan.
  const needsPlan = schedule?.enabled ?? true;
  const validTime = () => TimeOfDaySchema.safeParse(time()).success;
  const canSave = () =>
    !busy() &&
    text().length > 0 &&
    text().length <= SCHEDULE_INSTRUCTION_MAX_LENGTH &&
    days().length > 0 &&
    validTime() &&
    !(props.locked && needsPlan);
  const timing = () =>
    days().length > 0 && validTime()
      ? recurrenceLabel({ days: days(), time: time() })
      : "Choose days and a time";

  const chooseRepeat = (next: Repeat) => {
    // Weekly and Custom start from the days the previous choice stood for.
    const current = days();
    if (next === "custom") setCustom(current);
    if (next === "weekly" && repeat() !== "weekly") setDay(current[0] ?? day());
    setRepeat(next);
    setFailure(null);
  };

  const toggleDay = (picked: ScheduleDay) => {
    setCustom((current) =>
      current.includes(picked)
        ? current.filter((other) => other !== picked)
        : sortDays([...current, picked]),
    );
    setFailure(null);
  };

  const save = async (event: Event) => {
    event.preventDefault();
    if (!canSave()) return;
    setBusy(true);
    setFailure(null);
    const fields = {
      instruction: text(),
      days: days(),
      time: time(),
      timeZone,
      useComputer: useComputer(),
      freshStart: freshStart(),
      effort: effort(),
    };
    // The model travels only when chosen (or, on an edit, cleared): the default stays the server's.
    const picked = model();
    try {
      if (schedule) {
        const { instruction: edited, ...rest } = fields;
        const { schedule: saved } = await rpc.schedules.update({
          botId: props.bot.id,
          scheduleId: schedule.id,
          ...(fixedText ? {} : { instruction: edited }),
          ...rest,
          ...(picked !== listedModel(schedule.model) ? { model: picked || null } : {}),
        });
        props.onSaved(saved, false);
      } else {
        const { schedule: saved } = await rpc.schedules.create({
          botId: props.bot.id,
          ...fields,
          ...(picked ? { model: picked } : {}),
        });
        props.onSaved(saved, true);
      }
    } catch (error) {
      if (subscriptionRefusal(error)) props.onRefused();
      else setFailure(isScheduleLimit(error) ? "limit" : "failed");
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!schedule) return;
    setBusy(true);
    setFailure(null);
    try {
      await rpc.schedules.delete({ botId: props.bot.id, scheduleId: schedule.id });
      props.onDeleted(schedule.id);
    } catch {
      // Together, so Delete task is enabled again by the time it takes focus back.
      batch(() => {
        setConfirming(false);
        setFailure("failed");
        setBusy(false);
      });
    }
  };

  return (
    <dialog ref={dialog} class="schedule-dialog" aria-labelledby={`${id}-title`}>
      <form class="schedule-dialog-form" aria-busy={busy()} onSubmit={(event) => void save(event)}>
        <header class="schedule-dialog-head">
          <h2 id={`${id}-title`}>{schedule ? "Edit task" : "Schedule a task"}</h2>
          <button
            type="button"
            class="icon-btn schedule-dialog-close"
            aria-label="Close"
            disabled={busy()}
            onClick={() => props.onCancel()}
          >
            <CloseGlyph />
          </button>
        </header>
        <div class="schedule-dialog-body">
          <div class="schedule-editor-field">
            <label for={`${id}-instructions`}>Instructions</label>
            <textarea
              id={`${id}-instructions`}
              ref={input}
              class="schedule-instructions"
              placeholder="Instructions…"
              maxlength={SCHEDULE_INSTRUCTION_MAX_LENGTH}
              rows={4}
              readonly={busy() || fixedText}
              value={instruction()}
              onInput={(event) => {
                setInstruction(event.currentTarget.value);
                setFailure(null);
              }}
            />
          </div>
          <div class="schedule-card">
            <div class="schedule-card-row">
              <label for={`${id}-repeat`}>Repeat</label>
              <SelectValue
                id={`${id}-repeat`}
                value={repeat()}
                options={REPEAT_OPTIONS}
                disabled={busy()}
                onChange={chooseRepeat}
              />
            </div>
            <Show when={repeat() === "weekly"}>
              <div class="schedule-card-row">
                <label for={`${id}-day`}>Day</label>
                <SelectValue
                  id={`${id}-day`}
                  value={day()}
                  options={DAY_OPTIONS}
                  disabled={busy()}
                  onChange={(next) => {
                    setDay(next);
                    setFailure(null);
                  }}
                />
              </div>
            </Show>
            <Show when={repeat() === "custom"}>
              <fieldset class="schedule-card-row schedule-fieldset">
                <legend>Days</legend>
                <span class="schedule-days">
                  <For each={SCHEDULE_DAYS}>
                    {(option) => (
                      <button
                        type="button"
                        class="schedule-day"
                        aria-label={DAY_NAMES[option].name}
                        aria-pressed={custom().includes(option)}
                        disabled={busy()}
                        onClick={() => toggleDay(option)}
                      >
                        {DAY_NAMES[option].letter}
                      </button>
                    )}
                  </For>
                </span>
              </fieldset>
            </Show>
            <div class="schedule-card-row">
              <label for={`${id}-time`}>Time</label>
              <span class="schedule-time">
                <input
                  id={`${id}-time`}
                  type="time"
                  class="schedule-time-input"
                  aria-describedby={`${id}-zone`}
                  readonly={busy()}
                  value={time()}
                  onInput={(event) => {
                    setTime(event.currentTarget.value);
                    setFailure(null);
                  }}
                />
                <span id={`${id}-zone`} class="schedule-zone">
                  {zone}
                </span>
              </span>
            </div>
          </div>
          <output class="schedule-timing-preview" aria-label="Task timing" aria-live="polite">
            <ClockGlyph />
            {timing()}
          </output>
          <button
            type="button"
            class="schedule-advanced"
            aria-expanded={advanced()}
            aria-controls={`${id}-advanced`}
            onClick={() => setAdvanced((current) => !current)}
          >
            Advanced
            <ChevronGlyph />
          </button>
          <div id={`${id}-advanced`} class="schedule-options" hidden={!advanced()}>
            <label class="schedule-option" for={`${id}-computer`}>
              <span>Use its computer</span>
              <ToggleSwitch
                id={`${id}-computer`}
                checked={useComputer()}
                disabled={busy()}
                onChange={() => setUseComputer((current) => !current)}
              />
            </label>
            <label class="schedule-option" for={`${id}-fresh`}>
              <span>Start each run fresh</span>
              <ToggleSwitch
                id={`${id}-fresh`}
                checked={freshStart()}
                disabled={busy()}
                onChange={() => setFreshStart((current) => !current)}
              />
            </label>
            <div class="schedule-option">
              <label for={`${id}-effort`}>Effort</label>
              <SelectValue
                id={`${id}-effort`}
                value={effort()}
                options={EFFORT_OPTIONS}
                disabled={busy()}
                onChange={setEffort}
              />
            </div>
            <Show when={props.models.length > 0}>
              <div class="schedule-option">
                <label for={`${id}-model`}>Model</label>
                <SelectValue
                  id={`${id}-model`}
                  value={model()}
                  options={modelOptions()}
                  disabled={busy()}
                  onChange={setModel}
                />
              </div>
            </Show>
          </div>
        </div>
        <Show when={(props.gated && needsPlan) || failure()}>
          <div class="schedule-dialog-lines">
            <Show when={props.gated && needsPlan}>
              <p class="schedule-note" role="status">
                {GATE_COPY}
                <button type="button" class="text-btn" onClick={() => props.onPlans()}>
                  See plans
                </button>
              </p>
            </Show>
            <Show when={failure()}>
              <p class="schedule-error" role="alert">
                {failure() === "limit" ? LIMIT_COPY : "Something went wrong."}
              </p>
            </Show>
          </div>
        </Show>
        <Show
          when={confirming()}
          fallback={
            <div class="schedule-dialog-foot">
              {/* A template's own slot stays; the switch turns it off. */}
              <Show when={schedule && !schedule.slot}>
                <button
                  ref={deleteOpen}
                  type="button"
                  class="text-btn schedule-delete-open"
                  disabled={busy()}
                  onClick={() => {
                    setFailure(null);
                    setConfirming(true);
                  }}
                >
                  Delete task
                </button>
              </Show>
              <button
                type="button"
                class="btn quiet"
                disabled={busy()}
                onClick={() => props.onCancel()}
              >
                Cancel
              </button>
              <button type="submit" class="btn" disabled={!canSave()}>
                {schedule ? "Save" : "Create"}
              </button>
            </div>
          }
        >
          <fieldset class="schedule-dialog-foot schedule-fieldset schedule-confirm">
            <legend>Delete this task?</legend>
            <button
              ref={confirmCancel}
              type="button"
              class="btn quiet"
              disabled={busy()}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              class="btn schedule-confirm-delete"
              disabled={busy()}
              onClick={() => void remove()}
            >
              Delete
            </button>
          </fieldset>
        </Show>
      </form>
    </dialog>
  );
}

type SelectValueProps<T extends string> = {
  id: string;
  value: T;
  options: readonly (readonly [T, string])[];
  disabled: boolean;
  onChange: (value: T) => void;
};

/** A native select drawn as a quiet value with a chevron, right of its row's label. */
function SelectValue<T extends string>(props: SelectValueProps<T>) {
  return (
    <span class="schedule-select">
      <select
        id={props.id}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => {
          const picked = props.options.find(([option]) => option === event.currentTarget.value);
          if (picked) props.onChange(picked[0]);
        }}
      >
        <For each={props.options}>
          {([option, label]) => <option value={option}>{label}</option>}
        </For>
      </select>
      <ChevronGlyph />
    </span>
  );
}

type ToggleSwitchProps = {
  id?: string;
  /** Without one, a label for the id names the switch. */
  label?: string;
  /** The id of text the switch is read with, such as what turning it on means. */
  describedBy?: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
};

/**
 * An on/off switch: an invisible checkbox over a drawn track, so the track is the hit target.
 * Controlled: the box shows `checked` until its owner changes it, so a failed toggle snaps back.
 */
export function ToggleSwitch(props: ToggleSwitchProps) {
  return (
    <span class="schedule-switch">
      <input
        id={props.id}
        type="checkbox"
        role="switch"
        aria-label={props.label}
        aria-describedby={props.describedBy}
        aria-checked={props.checked}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => {
          event.currentTarget.checked = props.checked;
          props.onChange();
        }}
      />
      <span class="schedule-switch-track" aria-hidden="true" />
    </span>
  );
}

/** A typed LIMIT_REACHED for the per-bot task cap. */
function isScheduleLimit(error: unknown): boolean {
  if (!(error instanceof ORPCError) || error.code !== "LIMIT_REACHED") return false;
  return (error.data as { limit?: unknown } | undefined)?.limit === "schedules";
}

function ClockGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

function PlayGlyph() {
  return (
    <svg class="schedule-run-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m8 5 11 7-11 7V5Z" />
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

function ChevronGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m8 10 4 4 4-4" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}
