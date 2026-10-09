import { findPlan, PLANS } from "@hush/contracts/plans";
import { expect, test } from "vitest";
import {
  billLines,
  billReceiptHtml,
  everyPlanComputersLine,
  planCardsHtml,
  planPickerHtml,
  plansNoteHtml,
  termParts,
} from "./plans";

const cardHtml = (id: string) => {
  const html = planCardsHtml();
  const start = html.indexOf(`data-plan="${id}"`);
  const end = html.indexOf("</article>", start);
  return html.slice(start, end);
};

test("the site renders the catalog's announced monthly prices", () => {
  const html = planCardsHtml();
  for (const amount of ["$19", "$49", "$149"]) expect(html).toContain(`>${amount}</span>`);
  expect(html).toContain("USD per team / month");
  expect(html).not.toContain("Price not announced yet");
});

test("each card names its computers and locks the ones a higher plan includes", () => {
  expect(cardHtml("restricted")).toContain("Cloud and local computers");
  expect(cardHtml("restricted")).toContain("Confidential included with Classified");
  for (const id of ["classified", "top_secret"]) {
    expect(cardHtml(id)).toContain("Cloud, local and confidential computers");
    expect(cardHtml(id)).not.toContain("i-lock");
  }
  expect(everyPlanComputersLine()).toBe("Cloud and local computers");
});

test("the crew shows up to four bots, blindfolded only on confidential plans", () => {
  const restricted = cardHtml("restricted");
  expect(restricted.match(/-open\.png/g)).toHaveLength(1);
  expect(restricted).not.toContain("crew-more");
  const classified = cardHtml("classified");
  expect(classified.match(/-confidential\.png/g)).toHaveLength(4);
  expect(classified).toContain(">+1</span>");
  expect(cardHtml("top_secret")).toContain(">+16</span>");
  expect(plansNoteHtml()).toBe(
    '<p class="plans-note">Every plan keeps quiet. Two come blindfolded.</p>',
  );
});

test("plans can't be bought yet, and the recommended plan starts the receipt", () => {
  expect(
    planCardsHtml().match(
      /<button class="btn btn-secondary plan-cta" type="button" disabled>Opening soon<\/button>/g,
    ),
  ).toHaveLength(PLANS.length);
  const picker = planPickerHtml();
  expect(picker.match(/<button /g)).toHaveLength(3);
  expect(picker).toContain('data-bill-plan="classified" aria-pressed="true"');
  const receipt = billReceiptHtml();
  for (const text of ["One month", "Classified, 1 month", "$49 USD", "Never"])
    expect(receipt).toContain(text);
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
  const year = billLines(findPlan("classified"), "year");
  expect(year).toContain("Classified, 12 months");
  expect(year).toContain("$588");
  expect(year).toContain("−$98");
});

test("an unpublished future plan retains a truthful fallback", () => {
  const future = { ...findPlan("restricted"), monthlyPrice: null };
  expect(termParts(future, "month").amount).toContain('aria-label="Price not announced yet"');
  expect(termParts(future, "year").amount).toContain('aria-label="Price not announced yet"');
  const year = billLines(future, "year");
  expect(year).toContain('aria-label="Price not announced yet"');
  for (const amount of ["$228", "$38"]) expect(year).not.toContain(amount);
});
