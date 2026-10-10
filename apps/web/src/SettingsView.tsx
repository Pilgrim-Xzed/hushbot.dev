import type { Me } from "@hush/contracts";
import { findPlan, PLAN_CURRENCY, PLANS, TERM_DAYS, termPrice } from "@hush/contracts";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import type { Accent } from "./lib/accent";
import { ACCENTS, accentPreference, setAccentPreference, subscribeAccent } from "./lib/accent";
import type { UpdateState, WhatsNew } from "./lib/desktop";
import { canSetTextSize } from "./lib/desktop";
import { createExternalStore } from "./lib/solid";
import type { TextSize } from "./lib/text-size";
import {
  setTextSizePreference,
  subscribeTextSize,
  TEXT_SIZES,
  textSizePreference,
} from "./lib/text-size";
import type { ThemePreference } from "./lib/theme";
import { setThemePreference, subscribeTheme, themePreference } from "./lib/theme";
import type { Typography } from "./lib/typography";
import {
  setTypographyPreference,
  subscribeTypography,
  TYPOGRAPHIES,
  typographyPreference,
} from "./lib/typography";
import { ToggleSwitch } from "./ScheduleView";

type SettingsViewProps = {
  me: Me;
  onPlans: () => void;
  onSignOut: () => void;
  /** The desktop updater; absent (or null) outside the desktop, which hides the Updates tab. */
  update?: UpdateState | null;
  onCheckForUpdates?: () => void;
  onInstallUpdate?: () => void;
  whatsNew?: WhatsNew | null;
  releaseNotesEnabled?: boolean;
  onToggleReleaseNotes?: (enabled: boolean) => void;
};

const THEMES: readonly { value: ThemePreference; label: string; description: string }[] = [
  { value: "light", label: "Light", description: "A brighter workspace" },
  { value: "dark", label: "Dark", description: "Black and charcoal" },
  { value: "system", label: "System", description: "Follow your device" },
];

const ACCENT_LABELS: Record<Accent, string> = {
  violet: "Violet",
  blue: "Blue",
  bronze: "Bronze",
  rose: "Rose",
  neutral: "Neutral",
  mono: "Monochrome",
};

const SECTIONS = ["Appearance", "Account", "Subscription"] as const;
const UPDATES_SECTION = "Updates";
type Section = (typeof SECTIONS)[number] | typeof UPDATES_SECTION;

const TYPOGRAPHY_LABELS: Record<Typography, { label: string; description: string }> = {
  macos: { label: "macOS", description: "System font" },
  hush: { label: "Hush", description: "Geist & Inter" },
  opencode: { label: "Default", description: "Inter & IBM Plex" },
};

const TEXT_SIZE_LABELS: Record<TextSize, string> = {
  0.9: "Small",
  1: "Default",
  1.1: "Large",
  1.25: "Larger",
  1.4: "Largest",
};

const percent = (size: number) => `${Math.round(size * 100)}%`;

const WHATS_NEW_MAX = 5;

