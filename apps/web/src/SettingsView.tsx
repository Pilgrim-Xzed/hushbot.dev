import type { Me } from "@hush/contracts";
import { findPlan, PLAN_CURRENCY, PLANS, TERM_DAYS, termPrice } from "@hush/contracts";
import { useId, useState, useSyncExternalStore } from "react";
import type { Accent } from "./lib/accent";
import { ACCENTS, accentPreference, setAccentPreference, subscribeAccent } from "./lib/accent";
import { COMPUTER_LABELS } from "./lib/bot-identity";
import type { ThemePreference } from "./lib/theme";
import { setThemePreference, subscribeTheme, themePreference } from "./lib/theme";
import type { Typography } from "./lib/typography";
import {
  setTypographyPreference,
  subscribeTypography,
  TYPOGRAPHIES,
  typographyPreference,
} from "./lib/typography";

type SettingsViewProps = {
  me: Me;
  onPlans: () => void;
  onSignOut: () => void;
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

const TYPOGRAPHY_LABELS: Record<Typography, { label: string; description: string }> = {
  macos: { label: "macOS", description: "System font" },
  hush: { label: "Hush", description: "Geist & Inter" },
  opencode: { label: "Default", description: "Inter & IBM Plex" },
};

export function SettingsView({ me, onPlans, onSignOut }: SettingsViewProps) {
  const id = useId();
  const [section, setSection] = useState<(typeof SECTIONS)[number]>("Appearance");
  const preference = useSyncExternalStore(subscribeTheme, themePreference);
  const accent = useSyncExternalStore(subscribeAccent, accentPreference);
  const typography = useSyncExternalStore(subscribeTypography, typographyPreference);
  const [saveFailed, setSaveFailed] = useState(false);
  const [accentSaveFailed, setAccentSaveFailed] = useState(false);
  const [typographySaveFailed, setTypographySaveFailed] = useState(false);
  const subscription = me.subscription;
  const plan = subscription ? findPlan(subscription.planId) : null;
  const active = subscription?.status === "active";
  const price = subscription && plan ? termPrice(plan, subscription.term) : null;

  function chooseTheme(next: ThemePreference) {
    setSaveFailed(!setThemePreference(next));
  }

  return (
    <section className="settings-view" aria-labelledby={`${id}-title`}>
      <header className="settings-head">
        <div className="settings-title">
          <SettingsGlyph />
          <h1 id={`${id}-title`}>Settings</h1>
        </div>
        <span className="settings-device">
          <DeviceGlyph /> This device
        </span>
      </header>
      <nav className="settings-nav" aria-label="Settings sections">
        {SECTIONS.map((item) => (
          <button
            type="button"
            key={item}
            aria-current={section === item ? "page" : undefined}
            aria-controls={`${id}-${item.toLowerCase()}-panel`}
            onClick={() => setSection(item)}
          >
            {item}
          </button>
        ))}
      </nav>
      <div className="settings-body">
        <div className="settings-content">
          <section
            id={`${id}-appearance-panel`}
            className="settings-section"
            aria-labelledby={`${id}-appearance`}
            hidden={section !== "Appearance"}
          >
            <div className="settings-section-heading">
              <h2 id={`${id}-appearance`}>Appearance</h2>
              <p>A workspace that feels like yours.</p>
            </div>
            <fieldset className="settings-themes">
              <legend className="settings-sr-only">Color theme</legend>
              {THEMES.map((theme) => (
                <label className="settings-theme" key={theme.value}>
                  <input
                    type="radio"
                    name={`${id}-theme`}
                    value={theme.value}
                    checked={preference === theme.value}
                    onChange={() => chooseTheme(theme.value)}
                    aria-labelledby={`${id}-${theme.value}`}
                    aria-describedby={`${id}-${theme.value}-description`}
                  />
                  <span className="settings-theme-card">
                    <ThemePreview theme={theme.value} />
                    <span className="settings-theme-label">
                      <span id={`${id}-${theme.value}`} className="settings-theme-name">
                        {theme.label}
                      </span>
                      <span id={`${id}-${theme.value}-description`} className="settings-sr-only">
                        {theme.description}
                      </span>
                      <span className="settings-theme-check" aria-hidden="true">
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="m5 10 3 3 7-7" />
                        </svg>
                      </span>
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {saveFailed ? (
              <p className="settings-error" role="alert">
                Applied for this session. This device couldn’t save your preference.
              </p>
            ) : null}
            <fieldset
              className="settings-accents"
              aria-describedby={accentSaveFailed ? `${id}-accent-error` : undefined}
            >
              <legend>Accent color</legend>
              <div className="settings-accent-options">
                {ACCENTS.map((value) => (
                  <label className="settings-accent" key={value}>
                    <input
                      type="radio"
                      name={`${id}-accent`}
                      value={value}
                      checked={accent === value}
                      onChange={() => setAccentSaveFailed(!setAccentPreference(value))}
                    />
                    <span className="settings-accent-control">
                      <span
                        className="settings-accent-swatch"
                        data-accent={value}
                        aria-hidden="true"
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="m5 10 3 3 7-7" />
                        </svg>
                      </span>
                      <span>{ACCENT_LABELS[value]}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {accentSaveFailed ? (
              <p id={`${id}-accent-error`} className="settings-error" role="alert">
                Accent applied for this session. This device couldn’t save your color.
              </p>
            ) : null}
            <fieldset
              className="settings-typography"
              aria-describedby={typographySaveFailed ? `${id}-typography-error` : undefined}
            >
              <legend>Interface font</legend>
              <div className="settings-typography-options">
                {TYPOGRAPHIES.map((value) => (
                  <label className="settings-font" key={value}>
                    <input
                      type="radio"
                      name={`${id}-typography`}
                      value={value}
                      checked={typography === value}
                      onChange={() => setTypographySaveFailed(!setTypographyPreference(value))}
                      aria-labelledby={`${id}-font-${value}`}
                      aria-describedby={`${id}-font-${value}-description`}
                    />
                    <span className="settings-font-control">
                      <span className="settings-font-sample" data-font={value} aria-hidden="true">
                        Aa
                      </span>
                      <span className="settings-font-copy">
                        <span id={`${id}-font-${value}`}>{TYPOGRAPHY_LABELS[value].label}</span>
                        <span id={`${id}-font-${value}-description`}>
                          {TYPOGRAPHY_LABELS[value].description}
                        </span>
                      </span>
                      <span className="settings-font-check" aria-hidden="true">
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="m5 10 3 3 7-7" />
                        </svg>
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {typographySaveFailed ? (
              <p id={`${id}-typography-error`} className="settings-error" role="alert">
                Font applied for this session. This device couldn’t save your preference.
              </p>
            ) : null}
            <p className="settings-save-note">Changes apply instantly and stay on this device.</p>
          </section>

          <section
            id={`${id}-account-panel`}
            className="settings-section"
            aria-labelledby={`${id}-account`}
            hidden={section !== "Account"}
          >
            <div className="settings-section-heading settings-section-intro">
              <span className="settings-eyebrow">Private by default</span>
              <h2 id={`${id}-account`}>Account</h2>
              <p>One account number. No profile required.</p>
            </div>
            <div className="settings-account-rows">
              <div className="settings-account-access">
                <span className="settings-row-icon" aria-hidden="true">
                  <KeyGlyph />
                </span>
                <div className="settings-row-copy">
                  <div className="settings-row-heading">
                    <h3>Account number</h3>
                    <span
                      className="settings-tag"
                      data-state={me.backupConfirmed ? "active" : "muted"}
                    >
                      {me.backupConfirmed ? "Backup confirmed" : "Backup not confirmed"}
                    </span>
                  </div>
                  <p>Your number was shown once when you joined. Hush can’t retrieve it.</p>
                  <p>Keep your saved copy safe. You’ll need it to sign in again.</p>
                </div>
              </div>
              <dl className="settings-account-meta">
                <dt>Account created</dt>
                <dd>
                  <SettingsDate value={me.createdAt} />
                </dd>
              </dl>
            </div>
            <section className="settings-session" aria-labelledby={`${id}-session`}>
              <div className="settings-row">
                <span className="settings-row-icon" aria-hidden="true">
                  <DeviceGlyph />
                </span>
                <div className="settings-row-copy">
                  <h3 id={`${id}-session`}>Current session</h3>
                  <p>Signed in on this device.</p>
                </div>
                <button type="button" className="settings-action" onClick={onSignOut}>
                  Sign out <ExitGlyph />
                </button>
              </div>
              <p className="settings-session-note">
                Have your saved account number before signing out.
              </p>
            </section>
          </section>

          <section
            id={`${id}-subscription-panel`}
            className="settings-section"
            aria-labelledby={`${id}-subscription`}
            hidden={section !== "Subscription"}
          >
            <div className="settings-section-heading settings-section-intro">
              <span className="settings-eyebrow">Your workspace plan</span>
              <h2 id={`${id}-subscription`}>Subscription</h2>
              <p>Computer access, on your terms.</p>
            </div>
            <div
              className="settings-plan"
              data-state={active ? "active" : subscription ? "expired" : "none"}
            >
              <div className="settings-plan-heading">
                <div className="settings-plan-identity">
                  <span
                    className="settings-tag"
                    data-state={active ? "active" : subscription ? "expired" : "muted"}
                  >
                    {active ? "Active" : subscription ? "Expired" : "Not subscribed"}
                  </span>
                  <h3>{plan?.name ?? "No plan yet"}</h3>
                  <p>
                    {active
                      ? "Messages and included computers are available."
                      : subscription
                        ? "Renew to send messages and start computers."
                        : "Choose a plan to send messages and start a computer."}
                  </p>
                </div>
                <button
                  type="button"
                  className="settings-action settings-action-primary"
                  onClick={onPlans}
                >
                  {active ? "Manage plan" : subscription ? "Renew plan" : "Choose a plan"}{" "}
                  <ArrowGlyph />
                </button>
              </div>
              {subscription ? (
                <dl className="settings-plan-details">
                  {price !== null ? (
                    <div className="settings-plan-price">
                      <dt>Current catalog price</dt>
                      <dd>
                        <strong>{formatPrice(price)}</strong>
                        <span> / {TERM_DAYS[subscription.term]} days</span>
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>Term</dt>
                    <dd>{subscription.term === "year" ? "Yearly" : "Monthly"}</dd>
                  </div>
                  <div>
                    <dt>{active ? "Access until" : "Ended"}</dt>
                    <dd>
                      <SettingsDate value={subscription.currentPeriodEnd} />
                    </dd>
                  </div>
                </dl>
              ) : null}
            </div>
            {plan ? (
              <section className="settings-plan-inclusions" aria-labelledby={`${id}-included`}>
                <div className="settings-row-heading">
                  <h3 id={`${id}-included`}>
                    {active ? "Included in your plan" : "Included when renewed"}
                  </h3>
                  <span className="settings-allowance">
                    Up to {plan.maxBots} {plan.maxBots === 1 ? "bot" : "bots"}
                  </span>
                </div>
                <ul>
                  {plan.computers.map((computer) => (
                    <li key={computer}>
                      <CheckGlyph />
                      <span>{COMPUTER_LABELS[computer]}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : (
              <section className="settings-plan-options" aria-labelledby={`${id}-plan-options`}>
                <h3 id={`${id}-plan-options`}>Find your fit</h3>
                <dl>
                  {PLANS.map((option) => (
                    <div key={option.id}>
                      <dt>{option.name}</dt>
                      <dd>
                        {option.monthlyPrice !== null ? (
                          <>
                            <strong>{formatPrice(option.monthlyPrice)}</strong>
                            <span> / {TERM_DAYS.month} days</span>
                          </>
                        ) : (
                          "See plans"
                        )}
                        <small>
                          Up to {option.maxBots} {option.maxBots === 1 ? "bot" : "bots"}
                        </small>
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
            <div className="settings-renewal-note">
              <PeriodGlyph />
              <div>
                <h3>No automatic renewal</h3>
                <p>Plans don’t renew automatically. Access ends with your purchased term.</p>
              </div>
            </div>
          </section>
          <p className="settings-privacy-note">
            <LockGlyph /> No analytics. No third-party tracking.
          </p>
        </div>
      </div>
    </section>
  );
}

function formatPrice(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: PLAN_CURRENCY,
    maximumFractionDigits: 0,
  }).format(value);
}

function SettingsDate({ value }: { value: string }) {
  return (
    <time dateTime={value}>
      {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value))}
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

function ThemePreview({ theme }: { theme: ThemePreference }) {
  return (
    <span className="settings-theme-preview" data-preview={theme} aria-hidden="true">
      <span className="settings-preview-rail">
        <i />
        <i />
        <i />
      </span>
      <span className="settings-preview-chat">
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
