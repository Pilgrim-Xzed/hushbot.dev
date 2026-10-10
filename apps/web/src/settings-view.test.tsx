import type { Me } from "@hush/contracts";
import { findPlan, PLAN_CURRENCY, TERM_DAYS, termPrice } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initAccent, setAccentPreference } from "./lib/accent";
import type { UpdateState } from "./lib/desktop";
import { setTextSizePreference } from "./lib/text-size";
import { initTheme, setThemePreference } from "./lib/theme";
import { initTypography, setTypographyPreference } from "./lib/typography";
import { SettingsView } from "./SettingsView";
import { ThemeToggle } from "./ThemeToggle";
import { renderWithProps } from "./test-solid";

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

type SettingsProps = Parameters<typeof SettingsView>[0];

function renderSettings(me: Me = ME, extra: Partial<SettingsProps> = {}) {
  const onPlans = vi.fn();
  const onSignOut = vi.fn();
  const result = renderWithProps(SettingsView, { me, onPlans, onSignOut, ...extra });
  return { ...result, onPlans, onSignOut };
}

beforeEach(() => {
  localStorage.clear();
  setThemePreference("system");
  initTheme();
  setAccentPreference("violet");
  initAccent();
  setTypographyPreference("hush");
  initTypography();
});

afterEach(() => {
  vi.restoreAllMocks();
  setThemePreference("system");
  initTheme("light");
  setAccentPreference("violet");
  setTypographyPreference("hush");
  localStorage.clear();
});

test("text size is the desktop's to set, and a browser keeps its own zoom", () => {
  renderSettings();
  expect(screen.queryByRole("group", { name: "Text size" })).toBeNull();
});

test("text size steps zoom the desktop at once and show the size chosen", () => {
  const setTextSize = vi.fn();
  (window as { hushDesktop?: unknown }).hushDesktop = {
    version: "0.1.0",
    platform: "darwin",
    updater: { subscribe: () => () => {}, check: async () => {}, install: async () => {} },
    whatsNew: async () => null,
    reportTheme: () => {},
    setTextSize,
  };
  try {
    setTextSizePreference(1);
    renderSettings();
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
    delete (window as { hushDesktop?: unknown }).hushDesktop;
    setTextSizePreference(1);
  }
});

test("font choices are native radios that apply immediately without changing theme or accent", () => {
  renderSettings();
  const fonts = within(screen.getByRole("group", { name: "Interface font" }));
  const radios = fonts.getAllByRole<HTMLInputElement>("radio");
  expect(radios).toHaveLength(3);
  expect(new Set(radios.map((radio) => radio.name)).size).toBe(1);
  expect(fonts.getByRole<HTMLInputElement>("radio", { name: "Hush" }).checked).toBe(true);
  for (const [label, value] of [
    ["macOS", "macos"],
    ["Default", "opencode"],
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
});

test("font controls follow changes from another mounted control or window", () => {
  renderSettings();
  setTypographyPreference("macos");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "macOS" }).checked).toBe(true);
  localStorage.setItem("hush-typography", "opencode");
  window.dispatchEvent(
    new StorageEvent("storage", { key: "hush-typography", newValue: "opencode" }),
  );
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Default" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "macOS" }).checked).toBe(false);
});

test("a failed font save stays selected and does not lose its warning on theme changes", () => {
  renderSettings();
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
  setAccentPreference("rose");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Rose" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Violet" }).checked).toBe(false);
});

test("an unsaved accent stays active and its warning survives a successful theme change", () => {
  renderSettings();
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
  fireEvent.click(screen.getByRole("button", { name: "Subscription" }));
  const subscription = within(screen.getByRole("region", { name: "Subscription" }));
  const price = (value: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: PLAN_CURRENCY,
      maximumFractionDigits: 0,
    }).format(value);
  expect(subscription.getByText(price(termPrice(plan, "month") ?? 0))).toBeTruthy();
  expect(subscription.getByText(`/ ${TERM_DAYS.month} days`)).toBeTruthy();
  expect(subscription.getByText(`Up to ${plan.maxBots} bots`)).toBeTruthy();
  expect(subscription.getByText("Confidential")).toBeTruthy();
  expect(subscription.getByText("No automatic renewal")).toBeTruthy();
  expect(subscription.getByText("Current catalog price")).toBeTruthy();
  setProps({ me: { ...ME, subscription: { ...ME.subscription, term: "year" } } });
  expect(subscription.getByText(price(termPrice(plan, "year") ?? 0))).toBeTruthy();
  expect(subscription.getByText(`/ ${TERM_DAYS.year} days`)).toBeTruthy();
  expect(subscription.queryByText(price(termPrice(plan, "month") ?? 0))).toBeNull();
});

