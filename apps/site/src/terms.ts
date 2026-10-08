import type { Plan, PlanId, PlanTerm } from "@hush/contracts/plans";
import { findPlan, PLAN_CURRENCY, PLANS, TERM_DAYS, termPrice } from "@hush/contracts/plans";
import { escapeHtml, FREE_MONTHS, formatPrice, priceMarkup, termParts } from "./plans";

/**
 * The term toggle and the receipt for one term. Every Monthly / Yearly control shares
 * one state: it re-renders the plan cards and the receipt, which shows a year as twelve
 * months less the free ones. Unannounced prices stay redacted, total included.
 */

const isTerm = (value: string | undefined): value is PlanTerm =>
  value === "month" || value === "year";

/** A line amount: a price, its negative for a discount, or a redaction bar. */
function amountMarkup(amount: number | null, discount = false): string {
  if (amount === null) return priceMarkup(null);
  return discount ? `−${formatPrice(amount)}` : formatPrice(amount);
}

function billLines(plan: Plan, term: PlanTerm): string {
  const months = term === "year" ? 12 : 1;
  const monthly = plan.monthlyPrice;
  const rows: [string, string][] = [
    [
      `${plan.name}, ${months} ${months === 1 ? "month" : "months"}`,
      amountMarkup(monthly === null ? null : monthly * months),
    ],
  ];
  if (term === "year") {
    rows.push([
      `${FREE_MONTHS} months free`,
      amountMarkup(monthly === null ? null : monthly * FREE_MONTHS, true),
    ]);
  }
  rows.push(["Runs for", `${TERM_DAYS[term]} days`], ["Renews", "Never"]);
  return rows
    .map(
      ([label, value]) => `<li><span>${escapeHtml(label)}</span><i></i><span>${value}</span></li>`,
    )
    .join("");
}

export function mountTerms(page: HTMLElement): void {
  const cards = [...page.querySelectorAll<HTMLElement>("[data-plan]")];
  const bill = page.querySelector<HTMLElement>("[data-bill]");
  const picker = page.querySelector<HTMLElement>("[data-bill-plans]");
  let term: PlanTerm = "month";
  let planId: PlanId = PLANS.find((plan) => plan.recommended)?.id ?? "classified";

  const planButtons = PLANS.map((plan) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = plan.name;
    button.addEventListener("click", () => {
      planId = plan.id;
      render();
    });
    picker?.append(button);
    return { id: plan.id, button };
  });

  function render(): void {
    for (const button of page.querySelectorAll<HTMLButtonElement>("[data-term]")) {
      button.setAttribute("aria-pressed", String(button.dataset.term === term));
    }
    for (const { id, button } of planButtons) {
      button.setAttribute("aria-pressed", String(id === planId));
    }

    for (const card of cards) {
      const id = card.dataset.plan;
      const plan = PLANS.find((candidate) => candidate.id === id);
      if (!plan) continue;
      const parts = termParts(plan, term);
      const amount = card.querySelector<HTMLElement>("[data-plan-amount]");
      const unit = card.querySelector<HTMLElement>("[data-plan-unit]");
      const note = card.querySelector<HTMLElement>("[data-plan-term]");
      if (amount) amount.innerHTML = parts.amount;
      if (unit) unit.textContent = parts.unit;
      if (note) note.textContent = parts.note;
    }

    if (bill) {
      const plan = findPlan(planId);
      const title = bill.querySelector<HTMLElement>("[data-bill-title]");
      const lines = bill.querySelector<HTMLElement>("[data-bill-lines]");
      const total = bill.querySelector<HTMLElement>("[data-bill-total]");
      if (title) title.textContent = term === "year" ? "One year" : "One month";
      if (lines) lines.innerHTML = billLines(plan, term);
      if (total) total.innerHTML = `${amountMarkup(termPrice(plan, term))} ${PLAN_CURRENCY}`;
    }
  }

  page.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLElement>("[data-term]");
    const next = button?.dataset.term;
    if (!isTerm(next) || next === term) return;
    term = next;
    render();
  });

  render();
}
