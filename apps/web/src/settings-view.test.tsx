import type { Bot, Me, Rule } from "@hush/contracts";
import {
  findPlan,
  PLAN_CURRENCY,
  PLANS,
  RULES_PER_ACCOUNT_MAX,
  TERM_DAYS,
  termPrice,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initAccent, setAccentPreference } from "./lib/accent";
import { setAutoUpdatePreference } from "./lib/auto-update";
import type { UpdateState } from "./lib/desktop";
import { setLanguagePreference } from "./lib/i18n";
import { setLocalComputerAllowed } from "./lib/local-computer";
import { setMascotPreference } from "./lib/mascot";
import { setTextSizePreference } from "./lib/text-size";
import { initTheme, setThemePreference } from "./lib/theme";
import { setTimeZonePreference, timeZonePreference } from "./lib/time-zone";
import { initTypography, setTypographyPreference } from "./lib/typography";
import { SettingsView } from "./SettingsView";
import { ThemeToggle } from "./ThemeToggle";
import { renderWithProps } from "./test-solid";

const rules = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), delete: vi.fn() }));
const connections = vi.hoisted(() => ({ list: vi.fn() }));
const computer = vi.hoisted(() => ({ restart: vi.fn(), signOutAll: vi.fn(), reset: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { rules, connections, computer } }));

const ME: Me = {
  userId: "test-account-id",
  createdAt: "2026-01-01T00:00:00.000Z",
  backupConfirmed: true,
  team: { id: "test-team-id", name: "Workspace", createdAt: "2026-01-01T00:00:00.000Z" },
  subscription: {
    planId: "classified",
    term: "month",
    status: "active",
    currentPeriodEnd: "2027-01-01T12:00:00.000Z",
  },
};

const RULE: Rule = {
  id: "rule-1",
  action: "spend money",
  policy: "ask",
  createdAt: "2026-01-02T00:00:00.000Z",
};

type SettingsProps = Parameters<typeof SettingsView>[0];

function renderSettings(me: Me = ME, extra: Partial<SettingsProps> = {}) {
  const onPlans = vi.fn();
  const onSignOut = vi.fn();
  const result = renderWithProps(SettingsView, { me, onPlans, onSignOut, ...extra });
  return { ...result, onPlans, onSignOut };
}

/** A desktop bridge as the preload exposes it, with the shell methods a test needs. */
function installBridge(extra: Record<string, unknown> = {}) {
  (window as { hushDesktop?: unknown }).hushDesktop = {
    version: "0.1.0",
    platform: "darwin",
    updater: { subscribe: () => () => {}, check: async () => {}, install: async () => {} },
    whatsNew: async () => null,
    reportTheme: () => {},
    ...extra,
  };
}

function removeBridge() {
  delete (window as { hushDesktop?: unknown }).hushDesktop;
}

type Tab = "General" | "Appearance" | "Rules" | "Connections" | "Account" | "Subscription";

/** Opens a tab and scopes queries to its panel. */
function open(tab: Tab) {
  fireEvent.click(screen.getByRole("button", { name: tab }));
  return within(screen.getByRole("region", { name: tab }));
}

const openRules = () => open("Rules");

const price = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: PLAN_CURRENCY,
    maximumFractionDigits: 0,
  }).format(value);

/** The fill of the first meter inside an element, as its inline style reads. */
const meterFill = (root: HTMLElement) =>
  root.querySelector<HTMLElement>(".settings-meter > span")?.style.inlineSize;

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  rules.list.mockResolvedValue({ rules: [RULE] });
  rules.create.mockImplementation(
    async ({ action, policy }: { action: string; policy: string }) => ({
      rule: { id: `rule-${action}`, action, policy, createdAt: "2026-01-03T00:00:00.000Z" },
    }),
  );
  rules.delete.mockResolvedValue({ ok: true });
  connections.list.mockResolvedValue({ connections: [], destinations: [] });
  setThemePreference("system");
  initTheme();
  setAccentPreference("violet");
  initAccent();
  setTypographyPreference("hush");
  initTypography();
});

afterEach(() => {
  vi.restoreAllMocks();
  removeBridge();
  setThemePreference("system");
  initTheme("light");
  setAccentPreference("violet");
  setTypographyPreference("hush");
  setLanguagePreference("en");
  setTimeZonePreference(null);
  setLocalComputerAllowed(true);
  setMascotPreference(true);
  setAutoUpdatePreference(true);
  localStorage.clear();
});

test("text size is the desktop's to set, and a browser keeps its own zoom", () => {
  renderSettings();
  open("Appearance");
  expect(screen.queryByRole("group", { name: "Text size" })).toBeNull();
});

test("text size steps zoom the desktop at once and show the size chosen", () => {
  const setTextSize = vi.fn();
  installBridge({ setTextSize });
  try {
    setTextSizePreference(1);
    renderSettings();
    open("Appearance");
    const sizes = within(screen.getByRole("group", { name: "Text size" }));
    const radios = sizes.getAllByRole<HTMLInputElement>("radio");
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Small, 90%",
      "Default, 100%",
      "Large, 110%",
      "Larger, 125%",
      "Largest, 140%",
    ]);
    expect(sizes.getByRole<HTMLInputElement>("radio", { name: "Default, 100%" }).checked).toBe(
      true,
    );
    fireEvent.click(sizes.getByRole("radio", { name: "Larger, 125%" }));
    expect(setTextSize).toHaveBeenLastCalledWith(1.25);
    expect(localStorage.getItem("hush-text-size")).toBe("1.25");
    expect(sizes.getByRole<HTMLInputElement>("radio", { name: "Larger, 125%" }).checked).toBe(true);
    expect(document.querySelector(".settings-text-size-value")?.textContent).toBe("125%");
  } finally {
    removeBridge();
    setTextSizePreference(1);
  }
});

test("font choices are native radios that apply immediately without changing theme or accent", () => {
  renderSettings();
  open("Appearance");
  const fonts = within(screen.getByRole("group", { name: "Interface font" }));
  const radios = fonts.getAllByRole<HTMLInputElement>("radio");
  expect(radios).toHaveLength(4);
  expect(new Set(radios.map((radio) => radio.name)).size).toBe(1);
  expect(fonts.getByRole<HTMLInputElement>("radio", { name: "Hush" }).checked).toBe(true);
  for (const [label, value] of [
    ["macOS", "macos"],
    ["Default", "opencode"],
    ["Claude Code", "claude-code"],
    ["Hush", "hush"],
  ]) {
    const radio = fonts.getByRole<HTMLInputElement>("radio", { name: label });
    fireEvent.click(radio);
    expect(radio.checked).toBe(true);
    expect(radios.filter((choice) => choice.checked)).toHaveLength(1);
    expect(document.documentElement.dataset.typography).toBe(value);
    expect(localStorage.getItem("hush-typography")).toBe(value);
  }
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "System" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Violet" }).checked).toBe(true);
  expect(fonts.getByText("Font, color & spacing")).toBeTruthy();
});

