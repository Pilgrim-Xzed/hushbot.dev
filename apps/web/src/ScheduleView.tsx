import type { Bot, Schedule, ScheduleDay, ScheduleEffort } from "@hush/contracts";
import {
  SCHEDULE_DAYS,
  SCHEDULE_EFFORTS,
  SCHEDULE_INSTRUCTION_MAX_LENGTH,
  SCHEDULE_OPTION_DEFAULTS,
  SCHEDULES_PER_BOT_MAX,
  TimeOfDaySchema,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { FormEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { rpc } from "./lib/rpc";
import type { Repeat } from "./lib/schedule-format";
import {
  DAY_NAMES,
  daysFor,
  deviceTimeZone,
  nextRunLabel,
  outcomeLabel,
  REPEAT_NAMES,
  REPEATS,
  recurrenceLabel,
  repeatOf,
  sortDays,
  zoneLabel,
} from "./lib/schedule-format";
import { subscriptionRefusal } from "./lib/subscription";

type ScheduleViewProps = {
  bot: Bot;
  /** Every bot needs an active subscription to enable or create tasks. */
  locked: boolean;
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

/** The bot's recurring tasks. Instructions are user content: shown here, never logged. */
export function ScheduleView({ bot, locked, onPlans, onCount }: ScheduleViewProps) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  // Null while loading; the count is never reported until the list is known.
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<Schedule | "new" | null>(null);
  // A plan refusal (402) shows the gate even when the plan looked live here.
  const [refused, setRefused] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [rowFailed, setRowFailed] = useState<string | null>(null);
  const opener = useRef<Element | null>(null);
  const wasEditing = useRef(false);
  const reportCount = useRef(onCount);
  reportCount.current = onCount;

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt re-runs the effect to retry a failed load
  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    rpc.schedules
      .list({ botId: bot.id })
      .then(({ schedules: loaded }) => {
        if (!cancelled) setSchedules(loaded);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [bot.id, attempt]);

  const count = schedules?.length ?? null;
  useEffect(() => {
    if (count !== null) reportCount.current(count);
  }, [count]);

  // A closed dialog hands focus back to whatever opened it; when that is gone (a deleted
  // row) or disabled, New task or the heading takes it.
  useEffect(() => {
    if (editing !== null) {
      wasEditing.current = true;
      return;
    }
    if (!wasEditing.current) return;
    wasEditing.current = false;
    const previous = opener.current;
    opener.current = null;
    if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) {
      previous.focus();
      if (document.activeElement === previous) return;
    }
    if (newButton.current && !newButton.current.disabled) newButton.current.focus();
    else heading.current?.focus();
  }, [editing]);

  const open = (target: Schedule | "new") => {
    opener.current = document.activeElement;
    setRowFailed(null);
    setEditing(target);
  };

  const replace = (saved: Schedule) =>
    setSchedules((current) =>
      current ? current.map((schedule) => (schedule.id === saved.id ? saved : schedule)) : current,
    );

  const toggle = async (schedule: Schedule) => {
    if (locked && !schedule.enabled) return;
    setRowFailed(null);
    setPending((current) => new Set(current).add(schedule.id));
    try {
      const { schedule: saved } = await rpc.schedules.update({
        botId: bot.id,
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

  const gated = locked || refused;
  const full = count !== null && count >= SCHEDULES_PER_BOT_MAX;
  const activeCount = schedules?.filter((schedule) => schedule.enabled).length;
  const now = new Date();

  return (
    <section className="schedule-view" aria-labelledby={headingId}>
      <header className="schedule-head">
        <div className="schedule-heading">
          <h2 id={headingId} ref={heading} tabIndex={-1}>
            Schedule
          </h2>
          {count !== null && count > 0 ? (
            <span className="schedule-summary">{activeCount} active</span>
          ) : null}
        </div>
        <button
          ref={newButton}
          type="button"
          className="btn schedule-new"
          disabled={schedules === null || locked || full}
          onClick={() => open("new")}
        >
          <PlusGlyph />
          New task
        </button>
      </header>
      <div className="schedule-body">
        <div className="schedule-content">
          {gated ? (
            <p className="schedule-note">
              {GATE_COPY}
              <button type="button" className="text-btn" onClick={onPlans}>
                See plans
              </button>
            </p>
          ) : full ? (
            <p className="schedule-note">{LIMIT_COPY}</p>
          ) : null}
          {loadFailed ? (
            <div className="schedule-load-error" role="alert">
              <p>Couldn’t load tasks.</p>
              <button
                type="button"
                className="btn quiet"
                onClick={() => setAttempt((current) => current + 1)}
              >
                Try again
              </button>
            </div>
          ) : schedules === null ? (
            <p className="schedule-loading" role="status">
              Loading tasks…
            </p>
          ) : schedules.length === 0 ? (
            <div className="schedule-empty">
              <ClockGlyph />
              <div>
                <p>No tasks yet.</p>
                <span>Give your bot a routine.</span>
              </div>
            </div>
          ) : (
            <table className="schedule-table">
              <thead>
                <tr>
                  <th scope="col">Task</th>
                  <th scope="col" className="schedule-col-repeat">
                    Repeat
                  </th>
                  <th scope="col">Next run</th>
                  <td className="schedule-col-switch" />
                </tr>
              </thead>
              <tbody>
                {schedules.map((schedule) => (
                  <ScheduleRow
                    key={schedule.id}
                    schedule={schedule}
                    now={now}
                    busy={pending.has(schedule.id)}
                    failed={rowFailed === schedule.id}
                    // Turning a task off never needs a plan; turning one on does.
                    canEnable={!locked}
                    onOpen={() => open(schedule)}
                    onToggle={() => void toggle(schedule)}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
      {editing !== null ? (
        <TaskDialog
          key={editing === "new" ? "new" : editing.id}
          bot={bot}
          schedule={editing === "new" ? null : editing}
          locked={locked}
          gated={gated}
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
            onPlans();
          }}
          onCancel={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

type ScheduleRowProps = {
  schedule: Schedule;
  now: Date;
  busy: boolean;
  failed: boolean;
  canEnable: boolean;
  onOpen: () => void;
  onToggle: () => void;
};

function ScheduleRow({
  schedule,
  now,
  busy,
  failed,
  canEnable,
  onOpen,
  onToggle,
}: ScheduleRowProps) {
  const id = useId();
  const repeat = recurrenceLabel(schedule);
  const next = nextRunLabel(schedule, { now });
  const outcome = outcomeLabel(schedule.lastOutcome);
  return (
    <tr className="schedule-row" data-off={schedule.enabled ? undefined : ""}>
      <td className="schedule-cell-task">
        {/* The button stretches over the whole row; the switch sits above it. */}
        <button
          type="button"
          className="schedule-row-open"
          aria-describedby={`${id}-repeat ${id}-next`}
          onClick={onOpen}
        >
          <span className="schedule-row-text">{schedule.instruction}</span>
        </button>
        {/* Narrow stages drop the Repeat column and show it here; the cell still describes. */}
        <span className="schedule-row-sub" aria-hidden="true">
          {repeat}
        </span>
        {failed ? (
          <p className="schedule-row-error" role="alert">
            Something went wrong.
          </p>
        ) : null}
      </td>
      <td id={`${id}-repeat`} className="schedule-cell-repeat">
        {repeat}
      </td>
      <td id={`${id}-next`} className="schedule-cell-next">
        <span className="schedule-next-value">{next ?? "—"}</span>{" "}
        {outcome ? <span className="schedule-row-outcome">{outcome}</span> : null}
      </td>
      <td className="schedule-cell-switch">
        <Switch
          label="Run this task"
          checked={schedule.enabled}
          disabled={busy || (!schedule.enabled && !canEnable)}
          onChange={onToggle}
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
  onSaved: (schedule: Schedule, created: boolean) => void;
  onDeleted: (scheduleId: string) => void;
  onRefused: () => void;
  onPlans: () => void;
  onCancel: () => void;
};

function TaskDialog({
  bot,
  schedule,
  locked,
  gated,
  onSaved,
  onDeleted,
  onRefused,
  onPlans,
  onCancel,
}: TaskDialogProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const deleteOpen = useRef<HTMLButtonElement>(null);
  const confirmCancel = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const [instruction, setInstruction] = useState(schedule?.instruction ?? "");
  const [repeat, setRepeat] = useState<Repeat>(schedule ? repeatOf(schedule.days) : "daily");
  const [day, setDay] = useState<ScheduleDay>((schedule && sortDays(schedule.days)[0]) || "mon");
  const [custom, setCustom] = useState<ScheduleDay[]>(schedule ? sortDays(schedule.days) : []);
  const [time, setTime] = useState(schedule?.time ?? "09:00");
  // The zone this device is in; it travels only with the saved task.
  const [timeZone] = useState(deviceTimeZone);
  const [zone] = useState(() => zoneLabel(timeZone));
  const options = schedule ?? SCHEDULE_OPTION_DEFAULTS;
  const [useComputer, setUseComputer] = useState(options.useComputer);
  const [freshStart, setFreshStart] = useState(options.freshStart);
  const [effort, setEffort] = useState<ScheduleEffort>(options.effort);
  // Closed for a new task; open when an edited task strays from the defaults.
  const [advanced, setAdvanced] = useState(
    options.useComputer !== SCHEDULE_OPTION_DEFAULTS.useComputer ||
      options.freshStart !== SCHEDULE_OPTION_DEFAULTS.freshStart ||
      options.effort !== SCHEDULE_OPTION_DEFAULTS.effort,
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<"limit" | "failed" | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    mounted.current = true;
    // Native modal dialogs contain focus and make the view behind them inert.
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    input.current?.focus();
    return () => {
      mounted.current = false;
      if (typeof node.close === "function") node.close();
    };
  }, []);

  // The confirmation takes focus on its safe choice and gives it back to Delete task.
  useEffect(() => {
    if (confirming) {
      wasConfirming.current = true;
      confirmCancel.current?.focus();
    } else if (wasConfirming.current) {
      wasConfirming.current = false;
      deleteOpen.current?.focus();
    }
  }, [confirming]);

  const days = daysFor(repeat, { day, custom });
  const text = instruction.trim();
  // A new task starts on, and an edited one keeps its state: on needs a plan.
  const needsPlan = schedule?.enabled ?? true;
  const canSave =
    !busy &&
    text.length > 0 &&
    text.length <= SCHEDULE_INSTRUCTION_MAX_LENGTH &&
    days.length > 0 &&
    TimeOfDaySchema.safeParse(time).success &&
    !(locked && needsPlan);
  const timing =
    days.length > 0 && TimeOfDaySchema.safeParse(time).success
      ? recurrenceLabel({ days, time })
      : "Choose days and a time";

  const chooseRepeat = (next: Repeat) => {
    // Weekly and Custom start from the days the previous choice stood for.
    if (next === "custom") setCustom(days);
    if (next === "weekly" && repeat !== "weekly") setDay(days[0] ?? day);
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

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setFailure(null);
    const fields = { instruction: text, days, time, timeZone, useComputer, freshStart, effort };
    try {
      if (schedule) {
        const { schedule: saved } = await rpc.schedules.update({
          botId: bot.id,
          scheduleId: schedule.id,
          ...fields,
        });
        onSaved(saved, false);
      } else {
        const { schedule: saved } = await rpc.schedules.create({ botId: bot.id, ...fields });
        onSaved(saved, true);
      }
    } catch (error) {
      if (subscriptionRefusal(error)) onRefused();
      else setFailure(isScheduleLimit(error) ? "limit" : "failed");
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!schedule) return;
    setBusy(true);
    setFailure(null);
    try {
      await rpc.schedules.delete({ botId: bot.id, scheduleId: schedule.id });
      onDeleted(schedule.id);
    } catch {
      setConfirming(false);
      setFailure("failed");
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="schedule-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        // Escape steps back out of the confirmation before it closes the dialog.
        event.preventDefault();
        if (busy) return;
        if (confirming) setConfirming(false);
        else onCancel();
      }}
      onClose={() => {
        // The browser may close it on its own (a repeated Escape); follow along.
        if (mounted.current && !dialog.current?.open) onCancel();
      }}
    >
      <form
        className="schedule-dialog-form"
        aria-busy={busy}
        onSubmit={(event) => void save(event)}
      >
        <header className="schedule-dialog-head">
          <h2 id={`${id}-title`}>{schedule ? "Edit task" : "Schedule a task"}</h2>
          <button
            type="button"
            className="icon-btn schedule-dialog-close"
            aria-label="Close"
            disabled={busy}
            onClick={onCancel}
          >
            <CloseGlyph />
          </button>
        </header>
        <div className="schedule-dialog-body">
          <div className="schedule-editor-field">
            <label htmlFor={`${id}-instructions`}>Instructions</label>
            <textarea
              id={`${id}-instructions`}
              ref={input}
              className="schedule-instructions"
              placeholder="Instructions…"
              maxLength={SCHEDULE_INSTRUCTION_MAX_LENGTH}
              rows={4}
              readOnly={busy}
              value={instruction}
              onChange={(event) => {
                setInstruction(event.target.value);
                setFailure(null);
              }}
            />
          </div>
          <div className="schedule-card">
            <div className="schedule-card-row">
              <label htmlFor={`${id}-repeat`}>Repeat</label>
              <SelectValue
                id={`${id}-repeat`}
                value={repeat}
                options={REPEAT_OPTIONS}
                disabled={busy}
                onChange={chooseRepeat}
              />
            </div>
            {repeat === "weekly" ? (
              <div className="schedule-card-row">
                <label htmlFor={`${id}-day`}>Day</label>
                <SelectValue
                  id={`${id}-day`}
                  value={day}
                  options={DAY_OPTIONS}
                  disabled={busy}
                  onChange={(next) => {
                    setDay(next);
                    setFailure(null);
                  }}
                />
              </div>
            ) : null}
            {repeat === "custom" ? (
              <fieldset className="schedule-card-row schedule-fieldset">
                <legend>Days</legend>
                <span className="schedule-days">
                  {SCHEDULE_DAYS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className="schedule-day"
                      aria-label={DAY_NAMES[option].name}
                      aria-pressed={custom.includes(option)}
                      disabled={busy}
                      onClick={() => toggleDay(option)}
                    >
                      {DAY_NAMES[option].letter}
                    </button>
                  ))}
                </span>
              </fieldset>
            ) : null}
            <div className="schedule-card-row">
              <label htmlFor={`${id}-time`}>Time</label>
              <span className="schedule-time">
                <input
                  id={`${id}-time`}
                  type="time"
                  className="schedule-time-input"
                  aria-describedby={`${id}-zone`}
                  readOnly={busy}
                  value={time}
                  onChange={(event) => {
                    setTime(event.target.value);
                    setFailure(null);
                  }}
                />
                <span id={`${id}-zone`} className="schedule-zone">
                  {zone}
                </span>
              </span>
            </div>
          </div>
          <output className="schedule-timing-preview" aria-label="Task timing" aria-live="polite">
            <ClockGlyph />
            {timing}
          </output>
          <button
            type="button"
            className="schedule-advanced"
            aria-expanded={advanced}
            aria-controls={`${id}-advanced`}
            onClick={() => setAdvanced((current) => !current)}
          >
            Advanced
            <ChevronGlyph />
          </button>
          <div id={`${id}-advanced`} className="schedule-options" hidden={!advanced}>
            <label className="schedule-option" htmlFor={`${id}-computer`}>
              <span>Use its computer</span>
              <Switch
                id={`${id}-computer`}
                checked={useComputer}
                disabled={busy}
                onChange={() => setUseComputer((current) => !current)}
              />
            </label>
            <label className="schedule-option" htmlFor={`${id}-fresh`}>
              <span>Start each run fresh</span>
              <Switch
                id={`${id}-fresh`}
                checked={freshStart}
                disabled={busy}
                onChange={() => setFreshStart((current) => !current)}
              />
            </label>
            <div className="schedule-option">
              <label htmlFor={`${id}-effort`}>Effort</label>
              <SelectValue
                id={`${id}-effort`}
                value={effort}
                options={EFFORT_OPTIONS}
                disabled={busy}
                onChange={setEffort}
              />
            </div>
          </div>
        </div>
        {(gated && needsPlan) || failure ? (
          <div className="schedule-dialog-lines">
            {gated && needsPlan ? (
              <p className="schedule-note" role="status">
                {GATE_COPY}
                <button type="button" className="text-btn" onClick={onPlans}>
                  See plans
                </button>
              </p>
            ) : null}
            {failure ? (
              <p className="schedule-error" role="alert">
                {failure === "limit" ? LIMIT_COPY : "Something went wrong."}
              </p>
            ) : null}
          </div>
        ) : null}
        {confirming ? (
          <fieldset className="schedule-dialog-foot schedule-fieldset schedule-confirm">
            <legend>Delete this task?</legend>
            <button
              ref={confirmCancel}
              type="button"
              className="btn quiet"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn schedule-confirm-delete"
              disabled={busy}
              onClick={() => void remove()}
            >
              Delete
            </button>
          </fieldset>
        ) : (
          <div className="schedule-dialog-foot">
            {schedule ? (
              <button
                ref={deleteOpen}
                type="button"
                className="text-btn schedule-delete-open"
                disabled={busy}
                onClick={() => {
                  setFailure(null);
                  setConfirming(true);
                }}
              >
                Delete task
              </button>
            ) : null}
            <button type="button" className="btn quiet" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn" disabled={!canSave}>
              {schedule ? "Save" : "Create"}
            </button>
          </div>
        )}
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
function SelectValue<T extends string>({
  id,
  value,
  options,
  disabled,
  onChange,
}: SelectValueProps<T>) {
  return (
    <span className="schedule-select">
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const picked = options.find(([option]) => option === event.target.value);
          if (picked) onChange(picked[0]);
        }}
      >
        {options.map(([option, label]) => (
          <option key={option} value={option}>
            {label}
          </option>
        ))}
      </select>
      <ChevronGlyph />
    </span>
  );
}

type SwitchProps = {
  id?: string;
  /** Without one, a label for the id names the switch. */
  label?: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
};

/** An on/off switch: an invisible checkbox over a drawn track, so the track is the hit target. */
function Switch({ id, label, checked, disabled, onChange }: SwitchProps) {
  return (
    <span className="schedule-switch">
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <span className="schedule-switch-track" aria-hidden="true" />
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
