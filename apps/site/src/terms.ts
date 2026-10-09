import type { PlanId, PlanTerm } from "@hush/contracts/plans";
import { findPlan, PLAN_IDS, PLANS } from "@hush/contracts/plans";
import { billLines, billTitle, billTotal, recommendedPlan, termParts } from "./plans";

/**
 * The term toggle and the receipt's plan pills. Every Monthly / Yearly control shares
 * one state: it re-prices the plan cards and the receipt, which shows a year as twelve
 * months less the free ones. Unannounced prices stay redacted, total included.
 */

const isTerm = (value: string | undefined): value is PlanTerm =>
  value === "month" || value === "year";

const isPlanId = (value: string | undefined): value is PlanId =>
  (PLAN_IDS as readonly (string | undefined)[]).includes(value);

export function mountTerms(page: HTMLElement): void {
  const cards = [...page.querySelectorAll<HTMLElement>("[data-plan]")];
  const bill = page.querySelector<HTMLElement>("[data-bill]");
  let term: PlanTerm = "month";
  let planId: PlanId = recommendedPlan().id;

  function render(): void {
    for (const button of page.querySelectorAll<HTMLButtonElement>("[data-term]")) {
      button.setAttribute("aria-pressed", String(button.dataset.term === term));
    }
    for (const button of page.querySelectorAll<HTMLButtonElement>("[data-bill-plan]")) {
      button.setAttribute("aria-pressed", String(button.dataset.billPlan === planId));
    }

    for (const card of cards) {
      const plan = PLANS.find((candidate) => candidate.id === card.dataset.plan);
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
      if (title) title.textContent = billTitle(term);
      if (lines) lines.innerHTML = billLines(plan, term);
      if (total) total.innerHTML = billTotal(plan, term);
    }
  }

  page.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const nextTerm = target?.closest<HTMLElement>("[data-term]")?.dataset.term;
    const nextPlan = target?.closest<HTMLElement>("[data-bill-plan]")?.dataset.billPlan;
    if (isTerm(nextTerm) && nextTerm !== term) term = nextTerm;
    else if (isPlanId(nextPlan) && nextPlan !== planId) planId = nextPlan;
    else return;
    render();
  });

  render();
}