export function SettingsView(props: SettingsViewProps) {
  const id = createUniqueId();
  const [section, setSection] = createSignal<Section>("Appearance");
  const preference = createExternalStore(subscribeTheme, themePreference);
  const accent = createExternalStore(subscribeAccent, accentPreference);
  const typography = createExternalStore(subscribeTypography, typographyPreference);
  const textSize = createExternalStore(subscribeTextSize, textSizePreference);
  const [saveFailed, setSaveFailed] = createSignal(false);
  const [accentSaveFailed, setAccentSaveFailed] = createSignal(false);
  const [typographySaveFailed, setTypographySaveFailed] = createSignal(false);
  const [textSizeSaveFailed, setTextSizeSaveFailed] = createSignal(false);
  const subscription = () => props.me.subscription;
  const plan = createMemo(() => {
    const current = subscription();
    return current ? findPlan(current.planId) : null;
  });
  const active = () => subscription()?.status === "active";
  const price = createMemo(() => {
    const current = subscription();
    const chosen = plan();
    return current && chosen ? termPrice(chosen, current.term) : null;
  });
  // The Updates tab exists only where a desktop shell reports an updater.
  const sections = createMemo<readonly Section[]>(() =>
    props.update == null ? SECTIONS : [...SECTIONS, UPDATES_SECTION],
  );
  const readyVersion = () => {
    const update = props.update;
    return update?.status === "ready" ? update.version : null;
  };
  const updateError = () => {
    const update = props.update;
    return update?.status === "error" ? UPDATE_ERRORS[update.code] : null;
  };

  function chooseTheme(next: ThemePreference) {
    setSaveFailed(!setThemePreference(next));
  }

  return (
    <section class="settings-view" aria-labelledby={`${id}-title`}>
      <header class="settings-head">
        <div class="settings-title">
          <SettingsGlyph />
          <h1 id={`${id}-title`}>Settings</h1>
        </div>
        <span class="settings-device">
          <DeviceGlyph /> This device
        </span>
      </header>
      <nav class="settings-nav" aria-label="Settings sections">
        <For each={sections()}>
          {(item) => (
            <button
              type="button"
              aria-current={section() === item ? "page" : undefined}
              aria-controls={`${id}-${item.toLowerCase()}-panel`}
              onClick={() => setSection(item)}
            >
              {item}
            </button>
          )}
        </For>
      </nav>
      <div class="settings-body">
        <div class="settings-content">
          <section
            id={`${id}-appearance-panel`}
            class="settings-section"
            aria-labelledby={`${id}-appearance`}
            hidden={section() !== "Appearance"}
          >
            <div class="settings-section-heading">
              <h2 id={`${id}-appearance`}>Appearance</h2>
              <p>A workspace that feels like yours.</p>
            </div>
            <fieldset class="settings-themes">
              <legend class="settings-sr-only">Color theme</legend>
              <For each={THEMES}>
                {(theme) => (
                  <label class="settings-theme">
                    <input
                      type="radio"
                      name={`${id}-theme`}
                      value={theme.value}
                      checked={preference() === theme.value}
                      onChange={() => chooseTheme(theme.value)}
                      aria-labelledby={`${id}-${theme.value}`}
                      aria-describedby={`${id}-${theme.value}-description`}
                    />
                    <span class="settings-theme-card">
                      <ThemePreview theme={theme.value} />
                      <span class="settings-theme-label">
                        <span id={`${id}-${theme.value}`} class="settings-theme-name">
                          {theme.label}
                        </span>
                        <span id={`${id}-${theme.value}-description`} class="settings-sr-only">
                          {theme.description}
                        </span>
                        <span class="settings-theme-check" aria-hidden="true">
                          <svg viewBox="0 0 20 20" aria-hidden="true">
                            <path d="m5 10 3 3 7-7" />
                          </svg>
                        </span>
                      </span>
                    </span>
                  </label>
                )}
              </For>
            </fieldset>
            <Show when={saveFailed()}>
              <p class="settings-error" role="alert">
                Applied for this session. This device couldn’t save your preference.
              </p>
            </Show>
            <fieldset
              class="settings-accents"
              aria-describedby={accentSaveFailed() ? `${id}-accent-error` : undefined}
            >
              <legend>Accent color</legend>
              <div class="settings-accent-options">
                <For each={ACCENTS}>
                  {(value) => (
                    <label class="settings-accent">
                      <input
                        type="radio"
                        name={`${id}-accent`}
                        value={value}
                        checked={accent() === value}
                        onChange={() => setAccentSaveFailed(!setAccentPreference(value))}
                      />
                      <span class="settings-accent-control">
                        <span class="settings-accent-swatch" data-accent={value} aria-hidden="true">
                          <svg viewBox="0 0 20 20" aria-hidden="true">
                            <path d="m5 10 3 3 7-7" />
                          </svg>
                        </span>
                        <span>{ACCENT_LABELS[value]}</span>
                      </span>
                    </label>
                  )}
                </For>
              </div>
            </fieldset>
            <Show when={accentSaveFailed()}>
              <p id={`${id}-accent-error`} class="settings-error" role="alert">
                Accent applied for this session. This device couldn’t save your color.
              </p>
            </Show>
            <fieldset
              class="settings-typography"
              aria-describedby={typographySaveFailed() ? `${id}-typography-error` : undefined}
            >
              <legend>Interface font</legend>
              <div class="settings-typography-options">
                <For each={TYPOGRAPHIES}>
                  {(value) => (
                    <label class="settings-font">
                      <input
                        type="radio"
                        name={`${id}-typography`}
                        value={value}
                        checked={typography() === value}
                        onChange={() => setTypographySaveFailed(!setTypographyPreference(value))}
                        aria-labelledby={`${id}-font-${value}`}
                        aria-describedby={`${id}-font-${value}-description`}
                      />
                      <span class="settings-font-control">
                        <span class="settings-font-sample" data-font={value} aria-hidden="true">
                          Aa
                        </span>
                        <span class="settings-font-copy">
                          <span id={`${id}-font-${value}`}>{TYPOGRAPHY_LABELS[value].label}</span>
                          <span id={`${id}-font-${value}-description`}>
                            {TYPOGRAPHY_LABELS[value].description}
                          </span>
                        </span>
                        <span class="settings-font-check" aria-hidden="true">
                          <svg viewBox="0 0 20 20" aria-hidden="true">
                            <path d="m5 10 3 3 7-7" />
                          </svg>
                        </span>
                      </span>
                    </label>
                  )}
                </For>
              </div>
            </fieldset>
            <Show when={typographySaveFailed()}>
              <p id={`${id}-typography-error`} class="settings-error" role="alert">
                Font applied for this session. This device couldn’t save your preference.
              </p>
            </Show>
            {/* The desktop zooms every window; a browser already has its own zoom. */}
            <Show when={canSetTextSize()}>
              <fieldset
                class="settings-text-size"
                aria-describedby={textSizeSaveFailed() ? `${id}-text-size-error` : undefined}
              >
                <legend>Text size</legend>
                <div class="settings-text-size-row">
                  <div class="settings-text-size-options">
                    <For each={TEXT_SIZES}>
                      {(value) => (
                        <label class="settings-text-size-option" title={TEXT_SIZE_LABELS[value]}>
                          <input
                            type="radio"
                            name={`${id}-text-size`}
                            value={value}
                            checked={textSize() === value}
                            onChange={() => setTextSizeSaveFailed(!setTextSizePreference(value))}
                            aria-label={`${TEXT_SIZE_LABELS[value]}, ${percent(value)}`}
                          />
                          <span
                            class="settings-text-size-sample"
                            style={{ "--sample": value }}
                            aria-hidden="true"
                          >
                            A
                          </span>
                        </label>
                      )}
                    </For>
                  </div>
                  <span class="settings-text-size-value" aria-hidden="true">
                    {percent(textSize())}
                  </span>
                </div>
              </fieldset>
              <Show when={textSizeSaveFailed()}>
                <p id={`${id}-text-size-error`} class="settings-error" role="alert">
                  Size applied for this session. This device couldn’t save your preference.
                </p>
              </Show>
            </Show>
            <p class="settings-save-note">Changes apply instantly and stay on this device.</p>
          </section>

          <section
            id={`${id}-account-panel`}
            class="settings-section"
            aria-labelledby={`${id}-account`}
            hidden={section() !== "Account"}
          >
            <div class="settings-section-heading settings-section-intro">
              <span class="settings-eyebrow">Private by default</span>
              <h2 id={`${id}-account`}>Account</h2>
              <p>One account number. No profile required.</p>
            </div>
            <div class="settings-account-rows">
              <div class="settings-account-access">
                <span class="settings-row-icon" aria-hidden="true">
                  <KeyGlyph />
                </span>
                <div class="settings-row-copy">
                  <div class="settings-row-heading">
                    <h3>Account number</h3>
                    <span
                      class="settings-tag"
                      data-state={props.me.backupConfirmed ? "active" : "muted"}
                    >
                      {props.me.backupConfirmed ? "Backup confirmed" : "Backup not confirmed"}
                    </span>
                  </div>
                  <p>Your number was shown once when you joined. Hush can’t retrieve it.</p>
                  <p>Keep your saved copy safe. You’ll need it to sign in again.</p>
                </div>
              </div>
              <dl class="settings-account-meta">
                <dt>Account created</dt>
                <dd>
                  <SettingsDate value={props.me.createdAt} />
                </dd>
              </dl>
            </div>
            <section class="settings-session" aria-labelledby={`${id}-session`}>
              <div class="settings-row">
                <span class="settings-row-icon" aria-hidden="true">
                  <DeviceGlyph />
                </span>
                <div class="settings-row-copy">
                  <h3 id={`${id}-session`}>Current session</h3>
                  <p>Signed in on this device.</p>
                </div>
                <button type="button" class="settings-action" onClick={() => props.onSignOut()}>
                  Sign out <ExitGlyph />
                </button>
              </div>
              <p class="settings-session-note">
                Have your saved account number before signing out.
              </p>
            </section>
          </section>

          <section
            id={`${id}-subscription-panel`}
            class="settings-section"
            aria-labelledby={`${id}-subscription`}
            hidden={section() !== "Subscription"}
          >
            <div class="settings-section-heading settings-section-intro">
              <span class="settings-eyebrow">Your workspace plan</span>
              <h2 id={`${id}-subscription`}>Subscription</h2>
              <p>Computer access, on your terms.</p>
            </div>
            <div
              class="settings-plan"
              data-state={active() ? "active" : subscription() ? "expired" : "none"}
            >
              <div class="settings-plan-heading">
                <div class="settings-plan-identity">
                  <span
                    class="settings-tag"
                    data-state={active() ? "active" : subscription() ? "expired" : "muted"}
                  >
                    {active() ? "Active" : subscription() ? "Expired" : "Not subscribed"}
                  </span>
                  <h3>{plan()?.name ?? "No plan yet"}</h3>
                  <p>
                    {active()
                      ? "Messages and computers are available."
                      : subscription()
                        ? "Renew to send messages and start computers."
                        : "Choose a plan to send messages and start a computer."}
                  </p>
                </div>
                <button
                  type="button"
                  class="settings-action settings-action-primary"
                  onClick={() => props.onPlans()}
                >
                  {active() ? "Manage plan" : subscription() ? "Renew plan" : "Choose a plan"}{" "}
                  <ArrowGlyph />
                </button>
              </div>
              <Show when={subscription()}>
                {(subscription) => (
                  <dl class="settings-plan-details">
                    <Show when={price() !== null}>
                      <div class="settings-plan-price">
                        <dt>Current catalog price</dt>
                        <dd>
                          <strong>{formatPrice(price() ?? 0)}</strong>
                          <span> / {TERM_DAYS[subscription().term]} days</span>
                        </dd>
                      </div>
                    </Show>
                    <div>
                      <dt>Term</dt>
                      <dd>{subscription().term === "year" ? "Yearly" : "Monthly"}</dd>
                    </div>
                    <div>
                      <dt>{active() ? "Access until" : "Ended"}</dt>
                      <dd>
                        <SettingsDate value={subscription().currentPeriodEnd} />
                      </dd>
                    </div>
                  </dl>
                )}
              </Show>
            </div>
            <Show
              when={plan()}
              fallback={
                <section class="settings-plan-options" aria-labelledby={`${id}-plan-options`}>
                  <h3 id={`${id}-plan-options`}>Find your fit</h3>
                  <dl>
                    <For each={PLANS}>
                      {(option) => (
                        <div>
                          <dt>{option.name}</dt>
                          <dd>
                            <Show when={option.monthlyPrice !== null} fallback="See plans">
                              <strong>{formatPrice(option.monthlyPrice ?? 0)}</strong>
                              <span> / {TERM_DAYS.month} days</span>
                            </Show>
                            <small>
                              Up to {option.maxBots} {option.maxBots === 1 ? "bot" : "bots"}
                            </small>
                          </dd>
                        </div>
                      )}
                    </For>
                  </dl>
                </section>
              }
            >
              {(plan) => (
                <section class="settings-plan-inclusions" aria-labelledby={`${id}-included`}>
                  <div class="settings-row-heading">
                    <h3 id={`${id}-included`}>
                      {active() ? "Included in your plan" : "Included when renewed"}
                    </h3>
                    <span class="settings-allowance">
                      Up to {plan().maxBots} {plan().maxBots === 1 ? "bot" : "bots"}
                    </span>
                  </div>
                  <ul>
                    <li>
                      <CheckGlyph />
                      <span>Confidential</span>
                    </li>
                  </ul>
                </section>
              )}
            </Show>
            <div class="settings-renewal-note">
              <PeriodGlyph />
              <div>
                <h3>No automatic renewal</h3>
                <p>Plans don’t renew automatically. Access ends with your purchased term.</p>
              </div>
            </div>
          </section>

          <Show when={props.update}>
            {(update) => (
              <section
                id={`${id}-updates-panel`}
                class="settings-section"
                aria-labelledby={`${id}-updates`}
                hidden={section() !== UPDATES_SECTION}
              >
                <div class="settings-section-heading settings-section-intro">
                  <span class="settings-eyebrow">This device</span>
                  <h2 id={`${id}-updates`}>Updates</h2>
                  <p>Hush checks on its own and installs when you restart.</p>
                </div>
                <div class="settings-updates">
                  <div class="settings-row">
                    <span class="settings-row-icon" aria-hidden="true">
                      <UpdateGlyph />
                    </span>
                    <div class="settings-row-copy">
                      <h3>Desktop app</h3>
                      <Show when={readyVersion()}>{(version) => <p>Version {version()}</p>}</Show>
                    </div>
                    <Switch
                      fallback={
                        <button
                          type="button"
                          class="settings-action settings-action-primary"
                          disabled={update().status !== "idle"}
                          onClick={() => props.onCheckForUpdates?.()}
                        >
                          {UPDATE_LABELS[update().status]}
                        </button>
                      }
                    >
                      <Match when={update().status === "ready"}>
                        <button
                          type="button"
                          class="settings-action settings-action-primary"
                          onClick={() => props.onInstallUpdate?.()}
                        >
                          Restart to update
                        </button>
                      </Match>
                      <Match when={update().status === "error"}>
                        <button
                          type="button"
                          class="settings-action"
                          onClick={() => props.onCheckForUpdates?.()}
                        >
                          Try again
                        </button>
                      </Match>
                    </Switch>
                  </div>
                  <Show when={updateError()}>
                    {(message) => (
                      <p class="settings-error" role="alert">
                        {message()}
                      </p>
                    )}
                  </Show>
                  <div class="settings-row">
                    <span class="settings-row-icon" aria-hidden="true">
                      <SparkGlyph />
                    </span>
                    <div class="settings-row-copy">
                      <h3>What’s new</h3>
                      <p>Shown once after each update.</p>
                    </div>
                    <ToggleSwitch
                      id={`${id}-release-notes`}
                      label="Show what’s new after updates"
                      checked={props.releaseNotesEnabled ?? true}
                      disabled={!props.onToggleReleaseNotes}
                      onChange={() =>
                        props.onToggleReleaseNotes?.(!(props.releaseNotesEnabled ?? true))
                      }
                    />
                  </div>
                </div>
                <Show when={props.whatsNew}>
                  {(whatsNew) => (
                    <section class="settings-whats-new" aria-labelledby={`${id}-whats-new`}>
                      <h3 id={`${id}-whats-new`}>What’s new in {whatsNew().version}</h3>
                      <ul>
                        <For each={whatsNew().items.slice(0, WHATS_NEW_MAX)}>
                          {(item) => (
                            <li>
                              <CheckGlyph />
                              <span>{item}</span>
                            </li>
                          )}
                        </For>
                      </ul>
                    </section>
                  )}
                </Show>
              </section>
            )}
          </Show>
          <p class="settings-privacy-note">
            <LockGlyph /> No analytics. No third-party tracking.
          </p>
        </div>
      </div>
    </section>
  );
}

