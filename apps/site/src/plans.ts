import type { Plan, PlanTerm } from "@hush/contracts/plans";
import {
  lowestPlanWith,
  PLAN_CURRENCY,
  PLANS,
  TERM_DAYS,
  termPrice,
  YEAR_PRICE_MONTHS,
} from "@hush/contracts/plans";

/**
 * How the shared plan catalog (`@hush/contracts/plans`) looks on the site. The cards,
 * the plan picker and the receipt are rendered from this at build time; the term
 * toggle and picker re-render prices in the browser (terms.ts) with the same helpers.
 * A `null` price is not announced yet and shows as a redaction bar.
 */

/** Where the plan buttons lead; null until sign-up opens. */
export const SIGNUP_URL: string | null = null;

/** A year's free months, from the catalog's yearly price ("2 months free"). */
export const FREE_MONTHS = 12 - YEAR_PRICE_MONTHS;

type Computer = Plan["computers"][number];

const COMPUTER_NAMES: Record<Computer, string> = {
  cloud: "cloud",
  container: "local",
  confidential: "confidential",
};
const COMPUTERS = Object.keys(COMPUTER_NAMES) as Computer[];

/** The bots a plan's crew row shows, in the app's character order, with their art sizes. */
const CREW = [
  { name: "hush", width: 221 },
  { name: "lens", width: 186 },
  { name: "scout", width: 230 },
  { name: "patch", width: 218 },
] as const;
const CREW_HEIGHT = 256;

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
export function computersLine(computers: readonly Computer[]): string {
  const names = COMPUTERS.filter((computer) => computers.includes(computer)).map(
    (computer) => COMPUTER_NAMES[computer],
  );
  const last = names.pop() ?? "";
  const list = names.length ? `${names.join(", ")} and ${last}` : last;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} computers`;
}

/** The computers every plan includes. */
export function everyPlanComputersLine(): string {
  return computersLine(
    COMPUTERS.filter((computer) => PLANS.every((plan) => plan.computers.includes(computer))),
  );
}

/** The "on every plan" strip's computers link, worded from the catalog. */
export function everyPlanComputersHtml(): string {
  return `<a href="/#computer-answer"><svg class="icon" aria-hidden="true"><use href="#i-computer"/></svg> ${escapeHtml(everyPlanComputersLine())}</a>`;
}

/** The plan the page starts on. */
export function recommendedPlan(): Plan {
  const plan = PLANS.find((candidate) => candidate.recommended) ?? PLANS[0];
  if (!plan) throw new Error("The plan catalog is empty");
  return plan;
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
  return `<fieldset class="term-toggle">
  <legend class="visually-hidden">Term</legend>
  <button type="button" data-term="month" aria-pressed="true">Monthly</button>
  <button type="button" data-term="year" aria-pressed="false">Yearly <span class="term-free">${FREE_MONTHS} months free</span></button>
