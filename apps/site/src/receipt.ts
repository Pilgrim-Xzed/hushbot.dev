/**
 * A receipt for this visit, filled in live from what the browser itself reports:
 * cookies, requests to other origins, scripts from other origins, and what this page
 * saved on the device. It prints itself when it scrolls into view.
 */

function foreign(url: string): boolean {
  try {
    const { protocol, origin } = new URL(url, location.href);
    // Browser extensions and data URLs are the visitor's own, not this page's.
    return (protocol === "http:" || protocol === "https:") && origin !== location.origin;
  } catch {
    return false;
  }
}

function savedHere(): string {
  try {
    return localStorage.getItem("hush-theme") ? "1 (your theme)" : "0";
  } catch {
    return "0";
  }
}

function tally(): Record<string, string> {
  const cookies = document.cookie ? document.cookie.split(";").length : 0;
  const requests = performance
    .getEntriesByType("resource")
    .filter((entry) => foreign(entry.name)).length;
  const scripts = [...document.scripts].filter(
    (script) => script.src && foreign(script.src),
  ).length;
  return {
    cookies: String(cookies),
    requests: String(requests),
    scripts: String(scripts),
    saved: savedHere(),
  };
}

/** Decorative bars, different for every visit and kept nowhere. */
function barcode(): string {
  let x = 0;
  let bars = "";
  while (x < 220) {
    const width = 1 + Math.floor(Math.random() * 3);
    if (Math.random() < 0.62) bars += `<rect x="${x}" y="0" width="${width}" height="40"/>`;
    x += width + 1;
  }
  return `<svg viewBox="0 0 220 40" preserveAspectRatio="none">${bars}</svg>`;
}

export function mountReceipt(receipt: HTMLElement): void {
  const date = receipt.querySelector<HTMLElement>("[data-receipt-date]");
  const code = receipt.querySelector<HTMLElement>("[data-receipt-code]");

  function update(): void {
    const counts = tally();
    for (const slot of receipt.querySelectorAll<HTMLElement>("[data-r]")) {
      const value = counts[slot.dataset.r ?? ""];
      if (value !== undefined) slot.textContent = value;
    }
    if (date) {
      date.textContent = new Date().toLocaleString([], {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
  }

  if (code) code.innerHTML = barcode();
  update();
  document.addEventListener("hush:theme", update);

  new IntersectionObserver(
    ([entry], observer) => {
      if (!entry?.isIntersecting) return;
      update();
      receipt.setAttribute("data-printed", "");
      observer.disconnect();
    },
    { threshold: 0.2 },
  ).observe(receipt);
}