/** The one button's label per updater state; `ready` and `error` have their own buttons. */
const UPDATE_LABELS: Record<UpdateState["status"], string> = {
  disabled: "Check for updates",
  idle: "Check for updates",
  checking: "Checking…",
  downloading: "Downloading…",
  "up-to-date": "Up to date",
  installing: "Restarting…",
  ready: "Restart to update",
  error: "Try again",
};

const UPDATE_ERRORS: Record<Extract<UpdateState, { status: "error" }>["code"], string> = {
  offline: "Couldn’t check for updates.",
  feed: "Couldn’t check for updates.",
  download: "Couldn’t download the update.",
  install: "Couldn’t install the update.",
};

function formatPrice(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: PLAN_CURRENCY,
    maximumFractionDigits: 0,
  }).format(value);
}

function SettingsDate(props: { value: string }) {
  return (
    <time datetime={props.value}>
      {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(props.value))}
    </time>
  );
}

function KeyGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="8" cy="9" r="4" />
      <path d="m11 12 8 8m-2-2 3-3m-6 0 3-3" />
    </svg>
  );
}

function CheckGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m4 10 4 4 8-8" />
    </svg>
  );
}

function PeriodGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function UpdateGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 4v11m-4-4 4 4 4-4M5 19h14" />
    </svg>
  );
}

function SparkGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 4v4m0 8v4M4 12h4m8 0h4m-9-5 2 5 5 2-5 2-2 5-2-5-5-2 5-2z" />
    </svg>
  );
}

function ThemePreview(props: { theme: ThemePreference }) {
  return (
    <span class="settings-theme-preview" data-preview={props.theme} aria-hidden="true">
      <span class="settings-preview-rail">
        <i />
        <i />
        <i />
      </span>
      <span class="settings-preview-chat">
        <i />
        <i />
        <i />
        <span>
          <b />
        </span>
      </span>
    </span>
  );
}
function SettingsGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 7h16M4 17h16M8 4v6m8 4v6" />
    </svg>
  );
}
function DeviceGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8m-4-4v4" />
    </svg>
  );
}
function LockGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="10" width="14" height="11" rx="3" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />
    </svg>
  );
}
function ExitGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M8 3H4v14h4m4-11 4 4-4 4M8 10h8" />
    </svg>
  );
}
function ArrowGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M4 10h12m-4-4 4 4-4 4" />
    </svg>
  );
}
