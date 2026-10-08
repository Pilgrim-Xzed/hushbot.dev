import type { PlanId, PlanTerm, Subscription } from "@hush/contracts";
import { PLANS } from "@hush/contracts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Pricing } from "./screens/Pricing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
});

const ACTIVE: Subscription = {
  planId: "classified",
  term: "month",
  status: "active",
  currentPeriodEnd: "2099-01-01T00:00:00.000Z",
};

function renderPricing(overrides: Partial<Parameters<typeof Pricing>[0]> = {}) {
  const props = {
    from: "onboarding" as const,
    subscription: null,
    onSubscribe: vi.fn(async (_planId: PlanId, _term: PlanTerm) => {}),
    onLeave: vi.fn(),
    ...overrides,
  };
  render(<Pricing {...props} />);
  return props;
}

const plans = () => within(screen.getByRole("group", { name: "Plan" }));

/** The selected plan's optional detail panel. */
function brief() {
  const details = document.querySelector<HTMLDetailsElement>(".pricing-details");
  const summary = details?.querySelector("summary");
  if (!details || !summary) throw new Error("The selected plan must offer its details.");
  if (!details.open) fireEvent.click(summary);
  const element = details.querySelector<HTMLElement>(".choice-brief");
  if (!element) throw new Error("The details must contain the selected plan's brief.");
  return within(element);
}

const descriptionOf = (name: string) =>
  plans()
    .getByRole("radio", { name })
    .getAttribute("aria-describedby")
    ?.split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ") ?? "";

const rowOf = (name: string) => plans().getByRole("radio", { name }).closest(".plan-row");

test("every plan compares its actual limits and announced monthly prices", () => {
  renderPricing();
  expect(screen.getByRole("heading", { name: "Choose a plan." })).toBeTruthy();
  expect(screen.getByText("· No auto-renewal")).toBeTruthy();
  expect(
    plans()
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("value")),
  ).toEqual(PLANS.map((plan) => plan.id));
  expect(plans().queryByText("Price not announced yet")).toBeNull();
  expect(descriptionOf("Restricted")).toContain("$19 USD/ month");
  expect(descriptionOf("Classified")).toContain("$49 USD/ month");
  expect(descriptionOf("Top Secret")).toContain("$149 USD/ month");
  expect(plans().getAllByText("/ month")).toHaveLength(PLANS.length);

  expect(descriptionOf("Restricted")).toContain("1 botCloud and local computers");
  expect(descriptionOf("Classified")).toContain("5 botsCloud, local and confidential computers");
  expect(descriptionOf("Top Secret")).toContain("20 botsCloud, local and confidential computers");

  // Only the recommended plan carries the marker, and it starts chosen.
  expect(
    PLANS.filter((plan) => rowOf(plan.name)?.hasAttribute("data-recommended")).map(
      (plan) => plan.id,
    ),
  ).toEqual(["classified"]);
  expect(plans().getByRole<HTMLInputElement>("radio", { name: "Classified" }).checked).toBe(true);
  expect(screen.getByRole("button", { name: "Subscribe to Classified" })).toBeTruthy();
  expect(screen.queryByText("Current plan")).toBeNull();
});