test("font controls follow changes from another mounted control or window", () => {
  renderSettings();
  open("Appearance");
  setTypographyPreference("macos");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "macOS" }).checked).toBe(true);
  localStorage.setItem("hush-typography", "opencode");
  window.dispatchEvent(
    new StorageEvent("storage", { key: "hush-typography", newValue: "opencode" }),
  );
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Default" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "macOS" }).checked).toBe(false);
  localStorage.setItem("hush-typography", "claude-code");
  window.dispatchEvent(
    new StorageEvent("storage", { key: "hush-typography", newValue: "claude-code" }),
  );
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Claude Code" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Default" }).checked).toBe(false);
});

test("a failed font save stays selected and does not lose its warning on theme changes", () => {
  renderSettings();
  open("Appearance");
  const store = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "hush-typography") throw new Error("Storage unavailable");
    store.call(this, key, value);
  });
  fireEvent.click(screen.getByRole("radio", { name: "Default" }));
  expect(document.documentElement.dataset.typography).toBe("opencode");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Default" }).checked).toBe(true);
  expect(localStorage.getItem("hush-typography")).toBe("hush");
  expect(screen.getByRole("alert").textContent).toContain("Font applied for this session");
  fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
  expect(screen.getByRole("alert").textContent).toContain("Font applied for this session");
  vi.restoreAllMocks();
  fireEvent.click(screen.getByRole("radio", { name: "macOS" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(localStorage.getItem("hush-typography")).toBe("macos");
});

test("theme choices persist immediately and keep other mounted toggles in sync", () => {
  render(() => (
    <>
      <SettingsView me={ME} onPlans={() => {}} onSignOut={() => {}} />
      <ThemeToggle />
    </>
  ));
  open("Appearance");
  const system = screen.getByRole<HTMLInputElement>("radio", { name: "System" });
  const dark = screen.getByRole<HTMLInputElement>("radio", { name: "Dark" });
  const light = screen.getByRole<HTMLInputElement>("radio", { name: "Light" });
  expect(system.checked).toBe(true);
  fireEvent.click(dark);
  expect(dark.checked).toBe(true);
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(localStorage.getItem("hush-theme")).toBe("dark");
  fireEvent.click(screen.getByRole("button", { name: "Switch color theme" }));
  expect(light.checked).toBe(true);
  expect(document.documentElement.dataset.theme).toBe("light");
  fireEvent.click(system);
  expect(system.checked).toBe(true);
  expect(localStorage.getItem("hush-theme")).toBeNull();
  setThemePreference("dark");
  expect(dark.checked).toBe(true);
});

test("storage failure is explained while the choice still applies locally", () => {
  renderSettings();
  open("Appearance");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(screen.getByRole("alert").textContent).toContain("Applied for this session");
  vi.restoreAllMocks();
  fireEvent.click(screen.getByRole("radio", { name: "Light" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("accent choices are named native radios grouped separately from the theme", () => {
  renderSettings();
  open("Appearance");
  const accents = within(screen.getByRole("group", { name: "Accent color" }));
  const radios = accents.getAllByRole<HTMLInputElement>("radio");
  expect(radios).toHaveLength(6);
  expect(new Set(radios.map((radio) => radio.name)).size).toBe(1);
  expect(radios[0]?.name).not.toBe(
    screen.getByRole<HTMLInputElement>("radio", { name: "System" }).name,
  );
  for (const label of ["Violet", "Blue", "Bronze", "Rose", "Neutral", "Monochrome"]) {
    const radio = accents.getByRole<HTMLInputElement>("radio", { name: label });
    expect(radio.tagName).toBe("INPUT");
    fireEvent.click(radio);
    expect(radio.checked).toBe(true);
    expect(radios.filter((choice) => choice.checked)).toHaveLength(1);
    expect(document.documentElement.dataset.accent).toBe(
      label === "Monochrome" ? "mono" : label.toLowerCase(),
    );
    expect(localStorage.getItem("hush-accent")).toBe(
      label === "Monochrome" ? "mono" : label.toLowerCase(),
    );
  }
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "System" }).checked).toBe(true);
});

test("accent selection follows changes from another mounted control", () => {
  renderSettings();
  open("Appearance");
  setAccentPreference("rose");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Rose" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Violet" }).checked).toBe(false);
});

test("an unsaved accent stays active and its warning survives a successful theme change", () => {
  renderSettings();
  open("Appearance");
  const store = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "hush-accent") throw new Error("Storage unavailable");
    store.call(this, key, value);
  });
  fireEvent.click(screen.getByRole("radio", { name: "Bronze" }));
  expect(document.documentElement.dataset.accent).toBe("bronze");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Bronze" }).checked).toBe(true);
  expect(localStorage.getItem("hush-accent")).toBe("violet");
  expect(screen.getByRole("alert").textContent).toContain("Accent applied for this session");
  fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
  expect(localStorage.getItem("hush-theme")).toBe("dark");
  expect(screen.getByRole("alert").textContent).toContain("Accent applied for this session");
  vi.restoreAllMocks();
  fireEvent.click(screen.getByRole("radio", { name: "Blue" }));
  expect(localStorage.getItem("hush-accent")).toBe("blue");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the desktop pet switch stores only off, clears it again and tells the shell", () => {
  const setMascot = vi.fn();
  installBridge({ setMascot });
  renderSettings();
  open("Appearance");
  const toggle = screen.getByRole<HTMLInputElement>("switch", { name: "Desktop pet" });
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  expect(localStorage.getItem("hush-mascot")).toBe("off");
  expect(setMascot).toHaveBeenLastCalledWith(false);
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  expect(localStorage.getItem("hush-mascot")).toBeNull();
  expect(setMascot).toHaveBeenLastCalledWith(true);
  expect(toggle.checked).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a browser has no pet to switch", () => {
  renderSettings();
  open("Appearance");
  expect(screen.queryByRole("switch", { name: "Desktop pet" })).toBeNull();
});

