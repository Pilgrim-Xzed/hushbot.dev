import { findPlan, PLANS } from "@hush/contracts/plans";
import { expect, test } from "vitest";
import { planCardsHtml, plansNoteHtml, termParts } from "./plans";

test("the site renders the catalog's announced monthly prices and computer access", () => {
  const html = planCardsHtml();
  for (const amount of ["$19", "$49", "$149"]) expect(html).toContain(`>${amount}</span>`);
  expect(html).toContain("USD per team / month");
  expect(html).toContain("Cloud and local computers");
  expect(html).not.toContain("Price not announced yet");
  expect(plansNoteHtml()).toBe("");
});

test("yearly totals charge ten monthly prices and display the entire year", () => {
  expect(PLANS.map((plan) => termParts(plan, "year").amount)).toEqual(["$190", "$490", "$1,490"]);
  for (const plan of PLANS) {
    expect(termParts(plan, "year")).toMatchObject({
      unit: "USD per team / year",
      note: "Runs 365 days, then stops. 12 months for the price of 10.",
    });
    expect(termParts(plan, "month").note).toBe("Runs 30 days, then stops.");
  }
});

test("an unpublished future plan retains a truthful fallback", () => {
  const future = { ...findPlan("restricted"), monthlyPrice: null };
  expect(termParts(future, "month").amount).toContain('aria-label="Price not announced yet"');
  expect(termParts(future, "year").amount).toContain('aria-label="Price not announced yet"');
});