test("the brief follows the chosen plan, and the one action names it", async () => {
  const props = renderPricing();
  expect(document.querySelector<HTMLDetailsElement>(".pricing-details")?.open).toBe(false);
  expect(brief().getByText("Best for a small crew doing private work.")).toBeTruthy();
  expect(
    within(brief().getByRole("list", { name: "Why pick it" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Up to 5 bots.",
    "Every computer type, including Confidential.",
    "Each bot gets the computer that suits its work.",
  ]);

  fireEvent.click(plans().getByRole("radio", { name: "Restricted" }));

  expect(brief().getByText("Best for one bot doing everyday tasks.")).toBeTruthy();
  expect(
    within(brief().getByRole("list", { name: "Trade-offs" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["No Confidential computers: no private model.", "Room for 1 bot."]);
  expect(brief().queryByText("Up to 5 bots.")).toBeNull();
  // One brief at a time, separate from the compact plan rows.
  expect(document.querySelectorAll(".choice-brief")).toHaveLength(1);
  expect(rowOf("Restricted")?.querySelector(".choice-brief")).toBeNull();
  expect(document.querySelector<HTMLDetailsElement>(".pricing-details")?.open).toBe(true);
  expect(screen.queryByRole("button", { name: "Subscribe to Classified" })).toBeNull();
  expect(props.onSubscribe).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Subscribe to Restricted" }));
  });
  expect(props.onSubscribe).toHaveBeenCalledExactlyOnceWith("restricted", "month");
});

test("the term toggle switches every row to yearly and subscribes for that term", async () => {
  const props = renderPricing();
  const monthly = screen.getByRole("button", { name: "Monthly" });
  const yearly = screen.getByRole("button", { name: /^Yearly/ });
  expect(monthly.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(yearly);

  expect(yearly.getAttribute("aria-pressed")).toBe("true");
  expect(monthly.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getAllByText("/ year")).toHaveLength(PLANS.length);
  expect(screen.queryByText("/ month")).toBeNull();
  expect(descriptionOf("Restricted")).toContain("$190 USD/ year");
  expect(descriptionOf("Classified")).toContain("$490 USD/ year");
  expect(descriptionOf("Top Secret")).toContain("$1,490 USD/ year");

  fireEvent.click(plans().getByRole("radio", { name: "Top Secret" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Subscribe to Top Secret" }));
  });
  expect(props.onSubscribe).toHaveBeenCalledExactlyOnceWith("top_secret", "year");
});

test("a subscribe in flight blocks the page, and a failure says so", async () => {
  let rejectSubscribe: (error: Error) => void = () => {};
  const onSubscribe = vi.fn(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectSubscribe = reject;
      }),
  );
  renderPricing({ onSubscribe });
  fireEvent.click(plans().getByRole("radio", { name: "Top Secret" }));
  const subscribe = screen.getByRole<HTMLButtonElement>("button", {
    name: "Subscribe to Top Secret",
  });

  fireEvent.click(subscribe);
  fireEvent.click(subscribe);
  expect(onSubscribe).toHaveBeenCalledExactlyOnceWith("top_secret", "month");
  expect(subscribe.disabled).toBe(true);
  expect(subscribe.textContent).toBe("Continuing…");
  expect(screen.getByRole<HTMLFieldSetElement>("group", { name: "Plan" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Yearly/ }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Skip for now" }).disabled).toBe(
    true,
  );

  await act(async () => {
    rejectSubscribe(new Error("Offline subscribe failure"));
  });

  expect(screen.getByRole("alert").textContent).toBe("Something went wrong.");
  expect(subscribe.disabled).toBe(false);
  expect(subscribe.textContent).toBe("Subscribe to Top Secret");
});

test("the active plan starts chosen, reads Current plan, and offers Extend or Switch", async () => {
  const props = renderPricing({ from: "home", subscription: ACTIVE });
  expect(plans().getByRole<HTMLInputElement>("radio", { name: "Classified" }).checked).toBe(true);
  expect(within(rowOf("Classified") as HTMLElement).getByText("Current plan")).toBeTruthy();
  expect(screen.getAllByText("Current plan")).toHaveLength(1);
  expect(screen.getByText("Current access")).toBeTruthy();
  expect(document.querySelector("time")?.getAttribute("datetime")).toBe(ACTIVE.currentPeriodEnd);
  expect(screen.getByRole("button", { name: "Extend Classified" })).toBeTruthy();

  fireEvent.click(plans().getByRole("radio", { name: "Restricted" }));
  expect(screen.getByRole("button", { name: "Switch to Restricted" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Extend Classified" })).toBeNull();

  fireEvent.click(plans().getByRole("radio", { name: "Classified" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Extend Classified" }));
  });
  expect(props.onSubscribe).toHaveBeenCalledExactlyOnceWith("classified", "month");
});

test("an expired plan is not current", () => {
  renderPricing({ subscription: { ...ACTIVE, planId: "top_secret", status: "expired" } });
  expect(screen.queryByText("Current plan")).toBeNull();
  expect(screen.getByText("Your previous plan has expired.")).toBeTruthy();
  expect(plans().getByRole<HTMLInputElement>("radio", { name: "Classified" }).checked).toBe(true);
  expect(screen.getByRole("button", { name: "Subscribe to Classified" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Extend/ })).toBeNull();
});

test("onboarding offers Skip for now; Home offers Back", () => {
  const onboarding = renderPricing();
  expect(screen.queryByRole("navigation", { name: "Setup progress" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  expect(onboarding.onLeave).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  cleanup();

  const home = renderPricing({ from: "home" });
  expect(screen.queryByRole("navigation", { name: "Setup progress" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(home.onLeave).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();
  expect(home.onSubscribe).not.toHaveBeenCalled();
});

test("the inline summary follows selection and term without starting checkout", () => {
  const props = renderPricing();
  const summary = within(screen.getByRole("complementary", { name: "Selected plan" }));
  expect(summary.getByText("Classified")).toBeTruthy();
  expect(summary.getByText("· Monthly")).toBeTruthy();
  expect(summary.getByText("$49 USD for 1 month")).toBeTruthy();
  expect(summary.getByText("· No auto-renewal")).toBeTruthy();

  fireEvent.click(plans().getByRole("radio", { name: "Top Secret" }));
  fireEvent.click(screen.getByRole("button", { name: /^Yearly/ }));

  expect(summary.getByText("Top Secret")).toBeTruthy();
  expect(summary.getByText("· Yearly")).toBeTruthy();
  expect(summary.getByText("$1,490 USD for 1 year")).toBeTruthy();
  expect(summary.getByRole("button", { name: "Subscribe to Top Secret" })).toBeTruthy();
  expect(summary.queryByText("Classified")).toBeNull();
  expect(props.onSubscribe).not.toHaveBeenCalled();
  expect(props.onLeave).not.toHaveBeenCalled();
});
