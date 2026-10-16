// Answers the background's "page?" with what this page shows as text: the
// body's innerText, normalised, in one bounded slice, and, only when asked,
// its first links. The bot reads a thread or a channel in one call instead
// of several screenshots. Nothing else leaves the page: no HTML, no scripts,
// no form values; nothing is evaluated, fetched or stored. The background
// decides which tab is asked; this script only describes its own document.

(() => {
  const MAX_TEXT = 20_000;
  const MAX_LINKS = 120;
  const MAX_LINK_TEXT = 80;
  const MAX_TITLE = 300;
  // A longer address is not one the bot could open (control.py MAX_URL_LEN).
  const MAX_URL = 2048;

  /** value as a whole number within low..high; fallback when it is not a number. */
  function clamp(value, low, high, fallback) {
    const number = Math.trunc(Number(value));
    if (typeof value !== "number" || !Number.isFinite(number)) return fallback;
    return Math.min(high, Math.max(low, number));
  }

  /** The page's visible text with runs of blank lines folded to one. */
  function pageText() {
    const raw = document.body ? document.body.innerText : "";
    return raw.replace(/\n{3,}/g, "\n\n").trim();
  }

  /** The first web links with visible text, each cut to a line. */
  function pageLinks() {
    const links = [];
    for (const anchor of document.querySelectorAll("a[href]")) {
      if (links.length >= MAX_LINKS) break;
      const href = anchor.href;
      if (typeof href !== "string" || href.length > MAX_URL || !/^https?:\/\//i.test(href))
        continue;
      const text = (anchor.innerText ?? "").trim();
      if (!text) continue;
      links.push({ text: text.slice(0, MAX_LINK_TEXT), href });
    }
    return links;
  }

  function describe(message) {
    const text = pageText();
    const total = text.length;
    const offset = clamp(message.offset, 0, total, 0);
    const limit = clamp(message.limit, 1, MAX_TEXT, MAX_TEXT);
    const page = {
      url: location.href,
      title: document.title.slice(0, MAX_TITLE),
      total,
      text: text.slice(offset, offset + limit),
    };
    if (message.links === true) page.links = pageLinks();
    return page;
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "page?") return;
    reply(describe(message));
  });
})();