test("switching the language re-labels the interface at once and marks the document", () => {
  renderSettings();
  const navigation = within(screen.getByRole("navigation", { name: "Settings sections" }));
  fireEvent.click(navigation.getByRole("button", { name: "General" }));
  const language = screen.getByRole<HTMLSelectElement>("combobox", { name: "Language" });
  expect(language.value).toBe("en");
  expect(Array.from(language.options).map((option) => option.textContent)).toEqual([
    "English",
    "中文",
  ]);
  fireEvent.change(language, { target: { value: "zh" } });
  expect(localStorage.getItem("hush-language")).toBe("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(navigation.getByRole("button", { name: "外观" })).toBeTruthy();
  expect(navigation.getByRole("button", { name: "通用" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.getByRole("heading", { level: 1, name: "设置" })).toBeTruthy();
  expect(language.value).toBe("zh");
  fireEvent.change(language, { target: { value: "en" } });
  expect(navigation.getByRole("button", { name: "Appearance" })).toBeTruthy();
  expect(document.documentElement.lang).toBe("en");
});

test("the time zone follows the device until one is chosen, and the choice stays on this device", () => {
  renderSettings();
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  const zone = screen.getByRole<HTMLSelectElement>("combobox", { name: "Time zone" });
  expect(zone.value).toBe("auto");
  expect(zone.options[0]?.textContent?.startsWith("Automatic · ")).toBe(true);
  expect(Array.from(zone.options).some((option) => option.value === "Asia/Tokyo")).toBe(true);
  fireEvent.change(zone, { target: { value: "Asia/Tokyo" } });
  expect(timeZonePreference()).toBe("Asia/Tokyo");
  expect(localStorage.getItem("hush-time-zone")).toBe("Asia/Tokyo");
  expect(zone.value).toBe("Asia/Tokyo");
  fireEvent.change(zone, { target: { value: "auto" } });
  expect(timeZonePreference()).toBeNull();
  expect(localStorage.getItem("hush-time-zone")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the local computer switch is off limits in a browser and stores only off with a host", () => {
  const { setProps } = renderSettings();
  const computer = open("General");
  expect(computer.getByText("Name")).toBeTruthy();
  // jsdom sets no hostname, so the device label is the generic one; it is shown, never sent.
  expect(computer.getByText("This computer", { selector: ".settings-value" })).toBeTruthy();
  const toggle = computer.getByRole<HTMLInputElement>("switch", {
    name: "Let bots use this computer",
  });
  expect(toggle.disabled).toBe(true);
  expect(toggle.checked).toBe(true);
  expect(computer.getByText("Available in the desktop app.")).toBeTruthy();
  expect(computer.queryByText("Routing")).toBeNull();
  setProps({ hostAvailable: true });
  expect(toggle.disabled).toBe(false);
  expect(computer.queryByText("Available in the desktop app.")).toBeNull();
  fireEvent.click(toggle);
  expect(localStorage.getItem("hush-local-computer")).toBe("off");
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  expect(localStorage.getItem("hush-local-computer")).toBeNull();
  expect(toggle.checked).toBe(true);
  expect(computer.queryByRole("textbox")).toBeNull();
});

test("the routing group counts the bots this Mac carries", () => {
  const { setProps } = renderSettings(ME, {
    egress: { status: "off", bots: new Map() },
  });
  const computer = open("General");
  expect(computer.getByText("Through your Mac")).toBeTruthy();
  expect(computer.getByText("Off")).toBeTruthy();
  setProps({
    egress: {
      status: "connected",
      bots: new Map([
        ["bot-a", "connected"],
        ["bot-b", "connecting"],
      ]),
    },
  });
  expect(computer.getByText("1 bot connected")).toBeTruthy();
  setProps({
    egress: {
      status: "connected",
      bots: new Map([
        ["bot-a", "connected"],
        ["bot-b", "connected"],
      ]),
    },
  });
  expect(computer.getByText("2 bots connected")).toBeTruthy();
  setProps({ egress: { status: "offline", bots: new Map() } });
  expect(computer.getByText("Offline")).toBeTruthy();
  setProps({ egress: { status: "connecting", bots: new Map([["bot-a", "connecting"]]) } });
  expect(computer.getByText("Connecting…")).toBeTruthy();
  setProps({ egress: null });
  expect(computer.queryByText("Through your Mac")).toBeNull();
});

test("the workspace routing switch waits for the saved choice and exposes failures for retry", async () => {
  const changes: { on: boolean; resolve: () => void; reject: () => void }[] = [];
  const onEgressChange = vi.fn(
    (on: boolean) =>
      new Promise<void>((resolve, reject) => {
        changes.push({ on, resolve, reject: () => reject(new Error("unavailable")) });
      }),
  );
  const { setProps } = renderSettings(ME, {
    egress: { status: "off", bots: new Map() },
    egressDefault: { on: false, link: null },
    onEgressChange,
  });
  const computer = open("General");
  const toggle = computer.getByRole<HTMLInputElement>("switch", { name: "Through your Mac" });
  const descriptionIds = toggle.getAttribute("aria-describedby")?.split(" ") ?? [];
  expect(document.getElementById(descriptionIds[0] ?? "")?.textContent).toContain(
    "all bot browsers",
  );
  const status = document.getElementById(descriptionIds[1] ?? "");
  expect(status?.getAttribute("role")).toBe("status");
  expect(status?.textContent).toBe("Off");
  fireEvent.click(toggle);
  expect(changes[0]?.on).toBe(true);
  expect(toggle.disabled).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(status?.textContent).toBe("Updating all bots…");
  changes[0]?.reject();
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(status?.textContent).toBe("Couldn’t confirm the connection. Try again.");
  fireEvent.click(toggle);
  setProps({ egressDefault: { on: true, link: "elsewhere" } });
  changes[1]?.resolve();
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(status?.textContent).toBe("On another Mac");
  fireEvent.click(toggle);
  expect(changes[2]?.on).toBe(false);
  setProps({ egressDefault: { on: false, link: null } });
  changes[2]?.resolve();
  await waitFor(() => expect(status?.textContent).toBe("Off"));
});

test("a native connection alone never guesses the workspace choice", () => {
  renderSettings(ME, {
    egress: { status: "connected", bots: new Map() },
    onEgressChange: vi.fn(),
  });
  const computer = open("General");
  expect(computer.getByText("Connected")).toBeTruthy();
  expect(computer.queryByRole("switch", { name: "Through your Mac" })).toBeNull();
});

/** The Bots’ computer card and, once Reset is open, its typed-word form. */
function openSharedComputer(cloudComputer = true) {
  const rendered = renderSettings(ME, { cloudComputer });
  const general = open("General");
  const label = general.getByText("Bots’ computer");
  const card = label.parentElement?.querySelector<HTMLElement>(".settings-card");
  if (!card) throw new Error("No card for the bots’ computer");
  return { ...rendered, general, card: within(card), cardElement: card };
}

/** The reset primary: the submit beside the field, not the row button that opens the form. */
function resetPrimary(card: ReturnType<typeof openSharedComputer>["card"]): HTMLButtonElement {
  const form = card.getByRole<HTMLInputElement>("textbox", { name: "Reset computer" }).form;
  if (!form) throw new Error("The reset field is outside its form");
  return within(form).getByRole<HTMLButtonElement>("button", { name: "Reset computer" });
}

test("the bots' computer group restarts, signs out, and resets only with the typed word", async () => {
  computer.restart.mockResolvedValue({ status: { state: "running" } });
  computer.signOutAll.mockResolvedValue({ status: { state: "running" } });
  computer.reset.mockResolvedValue({ status: { state: "running" } });
  const { card } = openSharedComputer();
  expect(card.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Restart desktop",
    "Sign out of all sites",
    "Reset computer",
  ]);
  expect(card.queryByRole("textbox")).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Restart desktop" }));
  expect(computer.restart).toHaveBeenCalledExactlyOnceWith({});
  await waitFor(() =>
    expect(card.getByRole<HTMLButtonElement>("button", { name: "Restart desktop" }).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(card.getByRole("button", { name: "Sign out of all sites" }));
  expect(computer.signOutAll).toHaveBeenCalledExactlyOnceWith({});
  await waitFor(() =>
    expect(
      card.getByRole<HTMLButtonElement>("button", { name: "Sign out of all sites" }).disabled,
    ).toBe(false),
  );
  fireEvent.click(card.getByRole("button", { name: "Reset computer" }));
  expect(card.getByText("Files and sign-ins on the computer are lost.")).toBeTruthy();
  const field = card.getByRole<HTMLInputElement>("textbox", { name: "Reset computer" });
  expect(field.placeholder).toBe("reset");
  expect(resetPrimary(card).disabled).toBe(true);
  fireEvent.input(field, { target: { value: "rese" } });
  expect(resetPrimary(card).disabled).toBe(true);
  fireEvent.submit(field.form as HTMLFormElement);
  expect(computer.reset).not.toHaveBeenCalled();
  fireEvent.input(field, { target: { value: " reset " } });
  expect(resetPrimary(card).disabled).toBe(false);
  fireEvent.click(resetPrimary(card));
  expect(computer.reset).toHaveBeenCalledExactlyOnceWith({ confirm: "reset" });
  await waitFor(() => expect(card.queryByRole("textbox")).toBeNull());
  expect(card.queryByRole("alert")).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Reset computer" }));
  expect(card.getByRole<HTMLInputElement>("textbox", { name: "Reset computer" }).value).toBe("");
});

test("while an action is pending every button is disabled and the card is busy", async () => {
  let finish: () => void = () => {};
  computer.restart.mockImplementation(
    () =>
      new Promise<{ status: { state: "running" } }>((resolve) => {
        finish = () => resolve({ status: { state: "running" } });
      }),
  );
  const { card, cardElement } = openSharedComputer();
  expect(cardElement.getAttribute("aria-busy")).toBe("false");
  fireEvent.click(card.getByRole("button", { name: "Restart desktop" }));
  expect(cardElement.getAttribute("aria-busy")).toBe("true");
  const buttons = card.getAllByRole<HTMLButtonElement>("button");
  expect(buttons).toHaveLength(3);
  expect(buttons.every((button) => button.disabled)).toBe(true);
  expect(card.queryByText(/working|restarting/i)).toBeNull();
  finish();
  await waitFor(() => expect(cardElement.getAttribute("aria-busy")).toBe("false"));
  expect(card.getAllByRole<HTMLButtonElement>("button").some((button) => button.disabled)).toBe(
    false,
  );
});

test("a failed reset keeps the word for a retry and a wrong word disables the primary again", async () => {
  computer.reset.mockRejectedValueOnce(new Error("unavailable"));
  computer.reset.mockResolvedValueOnce({ status: { state: "running" } });
  const { card } = openSharedComputer();
  fireEvent.click(card.getByRole("button", { name: "Reset computer" }));
  const field = card.getByRole<HTMLInputElement>("textbox", { name: "Reset computer" });
  fireEvent.input(field, { target: { value: "reset" } });
  fireEvent.click(resetPrimary(card));
  expect((await card.findByRole("alert")).textContent).toBe("Didn’t work. Try again.");
  expect(field.value).toBe("reset");
  expect(resetPrimary(card).disabled).toBe(false);
  fireEvent.input(field, { target: { value: "rest" } });
  expect(resetPrimary(card).disabled).toBe(true);
  fireEvent.input(field, { target: { value: "reset" } });
  fireEvent.click(resetPrimary(card));
  expect(computer.reset).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(card.queryByRole("textbox")).toBeNull());
  expect(card.queryByRole("alert")).toBeNull();
});

test("maintenance refusals read as the hold, the desktop or a working bot", async () => {
  computer.restart.mockRejectedValueOnce(new ORPCError("PRIVATE_SIGN_IN", { status: 409 }));
  computer.signOutAll.mockRejectedValueOnce(new ORPCError("DESKTOP_IN_USE", { status: 409 }));
  computer.reset.mockRejectedValueOnce(new ORPCError("COMPUTER_BUSY", { status: 409 }));
  const { card } = openSharedComputer();
  fireEvent.click(card.getByRole("button", { name: "Restart desktop" }));
  expect((await card.findByRole("alert")).textContent).toBe("Finish the private sign-in first.");
  fireEvent.click(card.getByRole("button", { name: "Sign out of all sites" }));
  await waitFor(() =>
    expect(card.getByRole("alert").textContent).toBe("Finish with the desktop first."),
  );
  fireEvent.click(card.getByRole("button", { name: "Reset computer" }));
  fireEvent.input(card.getByRole("textbox", { name: "Reset computer" }), {
    target: { value: "reset" },
  });
  fireEvent.click(resetPrimary(card));
  await waitFor(() => expect(card.getByRole("alert").textContent).toBe("Stop the bots first."));
  expect(card.getByRole<HTMLInputElement>("textbox", { name: "Reset computer" }).value).toBe(
    "reset",
  );
});

test("in zh the owner still types the English word", () => {
  setLanguagePreference("zh");
  renderSettings(ME, { cloudComputer: true });
  fireEvent.click(screen.getByRole("button", { name: "通用" }));
  const general = within(screen.getByRole("region", { name: "通用" }));
  const card = within(
    general.getByText("机器人的电脑").parentElement?.querySelector<HTMLElement>(".settings-card") ??
      document.body,
  );
  expect(card.getByRole("button", { name: "重启桌面" })).toBeTruthy();
  expect(card.getByRole("button", { name: "退出所有网站" })).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "重置电脑" }));
  const field = card.getByRole<HTMLInputElement>("textbox", { name: "重置电脑" });
  expect(field.placeholder).toBe("reset");
  const form = field.form as HTMLFormElement;
  const primary = within(form).getByRole<HTMLButtonElement>("button", { name: "重置电脑" });
  fireEvent.input(field, { target: { value: "重置" } });
  expect(primary.disabled).toBe(true);
  fireEvent.input(field, { target: { value: "reset" } });
  expect(primary.disabled).toBe(false);
});

test("the group is absent without a cloud computer", () => {
  const { general, setProps } = openSharedComputer();
  setProps({ cloudComputer: false });
  expect(general.queryByText("Bots’ computer")).toBeNull();
  expect(general.queryByRole("button", { name: "Restart desktop" })).toBeNull();
  cleanup();
  renderSettings();
  const panel = open("General");
  expect(panel.queryByText("Bots’ computer")).toBeNull();
  expect(panel.queryByRole("button", { name: "Reset computer" })).toBeNull();
});

test("rules load the first time the tab opens and read as sentences with their policy", async () => {
  renderSettings();
  expect(rules.list).not.toHaveBeenCalled();
  const panel = openRules();
  expect(rules.list).toHaveBeenCalledExactlyOnceWith({});
  expect(await panel.findByText("When a bot wants to spend money")).toBeTruthy();
  expect(panel.getByText("Asks first")).toBeTruthy();
  expect(panel.getByRole("button", { name: "Delete rule" })).toBeTruthy();
  expect(panel.getByText("Rules apply to every bot you own. Built-in safety checks always apply."));
  fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
  openRules();
  expect(rules.list).toHaveBeenCalledOnce();
});

test("adding a rule sends the sentence and its policy, lists it and clears the field", async () => {
  renderSettings();
  const panel = openRules();
  await panel.findByText("When a bot wants to spend money");
  const field = panel.getByRole<HTMLInputElement>("textbox", { name: "When a bot wants to…" });
  const policy = panel.getByRole<HTMLSelectElement>("combobox", { name: "It should" });
  const submit = panel.getByRole<HTMLButtonElement>("button", { name: "Add rule" });
  expect(field.getAttribute("maxlength")).toBe("120");
  expect(field.placeholder).toBe("reply to emails for me");
  expect(policy.value).toBe("ask");
  expect(submit.disabled).toBe(true);
  fireEvent.input(field, { target: { value: "  book flights  " } });
  expect(submit.disabled).toBe(false);
  fireEvent.change(policy, { target: { value: "allow" } });
  fireEvent.click(submit);
  expect(rules.create).toHaveBeenCalledExactlyOnceWith({ action: "book flights", policy: "allow" });
  expect(await panel.findByText("When a bot wants to book flights")).toBeTruthy();
  expect(panel.getByText("Allowed")).toBeTruthy();
  expect(field.value).toBe("");
  expect(submit.disabled).toBe(true);
  expect(panel.getAllByRole("listitem")).toHaveLength(2);
  expect(panel.queryByRole("alert")).toBeNull();
});

test("deleting a rule removes it at once and brings it back when the server refuses", async () => {
  renderSettings();
  const panel = openRules();
  await panel.findByText("When a bot wants to spend money");
  rules.delete.mockRejectedValueOnce(new Error("Service unavailable"));
  fireEvent.click(panel.getByRole("button", { name: "Delete rule" }));
  expect(panel.queryByText("When a bot wants to spend money")).toBeNull();
  expect(rules.delete).toHaveBeenCalledExactlyOnceWith({ ruleId: "rule-1" });
  expect(await panel.findByText("When a bot wants to spend money")).toBeTruthy();
  const alert = panel.getByRole("alert");
  expect(alert.textContent).toBe("Couldn’t delete the rule.");
  fireEvent.click(panel.getByRole("button", { name: "Delete rule" }));
  expect(panel.queryByText("When a bot wants to spend money")).toBeNull();
  expect(panel.queryByRole("alert")).toBeNull();
  await waitFor(() => expect(rules.delete).toHaveBeenCalledTimes(2));
  expect(panel.getByText("No rules yet.")).toBeTruthy();
});

test("the rule cap reads as the limit, from the server and at the cap, without the rule text", async () => {
  rules.create.mockRejectedValue(
    new ORPCError("LIMIT_REACHED", { status: 409, data: { limit: "rules" } }),
  );
  const { unmount } = renderSettings();
  let panel = openRules();
  await panel.findByText("When a bot wants to spend money");
  const field = panel.getByRole<HTMLInputElement>("textbox", { name: "When a bot wants to…" });
  fireEvent.input(field, { target: { value: "wire funds abroad" } });
  fireEvent.click(panel.getByRole("button", { name: "Add rule" }));
  const alert = await panel.findByRole("alert");
  expect(alert.textContent).toBe(`Up to ${RULES_PER_ACCOUNT_MAX} rules.`);
  expect(alert.textContent).not.toContain("wire funds");
  expect(field.value).toBe("wire funds abroad");

  rules.create.mockRejectedValue(new Error("Service unavailable"));
  fireEvent.click(panel.getByRole("button", { name: "Add rule" }));
  await waitFor(() => expect(panel.getByRole("alert").textContent).toBe("Couldn’t save the rule."));
  expect(panel.getByRole("alert").textContent).not.toContain("wire funds");
  unmount();

  rules.list.mockResolvedValue({
    rules: Array.from({ length: RULES_PER_ACCOUNT_MAX }, (_, index) => ({
      ...RULE,
      id: `rule-${index}`,
    })),
  });
  renderSettings();
  panel = openRules();
  expect(await panel.findAllByRole("listitem")).toHaveLength(RULES_PER_ACCOUNT_MAX);
  fireEvent.input(panel.getByRole("textbox", { name: "When a bot wants to…" }), {
    target: { value: "one more" },
  });
  expect(panel.getByRole<HTMLButtonElement>("button", { name: "Add rule" }).disabled).toBe(true);
  expect(panel.getByText(`Up to ${RULES_PER_ACCOUNT_MAX} rules.`)).toBeTruthy();
  expect(panel.queryByRole("alert")).toBeNull();
});

test("a failed rules load offers a retry and says nothing while loading", async () => {
  rules.list.mockRejectedValueOnce(new Error("Service unavailable"));
  renderSettings();
  const panel = openRules();
  expect(panel.queryByText("No rules yet.")).toBeNull();
  const alert = await panel.findByRole("alert");
  expect(alert.textContent).toContain("Couldn’t load your rules.");
  expect(panel.queryByRole("listitem")).toBeNull();
  fireEvent.click(panel.getByRole("button", { name: "Try again" }));
  expect(rules.list).toHaveBeenCalledTimes(2);
  expect(await panel.findByText("When a bot wants to spend money")).toBeTruthy();
  expect(panel.queryByRole("alert")).toBeNull();
});

test("subscription details reflect the account and manage/sign-out actions use their callbacks", () => {
  const { onPlans, onSignOut } = renderSettings();
  fireEvent.click(screen.getByRole("button", { name: "Subscription" }));
  const subscription = within(screen.getByRole("region", { name: "Subscription" }));
  expect(subscription.getByRole("heading", { name: "Classified" })).toBeTruthy();
  expect(subscription.getByText("Active")).toBeTruthy();
  expect(subscription.getByText("Monthly")).toBeTruthy();
  expect(subscription.getByText("Access until")).toBeTruthy();
  expect(
    subscription
      .getByText(
        new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
          new Date(ME.subscription?.currentPeriodEnd ?? ""),
        ),
      )
      .getAttribute("datetime"),
  ).toBe(ME.subscription?.currentPeriodEnd);
  fireEvent.click(screen.getByRole("button", { name: "Manage plan" }));
  expect(onPlans).toHaveBeenCalledOnce();
  expect(onSignOut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(onSignOut).toHaveBeenCalledOnce();
});

test("expired and absent plans are accurately described without inventing access", () => {
  if (!ME.subscription) throw new Error("Fixture requires a subscription");
  const { setProps } = renderSettings({
    ...ME,
    subscription: { ...ME.subscription, status: "expired", term: "year" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Subscription" }));
  expect(screen.getByText("Expired")).toBeTruthy();
  expect(screen.getByText("Ended")).toBeTruthy();
  expect(screen.getByText("Yearly")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Renew plan" })).toBeTruthy();
  expect(screen.getByText("Included when renewed")).toBeTruthy();
  expect(screen.queryByText("Access until")).toBeNull();
  setProps({ me: { ...ME, subscription: null } });
  expect(screen.getByRole("heading", { name: "No plan yet" })).toBeTruthy();
  expect(screen.queryByText("Expired")).toBeNull();
  expect(screen.queryByText("Monthly")).toBeNull();
  expect(screen.getByRole("button", { name: "Choose a plan" })).toBeTruthy();
  expect(screen.getByText("Not subscribed")).toBeTruthy();
  expect(screen.queryByText("Included in your plan")).toBeNull();
});

test("plan pricing and allowances come from the catalog for the purchased term", () => {
  if (!ME.subscription) throw new Error("Fixture requires a subscription");
  const plan = findPlan(ME.subscription.planId);
  const { setProps } = renderSettings();
  const subscription = open("Subscription");
  // The plan card and the plan's own tile both quote the monthly price and allowance.
  expect(subscription.getAllByText(price(termPrice(plan, "month") ?? 0))).toHaveLength(2);
  expect(subscription.getAllByText(`/ ${TERM_DAYS.month} days`)).toHaveLength(PLANS.length + 1);
  expect(subscription.getAllByText(`Up to ${plan.maxBots} bots`)).toHaveLength(2);
  expect(subscription.getByText("Chat and scheduled tasks")).toBeTruthy();
  expect(subscription.getByText("No automatic renewal")).toBeTruthy();
  expect(subscription.getByText("Current catalog price")).toBeTruthy();
  setProps({ me: { ...ME, subscription: { ...ME.subscription, term: "year" } } });
  const card = subscription.getByRole("heading", { name: plan.name }).closest(".settings-plan");
  if (!(card instanceof HTMLElement)) throw new Error("Plan card missing");
  expect(within(card).getByText(price(termPrice(plan, "year") ?? 0))).toBeTruthy();
  expect(within(card).getByText(`/ ${TERM_DAYS.year} days`)).toBeTruthy();
  expect(within(card).queryByText(price(termPrice(plan, "month") ?? 0))).toBeNull();
  // The tiles keep quoting the catalog's monthly prices whatever the purchased term.
  expect(subscription.getAllByText(price(termPrice(plan, "month") ?? 0))).toHaveLength(1);
});

test("Restricted access lists what it includes without invented usage", () => {
  if (!ME.subscription) throw new Error("Fixture requires a subscription");
  renderSettings({ ...ME, subscription: { ...ME.subscription, planId: "restricted" } });
  const subscription = open("Subscription");
  expect(subscription.getAllByText("Up to 1 bot")).toHaveLength(2);
  expect(subscription.getByText("Chat and scheduled tasks")).toBeTruthy();
  expect(subscription.queryByRole("progressbar")).toBeNull();
  expect(subscription.queryByRole("button", { name: /cancel|payment|invoice/i })).toBeNull();
});

test("the plan card meters the term elapsed and counts the days left", () => {
  if (!ME.subscription) throw new Error("Fixture requires a subscription");
  const plan = findPlan(ME.subscription.planId);
  const end = new Date(ME.subscription.currentPeriodEnd);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    // 18 of the term's 30 days have passed.
    vi.setSystemTime(new Date(end.getTime() - 12 * 86_400_000));
    const { setProps } = renderSettings();
    const subscription = open("Subscription");
    const region = screen.getByRole("region", { name: "Subscription" });
    const date = new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(end);
    expect(
      subscription.getByText(
        `${price(termPrice(plan, "month") ?? 0)} every ${TERM_DAYS.month} days · access until ${date}`,
      ),
    ).toBeTruthy();
    expect(subscription.getByText("12 days left")).toBeTruthy();
    expect(meterFill(region)).toBe("60%");
    expect(region.querySelector(".settings-meter")?.getAttribute("aria-hidden")).toBe("true");
    expect(subscription.queryByRole("progressbar")).toBeNull();

    vi.setSystemTime(new Date(end.getTime() - 12 * 60 * 60 * 1000));
    setProps({ me: { ...ME, subscription: { ...ME.subscription } } });
    expect(subscription.getByText("1 day left")).toBeTruthy();

    vi.setSystemTime(end);
    setProps({ me: { ...ME, subscription: { ...ME.subscription } } });
    expect(subscription.getByText("Ends today")).toBeTruthy();
    expect(meterFill(region)).toBe("100%");

    // A term reported active past its end still reads as ending, never beyond the track.
    vi.setSystemTime(new Date(end.getTime() + 3 * 86_400_000));
    setProps({ me: { ...ME, subscription: { ...ME.subscription } } });
    expect(subscription.getByText("Ends today")).toBeTruthy();
    expect(meterFill(region)).toBe("100%");

    // An expired plan has no meter; its line says when it ended.
    setProps({ me: { ...ME, subscription: { ...ME.subscription, status: "expired" } } });
    expect(subscription.queryByText(/days? left|Ends today/)).toBeNull();
    expect(region.querySelector(".settings-plan-term")).toBeNull();
    expect(subscription.getByText(`Ended ${date}`)).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

test("bot usage reads as used of max over a meter, only when a count is given", () => {
  const { setProps } = renderSettings();
  const subscription = open("Subscription");
  const included = subscription.getByRole("region", { name: "Included in your plan" });
  expect(within(included).getByText("Bots")).toBeTruthy();
  expect(within(included).getByText("Up to 5 bots")).toBeTruthy();
  expect(within(included).queryByText(/ of /)).toBeNull();
  expect(included.querySelector(".settings-meter")).toBeNull();
  setProps({ botCount: 2 });
  expect(within(included).getByText("2 of 5")).toBeTruthy();
  expect(meterFill(included)).toBe("40%");
  expect(included.querySelector(".settings-meter")?.getAttribute("aria-hidden")).toBe("true");
  setProps({ botCount: 7 });
  expect(within(included).getByText("7 of 5")).toBeTruthy();
  expect(meterFill(included)).toBe("100%");
  setProps({ botCount: 0 });
  expect(within(included).getByText("0 of 5")).toBeTruthy();
  expect(meterFill(included)).toBe("0%");
  expect(subscription.queryByRole("progressbar")).toBeNull();
});

test("the catalog tiles mark the current plan and each one opens plans", () => {
  if (!ME.subscription) throw new Error("Fixture requires a subscription");
  const { onPlans, setProps } = renderSettings();
  const subscription = open("Subscription");
  const tiles = () => subscription.getAllByRole("button", { name: /every 30 days/ });
  const label = (plan: (typeof PLANS)[number]) =>
    `${plan.name}, ${price(plan.monthlyPrice ?? 0)} every ${TERM_DAYS.month} days, Up to ${plan.maxBots} bot${plan.maxBots === 1 ? "" : "s"}`;
  expect(tiles().map((tile) => tile.getAttribute("aria-label"))).toEqual(PLANS.map(label));
  const current = tiles().filter((tile) => tile.hasAttribute("data-current"));
  expect(current.map((tile) => tile.getAttribute("aria-label"))).toEqual([
    label(findPlan(ME.subscription.planId)),
  ]);
  expect(subscription.getByText("Current")).toBeTruthy();
  expect(subscription.getByRole("heading", { name: "Classified" })).toBeTruthy();
  fireEvent.click(tiles()[2] as HTMLElement);
  expect(onPlans).toHaveBeenCalledOnce();

  setProps({ me: { ...ME, subscription: null } });
  expect(subscription.getByRole("heading", { name: "No plan yet" })).toBeTruthy();
  expect(subscription.getByText("Choose a plan to send messages and start a computer."));
  expect(tiles()).toHaveLength(PLANS.length);
  expect(tiles().some((tile) => tile.hasAttribute("data-current"))).toBe(false);
  expect(subscription.queryByText("Current")).toBeNull();
  expect(subscription.queryByText(/days left/)).toBeNull();
  expect(subscription.queryByRole("progressbar")).toBeNull();
  fireEvent.click(tiles()[0] as HTMLElement);
  expect(onPlans).toHaveBeenCalledTimes(2);
});

test("unconfirmed backup stays factual and the current session has only a sign-out action", () => {
  const { onSignOut } = renderSettings({ ...ME, backupConfirmed: false });
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
  const account = within(screen.getByRole("region", { name: "Account" }));
  expect(account.getByText("Backup not confirmed")).toBeTruthy();
  expect(account.queryByText("Backup confirmed")).toBeNull();
  expect(account.getByText("Created")).toBeTruthy();
  expect(account.getByText("Workspace", { selector: "h3" })).toBeTruthy();
  expect(account.getByText("Workspace", { selector: ".settings-value" })).toBeTruthy();
  expect(account.getByRole("region", { name: "Current session" })).toBeTruthy();
  expect(account.getAllByRole("button")).toHaveLength(1);
  expect(account.queryByRole("textbox")).toBeNull();
  expect(account.queryByText(ME.userId)).toBeNull();
  fireEvent.click(account.getByRole("button", { name: "Sign out" }));
  expect(onSignOut).toHaveBeenCalledOnce();
});

test("expired and absent plan actions open plans without modifying billing", () => {
  if (!ME.subscription) throw new Error("Fixture requires a subscription");
  const { onPlans, onSignOut, setProps } = renderSettings({
    ...ME,
    subscription: { ...ME.subscription, status: "expired" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Subscription" }));
  fireEvent.click(screen.getByRole("button", { name: "Renew plan" }));
  expect(onPlans).toHaveBeenCalledTimes(1);
  setProps({ me: { ...ME, subscription: null } });
  fireEvent.click(screen.getByRole("button", { name: "Choose a plan" }));
  expect(onPlans).toHaveBeenCalledTimes(2);
  expect(onSignOut).not.toHaveBeenCalled();
});

test("account information never presents an identifier as a retrievable account number", () => {
  renderSettings();
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
  const account = within(screen.getByRole("region", { name: "Account" }));
  expect(
    account.getByText("Your number was shown once when you joined. Hush can’t retrieve it."),
  ).toBeTruthy();
  expect(account.getByText("Backup confirmed")).toBeTruthy();
  expect(screen.queryByText(ME.userId)).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /reveal|reset|password/i })).toBeNull();
});

test("settings sections expose only their controls and retain appearance choices", () => {
  renderSettings();
  const navigation = within(screen.getByRole("navigation", { name: "Settings sections" }));
  expect(navigation.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "General",
    "Appearance",
    "Rules",
    "Account",
    "Subscription",
  ]);
  expect(navigation.getByRole("button", { name: "General" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.getByRole("combobox", { name: "Language" })).toBeTruthy();
  expect(screen.queryByRole("radio")).toBeNull();
  open("Appearance");
  expect(screen.queryByRole("combobox", { name: "Language" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Rose" }));
  fireEvent.click(navigation.getByRole("button", { name: "Account" }));
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Manage plan" })).toBeNull();
  fireEvent.click(navigation.getByRole("button", { name: "Subscription" }));
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  expect(screen.getByRole("button", { name: "Manage plan" })).toBeTruthy();
  fireEvent.click(navigation.getByRole("button", { name: "Appearance" }));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Rose" }).checked).toBe(true);
  expect(localStorage.getItem("hush-accent")).toBe("rose");
});

test("the Updates region exists only when a desktop updater reports a state", () => {
  const { setProps } = renderSettings();
  const navigation = within(screen.getByRole("navigation", { name: "Settings sections" }));
  expect(navigation.queryByRole("button", { name: "Updates" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
  setProps({ update: { status: "idle" } });
  // Never a tab: a named region inside General, under its own small heading.
  expect(navigation.queryByRole("button", { name: "Updates" })).toBeNull();
  const general = within(screen.getByRole("region", { name: "General" }));
  expect(general.getByRole("region", { name: "Updates" }).tagName).toBe("SECTION");
  expect(general.getByRole("heading", { level: 3, name: "Updates" })).toBeTruthy();
  expect(general.getByText("Hush checks on its own and installs when you restart.")).toBeTruthy();
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  open("Account");
  expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
  open("General");
  expect(screen.getByRole("region", { name: "Updates" })).toBeTruthy();
  setProps({ update: null });
  expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
  expect(screen.getByRole("region", { name: "General" })).toBeTruthy();
});

test("the update button follows the updater state and drives check and install", () => {
  const onCheckForUpdates = vi.fn();
  const onInstallUpdate = vi.fn();
  const { setProps } = renderSettings(ME, {
    update: { status: "idle" },
    onCheckForUpdates,
    onInstallUpdate,
    version: "0.3.0",
  });
  open("General");
  const updates = within(screen.getByRole("region", { name: "Updates" }));
  // The switch is a checkbox, so the one button in the region is the updater's.
  const button = () => updates.getByRole<HTMLButtonElement>("button");
  expect(button().textContent).toBe("Check for updates");
  expect(button().disabled).toBe(false);
  expect(updates.getByText("v0.3.0")).toBeTruthy();
  expect(updates.getByText("Checks run in the background.")).toBeTruthy();
  fireEvent.click(button());
  expect(onCheckForUpdates).toHaveBeenCalledOnce();
  expect(onInstallUpdate).not.toHaveBeenCalled();
  expect(updates.queryByText(/^Version /)).toBeNull();

  const disabledStates: [UpdateState, string, string][] = [
    [{ status: "checking" }, "Checking…", "Checking…"],
    [{ status: "downloading", percent: 40 }, "Downloading…", "Downloading 40%"],
    [{ status: "up-to-date" }, "Up to date", "You’re up to date."],
    [{ status: "installing" }, "Restarting…", "Restarting…"],
  ];
  for (const [update, label, line] of disabledStates) {
    setProps({ update });
    expect(button().textContent).toBe(label);
    expect(button().disabled).toBe(true);
    expect(updates.getByText(line, { selector: "p" })).toBeTruthy();
    expect(updates.queryByRole("alert")).toBeNull();
  }
  setProps({ update: { status: "disabled" } });
  expect(button().textContent).toBe("Check for updates");
  expect(button().disabled).toBe(true);

  setProps({ update: { status: "ready", version: "1.4.0" } });
  expect(button().textContent).toBe("Restart to update");
  expect(button().disabled).toBe(false);
  expect(updates.getByText("Version v1.4.0")).toBeTruthy();
  expect(updates.getByText("· Ready to install")).toBeTruthy();
  fireEvent.click(button());
  expect(onInstallUpdate).toHaveBeenCalledOnce();
  expect(onCheckForUpdates).toHaveBeenCalledOnce();

  setProps({ update: { status: "error", code: "offline" } });
  expect(updates.getByRole("alert").textContent).toBe("Couldn’t check for updates.");
  expect(updates.queryByText(/^Version /)).toBeNull();
  fireEvent.click(updates.getByRole("button", { name: "Try again" }));
  expect(onCheckForUpdates).toHaveBeenCalledTimes(2);
  setProps({ update: { status: "error", code: "download" } });
  expect(updates.getByRole("alert").textContent).toBe("Couldn’t download the update.");
  setProps({ update: { status: "idle" } });
  expect(updates.queryByRole("alert")).toBeNull();
});

test("the what's new switch reports the opposite of its current setting", () => {
  const onToggleReleaseNotes = vi.fn();
  const { setProps } = renderSettings(ME, {
    update: { status: "up-to-date" },
    releaseNotesEnabled: true,
    onToggleReleaseNotes,
  });
  open("General");
  const toggle = screen.getByRole<HTMLInputElement>("switch", {
    name: "Show what’s new after updates",
  });
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
  fireEvent.click(toggle);
  expect(onToggleReleaseNotes).toHaveBeenCalledExactlyOnceWith(false);
  // Controlled: the box follows the setting, not the click.
  expect(toggle.checked).toBe(true);
  setProps({ releaseNotesEnabled: false });
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  expect(onToggleReleaseNotes).toHaveBeenLastCalledWith(true);
  setProps({ onToggleReleaseNotes: undefined });
  expect(toggle.disabled).toBe(true);
});

test("the automatic updates switch belongs to the desktop and stores only off", () => {
  const setAutoUpdate = vi.fn();
  installBridge({ setAutoUpdate });
  renderSettings(ME, { update: { status: "idle" } });
  open("General");
  const toggle = screen.getByRole<HTMLInputElement>("switch", { name: "Automatic updates" });
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  expect(localStorage.getItem("hush-auto-update")).toBe("off");
  expect(setAutoUpdate).toHaveBeenLastCalledWith(false);
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  expect(localStorage.getItem("hush-auto-update")).toBeNull();
  expect(setAutoUpdate).toHaveBeenLastCalledWith(true);
  expect(toggle.checked).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a shell without the automatic updates setting shows no switch for it", () => {
  renderSettings(ME, { update: { status: "idle" } });
  open("General");
  expect(screen.queryByRole("switch", { name: "Automatic updates" })).toBeNull();
});

test("what's new lists at most five plain-text lines for the installed version", () => {
  const { setProps } = renderSettings(ME, { update: { status: "up-to-date" } });
  open("General");
  expect(screen.queryByRole("region", { name: /What’s new in/ })).toBeNull();
  setProps({
    whatsNew: {
      version: "1.4.0",
      items: ["One", "Two", "<b>Three</b>", "Four", "Five", "Six"],
    },
  });
  const notes = within(screen.getByRole("region", { name: "What’s new in v1.4.0" }));
  expect(notes.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "One",
    "Two",
    "<b>Three</b>",
    "Four",
    "Five",
  ]);
  expect(notes.getByText("<b>Three</b>").querySelector("b")).toBeNull();
  setProps({ whatsNew: null });
  expect(screen.queryByRole("region", { name: /What’s new in/ })).toBeNull();
});

const CMO: Bot = {
  id: "test-cmo",
  name: "CMO",
  description: "Runs marketing.",
  character: "hush",
  templateId: "cmo",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const ARCHIVE: Bot = {
  id: "test-archive",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  createdAt: "2026-01-02T00:00:00.000Z",
};

test("the Connections tab exists only where the host names the bots, and lists the server's providers", async () => {
  renderSettings();
  expect(screen.queryByRole("button", { name: "Connections" })).toBeNull();
  cleanup();
  renderSettings(ME, { connections: { bots: [CMO], providers: ["x", "fake"] } });
  const navigation = within(screen.getByRole("navigation", { name: "Settings sections" }));
  expect(navigation.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "General",
    "Appearance",
    "Rules",
    "Connections",
    "Account",
    "Subscription",
  ]);
  const panel = open("Connections");
  expect(panel.getByText("Accounts and sites a bot publishes to and measures.")).toBeTruthy();
  // One bot needs no picker.
  expect(panel.queryByRole("combobox")).toBeNull();
  const available = within(await panel.findByRole("region", { name: "Available" }));
  expect(available.getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual(
    ["X", "Fake"],
  );
  expect(connections.list).toHaveBeenCalledExactlyOnceWith({ botId: CMO.id });
});

test("with several bots, a picker chooses whose connections show, starting from the host's", async () => {
  renderSettings(ME, {
    connections: { bots: [ARCHIVE, CMO], botId: CMO.id, providers: ["x"] },
  });
  const panel = open("Connections");
  const picker = panel.getByRole<HTMLSelectElement>("combobox", { name: "Bot" });
  expect(picker.value).toBe(CMO.id);
  await waitFor(() => expect(connections.list).toHaveBeenCalledExactlyOnceWith({ botId: CMO.id }));
  fireEvent.change(picker, { target: { value: ARCHIVE.id } });
  await waitFor(() => expect(connections.list).toHaveBeenCalledTimes(2));
  expect(connections.list).toHaveBeenLastCalledWith({ botId: ARCHIVE.id });
});

test("a section request opens Connections at once, and again when a new one arrives", () => {
  const { setProps } = renderSettings(ME, {
    connections: { bots: [], providers: [] },
    sectionRequest: { section: "connections" },
  });
  const navigation = within(screen.getByRole("navigation", { name: "Settings sections" }));
  expect(navigation.getByRole("button", { name: "Connections" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(
    within(screen.getByRole("region", { name: "Connections" })).getByText("Create a bot first."),
  ).toBeTruthy();
  fireEvent.click(navigation.getByRole("button", { name: "General" }));
  expect(navigation.getByRole("button", { name: "General" }).getAttribute("aria-current")).toBe(
    "page",
  );
  setProps({ sectionRequest: { section: "connections" } });
  expect(navigation.getByRole("button", { name: "Connections" }).getAttribute("aria-current")).toBe(
    "page",
  );
});