test("Restricted access includes Confidential without invented usage", () => {
  if (!ME.subscription) throw new Error("Fixture requires a subscription");
  renderSettings({ ...ME, subscription: { ...ME.subscription, planId: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Subscription" }));
  const subscription = within(screen.getByRole("region", { name: "Subscription" }));
  expect(subscription.getByText("Up to 1 bot")).toBeTruthy();
  expect(subscription.getByText("Confidential")).toBeTruthy();
  expect(subscription.queryByRole("progressbar")).toBeNull();
  expect(subscription.queryByRole("button", { name: /cancel|payment|invoice/i })).toBeNull();
});

test("unconfirmed backup stays factual and the current session has only a sign-out action", () => {
  const { onSignOut } = renderSettings({ ...ME, backupConfirmed: false });
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
  const account = within(screen.getByRole("region", { name: "Account" }));
  expect(account.getByText("Backup not confirmed")).toBeTruthy();
  expect(account.queryByText("Backup confirmed")).toBeNull();
  expect(account.getByText("Account created")).toBeTruthy();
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
  expect(navigation.getByRole("button", { name: "Appearance" }).getAttribute("aria-current")).toBe(
    "page",
  );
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

test("the Updates tab exists only when a desktop updater reports a state", () => {
  const { setProps } = renderSettings();
  const navigation = within(screen.getByRole("navigation", { name: "Settings sections" }));
  expect(navigation.queryByRole("button", { name: "Updates" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
  setProps({ update: { status: "idle" } });
  expect(navigation.getByRole("button", { name: "Updates" })).toBeTruthy();
  const panel = screen
    .getByRole("heading", { level: 2, name: "Updates", hidden: true })
    .closest("section");
  expect(panel?.hasAttribute("hidden")).toBe(true);
  fireEvent.click(navigation.getByRole("button", { name: "Updates" }));
  expect(screen.getByRole("region", { name: "Updates" }).hasAttribute("hidden")).toBe(false);
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  setProps({ update: null });
  expect(navigation.queryByRole("button", { name: "Updates" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
});

test("the update button follows the updater state and drives check and install", () => {
  const onCheckForUpdates = vi.fn();
  const onInstallUpdate = vi.fn();
  const { setProps } = renderSettings(ME, {
    update: { status: "idle" },
    onCheckForUpdates,
    onInstallUpdate,
  });
  fireEvent.click(screen.getByRole("button", { name: "Updates" }));
  const updates = within(screen.getByRole("region", { name: "Updates" }));
  // The switch is a checkbox, so the one button in the region is the updater's.
  const button = () => updates.getByRole<HTMLButtonElement>("button");
  expect(button().textContent).toBe("Check for updates");
  expect(button().disabled).toBe(false);
  fireEvent.click(button());
  expect(onCheckForUpdates).toHaveBeenCalledOnce();
  expect(onInstallUpdate).not.toHaveBeenCalled();
  expect(updates.queryByText(/^Version /)).toBeNull();

  const disabledStates: [UpdateState, string][] = [
    [{ status: "checking" }, "Checking…"],
    [{ status: "downloading", percent: 40 }, "Downloading…"],
    [{ status: "up-to-date" }, "Up to date"],
    [{ status: "installing" }, "Restarting…"],
    [{ status: "disabled" }, "Check for updates"],
  ];
  for (const [update, label] of disabledStates) {
    setProps({ update });
    expect(button().textContent).toBe(label);
    expect(button().disabled).toBe(true);
    expect(updates.queryByRole("alert")).toBeNull();
  }

  setProps({ update: { status: "ready", version: "1.4.0" } });
  expect(button().textContent).toBe("Restart to update");
  expect(button().disabled).toBe(false);
  expect(updates.getByText("Version 1.4.0")).toBeTruthy();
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
  fireEvent.click(screen.getByRole("button", { name: "Updates" }));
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

test("what's new lists at most five plain-text lines for the installed version", () => {
  const { setProps } = renderSettings(ME, { update: { status: "up-to-date" } });
  fireEvent.click(screen.getByRole("button", { name: "Updates" }));
  expect(screen.queryByRole("region", { name: /What’s new in/ })).toBeNull();
  setProps({
    whatsNew: {
      version: "1.4.0",
      items: ["One", "Two", "<b>Three</b>", "Four", "Five", "Six"],
    },
  });
  const notes = within(screen.getByRole("region", { name: "What’s new in 1.4.0" }));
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
