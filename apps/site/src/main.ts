import { mountAsk } from "./ask";
import { mountField } from "./character-field";
import { mountLandingPrompts } from "./landing-prompts";
import { mountVisit } from "./receipt";
import { mountTerms } from "./terms";

const motion = matchMedia("(prefers-reduced-motion: reduce)");
const reduceMotion = motion.matches;

const menuToggle = document.querySelector<HTMLButtonElement>("[data-menu-toggle]");
const nav = document.querySelector<HTMLElement>(".site-nav");
// The nav's disclosures (Product, Resources): one open at a time.
const navMenus = [...document.querySelectorAll<HTMLDetailsElement>(".nav-menu")];
function closeMenus(keep?: HTMLDetailsElement): void {
  for (const menu of navMenus) if (menu !== keep) menu.removeAttribute("open");
}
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
    closeMenus();
  }
});
// Escape closes the phone menu and returns to its button; otherwise it closes the open
// disclosure and returns to its summary.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (menuToggle?.getAttribute("aria-expanded") === "true") {
    setMenu(false);
    closeMenus();
    menuToggle.focus();
    return;
  }
  const open = navMenus.find((menu) => menu.open);
  if (open) {
    open.removeAttribute("open");
    open.querySelector("summary")?.focus();
  }
});

for (const ask of document.querySelectorAll<HTMLElement>("[data-ask]")) mountAsk(ask, reduceMotion);
if (document.querySelector("[data-term]")) mountTerms(document.body);
for (const preview of document.querySelectorAll<HTMLElement>("[data-landing-prompts]")) {
  mountLandingPrompts(preview);
}
// The hero's character field follows reduced motion live, so it takes the query itself.
for (const field of document.querySelectorAll<HTMLCanvasElement>("canvas[data-field]")) {
  mountField(field, motion);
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

// Close a nav disclosure when focus or a pointer moves away, and the others when one opens.
document.addEventListener("click", (event) => {
  const target = event.target;
  closeMenus(navMenus.find((menu) => target instanceof Node && menu.contains(target)));
});
for (const menu of navMenus) {
  menu.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) {
      menu.removeAttribute("open");
    }
  });
  menu.addEventListener("toggle", () => {
    if (menu.open) closeMenus(menu);
  });
}
