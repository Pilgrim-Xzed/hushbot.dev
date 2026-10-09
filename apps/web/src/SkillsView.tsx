import type { AddSkillResult, Bot, BotSkill, SkillStarterSkip } from "@hush/contracts";
import type { Skill, SkillId, SkillUse } from "@hush/contracts/skills";
import { findSkill, SKILLS } from "@hush/contracts/skills";
import type { JSX } from "solid-js";
import {
  children,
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
import { Markdown } from "./lib/markdown";
import { rpc } from "./lib/rpc";
import { deviceTimeZone, recurrenceLabel } from "./lib/schedule-format";
import { SKILL_ART, SkillIcon } from "./lib/skill-icons";
import { createModalDialog, createOutsidePointer } from "./lib/solid";

type SkillsViewProps = {
  bot: Bot;
  /** Starter tasks require an active subscription for every bot. */
  locked: boolean;
  onPlans: () => void;
  /** How many skills the bot uses right now (added and turned on). */
  onCount: (count: number) => void;
  onOpenView: (view: "schedule" | "spaces") => void;
  onBack?: () => void;
};

/** A dialog over the view: adding a library skill, or reading an added skill's playbook. */
type Opened = { mode: "add" | "view"; skill: Skill };

/** What the last add made, for the line under the intro. */
type Added = {
  skillId: SkillId;
  name: string;
  tasks: number;
  pages: number;
  skipped: SkillStarterSkip | null;
};

const USE_NAMES: Record<SkillUse, string> = {
  computer: "Computer",
  spaces: "Spaces",
  schedule: "Schedule",
  asks_you: "Asks you",
};
const USE_ENTRIES = Object.entries(USE_NAMES) as [SkillUse, string][];

const FAILED_COPY = "Something went wrong.";

/**
 * A bot's skills: the ones on it (each can be turned off or removed), and the rest
 * of the built-in library to add. Playbooks are first-party catalog text; what a
 * starter kit creates is the owner's own from then on.
 */
export function SkillsView(props: SkillsViewProps) {
  const headingId = createUniqueId();
  const onBotId = createUniqueId();
  const libraryId = createUniqueId();
  let root!: HTMLElement;
  let heading!: HTMLHeadingElement;
  let searchInput: HTMLInputElement | undefined;
  // Null while loading; the count is never reported until the list is known.
  const [skills, setSkills] = createSignal<BotSkill[] | null>(null);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [opened, setOpened] = createSignal<Opened | null>(null);
  const [added, setAdded] = createSignal<Added | null>(null);
  const [pending, setPending] = createSignal<ReadonlySet<SkillId>>(new Set());
  const [failed, setFailed] = createSignal<SkillId | null>(null);
  const [confirming, setConfirming] = createSignal<SkillId | null>(null);
  const [query, setQuery] = createSignal("");
  const [capability, setCapability] = createSignal<SkillUse | "all">("all");
  let opener: Element | null = null;

  // The list is read per bot, and again per Try again.
  createEffect(
    on([() => props.bot.id, attempt], ([botId]) => {
      let cancelled = false;
      setLoadFailed(false);
      rpc.skills
        .list({ botId })
        .then(({ skills: loaded }) => {
          if (!cancelled) setSkills(loaded);
        })
        .catch(() => {
          if (!cancelled) setLoadFailed(true);
        });
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  const count = createMemo(() => {
    const list = skills();
    return list === null ? null : list.filter((skill) => skill.enabled).length;
  });
  createEffect(
    on(count, (value) => {
      if (value !== null) props.onCount(value);
    }),
  );

  // Where focus goes once what is shown has settled (a moved card, a closed dialog's
  // opener); the heading takes it when the target cannot. The handler's remaining
  // writes land first (a card is busy until its request's `finally`), so the move
  // waits a microtask; the latest request wins.
  let focusNext: (() => Element | null | undefined) | null = null;
  const focusSoon = (find: () => Element | null | undefined) => {
    focusNext = find;
    queueMicrotask(() => {
      if (focusNext !== find) return;
      focusNext = null;
      const target = find();
      if (target instanceof HTMLElement && target !== document.body && target.isConnected) {
        target.focus();
        if (document.activeElement === target) return;
      }
      heading.focus();
    });
  };
  const inCard = (skillId: SkillId, selector: string) => () =>
    root.querySelector(`[data-skill="${skillId}"] ${selector}`);

  const open = (mode: Opened["mode"], skill: Skill) => {
    opener = document.activeElement;
    setFailed(null);
    setOpened({ mode, skill });
  };

  const close = () => {
    setOpened(null);
    const previous = opener;
    opener = null;
    focusSoon(() => previous);
  };

  const busy = (skillId: SkillId, on: boolean) =>
    setPending((current) => {
      const next = new Set(current);
      if (on) next.add(skillId);
      else next.delete(skillId);
      return next;
    });

  const toggle = async (botSkill: BotSkill) => {
    setFailed(null);
    busy(botSkill.skillId, true);
    try {
      const { skill: saved } = await rpc.skills.update({
        botId: props.bot.id,
        skillId: botSkill.skillId,
        enabled: !botSkill.enabled,
      });
      setSkills((current) =>
        current
          ? current.map((skill) => (skill.skillId === saved.skillId ? saved : skill))
          : current,
      );
    } catch {
      setFailed(botSkill.skillId);
    } finally {
      busy(botSkill.skillId, false);
    }
  };

  const remove = async (skillId: SkillId) => {
    setFailed(null);
    busy(skillId, true);
    try {
      await rpc.skills.remove({ botId: props.bot.id, skillId });
      setSkills((current) =>
        current ? current.filter((skill) => skill.skillId !== skillId) : current,
      );
      setAdded((current) => (current?.skillId === skillId ? null : current));
      setConfirming(null);
      setQuery("");
      setCapability("all");
      // The skill is back in the library; its Add takes focus.
      focusSoon(inCard(skillId, ".skills-add"));
    } catch {
      setConfirming(null);
      setFailed(skillId);
      focusSoon(inCard(skillId, ".skills-more"));
    } finally {
      busy(skillId, false);
    }
  };

  const onAdded = (result: AddSkillResult, skill: Skill) => {
    setSkills((current) => {
      const list = current ?? [];
      return list.some((other) => other.skillId === result.skill.skillId)
        ? list.map((other) => (other.skillId === result.skill.skillId ? result.skill : other))
        : [...list, result.skill];
    });
    setAdded({
      skillId: skill.id,
      name: skill.name,
      tasks: result.created.tasks,
      pages: result.created.pages,
      skipped: result.skipped,
    });
    setOpened(null);
    opener = null;
    // The card moved up to the bot's skills; its switch takes focus.
    focusSoon(inCard(skill.id, "[role='switch']"));
  };

  /** The catalog entries on the bot, in the order they were added; a card keeps its element. */
  const onBot = createMemo(() =>
    (skills() ?? []).flatMap((botSkill) => findSkill(botSkill.skillId) ?? []),
  );
  const botSkillOf = (skillId: SkillId) =>
    skills()?.find((botSkill) => botSkill.skillId === skillId);
  const addedIds = createMemo(() => new Set(skills()?.map((skill) => skill.skillId)));
  const library = createMemo(() => SKILLS.filter((skill) => !addedIds().has(skill.id)));
  const search = createMemo(() => query().trim().toLowerCase());
  const matching = createMemo(() => {
    const use = capability();
    return library().filter(
      (skill) =>
        (use === "all" || skill.uses.includes(use)) &&
        [skill.name, skill.description, ...skill.uses.map((entry) => USE_NAMES[entry])]
          .join(" ")
          .toLowerCase()
          .includes(search()),
    );
  });

  return (
    <section ref={root} class="skills-view" aria-labelledby={headingId}>
      <div class="skills-body">
        <div class="skills-content">
          <header class="skills-head">
            <Show when={props.onBack}>
              <button type="button" class="skills-back" onClick={() => props.onBack?.()}>
                <BackGlyph />
                Back to chat
              </button>
            </Show>
            <div class="skills-intro">
              <div>
                <h2 id={headingId} ref={heading} tabindex={-1}>
                  Skills
                </h2>
                <p>Playbooks for the way {props.bot.name} works.</p>
              </div>
              <Show when={count() !== null}>
                <span class="skills-enabled-count">{count()} enabled</span>
              </Show>
            </div>
          </header>
          <div class="skills-status" role="status">
            <Show when={added()}>
              {(latest) => (
                <>
                  <p>
                    {latest().name} added.
                    <Show when={latest().tasks > 0}>
                      <button
                        type="button"
                        class="text-btn"
                        onClick={() => props.onOpenView("schedule")}
                      >
                        See tasks
                      </button>
                    </Show>
                    <Show when={latest().pages > 0}>
                      <button
                        type="button"
                        class="text-btn"
                        onClick={() => props.onOpenView("spaces")}
                      >
                        See pages
                      </button>
                    </Show>
                  </p>
                  <Switch>
                    <Match when={latest().skipped === "needs_plan"}>
                      <p class="skills-status-skip">
                        Some tasks need a plan.
                        <button type="button" class="text-btn" onClick={() => props.onPlans()}>
                          See plans
                        </button>
                      </p>
                    </Match>
                    <Match when={latest().skipped === "limit"}>
                      <p class="skills-status-skip">A task or workspace space limit was reached.</p>
                    </Match>
                  </Switch>
                </>
              )}
            </Show>
          </div>
          <Switch>
            <Match when={loadFailed()}>
              <div class="skills-load-error" role="alert">
                <p>Couldn’t load skills.</p>
                <button
                  type="button"
                  class="btn quiet"
                  onClick={() => setAttempt((current) => current + 1)}
                >
                  Try again
                </button>
              </div>
            </Match>
            <Match when={skills() === null}>
              <p class="skills-loading">Loading skills…</p>
            </Match>
            <Match when={skills()}>
              <Show when={onBot().length > 0}>
                <section class="skills-section" aria-labelledby={onBotId}>
                  <div class="skills-section-head">
                    <h3 id={onBotId}>On {props.bot.name}</h3>
                    <span class="skills-section-count">{onBot().length} added</span>
                  </div>
                  <ul class="skills-grid skills-installed">
                    <For each={onBot()}>
                      {(skill) => {
                        const botSkill = () => botSkillOf(skill.id);
                        return (
                          <AddedCard
                            skill={skill}
                            enabled={botSkill()?.enabled ?? false}
                            busy={pending().has(skill.id)}
                            failed={failed() === skill.id}
                            confirming={confirming() === skill.id}
                            onToggle={() => {
                              const current = botSkill();
                              if (current) void toggle(current);
                            }}
                            onView={() => open("view", skill)}
                            onAskRemove={() => {
                              setFailed(null);
                              setConfirming(skill.id);
                            }}
                            onCancelRemove={() => setConfirming(null)}
                            onRemove={() => void remove(skill.id)}
                          />
                        );
                      }}
                    </For>
                  </ul>
                </section>
              </Show>
              <section class="skills-section skills-library" aria-labelledby={libraryId}>
                <div class="skills-library-toolbar">
                  <div class="skills-section-head">
                    <h3 id={libraryId}>Library</h3>
                    <span class="skills-section-count" aria-live="polite" aria-atomic="true">
                      {search() || capability() !== "all"
                        ? `${matching().length} found`
                        : `${library().length} available`}
                    </span>
                  </div>
                  <Show when={library().length > 0}>
                    <label class="skills-search">
                      <SearchGlyph />
                      <input
                        ref={searchInput}
                        type="search"
                        aria-label="Search skills"
                        placeholder="Find a skill…"
                        value={query()}
                        onInput={(event) => setQuery(event.currentTarget.value)}
                      />
                    </label>
                  </Show>
                </div>
                <Show when={library().length > 0}>
                  <fieldset class="skills-filters" aria-label="Filter skills">
                    <button
                      type="button"
                      aria-pressed={capability() === "all"}
                      onClick={() => setCapability("all")}
                    >
                      All skills
                    </button>
                    <For each={USE_ENTRIES}>
                      {([use, name]) => (
                        <button
                          type="button"
                          aria-pressed={capability() === use}
                          onClick={() => setCapability(use)}
                        >
                          <UseGlyph use={use} />
                          {name}
                        </button>
                      )}
                    </For>
                  </fieldset>
                </Show>
                <Switch
                  fallback={
                    <ul class="skills-grid">
                      <For each={matching()}>
                        {(skill) => <LibraryCard skill={skill} onAdd={() => open("add", skill)} />}
                      </For>
                    </ul>
                  }
                >
                  <Match when={library().length === 0}>
                    <p class="skills-empty">Every skill is on {props.bot.name}.</p>
                  </Match>
                  <Match when={matching().length === 0}>
                    <div class="skills-empty">
                      <p>
                        {search()
                          ? "No skills match that search."
                          : "No skills use this capability."}
                      </p>
                      <button
                        type="button"
                        class="text-btn"
                        onClick={() => {
                          setQuery("");
                          setCapability("all");
                          searchInput?.focus();
                        }}
                      >
                        {capability() === "all" ? "Clear search" : "Reset filters"}
                      </button>
                    </div>
                  </Match>
                </Switch>
              </section>
            </Match>
          </Switch>
        </div>
      </div>
      <Show when={opened()} keyed>
        {(current) => (
          <SkillDialog
            bot={props.bot}
            skill={current.skill}
            mode={current.mode}
            locked={props.locked}
            onAdded={(result) => onAdded(result, current.skill)}
            onPlans={() => {
              // A modal left open under the plans page would keep it inert.
              setOpened(null);
              opener = null;
              props.onPlans();
            }}
            onClose={close}
          />
        )}
      </Show>
    </section>
  );
}

type CardProps = {
  skill: Skill;
  /** Labels the card's own actions with its description. */
  descriptionId: string;
  off?: boolean;
  actions: JSX.Element;
  /** Takes the place of the description and chips (the remove confirmation). */
  replace?: JSX.Element;
  children?: JSX.Element;
};

/** The card both sections share: icon, name, two-line description and what it uses. */
function SkillCard(props: CardProps) {
  const replace = children(() => props.replace);
  return (
    <li class="skills-card" data-skill={props.skill.id} data-off={props.off ? "" : undefined}>
      <SkillTile skill={props.skill} />
      <h4 class="skills-card-name">{props.skill.name}</h4>
      <Show
        when={replace()}
        fallback={
          <>
            <p id={props.descriptionId} class="skills-card-description">
              {props.skill.description}
            </p>
            <SkillChips uses={props.skill.uses} />
          </>
        }
      >
        {replace()}
      </Show>
      <div class="skills-card-actions">{props.actions}</div>
      {props.children}
    </li>
  );
}

/** A library card: its Add pill covers the whole card, so the card itself is one button. */
function LibraryCard(props: { skill: Skill; onAdd: () => void }) {
  const descriptionId = createUniqueId();
  return (
    <SkillCard
      skill={props.skill}
      descriptionId={descriptionId}
      actions={
        <button
          type="button"
          class="skills-add"
          aria-label={`Add ${props.skill.name}`}
          aria-describedby={descriptionId}
          onClick={() => props.onAdd()}
        >
          <PlusGlyph />
          Add
        </button>
      }
    />
  );
}

type AddedCardProps = {
  skill: Skill;
  enabled: boolean;
  busy: boolean;
  failed: boolean;
  confirming: boolean;
  onToggle: () => void;
  onView: () => void;
  onAskRemove: () => void;
  onCancelRemove: () => void;
  onRemove: () => void;
};

function AddedCard(props: AddedCardProps) {
  const descriptionId = createUniqueId();
  let more: HTMLButtonElement | undefined;
  let keep: HTMLButtonElement | undefined;
  let wasConfirming = false;

  // The confirmation takes focus on its safe choice and gives it back to the menu,
  // unless focus has already moved on (another card's confirmation).
  createEffect(
    on(
      () => props.confirming,
      (confirming) => {
        if (confirming) {
          wasConfirming = true;
          keep?.focus();
        } else if (wasConfirming) {
          wasConfirming = false;
          const card = more?.closest("li");
          const active = document.activeElement;
          if (card && (!active || active === document.body || card.contains(active))) {
            more?.focus();
          }
        }
      },
    ),
  );

  const onConfirmKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || props.busy) return;
    event.preventDefault();
    event.stopPropagation();
    props.onCancelRemove();
  };

  return (
    <SkillCard
      skill={props.skill}
      descriptionId={descriptionId}
      off={!props.enabled}
      replace={
        props.confirming ? (
          <fieldset class="skills-confirm" onKeyDown={onConfirmKey}>
            <legend>Remove {props.skill.name}? Its tasks and pages stay.</legend>
            <div class="skills-confirm-actions">
              <button
                ref={keep}
                type="button"
                class="btn quiet"
                disabled={props.busy}
                onClick={() => props.onCancelRemove()}
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn skills-confirm-remove"
                disabled={props.busy}
                onClick={() => props.onRemove()}
              >
                Remove
              </button>
            </div>
          </fieldset>
        ) : undefined
      }
      actions={
        <>
          <span class="skills-enabled-label" aria-hidden="true">
            {props.enabled ? "Enabled" : "Off"}
          </span>
          <span class="schedule-switch skills-switch">
            <input
              type="checkbox"
              role="switch"
              aria-label={`Use ${props.skill.name}`}
              aria-checked={props.enabled}
              aria-describedby={props.confirming ? undefined : descriptionId}
              checked={props.enabled}
              disabled={props.busy}
              onChange={(event) => {
                // The switch shows the saved state until the server answers.
                event.currentTarget.checked = props.enabled;
                props.onToggle();
              }}
            />
            <span class="schedule-switch-track" aria-hidden="true" />
          </span>
          <CardMenu
            trigger={(element) => {
              more = element;
            }}
            label={`${props.skill.name} options`}
            disabled={props.busy}
            entries={[
              { label: "View playbook", onSelect: () => props.onView() },
              { label: "Remove skill", danger: true, onSelect: () => props.onAskRemove() },
            ]}
          />
        </>
      }
    >
      <Show when={props.failed}>
        <p class="skills-card-error" role="alert">
          {FAILED_COPY}
        </p>
      </Show>
    </SkillCard>
  );
}

function SkillTile(props: { skill: Skill; large?: boolean }) {
  return (
    <span
      class={props.large ? "skills-tile skills-tile-large" : "skills-tile"}
      data-tone={SKILL_ART[props.skill.id].tone}
    >
      <SkillIcon skillId={props.skill.id} />
    </span>
  );
}

function SkillChips(props: { uses: readonly SkillUse[] }) {
  return (
    <ul class="skills-chips">
      <For each={props.uses}>
        {(use) => (
          <li class="skills-chip">
            <UseGlyph use={use} />
            {USE_NAMES[use]}
          </li>
        )}
      </For>
    </ul>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true">
      <circle cx="8.5" cy="8.5" r="5.5" />
      <path d="m13 13 4 4" />
    </svg>
  );
}

function BackGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="m10 6-6 6 6 6M4 12h16" />
    </svg>
  );
}

