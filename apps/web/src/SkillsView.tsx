import type { AddSkillResult, Bot, BotSkill, SkillStarterSkip } from "@hush/contracts";
import type { Skill, SkillId, SkillUse } from "@hush/contracts/skills";
import { findSkill, SKILLS } from "@hush/contracts/skills";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { Markdown } from "./lib/markdown";
import { rpc } from "./lib/rpc";
import { deviceTimeZone, recurrenceLabel } from "./lib/schedule-format";
import { SKILL_ART, SkillIcon } from "./lib/skill-icons";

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

const FAILED_COPY = "Something went wrong.";

/**
 * A bot's skills: the ones on it (each can be turned off or removed), and the rest
 * of the built-in library to add. Playbooks are first-party catalog text; what a
 * starter kit creates is the owner's own from then on.
 */
export function SkillsView({ bot, locked, onPlans, onCount, onOpenView, onBack }: SkillsViewProps) {
  const headingId = useId();
  const onBotId = useId();
  const libraryId = useId();
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  // Null while loading; the count is never reported until the list is known.
  const [skills, setSkills] = useState<BotSkill[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [added, setAdded] = useState<Added | null>(null);
  const [pending, setPending] = useState<ReadonlySet<SkillId>>(new Set());
  const [failed, setFailed] = useState<SkillId | null>(null);
  const [confirming, setConfirming] = useState<SkillId | null>(null);
  const [query, setQuery] = useState("");
  const [capability, setCapability] = useState<SkillUse | "all">("all");
  const opener = useRef<Element | null>(null);
  // Where focus goes once the next render has settled (a moved card, a closed dialog).
  const focusNext = useRef<(() => Element | null | undefined) | null>(null);
  const [settled, setSettled] = useState(0);
  const reportCount = useRef(onCount);
  reportCount.current = onCount;

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt re-runs the effect to retry a failed load
  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    rpc.skills
      .list({ botId: bot.id })
      .then(({ skills: loaded }) => {
        if (!cancelled) setSkills(loaded);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [bot.id, attempt]);

  const count = skills === null ? null : skills.filter((skill) => skill.enabled).length;
  useEffect(() => {
    if (count !== null) reportCount.current(count);
  }, [count]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: settled marks a render whose focus target is ready
  useEffect(() => {
    const find = focusNext.current;
    if (!find) return;
    focusNext.current = null;
    const target = find();
    if (target instanceof HTMLElement && target !== document.body && target.isConnected) {
      target.focus();
      if (document.activeElement === target) return;
    }
    heading.current?.focus();
  }, [settled]);

  const focusSoon = (find: () => Element | null | undefined) => {
    focusNext.current = find;
    setSettled((current) => current + 1);
  };
  const inCard = (skillId: SkillId, selector: string) => () =>
    root.current?.querySelector(`[data-skill="${skillId}"] ${selector}`);

  const open = (mode: Opened["mode"], skill: Skill) => {
    opener.current = document.activeElement;
    setFailed(null);
    setOpened({ mode, skill });
  };

  const close = () => {
    setOpened(null);
    const previous = opener.current;
    opener.current = null;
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
        botId: bot.id,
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
      await rpc.skills.remove({ botId: bot.id, skillId });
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
    opener.current = null;
    // The card moved up to the bot's skills; its switch takes focus.
    focusSoon(inCard(skill.id, "[role='switch']"));
  };

  const onBot = (skills ?? []).flatMap((botSkill) => {
    const skill = findSkill(botSkill.skillId);
    return skill ? [{ skill, botSkill }] : [];
  });
  const addedIds = new Set(skills?.map((skill) => skill.skillId));
  const library = SKILLS.filter((skill) => !addedIds.has(skill.id));
  const search = query.trim().toLowerCase();
  const matching = library.filter(
    (skill) =>
      (capability === "all" || skill.uses.includes(capability)) &&
      [skill.name, skill.description, ...skill.uses.map((use) => USE_NAMES[use])]
        .join(" ")
        .toLowerCase()
        .includes(search),
  );

  return (
    <section ref={root} className="skills-view" aria-labelledby={headingId}>
      <div className="skills-body">
        <div className="skills-content">
          <header className="skills-head">
            {onBack ? (
              <button type="button" className="skills-back" onClick={onBack}>
                <BackGlyph />
                Back to chat
              </button>
            ) : null}
            <div className="skills-intro">
              <div>
                <h2 id={headingId} ref={heading} tabIndex={-1}>
                  Skills
                </h2>
                <p>Playbooks for the way {bot.name} works.</p>
              </div>
              {count !== null ? (
                <span className="skills-enabled-count">{count} enabled</span>
              ) : null}
            </div>
          </header>
          <div className="skills-status" role="status">
            {added ? (
              <>
                <p>
                  {added.name} added.
                  {added.tasks > 0 ? (
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => onOpenView("schedule")}
                    >
                      See tasks
                    </button>
                  ) : null}
                  {added.pages > 0 ? (
                    <button type="button" className="text-btn" onClick={() => onOpenView("spaces")}>
                      See pages
                    </button>
                  ) : null}
                </p>
                {added.skipped === "needs_plan" ? (
                  <p className="skills-status-skip">
                    Some tasks need a plan.
                    <button type="button" className="text-btn" onClick={onPlans}>
                      See plans
                    </button>
                  </p>
                ) : added.skipped === "limit" ? (
                  <p className="skills-status-skip">A task or workspace space limit was reached.</p>
                ) : null}
              </>
            ) : null}
          </div>
          {loadFailed ? (
            <div className="skills-load-error" role="alert">
              <p>Couldn’t load skills.</p>
              <button
                type="button"
                className="btn quiet"
                onClick={() => setAttempt((current) => current + 1)}
              >
                Try again
              </button>
            </div>
          ) : skills === null ? (
            <p className="skills-loading">Loading skills…</p>
          ) : (
            <>
              {onBot.length > 0 ? (
                <section className="skills-section" aria-labelledby={onBotId}>
                  <div className="skills-section-head">
                    <h3 id={onBotId}>On {bot.name}</h3>
                    <span className="skills-section-count">{onBot.length} added</span>
                  </div>
                  <ul className="skills-grid skills-installed">
                    {onBot.map(({ skill, botSkill }) => (
                      <AddedCard
                        key={skill.id}
                        skill={skill}
                        enabled={botSkill.enabled}
                        busy={pending.has(skill.id)}
                        failed={failed === skill.id}
                        confirming={confirming === skill.id}
                        onToggle={() => void toggle(botSkill)}
                        onView={() => open("view", skill)}
                        onAskRemove={() => {
                          setFailed(null);
                          setConfirming(skill.id);
                        }}
                        onCancelRemove={() => setConfirming(null)}
                        onRemove={() => void remove(skill.id)}
                      />
                    ))}
                  </ul>
                </section>
              ) : null}
              <section className="skills-section skills-library" aria-labelledby={libraryId}>
                <div className="skills-library-toolbar">
                  <div className="skills-section-head">
                    <h3 id={libraryId}>Library</h3>
                    <span className="skills-section-count" aria-live="polite" aria-atomic="true">
                      {search || capability !== "all"
                        ? `${matching.length} found`
                        : `${library.length} available`}
                    </span>
                  </div>
                  {library.length > 0 ? (
                    <label className="skills-search">
                      <SearchGlyph />
                      <input
                        ref={searchInput}
                        type="search"
                        aria-label="Search skills"
                        placeholder="Find a skill…"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                    </label>
                  ) : null}
                </div>
                {library.length > 0 ? (
                  <fieldset className="skills-filters" aria-label="Filter skills">
                    <button
                      type="button"
                      aria-pressed={capability === "all"}
                      onClick={() => setCapability("all")}
                    >
                      All skills
                    </button>
                    {Object.entries(USE_NAMES).map(([use, name]) => (
                      <button
                        key={use}
                        type="button"
                        aria-pressed={capability === use}
                        onClick={() => setCapability(use as SkillUse)}
                      >
                        <UseGlyph use={use as SkillUse} />
                        {name}
                      </button>
                    ))}
                  </fieldset>
                ) : null}
                {library.length === 0 ? (
                  <p className="skills-empty">Every skill is on {bot.name}.</p>
                ) : matching.length === 0 ? (
                  <div className="skills-empty">
                    <p>
                      {search ? "No skills match that search." : "No skills use this capability."}
                    </p>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => {
                        setQuery("");
                        setCapability("all");
                        searchInput.current?.focus();
                      }}
                    >
                      {capability === "all" ? "Clear search" : "Reset filters"}
                    </button>
                  </div>
                ) : (
                  <ul className="skills-grid">
                    {matching.map((skill) => (
                      <LibraryCard key={skill.id} skill={skill} onAdd={() => open("add", skill)} />
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </div>
      {opened !== null ? (
        <SkillDialog
          key={`${opened.mode}-${opened.skill.id}`}
          bot={bot}
          skill={opened.skill}
          mode={opened.mode}
          locked={locked}
          onAdded={(result) => onAdded(result, opened.skill)}
          onPlans={() => {
            // A modal left open under the plans page would keep it inert.
            setOpened(null);
            opener.current = null;
            onPlans();
          }}
          onClose={close}
        />
      ) : null}
    </section>
  );
}

type CardProps = {
  skill: Skill;
  /** Labels the card's own actions with its description. */
  descriptionId: string;
  off?: boolean;
  actions: ReactNode;
  /** Takes the place of the description and chips (the remove confirmation). */
  replace?: ReactNode;
  children?: ReactNode;
};

/** The card both sections share: icon, name, two-line description and what it uses. */
function SkillCard({ skill, descriptionId, off, actions, replace, children }: CardProps) {
  return (
    <li className="skills-card" data-skill={skill.id} data-off={off ? "" : undefined}>
      <SkillTile skill={skill} />
      <h4 className="skills-card-name">{skill.name}</h4>
      {replace ?? (
        <>
          <p id={descriptionId} className="skills-card-description">
            {skill.description}
          </p>
          <SkillChips uses={skill.uses} />
        </>
      )}
      <div className="skills-card-actions">{actions}</div>
      {children}
    </li>
  );
}

/** A library card: its Add pill covers the whole card, so the card itself is one button. */
function LibraryCard({ skill, onAdd }: { skill: Skill; onAdd: () => void }) {
  const descriptionId = useId();
  return (
    <SkillCard
      skill={skill}
      descriptionId={descriptionId}
      actions={
        <button
          type="button"
          className="skills-add"
          aria-label={`Add ${skill.name}`}
          aria-describedby={descriptionId}
          onClick={onAdd}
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

function AddedCard({
  skill,
  enabled,
  busy,
  failed,
  confirming,
  onToggle,
  onView,
  onAskRemove,
  onCancelRemove,
  onRemove,
}: AddedCardProps) {
  const descriptionId = useId();
  const more = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  // The confirmation takes focus on its safe choice and gives it back to the menu,
  // unless focus has already moved on (another card's confirmation).
  useEffect(() => {
    if (confirming) {
      wasConfirming.current = true;
      keep.current?.focus();
    } else if (wasConfirming.current) {
      wasConfirming.current = false;
      const card = more.current?.closest("li");
      const active = document.activeElement;
      if (card && (!active || active === document.body || card.contains(active))) {
        more.current?.focus();
      }
    }
  }, [confirming]);

  const onConfirmKey = (event: ReactKeyboardEvent<HTMLFieldSetElement>) => {
    if (event.key !== "Escape" || busy) return;
    event.preventDefault();
    event.stopPropagation();
    onCancelRemove();
  };

  return (
    <SkillCard
      skill={skill}
      descriptionId={descriptionId}
      off={!enabled}
      replace={
        confirming ? (
          <fieldset className="skills-confirm" onKeyDown={onConfirmKey}>
            <legend>Remove {skill.name}? Its tasks and pages stay.</legend>
            <div className="skills-confirm-actions">
              <button
                ref={keep}
                type="button"
                className="btn quiet"
                disabled={busy}
                onClick={onCancelRemove}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn skills-confirm-remove"
                disabled={busy}
                onClick={onRemove}
              >
                Remove
              </button>
            </div>
          </fieldset>
        ) : undefined
      }
      actions={
        <>
          <span className="skills-enabled-label" aria-hidden="true">
            {enabled ? "Enabled" : "Off"}
          </span>
          <span className="schedule-switch skills-switch">
            <input
              type="checkbox"
              role="switch"
              aria-label={`Use ${skill.name}`}
              aria-checked={enabled}
              aria-describedby={confirming ? undefined : descriptionId}
              checked={enabled}
              disabled={busy}
              onChange={onToggle}
            />
            <span className="schedule-switch-track" aria-hidden="true" />
          </span>
          <CardMenu
            trigger={more}
            label={`${skill.name} options`}
            disabled={busy}
            entries={[
              { label: "View playbook", onSelect: onView },
              { label: "Remove skill", danger: true, onSelect: onAskRemove },
            ]}
          />
        </>
      }
    >
      {failed ? (
        <p className="skills-card-error" role="alert">
          {FAILED_COPY}
        </p>
      ) : null}
    </SkillCard>
  );
}

function SkillTile({ skill, large = false }: { skill: Skill; large?: boolean }) {
  return (
    <span
      className={large ? "skills-tile skills-tile-large" : "skills-tile"}
      data-tone={SKILL_ART[skill.id].tone}
    >
      <SkillIcon skillId={skill.id} />
    </span>
  );
}

function SkillChips({ uses }: { uses: readonly SkillUse[] }) {
  return (
    <ul className="skills-chips">
      {uses.map((use) => (
        <li key={use} className="skills-chip">
          <UseGlyph use={use} />
          {USE_NAMES[use]}
        </li>
      ))}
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
  /** The … button, so the card can hand focus back to it. */
  trigger: RefObject<HTMLButtonElement | null>;
  /** The button's and the menu's accessible name. */
  label: string;
  disabled: boolean;
  entries: readonly MenuEntry[];
};

function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return [...(menu?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])];
}

/**
 * The card's … menu, drawn like the Spaces menus. Arrow keys, Home and End move
 * through the items; choosing one or Escape closes it and returns focus to the
 * button; Tab or a press outside closes it.
 */
function CardMenu({ trigger, label, disabled, entries }: CardMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    list.current?.scrollIntoView?.({ block: "nearest" });
    menuItems(list.current)[0]?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = menuItems(list.current);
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
    <div ref={anchor} className="spaces-menu-anchor">
      <button
        ref={trigger}
        type="button"
        className="spaces-icon-btn skills-more"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreGlyph />
      </button>
      {open ? (
        <div
          ref={list}
          id={menuId}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          className="spaces-menu"
          onKeyDown={onKeyDown}
        >
          {entries.map((entry) => (
            <button
              key={entry.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              data-danger={entry.danger ? true : undefined}
              onClick={() => {
                // Focus is back on the button first, so whatever the entry opens returns it there.
                close();
                entry.onSelect();
              }}
            >
              <span>{entry.label}</span>
            </button>
          ))}
        </div>
      ) : null}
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
function SkillDialog({ bot, skill, mode, locked, onAdded, onPlans, onClose }: SkillDialogProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const primary = useRef<HTMLButtonElement>(null);
  const { tasks, space } = skill.starter;
  // Everything in the kit starts ticked, except tasks without an active subscription.
  const [picked, setPicked] = useState<ReadonlySet<number>>(
    () => new Set(locked ? [] : tasks.map((_, index) => index)),
  );
  const [withSpace, setWithSpace] = useState(space !== null);
  const [playbook, setPlaybook] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    mounted.current = true;
    // Native modal dialogs contain focus and make the view behind them inert.
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    primary.current?.focus();
    return () => {
      mounted.current = false;
      if (typeof node.close === "function") node.close();
    };
  }, []);

  const togglePick = (index: number) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
    setFailed(false);
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (mode !== "add" || busy) return;
    setBusy(true);
    setFailed(false);
    const chosen = locked ? [] : [...picked].sort((a, b) => a - b);
    try {
      const result = await rpc.skills.add({
        botId: bot.id,
        skillId: skill.id,
        starter: { tasks: chosen, space: space !== null && withSpace },
        // The zone travels only with starter tasks, which run on its clock.
        ...(chosen.length > 0 ? { timeZone: deviceTimeZone() } : {}),
      });
      onAdded(result);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  const pages = space?.pages.length ?? 0;
  const kit = mode === "add" && (tasks.length > 0 || space !== null);

  return (
    <dialog
      ref={dialog}
      className="schedule-dialog skills-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => {
        // The browser may close it on its own (a repeated Escape); follow along.
        if (mounted.current && !dialog.current?.open) onClose();
      }}
    >
      <form className="schedule-dialog-form" aria-busy={busy} onSubmit={(event) => void add(event)}>
        <header className="skills-dialog-head">
          <SkillTile skill={skill} large />
          <div className="skills-dialog-title">
            <span className="skills-dialog-eyebrow">
              {mode === "add" ? `Add to ${bot.name}` : `On ${bot.name}`}
            </span>
            <h2 id={`${id}-title`}>{skill.name}</h2>
            <p id={`${id}-description`}>{skill.description}</p>
            <SkillChips uses={skill.uses} />
          </div>
          <button
            type="button"
            className="icon-btn schedule-dialog-close"
            aria-label="Close"
            disabled={busy}
            onClick={onClose}
          >
            <CloseGlyph />
          </button>
        </header>
        <div className="schedule-dialog-body skills-dialog-body">
          {mode === "add" ? (
            <>
              <button
                type="button"
                className="schedule-advanced"
                aria-expanded={playbook}
                aria-controls={`${id}-playbook`}
                onClick={() => setPlaybook((current) => !current)}
              >
                Playbook
                <ChevronGlyph />
              </button>
              <div id={`${id}-playbook`} className="skills-playbook" hidden={!playbook}>
                <Markdown source={playbookBody(skill.playbook)} />
              </div>
            </>
          ) : (
            <div className="skills-playbook">
              <Markdown source={playbookBody(skill.playbook)} />
            </div>
          )}
          {kit ? (
            <fieldset className="skills-kit" disabled={busy}>
              <legend>Starter kit</legend>
              <div className="skills-kit-card">
                {tasks.map((task, index) => (
                  <KitRow
                    // biome-ignore lint/suspicious/noArrayIndexKey: a kit's tasks are fixed catalog entries, picked by index
                    key={index}
                    label={firstLine(task.instruction)}
                    detail={recurrenceLabel({ days: [...task.days], time: task.time })}
                    glyph={<ClockGlyph />}
                    checked={!locked && picked.has(index)}
                    disabled={locked}
                    onChange={() => togglePick(index)}
                  />
                ))}
                {space ? (
                  <KitRow
                    label={`${space.name} space with ${pages} ${pages === 1 ? "page" : "pages"}`}
                    detail={space.pages.map((page) => page.title).join(" · ")}
                    glyph={<StackGlyph />}
                    checked={withSpace}
                    disabled={false}
                    onChange={() => {
                      setWithSpace((current) => !current);
                      setFailed(false);
                    }}
                  />
                ) : null}
              </div>
              {locked && tasks.length > 0 ? (
                <p className="schedule-note skills-kit-note">
                  Tasks need a plan.
                  <button type="button" className="text-btn" onClick={onPlans}>
                    See plans
                  </button>
                </p>
              ) : null}
            </fieldset>
          ) : null}
        </div>
        {failed ? (
          <div className="schedule-dialog-lines">
            <p className="schedule-error" role="alert">
              {FAILED_COPY}
            </p>
          </div>
        ) : null}
        <div className="schedule-dialog-foot">
          {mode === "add" ? (
            <>
              <button type="button" className="btn quiet" disabled={busy} onClick={onClose}>
                Cancel
              </button>
              <button ref={primary} type="submit" className="btn" disabled={busy}>
                {busy ? "Adding…" : "Add skill"}
              </button>
            </>
          ) : (
            <button ref={primary} type="button" className="btn quiet" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

type KitRowProps = {
  label: string;
  detail: string;
  glyph: ReactNode;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
};

/** One starter item: a drawn checkbox, its name and when or what it is. */
function KitRow({ label, detail, glyph, checked, disabled, onChange }: KitRowProps) {
  const id = useId();
  return (
    <label className="skills-kit-row" data-disabled={disabled ? "" : undefined}>
      <span className="skills-check">
        <input
          type="checkbox"
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-detail`}
          checked={checked}
          disabled={disabled}
          onChange={onChange}
        />
        <span className="skills-check-box" aria-hidden="true">
          <CheckGlyph />
        </span>
      </span>
      <span className="skills-kit-text">
        <span id={`${id}-label`} className="skills-kit-label">
          {label}
        </span>
        <span id={`${id}-detail`} className="skills-kit-detail">
          {detail}
        </span>
      </span>
      {glyph}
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

function UseGlyph({ use }: { use: SkillUse }) {
  switch (use) {
    case "computer":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path d="M9 21h6m-3-4v4" />
        </svg>
      );
    case "spaces":
      return <StackGlyph />;
    case "schedule":
      return <ClockGlyph />;
    case "asks_you":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 14a3 3 0 0 1-3 3H9l-5 4V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8Z" />
          <path d="M10 8.2a2.2 2.2 0 1 1 3 2c-.6.3-1 .7-1 1.3M12 14h.01" />
        </svg>
      );
  }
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
    <svg className="spaces-more" viewBox="0 0 24 24" aria-hidden="true">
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
