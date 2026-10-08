import type { Plan, PlanId, PlanTerm } from "@hush/contracts/plans";
import {
  PLAN_CURRENCY,
  PLANS,
  TERM_DAYS,
  termPrice,
  YEAR_PRICE_MONTHS,
} from "@hush/contracts/plans";

/**
 * How the shared plan catalog (`@hush/contracts/plans`) looks on the site. The cards
 * are rendered from this at build time and the term toggle re-renders their prices in
 * the browser. A `null` price is not announced yet and shows as a redaction bar.
 */

/** Where the plan buttons lead; null until sign-up opens. */
export const SIGNUP_URL: string | null = null;

/** A year's free months, from the catalog's yearly price ("2 months free"). */
export const FREE_MONTHS = 12 - YEAR_PRICE_MONTHS;

/** Character art per plan, as the app shows it. */
const ART: Record<PlanId, { src: string; width: number; height: number }> = {
  restricted: { src: "/assets/bots/patch-open.png", width: 218, height: 256 },
  classified: { src: "/assets/bots/scout-confidential.png", width: 230, height: 256 },
  top_secret: { src: "/assets/bots/hush-confidential.png", width: 221, height: 256 },
};

type Computer = Plan["computers"][number];

const COMPUTER_NAMES: Record<Computer, string> = {
  cloud: "cloud",
  container: "local",
  confidential: "confidential",
};

export function formatPrice(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: PLAN_CURRENCY,
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);
}

/** A price, or a redaction bar with a spoken label while it is not announced. */
export function priceMarkup(amount: number | null): string {
  if (amount === null) {
    return '<span class="redacted" role="img" aria-label="Price not announced yet">$00</span>';
  }
  return formatPrice(amount);
}

export const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
  );

/** "Cloud computers", "Cloud, local and confidential computers". */
export function computersLine(plan: Plan): string {
  const names = (Object.keys(COMPUTER_NAMES) as Computer[])
    .filter((computer) => plan.computers.includes(computer))
    .map((computer) => COMPUTER_NAMES[computer]);
  const last = names.pop() ?? "";
  const list = names.length ? `${names.join(", ")} and ${last}` : last;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} computers`;
}

/** The parts of a card that change with the term. */
export function termParts(
  plan: Plan,
  term: PlanTerm,
): { amount: string; unit: string; note: string } {
  const runs = `Runs ${TERM_DAYS[term]} days, then stops.`;
  return term === "month"
    ? {
        amount: priceMarkup(termPrice(plan, term)),
        unit: `${PLAN_CURRENCY} per team / month`,
        note: runs,
      }
    : {
        amount: priceMarkup(termPrice(plan, term)),
        unit: `${PLAN_CURRENCY} per team / year`,
        note: `${runs} 12 months for the price of ${YEAR_PRICE_MONTHS}.`,
      };
}

/** The Monthly / Yearly control; every copy on a page shares one state. */
export function termToggleHtml(): string {
  return `<fieldset class="segmented term-toggle">
  <legend class="visually-hidden">Term</legend>
  <button type="button" data-term="month" aria-pressed="true">Monthly</button>
  <button type="button" data-term="year" aria-pressed="false">Yearly <span class="term-free">${FREE_MONTHS} months free</span></button>
</fieldset>`;
}

/** The plan cards, as static HTML for the page build, priced by the month. */
export function planCardsHtml(): string {
  return PLANS.map((plan) => {
    const art = ART[plan.id];
    const parts = termParts(plan, "month");
    const bots = `${plan.maxBots} ${plan.maxBots === 1 ? "bot" : "bots"}`;
    const action = SIGNUP_URL
      ? `<a class="btn plan-cta" href="${escapeHtml(SIGNUP_URL)}">Choose ${escapeHtml(plan.name)}</a>`
      : '<span class="btn plan-cta" aria-disabled="true">Opening soon</span>';
    return `<article class="plan" data-plan="${plan.id}"${plan.recommended ? " data-recommended" : ""} aria-labelledby="plan-${plan.id}">
  <div class="plan-top">
    <img src="${art.src}" alt="" width="${art.width}" height="${art.height}" />
    ${plan.recommended ? '<span class="plan-tag">Recommended</span>' : ""}
  </div>
  <h2 class="plan-name" id="plan-${plan.id}">${escapeHtml(plan.name)}</h2>
  <p class="plan-note">${escapeHtml(plan.tagline)}</p>
  <p class="plan-price"><span class="plan-amount" data-plan-amount>${parts.amount}</span><span class="plan-unit" data-plan-unit>${parts.unit}</span></p>
  <ul class="plan-features"><li>${bots}</li><li>${escapeHtml(computersLine(plan))}</li></ul>
  <p class="plan-term" data-plan-term>${escapeHtml(parts.note)}</p>
  ${action}
</article>`;
  }).join("\n");
}

/** The note under the cards, only while a price is unannounced. */
export function plansNoteHtml(): string {
  return PLANS.some((plan) => plan.monthlyPrice === null)
    ? '<p class="plans-note">Some plan prices are not available yet.</p>'
    : "";
}