type MenuEntry = { label: string; onSelect: () => void; danger?: boolean };

type CardMenuProps = {
  /** Receives the … button, so the card can hand focus back to it. */
  trigger: (element: HTMLButtonElement) => void;
  /** The button's and the menu's accessible name. */
  label: string;
  disabled: boolean;
  entries: readonly MenuEntry[];
};

function menuItems(menu: HTMLElement | undefined): HTMLElement[] {
  return [...(menu?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])];
}

/**
 * The card's … menu, drawn like the Spaces menus. Arrow keys, Home and End move
 * through the items; choosing one or Escape closes it and returns focus to the
 * button; Tab or a press outside closes it.
 */
function CardMenu(props: CardMenuProps) {
  const [open, setOpen] = createSignal(false);
  const menuId = createUniqueId();
  let anchor!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  let list: HTMLDivElement | undefined;

  createEffect(
    on(open, (shown) => {
      if (!shown) return;
      list?.scrollIntoView?.({ block: "nearest" });
      menuItems(list)[0]?.focus();
    }),
  );
  createOutsidePointer(
    () => anchor,
    () => setOpen(false),
    open,
  );

  createEffect(() => {
    if (props.disabled) setOpen(false);
  });

  function close() {
    setOpen(false);
    trigger.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    const items = menuItems(list);
    const active = document.activeElement;
    const index = active instanceof HTMLElement ? items.indexOf(active) : -1;
    const move = (next: number) => {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(items.length - 1);
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") setOpen(false);
  }

  return (
    <div ref={anchor} class="spaces-menu-anchor">
      <button
        ref={(element) => {
          trigger = element;
          props.trigger(element);
        }}
        type="button"
        class="spaces-icon-btn skills-more"
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open()}
        aria-controls={open() ? menuId : undefined}
        disabled={props.disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreGlyph />
      </button>
      <Show when={open()}>
        <div
          ref={list}
          id={menuId}
          role="menu"
          aria-label={props.label}
          tabindex={-1}
          class="spaces-menu"
          onKeyDown={onKeyDown}
        >
          <For each={props.entries}>
            {(entry) => (
              <button
                type="button"
                role="menuitem"
                tabindex={-1}
                data-danger={entry.danger ? true : undefined}
                onClick={() => {
                  // Focus is back on the button first, so whatever the entry opens returns it there.
                  close();
                  entry.onSelect();
                }}
              >
                <span>{entry.label}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

type SkillDialogProps = {
  bot: Bot;
  skill: Skill;
  /** Add offers the starter kit; view only reads the playbook. */
  mode: "add" | "view";
  locked: boolean;
  onAdded: (result: AddSkillResult) => void;
  onPlans: () => void;
  onClose: () => void;
};

/** Adding a skill (its playbook folded away, then the starter kit), or reading its playbook. */
function SkillDialog(props: SkillDialogProps) {
  const id = createUniqueId();
  let dialog!: HTMLDialogElement;
  let primary: HTMLButtonElement | undefined;
  const tasks = () => props.skill.starter.tasks;
  const space = () => props.skill.starter.space;
  // Everything in the kit starts ticked, except tasks without an active subscription.
  // The dialog is made anew per skill, so what it opened with is read once.
  const [picked, setPicked] = createSignal<ReadonlySet<number>>(
    new Set(props.locked ? [] : tasks().map((_, index) => index)),
  );
  const [withSpace, setWithSpace] = createSignal(space() !== null);
  const [playbook, setPlaybook] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);

  // Native modal dialogs contain focus and make the view behind them inert; the
  // owner decides where focus goes afterwards.
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => {
      // Escape waits for an add in flight; a dialog the UA already closed must still go.
      if (!busy() || !dialog.hasAttribute("open")) props.onClose();
    },
    initialFocus: () => primary,
    restoreFocus: false,
  });

  const togglePick = (index: number) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
    setFailed(false);
  };

  const add = async (event: Event) => {
    event.preventDefault();
    if (props.mode !== "add" || busy()) return;
    setBusy(true);
    setFailed(false);
    const chosen = props.locked ? [] : [...picked()].sort((a, b) => a - b);
    try {
      const result = await rpc.skills.add({
        botId: props.bot.id,
        skillId: props.skill.id,
        starter: { tasks: chosen, space: space() !== null && withSpace() },
        // The zone travels only with starter tasks, which run on its clock.
        ...(chosen.length > 0 ? { timeZone: deviceTimeZone() } : {}),
      });
      props.onAdded(result);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  const pages = () => space()?.pages.length ?? 0;
  const kit = () => props.mode === "add" && (tasks().length > 0 || space() !== null);

  return (
    <dialog
      ref={dialog}
      class="schedule-dialog skills-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
    >
      <form class="schedule-dialog-form" aria-busy={busy()} onSubmit={(event) => void add(event)}>
        <header class="skills-dialog-head">
          <SkillTile skill={props.skill} large />
          <div class="skills-dialog-title">
            <span class="skills-dialog-eyebrow">
              {props.mode === "add" ? `Add to ${props.bot.name}` : `On ${props.bot.name}`}
            </span>
            <h2 id={`${id}-title`}>{props.skill.name}</h2>
            <p id={`${id}-description`}>{props.skill.description}</p>
            <SkillChips uses={props.skill.uses} />
          </div>
          <button
            type="button"
            class="icon-btn schedule-dialog-close"
            aria-label="Close"
            disabled={busy()}
            onClick={() => props.onClose()}
          >
            <CloseGlyph />
          </button>
        </header>
        <div class="schedule-dialog-body skills-dialog-body">
          <Show
            when={props.mode === "add"}
            fallback={
              <div class="skills-playbook">
                <Markdown source={playbookBody(props.skill.playbook)} />
              </div>
            }
          >
            <button
              type="button"
              class="schedule-advanced"
              aria-expanded={playbook()}
              aria-controls={`${id}-playbook`}
              onClick={() => setPlaybook((current) => !current)}
            >
              Playbook
              <ChevronGlyph />
            </button>
            <div id={`${id}-playbook`} class="skills-playbook" hidden={!playbook()}>
              <Markdown source={playbookBody(props.skill.playbook)} />
            </div>
          </Show>
          <Show when={kit()}>
            <fieldset class="skills-kit" disabled={busy()}>
              <legend>Starter kit</legend>
              <div class="skills-kit-card">
                <For each={tasks()}>
                  {(task, index) => (
                    <KitRow
                      label={firstLine(task.instruction)}
                      detail={recurrenceLabel({ days: [...task.days], time: task.time })}
                      glyph={<ClockGlyph />}
                      checked={!props.locked && picked().has(index())}
                      disabled={props.locked}
                      onChange={() => togglePick(index())}
                    />
                  )}
                </For>
                <Show when={space()}>
                  {(entry) => (
                    <KitRow
                      label={`${entry().name} space with ${pages()} ${pages() === 1 ? "page" : "pages"}`}
                      detail={entry()
                        .pages.map((page) => page.title)
                        .join(" · ")}
                      glyph={<StackGlyph />}
                      checked={withSpace()}
                      disabled={false}
                      onChange={() => {
                        setWithSpace((current) => !current);
                        setFailed(false);
                      }}
                    />
                  )}
                </Show>
              </div>
              <Show when={props.locked && tasks().length > 0}>
                <p class="schedule-note skills-kit-note">
                  Tasks need a plan.
                  <button type="button" class="text-btn" onClick={() => props.onPlans()}>
                    See plans
                  </button>
                </p>
              </Show>
            </fieldset>
          </Show>
        </div>
        <Show when={failed()}>
          <div class="schedule-dialog-lines">
            <p class="schedule-error" role="alert">
              {FAILED_COPY}
            </p>
          </div>
        </Show>
        <div class="schedule-dialog-foot">
          <Show
            when={props.mode === "add"}
            fallback={
              <button ref={primary} type="button" class="btn quiet" onClick={() => props.onClose()}>
                Close
              </button>
            }
          >
            <button
              type="button"
              class="btn quiet"
              disabled={busy()}
              onClick={() => props.onClose()}
            >
              Cancel
            </button>
            <button ref={primary} type="submit" class="btn" disabled={busy()}>
              {busy() ? "Adding…" : "Add skill"}
            </button>
          </Show>
        </div>
      </form>
    </dialog>
  );
}

type KitRowProps = {
  label: string;
  detail: string;
  glyph: JSX.Element;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
};

/** One starter item: a drawn checkbox, its name and when or what it is. */
function KitRow(props: KitRowProps) {
  const id = createUniqueId();
  return (
    <label class="skills-kit-row" data-disabled={props.disabled ? "" : undefined}>
      <span class="skills-check">
        <input
          type="checkbox"
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-detail`}
          checked={props.checked}
          disabled={props.disabled}
          onChange={() => props.onChange()}
        />
        <span class="skills-check-box" aria-hidden="true">
          <CheckGlyph />
        </span>
      </span>
      <span class="skills-kit-text">
        <span id={`${id}-label`} class="skills-kit-label">
          {props.label}
        </span>
        <span id={`${id}-detail`} class="skills-kit-detail">
          {props.detail}
        </span>
      </span>
      {props.glyph}
    </label>
  );
}

/** A starter task's instruction opens with a short label line; the details follow it. */
function firstLine(instruction: string): string {
  return instruction.split("\n")[0] ?? instruction;
}

/** The playbook without its own top heading: the dialog already names the skill. */
function playbookBody(playbook: string): string {
  return playbook.replace(/^# [^\n]*\n+/, "");
}

function UseGlyph(props: { use: SkillUse }) {
  return (
    <Switch>
      <Match when={props.use === "computer"}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path d="M9 21h6m-3-4v4" />
        </svg>
      </Match>
      <Match when={props.use === "spaces"}>
        <StackGlyph />
      </Match>
      <Match when={props.use === "schedule"}>
        <ClockGlyph />
      </Match>
      <Match when={props.use === "asks_you"}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 14a3 3 0 0 1-3 3H9l-5 4V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8Z" />
          <path d="M10 8.2a2.2 2.2 0 1 1 3 2c-.6.3-1 .7-1 1.3M12 14h.01" />
        </svg>
      </Match>
    </Switch>
  );
}

function ClockGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

function StackGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m12 3 9 5-9 5-9-5 9-5Z" />
      <path d="m3 13 9 5 9-5" />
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

function MoreGlyph() {
  return (
    <svg class="spaces-more" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 12h.01M12 12h.01M18 12h.01" />
    </svg>
  );
}

function CheckGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 12 5 5 9-10" />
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