</fieldset>`;
}

/** Up to four of the plan's bots, blindfolded where the plan has confidential computers. */
function crewHtml(plan: Plan): string {
  const variant = plan.computers.includes("confidential") ? "confidential" : "open";
  const shown = CREW.slice(0, Math.min(plan.maxBots, CREW.length));
  const faces = shown
    .map(
      (bot) =>
        `<img src="/assets/bots/${bot.name}-${variant}.png" width="${bot.width}" height="${CREW_HEIGHT}" alt="" />`,
    )
    .join("");
  const more =
    plan.maxBots > shown.length
      ? `<span class="crew-more">+${plan.maxBots - shown.length}</span>`
      : "";
  return `<span class="crew" aria-hidden="true">${faces}${more}</span>`;
}

/** "Confidential included with Classified", for each computer type the plan lacks. */
function lockedLines(plan: Plan): string {
  return COMPUTERS.filter((computer) => !plan.computers.includes(computer))
    .map((computer) => {
      const name = COMPUTER_NAMES[computer];
      const label = `${name.charAt(0).toUpperCase()}${name.slice(1)} included with ${lowestPlanWith(computer).name}`;
      return `<li class="plan-locked"><svg class="icon" aria-hidden="true"><use href="#i-lock"/></svg>${escapeHtml(label)}</li>`;
    })
    .join("");
}

/** The plan cards, as static HTML for the page build, priced by the month. */
export function planCardsHtml(): string {
  return PLANS.map((plan) => {
    const parts = termParts(plan, "month");
    const bots = `${plan.maxBots} ${plan.maxBots === 1 ? "bot" : "bots"}`;
    const action = SIGNUP_URL
      ? `<a class="btn plan-cta" href="${escapeHtml(SIGNUP_URL)}">Choose ${escapeHtml(plan.name)}</a>`
      : '<button class="btn btn-secondary plan-cta" type="button" disabled>Opening soon</button>';
    return `<article class="plan" data-plan="${plan.id}"${plan.recommended ? " data-recommended" : ""} aria-labelledby="plan-${plan.id}">
  <div class="plan-head"><h2 class="plan-name" id="plan-${plan.id}">${escapeHtml(plan.name)}</h2>${plan.recommended ? '<span class="plan-tag">Recommended</span>' : ""}</div>
  <p class="plan-tagline">${escapeHtml(plan.tagline)}</p>
  <p class="plan-price"><span class="plan-amount" data-plan-amount>${parts.amount}</span><span class="plan-unit" data-plan-unit>${parts.unit}</span></p>
  <ul class="plan-features">
    <li class="plan-crew">${crewHtml(plan)}${bots}</li>
    <li><svg class="icon" aria-hidden="true"><use href="#i-computer"/></svg>${escapeHtml(computersLine(plan.computers))}</li>
    ${lockedLines(plan)}
  </ul>
  <p class="plan-term" data-plan-term>${escapeHtml(parts.note)}</p>
  ${action}
</article>`;
  }).join("\n");
}

const COUNT_WORDS = ["", "One", "Two", "Three"];

/** The line under the cards. True by construction: only confidential plans show blindfolded art. */
export function plansNoteHtml(): string {
  const sealed = PLANS.filter((plan) => plan.computers.includes("confidential")).length;
  const sentences = ["Every plan keeps quiet."];
  if (sealed > 0) {
    sentences.push(
      `${COUNT_WORDS[sealed] ?? sealed} ${sealed === 1 ? "comes" : "come"} blindfolded.`,
    );
  }
  if (PLANS.some((plan) => plan.monthlyPrice === null)) {
    sentences.push("Some plan prices are not available yet.");
  }
  return `<p class="plans-note">${sentences.join(" ")}</p>`;
}

/** The receipt's plan pills, with the recommended plan picked. */
export function planPickerHtml(): string {
  const picked = recommendedPlan().id;
  const buttons = PLANS.map(
    (plan) =>
      `<button type="button" data-bill-plan="${plan.id}" aria-pressed="${plan.id === picked}">${escapeHtml(plan.name)}</button>`,
  ).join("");
  return `<fieldset class="prompt-options" data-bill-plans><legend class="visually-hidden">Plan</legend>${buttons}</fieldset>`;
}

/** A line amount: a price, its negative for a discount, or a redaction bar. */
export function amountMarkup(amount: number | null, discount = false): string {
  if (amount === null) return priceMarkup(null);
  return discount ? `−${formatPrice(amount)}` : formatPrice(amount);
}

export const billTitle = (term: PlanTerm) => (term === "year" ? "One year" : "One month");

/** The receipt's lines: a year shows twelve months less the free ones. */
export function billLines(plan: Plan, term: PlanTerm): string {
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

export const billTotal = (plan: Plan, term: PlanTerm) =>
  `${amountMarkup(termPrice(plan, term))} ${PLAN_CURRENCY}`;

/** The receipt for the recommended plan by the month, so a real one shows before any script runs. */
export function billReceiptHtml(): string {
  const plan = recommendedPlan();
  return `<div class="receipt-head"><h3 class="receipt-title" id="bill-title" data-bill-title>${billTitle("month")}</h3><span class="soft-pill">Estimate</span></div>
<ul class="receipt-lines" data-bill-lines>${billLines(plan, "month")}</ul>
<p class="receipt-total" aria-live="polite" aria-atomic="true"><span>Total</span><i></i><span data-bill-total>${billTotal(plan, "month")}</span></p>`;
}
