import { mountAsk } from "./ask";
import { mountLandingPrompts } from "./landing-prompts";
import { mountVisit } from "./receipt";
import { mountTerms } from "./terms";

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const menuToggle = document.querySelector<HTMLButtonElement>("[data-menu-toggle]");
const nav = document.querySelector<HTMLElement>(".site-nav");
function setMenu(open: boolean): void {
  menuToggle?.setAttribute("aria-expanded", String(open));
  menuToggle?.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
  nav?.classList.toggle("is-open", open);
}
menuToggle?.addEventListener("click", () =>
  setMenu(menuToggle.getAttribute("aria-expanded") !== "true"),
);
nav?.addEventListener("click", (event) => {
  if ((event.target as Element).closest("a")) {
    setMenu(false);
    nav.querySelector("details")?.removeAttribute("open");
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menuToggle?.getAttribute("aria-expanded") === "true") {
    setMenu(false);
    menuToggle.focus();
  }
});

for (const ask of document.querySelectorAll<HTMLElement>("[data-ask]")) mountAsk(ask, reduceMotion);
if (document.querySelector("[data-term]")) mountTerms(document.body);
for (const preview of document.querySelectorAll<HTMLElement>("[data-landing-prompts]")) {
  mountLandingPrompts(preview);
}
for (const visit of document.querySelectorAll<HTMLElement>("[data-visit]"))
  mountVisit(visit, reduceMotion);

// Deep links to a question or a version open it as well as scrolling to it. Ids may hold dots.
function openLinkedTarget(): void {
  let id = "";
  try {
    id = decodeURIComponent(location.hash.slice(1));
  } catch {
    return;
  }
  if (!id) return;
  const target = document.getElementById(id);
  const details = target instanceof HTMLDetailsElement ? target : target?.closest("details");
  details?.setAttribute("open", "");
}
openLinkedTarget();
window.addEventListener("hashchange", openLinkedTarget);

// Close the product disclosure when focus or a pointer moves away.
const productMenu = document.querySelector<HTMLDetailsElement>(".nav-product");
document.addEventListener("click", (event) => {
  if (event.target instanceof Node && !productMenu?.contains(event.target))
    productMenu?.removeAttribute("open");
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && productMenu?.open) {
    productMenu.removeAttribute("open");
    productMenu.querySelector("summary")?.focus();
  }
});

productMenu?.addEventListener("focusout", (event) => {
  if (event.relatedTarget instanceof Node && !productMenu.contains(event.relatedTarget)) {
    productMenu.removeAttribute("open");
  }
});
