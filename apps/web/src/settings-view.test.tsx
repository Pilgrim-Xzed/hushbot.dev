import type { Me } from "@hush/contracts";
import { findPlan, PLAN_CURRENCY, TERM_DAYS, termPrice } from "@hush/contracts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initAccent, setAccentPreference } from "./lib/accent";
import { initTheme, setThemePreference } from "./lib/theme";
import { initTypography, setTypographyPreference } from "./lib/typography";
import { SettingsView } from "./SettingsView";
import { ThemeToggle } from "./ThemeToggle";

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

function renderSettings(me: Me = ME) {
  const onPlans = vi.fn();
  const onSignOut = vi.fn();
  const result = render(<SettingsView me={me} onPlans={onPlans} onSignOut={onSignOut} />);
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
  cleanup();
  vi.restoreAllMocks();
  setThemePreference("system");
  initTheme("light");
  setAccentPreference("violet");
  setTypographyPreference("hush");
  localStorage.clear();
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
  act(() => setTypographyPreference("macos"));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "macOS" }).checked).toBe(true);
  act(() => {
    localStorage.setItem("hush-typography", "opencode");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "hush-typography", newValue: "opencode" }),
    );
  });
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
  render(
    <>
      <SettingsView me={ME} onPlans={() => {}} onSignOut={() => {}} />
      <ThemeToggle />
    </>,
  );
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
  act(() => {
    setThemePreference("dark");
  });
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
  act(() => {
    setAccentPreference("rose");
  });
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
  const { rerender } = renderSettings({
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
  rerender(
    <SettingsView me={{ ...ME, subscription: null }} onPlans={() => {}} onSignOut={() => {}} />,
  );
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
  const { rerender } = renderSettings();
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
  expect(subscription.getByText("Cloud")).toBeTruthy();
  expect(subscription.getByText("Local container")).toBeTruthy();
  expect(subscription.getByText("Confidential")).toBeTruthy();
  expect(subscription.getByText("No automatic renewal")).toBeTruthy();
  expect(subscription.getByText("Current catalog price")).toBeTruthy();
  rerender(
    <SettingsView
      me={{ ...ME, subscription: { ...ME.subscription, term: "year" } }}
      onPlans={() => {}}
      onSignOut={() => {}}
    />,
  );
  expect(subscription.getByText(price(termPrice(plan, "year") ?? 0))).toBeTruthy();
  expect(subscription.getByText(`/ ${TERM_DAYS.year} days`)).toBeTruthy();
  expect(subscription.queryByText(price(termPrice(plan, "month") ?? 0))).toBeNull();
});

test("Restricted access does not claim Confidential computers or invented usage", () => {
  if (!ME.subscription) throw new Error("Fixture requires a subscription");
  renderSettings({ ...ME, subscription: { ...ME.subscription, planId: "restricted" } });
  fireEvent.click(screen.getByRole("button", { name: "Subscription" }));
  const subscription = within(screen.getByRole("region", { name: "Subscription" }));
  expect(subscription.getByText("Up to 1 bot")).toBeTruthy();
  expect(subscription.queryByText("Confidential")).toBeNull();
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
  const { onPlans, onSignOut, rerender } = renderSettings({
    ...ME,
    subscription: { ...ME.subscription, status: "expired" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Subscription" }));
  fireEvent.click(screen.getByRole("button", { name: "Renew plan" }));
  expect(onPlans).toHaveBeenCalledTimes(1);
  rerender(
    <SettingsView me={{ ...ME, subscription: null }} onPlans={onPlans} onSignOut={onSignOut} />,
  );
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
