/**
 * The second half of the pricing receipt: what this visit cost in tracking,
 * counted from what the browser itself reports (cookies this page can read,
 * requests and scripts from other origins). It prints when it scrolls into
 * view and re-counts after each change to the bill. Nothing is stored or sent.
 */

type Tally = Record<"cookies" | "requests" | "scripts", number>;

const PRINT_MS = 140;

function foreign(url: string): boolean {
  try {
    const { protocol, origin } = new URL(url, location.href);
    // Browser extensions and data URLs are the visitor's own, not this page's.
    return (protocol === "http:" || protocol === "https:") && origin !== location.origin;
  } catch {
    return false;
  }
}

export function tally(): Tally {
  return {
    cookies: document.cookie ? document.cookie.split(";").length : 0,
    requests: performance.getEntriesByType("resource").filter((entry) => foreign(entry.name))
      .length,
    scripts: [...document.scripts].filter((script) => script.src && foreign(script.src)).length,
  };
}

export function mountVisit(root: HTMLElement, reduceMotion: boolean): void {
  const slots = [...root.querySelectorAll<HTMLElement>("[data-visit-value]")];
  const section = root.closest<HTMLElement>("section");
  let printed = false;

  const fill = (stagger: boolean) => {
    const counts = tally();
    slots.forEach((slot, i) => {
      const value = String(counts[slot.dataset.visitValue as keyof Tally] ?? 0);
      if (!stagger) slot.textContent = value;
      else window.setTimeout(() => (slot.textContent = value), i * PRINT_MS);
    });
  };

  root.hidden = false;
  const print = () => {
    printed = true;
    fill(!reduceMotion);
  };
  if (!("IntersectionObserver" in window)) print();
  else {
    new IntersectionObserver(
      ([entry], observer) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        print();
      },
      { threshold: 0.5 },
    ).observe(root);
  }
  // A change to the bill is a fair moment to look again.
  section?.addEventListener("click", () => {
    if (printed) queueMicrotask(() => fill(false));
  });
}
