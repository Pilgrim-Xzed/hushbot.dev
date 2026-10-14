import type { Bot, ConnectionProvider, Me, Plan, Rule, RulePolicy } from "@hush/contracts";
import {
  COMPUTER_RESET_WORD,
  findPlan,
  isValidTimeZone,
  PLAN_CURRENCY,
  PLANS,
  RULE_ACTION_MAX_LENGTH,
  RULE_POLICIES,
  RULES_PER_ACCOUNT_MAX,
  TERM_DAYS,
  termPrice,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { JSX } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { ConnectionsView } from "./ConnectionsView";
import type { Accent } from "./lib/accent";
import { ACCENTS, accentPreference, setAccentPreference, subscribeAccent } from "./lib/accent";
import {
  autoUpdatePreference,
  setAutoUpdatePreference,
  subscribeAutoUpdate,
} from "./lib/auto-update";
import { claudeFontState, subscribeClaudeFonts } from "./lib/claude-fonts";
import type { EgressBotLink, EgressLinkState, UpdateState, WhatsNew } from "./lib/desktop";
import { canSetAutoUpdate, canSetMascot, canSetTextSize } from "./lib/desktop";
import type { MessageKey } from "./lib/i18n";
import {
  createTranslator,
  LANGUAGE_NAMES,
  LANGUAGES,
  languagePreference,
  locale,
  setLanguagePreference,
  subscribeLanguage,
} from "./lib/i18n";
import {
  localComputerAllowed,
  setLocalComputerAllowed,
  subscribeLocalComputer,
} from "./lib/local-computer";
import { localDeviceLabel } from "./lib/local-device";
import { mascotPreference, setMascotPreference, subscribeMascot } from "./lib/mascot";
import { rpc } from "./lib/rpc";
import { deviceTimeZone, zoneLabel } from "./lib/schedule-format";
import { createExternalStore, Keyed } from "./lib/solid";
import type { TextSize } from "./lib/text-size";
import {
  setTextSizePreference,
  subscribeTextSize,
  TEXT_SIZES,
  textSizePreference,
} from "./lib/text-size";
import type { ThemePreference } from "./lib/theme";
import { setThemePreference, subscribeTheme, themePreference } from "./lib/theme";
import {
  effectiveTimeZone,
  setTimeZonePreference,
  subscribeTimeZone,
  timeZoneOptions,
  timeZonePreference,
} from "./lib/time-zone";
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
  /** The desktop updater; absent (or null) outside the desktop, which hides the Updates region. */
  update?: UpdateState | null;
  onCheckForUpdates?: () => void;
  onInstallUpdate?: () => void;
  whatsNew?: WhatsNew | null;
  releaseNotesEnabled?: boolean;
  onToggleReleaseNotes?: (enabled: boolean) => void;
  /** Whether the server offers the owner's own machine; false or absent in a browser. */
  hostAvailable?: boolean;
  /** Whether a cloud backend serves the bots' shared computer; false or absent hides its group. */
  cloudComputer?: boolean;
  /** This Mac's "Through your Mac" links; absent or null hides the Routing group. */
  egress?: EgressLinkState | null;
  /** The saved workspace choice; absent until a bot's routing is known. */
  egressDefault?: { on: boolean; link: EgressBotLink | null } | null;
  onEgressChange?: (on: boolean) => Promise<void>;
  /** The installed desktop version, shown in Updates. */
  version?: string;
  /** Root bots in use, without the workspace assistant; absent hides the usage meter. */
  botCount?: number;
  /**
   * The Connections section: the bots that may hold connections, the one to
   * show first, and the providers this server connects. Absent hides it.
   */
  connections?: {
    bots: readonly Bot[];
    botId?: string;
    providers: readonly ConnectionProvider[];
    provider?: ConnectionProvider | undefined;
    onReturn?: (() => void) | undefined;
  };
  /** Opens this section on mount, and again on every new request. */
  sectionRequest?: { section: SettingsSection };
};

const THEMES: readonly { value: ThemePreference; label: MessageKey; hint: MessageKey }[] = [
  { value: "light", label: "settings.appearance.light", hint: "settings.appearance.lightHint" },
  { value: "dark", label: "settings.appearance.dark", hint: "settings.appearance.darkHint" },
  { value: "system", label: "settings.appearance.system", hint: "settings.appearance.systemHint" },
];

const ACCENT_LABELS: Record<Accent, MessageKey> = {
  violet: "settings.accent.violet",
  blue: "settings.accent.blue",
  bronze: "settings.accent.bronze",
  rose: "settings.accent.rose",
  neutral: "settings.accent.neutral",
  mono: "settings.accent.mono",
};

const SECTIONS = [
  "general",
  "appearance",
  "rules",
  "connections",
  "account",
  "subscription",
] as const;
type Section = (typeof SECTIONS)[number];
export type SettingsSection = Section;

const SECTION_LABELS: Record<Section, MessageKey> = {
  general: "settings.nav.general",
  appearance: "settings.nav.appearance",
  rules: "settings.nav.rules",
  connections: "settings.nav.connections",
  account: "settings.nav.account",
  subscription: "settings.nav.subscription",
};

const TEXT_SIZE_LABELS: Record<TextSize, MessageKey> = {
  0.9: "settings.textSize.small",
  1: "settings.textSize.default",
  1.1: "settings.textSize.large",
  1.25: "settings.textSize.larger",
  1.4: "settings.textSize.largest",
};

const RULE_POLICY_LABELS: Record<RulePolicy, MessageKey> = {
  allow: "settings.rules.allow",
  ask: "settings.rules.ask",
};

const AUTO_ZONE = "auto";

const percent = (size: number) => `${Math.round(size * 100)}%`;

const WHATS_NEW_MAX = 5;

const DAY_MS = 86_400_000;

/** A share of a whole as a meter width, clamped to the track. */
const share = (part: number, whole: number) =>
  `${Math.min(100, Math.max(0, whole > 0 ? (part / whole) * 100 : 0))}%`;

export function SettingsView(props: SettingsViewProps) {
  const id = createUniqueId();
  const t = createTranslator();
  const [section, setSection] = createSignal<Section>(props.sectionRequest?.section ?? "general");
  // Connections exist only where the host names the bots that may hold them.
  const sections = () =>
    SECTIONS.filter((item) => item !== "connections" || props.connections !== undefined);
  createEffect(
    on(
      () => props.sectionRequest,
      (request) => {
        if (request) openSection(request.section);
      },
      { defer: true },
    ),
  );
  // Like rules, connections are read the first time their section opens.
  const [connectionsOpened, setConnectionsOpened] = createSignal(
    props.sectionRequest?.section === "connections",
  );
  /** The bot whose connections show: the host's pick until the owner changes it here. */
  const [connectionsBot, setConnectionsBot] = createSignal<string>();
  const connectionsBotChoice = createMemo(() => {
    const bots = props.connections?.bots ?? [];
    const chosen = connectionsBot() ?? props.connections?.botId;
    return bots.find((bot) => bot.id === chosen) ?? bots[0];
  });
  const preference = createExternalStore(subscribeTheme, themePreference);
  const accent = createExternalStore(subscribeAccent, accentPreference);
  const typography = createExternalStore(subscribeTypography, typographyPreference);
  const claudeFonts = createExternalStore(subscribeClaudeFonts, claudeFontState);
  const textSize = createExternalStore(subscribeTextSize, textSizePreference);
  const mascot = createExternalStore(subscribeMascot, mascotPreference);
  const language = createExternalStore(subscribeLanguage, languagePreference);
  const timeZone = createExternalStore(subscribeTimeZone, timeZonePreference);
  const localAllowed = createExternalStore(subscribeLocalComputer, localComputerAllowed);
  const autoUpdate = createExternalStore(subscribeAutoUpdate, autoUpdatePreference);
  const [saveFailed, setSaveFailed] = createSignal(false);
  const [accentSaveFailed, setAccentSaveFailed] = createSignal(false);
  const [typographySaveFailed, setTypographySaveFailed] = createSignal(false);
  const [textSizeSaveFailed, setTextSizeSaveFailed] = createSignal(false);
  const [mascotSaveFailed, setMascotSaveFailed] = createSignal(false);
  const [languageSaveFailed, setLanguageSaveFailed] = createSignal(false);
  const [timeZoneSaveFailed, setTimeZoneSaveFailed] = createSignal(false);
  const [localSaveFailed, setLocalSaveFailed] = createSignal(false);
  const [autoUpdateSaveFailed, setAutoUpdateSaveFailed] = createSignal(false);
  const [egressPending, setEgressPending] = createSignal(false);
  const [egressFailed, setEgressFailed] = createSignal(false);
  const toggleEgress = async () => {
    if (egressPending() || !props.egressDefault || !props.onEgressChange) return;
    setEgressFailed(false);
    setEgressPending(true);
    try {
      await props.onEgressChange(!props.egressDefault.on);
    } catch {
      // The grant may have persisted before a connection timeout. Keep the
      // server-reported choice and allow another attempt, without guessing.
      setEgressFailed(true);
    } finally {
      setEgressPending(false);
    }
  };
  const [maintenance, setMaintenance] = createSignal<MaintenanceAction | null>(null);
  const [maintenanceRefusal, setMaintenanceRefusal] = createSignal<MaintenanceRefusal | null>(null);
  const [resetOpen, setResetOpen] = createSignal(false);
  const [resetWord, setResetWord] = createSignal("");
  const resetWordMatches = () => resetWord().trim() === COMPUTER_RESET_WORD;
  /** One action at a time on the shared machine; a failure keeps the typed word for a retry. */
  const maintain = async (action: MaintenanceAction) => {
    if (maintenance() !== null) return;
    setMaintenanceRefusal(null);
    setMaintenance(action);
    try {
      if (action === "restart") await rpc.computer.restart({});
      else if (action === "signOut") await rpc.computer.signOutAll({});
      else {
        await rpc.computer.reset({ confirm: COMPUTER_RESET_WORD });
        setResetOpen(false);
        setResetWord("");
      }
    } catch (error) {
      setMaintenanceRefusal(maintenanceRefusalOf(error));
    } finally {
      setMaintenance(null);
    }
  };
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
  const dateTag = createExternalStore(subscribeLanguage, locale);
  const dateZone = createExternalStore(subscribeTimeZone, effectiveTimeZone);
  const periodEnd = () => {
    const current = subscription();
    return current ? formatDate(dateTag(), dateZone(), current.currentPeriodEnd) : "";
  };
  /** The line under the plan's name: what it costs and how long it runs. */
  const planLine = () => {
    const current = subscription();
    if (!current) return t("settings.subscription.noneHint");
    if (!active()) return t("settings.subscription.expiredLine", { date: periodEnd() });
    const cost = price();
    return cost === null
      ? t("settings.subscription.activeHint")
      : t("settings.subscription.activeLine", {
          price: formatPrice(cost),
          days: TERM_DAYS[current.term],
          date: periodEnd(),
        });
  };
  // The term runs from its end minus the catalog's days; the clock is read when it renders.
  const termEnd = () => new Date(subscription()?.currentPeriodEnd ?? 0).getTime();
  const termElapsed = () => {
    const current = subscription();
    if (!current) return share(0, 1);
    const length = TERM_DAYS[current.term] * DAY_MS;
    return share(Date.now() - (termEnd() - length), length);
  };
  const daysLeft = () => {
    const left = Math.ceil((termEnd() - Date.now()) / DAY_MS);
    if (left <= 0) return t("settings.subscription.endsToday");
    return left === 1
      ? t("settings.subscription.daysLeftOne")
      : t("settings.subscription.daysLeft", { count: left });
  };
  /** A catalog tile's accessible name: the plan, its monthly price and its allowance. */
  const tileLabel = (option: Plan) => {
    const cost =
      option.monthlyPrice === null
        ? t("settings.subscription.seePlans")
        : t("settings.subscription.every", {
            price: formatPrice(option.monthlyPrice),
            days: TERM_DAYS.month,
          });
    return `${option.name}, ${cost}, ${botAllowance(t, option.maxBots)}`;
  };
  const updateError = () => {
    const update = props.update;
    return update?.status === "error" ? t(UPDATE_ERRORS[update.code]) : null;
  };
  /** The status line under the app's name; the ready state renders its own two spans. */
  const updateLine = () => {
    const update = props.update;
    switch (update?.status) {
      case "idle":
        return t("settings.updates.idle");
      case "up-to-date":
        return t("settings.updates.upToDate");
      case "checking":
        return t("settings.updates.checking");
      case "downloading":
        return t("settings.updates.downloading", { percent: Math.round(update.percent) });
      case "installing":
        return t("settings.updates.installing");
      default:
        return null;
    }
  };
  const readyVersion = () => {
    const update = props.update;
    return update?.status === "ready" ? update.version : null;
  };
  const deviceZoneLabel = () => zoneLabel(deviceTimeZone(), locale());
  const egressLine = () => {
    if (egressPending()) return t("settings.computer.updating");
    if (egressFailed()) return t("settings.computer.updateFailed");
    const egress = props.egress;
    const choice = props.egressDefault;
    const status = choice ? (choice.on ? (choice.link ?? "connecting") : "off") : egress?.status;
    if (!status || status === "off") return t("settings.computer.off");
    const connected = egress?.bots
      ? [...egress.bots.values()].filter((link) => link === "connected").length
      : 0;
    if (status === "connected" && connected === 1) return t("settings.computer.connectedOne");
    if (status === "connected" && connected > 1)
      return t("settings.computer.connectedMany", { count: connected });
    return t(EGRESS_LABELS[status]);
  };

  // Rules: loaded the first time the tab opens, then kept here.
  const [rules, setRules] = createSignal<Rule[] | null>(null);
  const [rulesFailed, setRulesFailed] = createSignal(false);
  const [ruleAction, setRuleAction] = createSignal("");
  const [rulePolicy, setRulePolicy] = createSignal<RulePolicy>("ask");
  const [ruleSaving, setRuleSaving] = createSignal(false);
  const [ruleError, setRuleError] = createSignal<RuleError | null>(null);
  let rulesOpened = false;
  let rulesRequest = 0;
  const atRuleLimit = () => (rules()?.length ?? 0) >= RULES_PER_ACCOUNT_MAX;
  const ruleBlank = () => ruleAction().trim() === "";

  async function loadRules() {
    const request = ++rulesRequest;
    setRulesFailed(false);
    try {
      const { rules: loaded } = await rpc.rules.list({});
      if (request === rulesRequest) setRules(loaded);
    } catch {
      if (request === rulesRequest) setRulesFailed(true);
    }
  }

  function openSection(next: Section) {
    setSection(next);
    if (next === "rules" && !rulesOpened) {
      rulesOpened = true;
      void loadRules();
    }
    if (next === "connections") setConnectionsOpened(true);
  }

  async function addRule() {
    const action = ruleAction().trim();
    if (action === "" || ruleSaving() || atRuleLimit()) return;
    setRuleSaving(true);
    setRuleError(null);
    try {
      const { rule } = await rpc.rules.create({ action, policy: rulePolicy() });
      setRules((current) => [...(current ?? []), rule]);
      setRuleAction("");
    } catch (error) {
      setRuleError(isRuleLimit(error) ? "limit" : "save");
    } finally {
      setRuleSaving(false);
    }
  }

  async function deleteRule(rule: Rule) {
    const index = rules()?.findIndex((item) => item.id === rule.id) ?? -1;
    if (index < 0) return;
    setRuleError(null);
    setRules((current) => current?.filter((item) => item.id !== rule.id) ?? null);
    try {
      await rpc.rules.delete({ ruleId: rule.id });
    } catch {
      setRules((current) => {
        if (!current || current.some((item) => item.id === rule.id)) return current;
        const at = Math.min(index, current.length);
        return [...current.slice(0, at), rule, ...current.slice(at)];
      });
      setRuleError("delete");
    }
  }

  function chooseTheme(next: ThemePreference) {
    setSaveFailed(!setThemePreference(next));
  }

  function chooseLanguage(value: string) {
    const next = LANGUAGES.find((candidate) => candidate === value);
    if (next) setLanguageSaveFailed(!setLanguagePreference(next));
  }

  function chooseTimeZone(value: string) {
    setTimeZoneSaveFailed(!setTimeZonePreference(value === AUTO_ZONE ? null : value));
  }

  return (
    <section class="settings-view" aria-labelledby={`${id}-title`}>
      <header class="settings-head">
        <div class="settings-title">
          <SettingsGlyph />
          <h1 id={`${id}-title`}>{t("settings.title")}</h1>
        </div>
        <span class="settings-device">
          <DeviceGlyph /> {t("settings.thisDevice")}
        </span>
      </header>
      <nav class="settings-nav" aria-label={t("settings.sections")}>
        <For each={sections()}>
          {(item) => (
            <button
              type="button"
              aria-current={section() === item ? "page" : undefined}
              aria-controls={`${id}-${item}-panel`}
              onClick={() => openSection(item)}
            >
              {t(SECTION_LABELS[item])}
            </button>
          )}
        </For>
      </nav>
      <div class="settings-body">
        <div class="settings-content">
          <section
            id={`${id}-general-panel`}
            class="settings-section"
            aria-labelledby={`${id}-general`}
            hidden={section() !== "general"}
          >
            <div class="settings-section-heading">
              <h2 id={`${id}-general`}>{t("settings.nav.general")}</h2>
              <p>{t("settings.general.lead")}</p>
            </div>
            <section class="settings-group">
              <span class="settings-group-label">{t("settings.general.language")}</span>
              <div class="settings-card">
                <SettingsRow
                  title={t("settings.general.language")}
                  titleId={`${id}-language`}
                  description={t("settings.general.languageHint")}
                >
                  <span class="settings-select">
                    <select
                      aria-labelledby={`${id}-language`}
                      value={language()}
                      onChange={(event) => chooseLanguage(event.currentTarget.value)}
                    >
                      <For each={LANGUAGES}>
                        {(value) => <option value={value}>{LANGUAGE_NAMES[value]}</option>}
                      </For>
                    </select>
                    <ChevronGlyph />
                  </span>
                </SettingsRow>
                <Show when={languageSaveFailed()}>
                  <p class="settings-error" role="alert">
                    {t("settings.saveFailed")}
                  </p>
                </Show>
              </div>
            </section>
            <section class="settings-group">
              <span class="settings-group-label">{t("settings.general.time")}</span>
              <div class="settings-card">
                <SettingsRow
                  title={t("settings.general.timeZone")}
                  titleId={`${id}-time-zone`}
                  description={t("settings.general.timeZoneHint")}
                >
                  <span class="settings-select">
                    <select
                      aria-labelledby={`${id}-time-zone`}
                      value={timeZone() ?? AUTO_ZONE}
                      onChange={(event) => chooseTimeZone(event.currentTarget.value)}
                    >
                      <option value={AUTO_ZONE}>
                        {t("settings.general.automatic", { zone: deviceZoneLabel() })}
                      </option>
                      <For each={timeZoneOptions()}>
                        {(zone) => <option value={zone}>{zone.replaceAll("_", " ")}</option>}
                      </For>
                    </select>
                    <ChevronGlyph />
                  </span>
                </SettingsRow>
                <Show when={timeZoneSaveFailed()}>
                  <p class="settings-error" role="alert">
                    {t("settings.saveFailed")}
                  </p>
                </Show>
              </div>
              <p class="settings-note">{t("settings.general.timeZoneNote")}</p>
            </section>
            <section class="settings-group">
              <span class="settings-group-label">{t("settings.computer.thisComputer")}</span>
              <div class="settings-card">
                <SettingsRow title={t("settings.computer.name")}>
                  <span class="settings-value">{localDeviceLabel()}</span>
                </SettingsRow>
                <SettingsRow
                  for={`${id}-local-computer`}
                  title={t("settings.computer.allow")}
                  description={
                    props.hostAvailable
                      ? t("settings.computer.allowHint")
                      : t("settings.computer.unavailable")
                  }
                >
                  <ToggleSwitch
                    id={`${id}-local-computer`}
                    label={t("settings.computer.allow")}
                    checked={localAllowed()}
                    disabled={!props.hostAvailable}
                    onChange={() => setLocalSaveFailed(!setLocalComputerAllowed(!localAllowed()))}
                  />
                </SettingsRow>
                <Show when={localSaveFailed()}>
                  <p class="settings-error" role="alert">
                    {t("settings.saveFailed")}
                  </p>
                </Show>
              </div>
            </section>
            <Show when={props.egress || props.egressDefault}>
              <section class="settings-group">
                <span class="settings-group-label">{t("settings.computer.routing")}</span>
                <div class="settings-card">
                  <div class="settings-row">
                    <div class="settings-row-copy">
                      <h3>{t("settings.computer.throughMac")}</h3>
                      <p id={`${id}-egress-hint`}>{t("settings.computer.throughMacHint")}</p>
                      <p id={`${id}-egress-status`} role="status" aria-live="polite">
                        {egressLine()}
                      </p>
                    </div>
                    <Show when={props.egressDefault && props.onEgressChange}>
                      <div class="settings-row-control">
                        <ToggleSwitch
                          id={`${id}-egress`}
                          label={t("settings.computer.throughMac")}
                          describedBy={`${id}-egress-hint ${id}-egress-status`}
                          checked={props.egressDefault?.on ?? false}
                          disabled={egressPending()}
                          onChange={() => void toggleEgress()}
                        />
                      </div>
                    </Show>
                  </div>
                </div>
              </section>
            </Show>
            <Show when={props.cloudComputer}>
              <section class="settings-group">
                <span class="settings-group-label">{t("settings.computer.shared")}</span>
                <div class="settings-card" aria-busy={maintenance() !== null}>
                  <div class="settings-row">
                    <div class="settings-row-control">
                      <button
                        type="button"
                        class="settings-action"
                        disabled={maintenance() !== null}
                        onClick={() => void maintain("restart")}
                      >
                        {t("settings.computer.restart")}
                      </button>
                    </div>
                  </div>
                  <div class="settings-row">
                    <div class="settings-row-control">
                      <button
                        type="button"
                        class="settings-action"
                        disabled={maintenance() !== null}
                        onClick={() => void maintain("signOut")}
                      >
                        {t("settings.computer.signOutAll")}
                      </button>
                    </div>
                  </div>
                  <div class="settings-row">
                    <div class="settings-row-control">
                      <button
                        type="button"
                        class="settings-action"
                        disabled={maintenance() !== null}
                        aria-expanded={resetOpen()}
                        onClick={() => setResetOpen(!resetOpen())}
                      >
                        {t("settings.computer.reset")}
                      </button>
                    </div>
                  </div>
                  <Show when={resetOpen()}>
                    <form
                      class="settings-rule-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (resetWordMatches()) void maintain("reset");
                      }}
                    >
                      <p>{t("settings.computer.resetHint")}</p>
                      <div class="settings-rule-form-row">
                        <input
                          class="settings-field"
                          type="text"
                          autocomplete="off"
                          aria-label={t("settings.computer.reset")}
                          placeholder={COMPUTER_RESET_WORD}
                          value={resetWord()}
                          onInput={(event) => setResetWord(event.currentTarget.value)}
                        />
                        <button
                          type="submit"
                          class="settings-action settings-action-primary"
                          disabled={!resetWordMatches() || maintenance() !== null}
                        >
                          {t("settings.computer.reset")}
                        </button>
                      </div>
                    </form>
                  </Show>
                  <Show when={maintenanceRefusal()}>
                    {(refusal) => (
                      <p class="settings-error" role="alert">
                        {t(MAINTENANCE_REFUSALS[refusal()])}
                      </p>
                    )}
                  </Show>
                </div>
              </section>
            </Show>
            {/* The desktop's updater, as one named region under a hairline. */}
            <Show when={props.update}>
              {(update) => (
                <section class="settings-updates" aria-labelledby={`${id}-updates`}>
                  <div class="settings-updates-heading">
                    <h3 id={`${id}-updates`}>{t("settings.updates.title")}</h3>
                    <p>{t("settings.updates.lead")}</p>
                  </div>
                  <section class="settings-group">
                    <span class="settings-group-label">{t("settings.updates.app")}</span>
                    <div class="settings-card">
                      <div class="settings-row">
                        <div class="settings-row-copy">
                          <div class="settings-row-heading">
                            <h3>{t("settings.updates.app")}</h3>
                            <Show when={props.version}>
                              {(version) => <span class="settings-value">v{version()}</span>}
                            </Show>
                          </div>
                          <Show when={readyVersion()}>
                            {(version) => (
                              <p>
                                <span>{t("settings.updates.version", { version: version() })}</span>
                                <span> · {t("settings.updates.readyToInstall")}</span>
                              </p>
                            )}
                          </Show>
                          <Show when={updateLine()}>{(line) => <p>{line()}</p>}</Show>
                          <Show when={updateError()}>
                            {(message) => (
                              <p class="settings-error" role="alert">
                                {message()}
                              </p>
                            )}
                          </Show>
                        </div>
                        <div class="settings-row-control">
                          <Switch
                            fallback={
                              <button
                                type="button"
                                class="settings-action settings-action-primary"
                                disabled={update().status !== "idle"}
                                onClick={() => props.onCheckForUpdates?.()}
                              >
                                {t(UPDATE_LABELS[update().status])}
                              </button>
                            }
                          >
                            <Match when={update().status === "ready"}>
                              <button
                                type="button"
                                class="settings-action settings-action-primary"
                                onClick={() => props.onInstallUpdate?.()}
                              >
                                {t("settings.updates.restart")}
                              </button>
                            </Match>
                            <Match when={update().status === "error"}>
                              <button
                                type="button"
                                class="settings-action"
                                onClick={() => props.onCheckForUpdates?.()}
                              >
                                {t("settings.tryAgain")}
                              </button>
                            </Match>
                          </Switch>
                        </div>
                      </div>
                      <Show when={canSetAutoUpdate()}>
                        <SettingsRow
                          for={`${id}-auto-update`}
                          title={t("settings.updates.auto")}
                          description={t("settings.updates.autoHint")}
                        >
                          <ToggleSwitch
                            id={`${id}-auto-update`}
                            label={t("settings.updates.auto")}
                            checked={autoUpdate()}
                            disabled={false}
                            onChange={() =>
                              setAutoUpdateSaveFailed(!setAutoUpdatePreference(!autoUpdate()))
                            }
                          />
                        </SettingsRow>
                        <Show when={autoUpdateSaveFailed()}>
                          <p class="settings-error" role="alert">
                            {t("settings.saveFailed")}
                          </p>
                        </Show>
                      </Show>
                      <SettingsRow
                        for={`${id}-release-notes`}
                        title={t("settings.updates.notes")}
                        description={t("settings.updates.notesHint")}
                      >
                        <ToggleSwitch
                          id={`${id}-release-notes`}
                          label={t("settings.updates.notes")}
                          checked={props.releaseNotesEnabled ?? true}
                          disabled={!props.onToggleReleaseNotes}
                          onChange={() =>
                            props.onToggleReleaseNotes?.(!(props.releaseNotesEnabled ?? true))
                          }
                        />
                      </SettingsRow>
                    </div>
                  </section>
                  <Show when={props.whatsNew}>
                    {(whatsNew) => (
                      <section class="settings-group" aria-labelledby={`${id}-whats-new`}>
                        <h3 id={`${id}-whats-new`} class="settings-group-label">
                          {t("settings.updates.whatsNew", { version: whatsNew().version })}
                        </h3>
                        <ul class="settings-card settings-whats-new">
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
          </section>

          <section
            id={`${id}-appearance-panel`}
            class="settings-section"
            aria-labelledby={`${id}-appearance`}
            hidden={section() !== "appearance"}
          >
            <div class="settings-section-heading">
              <h2 id={`${id}-appearance`}>{t("settings.nav.appearance")}</h2>
              <p>{t("settings.appearance.lead")}</p>
            </div>
            <fieldset class="settings-group">
              <legend class="settings-group-label">{t("settings.appearance.theme")}</legend>
              <div class="settings-themes">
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
                            {t(theme.label)}
                          </span>
                          <span id={`${id}-${theme.value}-description`} class="settings-sr-only">
                            {t(theme.hint)}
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
              </div>
              <Show when={saveFailed()}>
                <p class="settings-error" role="alert">
                  {t("settings.saveFailed")}
                </p>
              </Show>
            </fieldset>
            <fieldset
              class="settings-group"
              aria-describedby={accentSaveFailed() ? `${id}-accent-error` : undefined}
            >
              <legend class="settings-group-label">{t("settings.appearance.accent")}</legend>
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
                        <span>{t(ACCENT_LABELS[value])}</span>
                      </span>
                    </label>
                  )}
                </For>
              </div>
              <Show when={accentSaveFailed()}>
                <p id={`${id}-accent-error`} class="settings-error" role="alert">
                  {t("settings.appearance.accentFailed")}
                </p>
              </Show>
            </fieldset>
            <fieldset
              class="settings-group"
              aria-describedby={typographySaveFailed() ? `${id}-typography-error` : undefined}
            >
              <legend class="settings-group-label">{t("settings.appearance.font")}</legend>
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
                          <span id={`${id}-font-${value}`}>{typographyLabel(t, value).label}</span>
                          <span id={`${id}-font-${value}-description`}>
                            {typographyLabel(t, value).hint}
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
              <Show when={typography() === "claude-code"}>
                <p class="settings-save-note" role="status">
                  {t(
                    claudeFonts() === "ready"
                      ? "settings.font.claudeReady"
                      : claudeFonts() === "loading" || claudeFonts() === "idle"
                        ? "settings.font.claudeLoading"
                        : "settings.font.claudeFallback",
                  )}
                </p>
              </Show>
              <Show when={typographySaveFailed()}>
                <p id={`${id}-typography-error`} class="settings-error" role="alert">
                  {t("settings.appearance.fontFailed")}
                </p>
              </Show>
            </fieldset>
            {/* The desktop zooms every window; a browser already has its own zoom. */}
            <Show when={canSetTextSize()}>
              <fieldset
                class="settings-group"
                aria-describedby={textSizeSaveFailed() ? `${id}-text-size-error` : undefined}
              >
                <legend class="settings-group-label">{t("settings.appearance.textSize")}</legend>
                <div class="settings-text-size-row">
                  <div class="settings-text-size-options">
                    <For each={TEXT_SIZES}>
                      {(value) => (
                        <label class="settings-text-size-option" title={t(TEXT_SIZE_LABELS[value])}>
                          <input
                            type="radio"
                            name={`${id}-text-size`}
                            value={value}
                            checked={textSize() === value}
                            onChange={() => setTextSizeSaveFailed(!setTextSizePreference(value))}
                            aria-label={`${t(TEXT_SIZE_LABELS[value])}, ${percent(value)}`}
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
                <Show when={textSizeSaveFailed()}>
                  <p id={`${id}-text-size-error`} class="settings-error" role="alert">
                    {t("settings.appearance.textSizeFailed")}
                  </p>
                </Show>
              </fieldset>
            </Show>
            <Show when={canSetMascot()}>
              <section class="settings-group">
                <span class="settings-group-label">{t("settings.appearance.desktop")}</span>
                <div class="settings-card">
                  <SettingsRow
                    for={`${id}-mascot`}
                    title={t("settings.appearance.mascot")}
                    description={t("settings.appearance.mascotHint")}
                  >
                    <ToggleSwitch
                      id={`${id}-mascot`}
                      label={t("settings.appearance.mascot")}
                      checked={mascot()}
                      disabled={false}
                      onChange={() => setMascotSaveFailed(!setMascotPreference(!mascot()))}
                    />
                  </SettingsRow>
                  <Show when={mascotSaveFailed()}>
                    <p class="settings-error" role="alert">
                      {t("settings.saveFailed")}
                    </p>
                  </Show>
                </div>
              </section>
            </Show>
            <p class="settings-save-note">{t("settings.appearance.note")}</p>
          </section>

          <section
            id={`${id}-rules-panel`}
            class="settings-section"
            aria-labelledby={`${id}-rules`}
            hidden={section() !== "rules"}
          >
            <div class="settings-section-heading">
              <h2 id={`${id}-rules`}>{t("settings.nav.rules")}</h2>
              <p>{t("settings.rules.lead")}</p>
            </div>
            <section class="settings-group">
              <span class="settings-group-label">{t("settings.rules.add")}</span>
              <form
                class="settings-card settings-rule-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void addRule();
                }}
              >
                <label for={`${id}-rule-action`}>{t("settings.rules.when")}</label>
                <input
                  id={`${id}-rule-action`}
                  class="settings-field"
                  type="text"
                  autocomplete="off"
                  maxlength={RULE_ACTION_MAX_LENGTH}
                  placeholder={t("settings.rules.placeholder")}
                  value={ruleAction()}
                  onInput={(event) => setRuleAction(event.currentTarget.value)}
                />
                <div class="settings-rule-form-row">
                  <label for={`${id}-rule-policy`}>{t("settings.rules.should")}</label>
                  <span class="settings-select">
                    <select
                      id={`${id}-rule-policy`}
                      value={rulePolicy()}
                      onChange={(event) => {
                        const picked = RULE_POLICIES.find(
                          (policy) => policy === event.currentTarget.value,
                        );
                        if (picked) setRulePolicy(picked);
                      }}
                    >
                      <For each={RULE_POLICIES}>
                        {(policy) => (
                          <option value={policy}>{t(RULE_POLICY_LABELS[policy])}</option>
                        )}
                      </For>
                    </select>
                    <ChevronGlyph />
                  </span>
                  <button
                    type="submit"
                    class="settings-action settings-action-primary"
                    disabled={ruleBlank() || ruleSaving() || atRuleLimit()}
                  >
                    {t("settings.rules.submit")}
                  </button>
                </div>
                <Show when={ruleError()}>
                  {(error) => (
                    <p class="settings-error" role="alert">
                      {error() === "limit"
                        ? t("settings.rules.limit", { max: RULES_PER_ACCOUNT_MAX })
                        : error() === "save"
                          ? t("settings.rules.saveFailed")
                          : t("settings.rules.deleteFailed")}
                    </p>
                  )}
                </Show>
                <Show when={atRuleLimit() && ruleError() !== "limit"}>
                  <p class="settings-note">
                    {t("settings.rules.limit", { max: RULES_PER_ACCOUNT_MAX })}
                  </p>
                </Show>
              </form>
            </section>
            <Show when={rulesFailed()}>
              <p class="settings-error settings-error-retry" role="alert">
                {t("settings.rules.loadFailed")}
                <button type="button" class="settings-action" onClick={() => void loadRules()}>
                  {t("settings.tryAgain")}
                </button>
              </p>
            </Show>
            <Show when={rules()}>
              {(list) => (
                <section class="settings-group">
                  <span class="settings-group-label">{t("settings.rules.yours")}</span>
                  <Show
                    when={list().length > 0}
                    fallback={
                      <div class="settings-card">
                        <div class="settings-row">
                          <div class="settings-row-copy">
                            <p>{t("settings.rules.empty")}</p>
                          </div>
                        </div>
                      </div>
                    }
                  >
                    <ul class="settings-card settings-rule-list">
                      <For each={list()}>
                        {(rule) => (
                          <li class="settings-row">
                            <div class="settings-row-copy">
                              <h3>{t("settings.rules.rule", { action: rule.action })}</h3>
                            </div>
                            <div class="settings-row-control">
                              <span
                                class="settings-tag"
                                data-state={rule.policy === "allow" ? "active" : "muted"}
                              >
                                {rule.policy === "allow"
                                  ? t("settings.rules.allowed")
                                  : t("settings.rules.asksFirst")}
                              </span>
                              <button
                                type="button"
                                class="settings-row-delete"
                                aria-label={t("settings.rules.delete")}
                                onClick={() => void deleteRule(rule)}
                              >
                                <CloseGlyph />
                              </button>
                            </div>
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                  <p class="settings-note">{t("settings.rules.note")}</p>
                </section>
              )}
            </Show>
          </section>

          <Show when={props.connections}>
            {(connections) => (
              <section
                id={`${id}-connections-panel`}
                class="settings-section"
                aria-labelledby={`${id}-connections`}
                hidden={section() !== "connections"}
              >
                <div class="settings-section-heading">
                  <h2 id={`${id}-connections`}>{t("settings.nav.connections")}</h2>
                  <p>{t("settings.connections.lead")}</p>
                </div>
                <Show when={connections().bots.length > 1}>
                  <section class="settings-group connections-bot">
                    <div class="settings-card">
                      <SettingsRow
                        title={t("settings.connections.bot")}
                        titleId={`${id}-connections-bot`}
                      >
                        <span class="settings-select">
                          <select
                            aria-labelledby={`${id}-connections-bot`}
                            value={connectionsBotChoice()?.id ?? ""}
                            onChange={(event) => setConnectionsBot(event.currentTarget.value)}
                          >
                            <For each={connections().bots}>
                              {(bot) => <option value={bot.id}>{bot.name}</option>}
                            </For>
                          </select>
                          <ChevronGlyph />
                        </span>
                      </SettingsRow>
                    </div>
                  </section>
                </Show>
                <Show
                  when={connectionsBotChoice()}
                  fallback={<p class="settings-note">{t("settings.connections.none")}</p>}
                >
                  {(bot) => (
                    <Show when={connectionsOpened()}>
                      <Keyed by={() => bot().id}>
                        {() => (
                          <ConnectionsView
                            bot={bot()}
                            providers={connections().providers}
                            provider={
                              bot().id === connections().botId ? connections().provider : undefined
                            }
                            onReturn={
                              bot().id === connections().botId ? connections().onReturn : undefined
                            }
                          />
                        )}
                      </Keyed>
                    </Show>
                  )}
                </Show>
              </section>
            )}
          </Show>
          <section
            id={`${id}-account-panel`}
            class="settings-section"
            aria-labelledby={`${id}-account`}
            hidden={section() !== "account"}
          >
            <div class="settings-section-heading">
              <h2 id={`${id}-account`}>{t("settings.nav.account")}</h2>
              <p>{t("settings.account.lead")}</p>
            </div>
            <section class="settings-group">
              <span class="settings-group-label">{t("settings.nav.account")}</span>
              <div class="settings-card">
                <div class="settings-row">
                  <div class="settings-row-copy">
                    <div class="settings-row-heading">
                      <h3>{t("settings.account.number")}</h3>
                      <span
                        class="settings-tag"
                        data-state={props.me.backupConfirmed ? "active" : "muted"}
                      >
                        {props.me.backupConfirmed
                          ? t("settings.account.backupConfirmed")
                          : t("settings.account.backupUnconfirmed")}
                      </span>
                    </div>
                    <p>
                      <span>{t("settings.account.numberShown")}</span>{" "}
                      <span>{t("settings.account.keepCopy")}</span>
                    </p>
                  </div>
                </div>
                <SettingsRow title={t("settings.account.created")}>
                  <span class="settings-value">
                    <SettingsDate value={props.me.createdAt} />
                  </span>
                </SettingsRow>
                <Show when={props.me.team}>
                  {(team) => (
                    <SettingsRow title={t("settings.account.workspace")}>
                      <span class="settings-value">{team().name}</span>
                    </SettingsRow>
                  )}
                </Show>
              </div>
            </section>
            <section class="settings-group" aria-label={t("settings.account.session")}>
              <span class="settings-group-label">{t("settings.thisDevice")}</span>
              <div class="settings-card">
                <SettingsRow
                  title={t("settings.account.signedIn")}
                  description={t("settings.account.signedInHint")}
                >
                  <button type="button" class="settings-action" onClick={() => props.onSignOut()}>
                    {t("settings.account.signOut")} <ExitGlyph />
                  </button>
                </SettingsRow>
              </div>
            </section>
          </section>

          <section
            id={`${id}-subscription-panel`}
            class="settings-section"
            aria-labelledby={`${id}-subscription`}
            hidden={section() !== "subscription"}
          >
            <div class="settings-section-heading">
              <h2 id={`${id}-subscription`}>{t("settings.nav.subscription")}</h2>
              <p>{t("settings.subscription.lead")}</p>
            </div>
            <section class="settings-group">
              <span class="settings-group-label">{t("settings.subscription.plan")}</span>
              <div
                class="settings-card settings-plan"
                data-state={active() ? "active" : subscription() ? "expired" : "none"}
              >
                <div class="settings-plan-heading">
                  <div class="settings-plan-identity">
                    <span
                      class="settings-tag"
                      data-state={active() ? "active" : subscription() ? "expired" : "muted"}
                    >
                      {active()
                        ? t("settings.subscription.active")
                        : subscription()
                          ? t("settings.subscription.expired")
                          : t("settings.subscription.none")}
                    </span>
                    <h3>{plan()?.name ?? t("settings.subscription.noPlan")}</h3>
                    <p>{planLine()}</p>
                  </div>
                  <button
                    type="button"
                    class="settings-action settings-action-primary"
                    onClick={() => props.onPlans()}
                  >
                    {active()
                      ? t("settings.subscription.manage")
                      : subscription()
                        ? t("settings.subscription.renew")
                        : t("settings.subscription.choose")}{" "}
                    <ArrowGlyph />
                  </button>
                </div>
                <Show when={active()}>
                  <div class="settings-plan-term">
                    <div class="settings-meter" aria-hidden="true">
                      <span style={{ "inline-size": termElapsed() }} />
                    </div>
                    <span class="settings-plan-days">{daysLeft()}</span>
                  </div>
                </Show>
                <Show when={subscription()}>
                  {(subscription) => (
                    <dl class="settings-plan-details">
                      <Show when={price() !== null}>
                        <div class="settings-plan-price">
                          <dt>{t("settings.subscription.price")}</dt>
                          <dd>
                            <strong>{formatPrice(price() ?? 0)}</strong>
                            <span>
                              {" "}
                              {t("settings.subscription.perDays", {
                                days: TERM_DAYS[subscription().term],
                              })}
                            </span>
                          </dd>
                        </div>
                      </Show>
                      <div>
                        <dt>{t("settings.subscription.term")}</dt>
                        <dd>
                          {subscription().term === "year"
                            ? t("settings.subscription.yearly")
                            : t("settings.subscription.monthly")}
                        </dd>
                      </div>
                      <div>
                        <dt>
                          {active()
                            ? t("settings.subscription.accessUntil")
                            : t("settings.subscription.ended")}
                        </dt>
                        <dd>
                          <SettingsDate value={subscription().currentPeriodEnd} />
                        </dd>
                      </div>
                    </dl>
                  )}
                </Show>
              </div>
            </section>
            <Show when={plan()}>
              {(plan) => (
                <section class="settings-group" aria-labelledby={`${id}-included`}>
                  <h3 id={`${id}-included`} class="settings-group-label">
                    {active()
                      ? t("settings.subscription.included")
                      : t("settings.subscription.includedRenewed")}
                  </h3>
                  <div class="settings-card">
                    <div class="settings-row settings-usage">
                      <div class="settings-row-copy">
                        <h3>{t("settings.subscription.bots")}</h3>
                        <p>{botAllowance(t, plan().maxBots)}</p>
                      </div>
                      <Show when={props.botCount !== undefined}>
                        <div class="settings-row-control">
                          <span class="settings-value">
                            {t("settings.subscription.usage", {
                              used: props.botCount ?? 0,
                              max: plan().maxBots,
                            })}
                          </span>
                        </div>
                        <div class="settings-meter" aria-hidden="true">
                          <span
                            style={{ "inline-size": share(props.botCount ?? 0, plan().maxBots) }}
                          />
                        </div>
                      </Show>
                    </div>
                    <SettingsRow
                      title={t("settings.subscription.service")}
                      description={t("settings.subscription.serviceHint")}
                    >
                      <span class="settings-row-glyph" data-tone="primary">
                        <CheckGlyph />
                      </span>
                    </SettingsRow>
                  </div>
                </section>
              )}
            </Show>
            <section class="settings-group">
              <span class="settings-group-label">{t("settings.subscription.plans")}</span>
              <div class="settings-plan-tiles">
                <For each={PLANS}>
                  {(option) => (
                    <button
                      type="button"
                      class="settings-plan-tile"
                      data-current={plan()?.id === option.id ? "" : undefined}
                      aria-label={tileLabel(option)}
                      onClick={() => props.onPlans()}
                    >
                      <span class="settings-plan-tile-head">
                        <span class="settings-plan-tile-name">{option.name}</span>
                        <Show when={plan()?.id === option.id}>
                          <span class="settings-tag" data-state="active">
                            {t("settings.subscription.current")}
                          </span>
                        </Show>
                      </span>
                      <span class="settings-plan-tile-price">
                        <Show
                          when={option.monthlyPrice !== null}
                          fallback={t("settings.subscription.seePlans")}
                        >
                          <strong class="settings-plan-tile-cost">
                            {formatPrice(option.monthlyPrice ?? 0)}
                          </strong>
                          <span class="settings-plan-tile-per">
                            {" "}
                            {t("settings.subscription.perDays", { days: TERM_DAYS.month })}
                          </span>
                        </Show>
                      </span>
                      <small>{botAllowance(t, option.maxBots)}</small>
                    </button>
                  )}
                </For>
              </div>
            </section>
            <section class="settings-group">
              <span class="settings-group-label">{t("settings.subscription.renewal")}</span>
              <div class="settings-card">
                <SettingsRow
                  title={t("settings.subscription.noRenewal")}
                  description={t("settings.subscription.noRenewalHint")}
                >
                  <span class="settings-row-glyph">
                    <ClockGlyph />
                  </span>
                </SettingsRow>
              </div>
            </section>
          </section>

          <p class="settings-privacy-note">
            <LockGlyph /> {t("settings.privacy")}
          </p>
        </div>
      </div>
    </section>
  );
}

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

type SettingsRowProps = {
  title: string;
  /** Put on the title, so a control in the row can be labelled by it. */
  titleId?: string;
  description?: string;
  /** The id of the row's one switch: the row is then a label, so the whole row toggles it. */
  for?: string;
  children?: JSX.Element;
};

/** Title, an optional quiet line and the control at the end. */
function SettingsRow(props: SettingsRowProps) {
  const copy = (
    <div class="settings-row-copy">
      <h3 id={props.titleId}>{props.title}</h3>
      <Show when={props.description}>{(description) => <p>{description()}</p>}</Show>
    </div>
  );
  const control = <div class="settings-row-control">{props.children}</div>;
  return (
    <Show
      when={props.for}
      fallback={
        <div class="settings-row">
          {copy}
          {control}
        </div>
      }
    >
      {(controlId) => (
        <label class="settings-row" for={controlId()}>
          {copy}
          {control}
        </label>
      )}
    </Show>
  );
}

type MaintenanceAction = "restart" | "signOut" | "reset";
type MaintenanceRefusal = "hold" | "desktop" | "busy" | "failed";

const MAINTENANCE_REFUSALS: Record<MaintenanceRefusal, MessageKey> = {
  hold: "settings.computer.holdRefused",
  desktop: "settings.computer.desktopRefused",
  busy: "settings.computer.busyRefused",
  failed: "settings.computer.actionFailed",
};

/** Why the shared machine was left alone, from the typed maintenance errors. */
function maintenanceRefusalOf(error: unknown): MaintenanceRefusal {
  if (!(error instanceof ORPCError)) return "failed";
  switch (error.code) {
    case "PRIVATE_SIGN_IN":
      return "hold";
    case "DESKTOP_IN_USE":
      return "desktop";
    case "COMPUTER_BUSY":
      return "busy";
    default:
      return "failed";
  }
}

type RuleError = "save" | "delete" | "limit";

/** A typed LIMIT_REACHED for the per-account rule cap. */
function isRuleLimit(error: unknown): boolean {
  if (!(error instanceof ORPCError) || error.code !== "LIMIT_REACHED") return false;
  return (error.data as { limit?: unknown } | undefined)?.limit === "rules";
}

/** Font names are proper nouns; only "Default" and "System font" read in the language. */
function typographyLabel(t: Translate, value: Typography): { label: string; hint: string } {
  switch (value) {
    case "macos":
      return { label: "macOS", hint: t("settings.font.system") };
    case "hush":
      return { label: "Hush", hint: "Geist & Inter" };
    case "opencode":
      return { label: t("settings.font.default"), hint: "Inter & IBM Plex" };
    case "claude-code":
      return { label: "Claude Code", hint: t("settings.font.claudeHint") };
  }
}

function botAllowance(t: Translate, count: number): string {
  return count === 1
    ? t("settings.subscription.botsOne")
    : t("settings.subscription.botsMany", { count });
}

/** The one button's label per updater state; `ready` and `error` have their own buttons. */
const UPDATE_LABELS: Record<UpdateState["status"], MessageKey> = {
  disabled: "settings.updates.check",
  idle: "settings.updates.check",
  checking: "settings.updates.checking",
  downloading: "settings.updates.downloadingLabel",
  "up-to-date": "settings.updates.upToDateLabel",
  installing: "settings.updates.installing",
  ready: "settings.updates.restart",
  error: "settings.tryAgain",
};

const UPDATE_ERRORS: Record<Extract<UpdateState, { status: "error" }>["code"], MessageKey> = {
  offline: "settings.updates.errorCheck",
  feed: "settings.updates.errorCheck",
  download: "settings.updates.errorDownload",
  install: "settings.updates.errorInstall",
};

/** The Routing line while no bot is connected through this Mac. */
const EGRESS_LABELS: Record<EgressBotLink, MessageKey> = {
  connecting: "settings.computer.connecting",
  connected: "settings.computer.connected",
  offline: "settings.computer.offline",
  replaced: "settings.computer.replaced",
  elsewhere: "settings.computer.elsewhere",
};

/** Prices stay in the catalog's currency and format whatever the language. */
function formatPrice(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: PLAN_CURRENCY,
    maximumFractionDigits: 0,
  }).format(value);
}

/** A date in the language and time zone in effect; an unknown zone formats without one. */
function formatDate(tag: string, zone: string, value: string): string {
  const timeZone = isValidTimeZone(zone) ? zone : undefined;
  return new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeZone }).format(new Date(value));
}

function SettingsDate(props: { value: string }) {
  const tag = createExternalStore(subscribeLanguage, locale);
  const zone = createExternalStore(subscribeTimeZone, effectiveTimeZone);
  return <time datetime={props.value}>{formatDate(tag(), zone(), props.value)}</time>;
}

function CheckGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m4 10 4 4 8-8" />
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
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m5 5 10 10M15 5 5 15" />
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
function ClockGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4l2.5 2" />
    </svg>
  );
}
