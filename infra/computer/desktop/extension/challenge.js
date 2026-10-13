// Recognises a human-verification page and tells the background which kind
// it is, so the bot stops and its owner takes over on this same browser. It
// never attempts, clicks or waits out a check: Cloudflare's own platform does
// not support automated solving, and the policy is the owner's hands.
//
// Conservative on purpose: a check must be the page's main content. A sign-in
// form with a Turnstile or reCAPTCHA widget beside its fields is a page the
// bot may still read, so it is not reported. Only a kind and location.origin
// leave this script; titles, text and URLs stay on the page.

(() => {
  const CHECK_DELAY_MS = 300;
  // Cloudflare's managed challenge and Turnstile interstitial. The title is
  // observed in the wild, not documented, so the ids back it up.
  const CF_TITLE = "Just a moment...";
  const CF_PAGE =
    "#challenge-running, #challenge-form, #challenge-error-text, #challenge-success-text";
  const CF_WIDGET = '.cf-turnstile, [id^="cf-chl-"]';
  const HCAPTCHA = 'iframe[src*="hcaptcha.com/"]';
  const RECAPTCHA = 'iframe[src*="google.com/recaptcha/"], iframe[src*="recaptcha.net/recaptcha/"]';
  const HUMAN_TEXT = /verify (?:that )?you(?:'| a)?re (?:a )?human|not a robot/i;
  const INPUTS = 'input:not([type="hidden"]), textarea, select';

  let reported = null;
  let timer = null;

  /** A page whose only form is the check, with nothing else to fill in. */
  function onlyForm(form) {
    return document.forms.length === 1 && document.forms[0] === form && !form.querySelector(INPUTS);
  }

  /** The check is the page: inside its only form, or filling the viewport. */
  function isMainContent(element) {
    const form = element.closest("form");
    if (form) return onlyForm(form);
    const box = element.getBoundingClientRect();
    return box.width >= innerWidth / 2 && box.height >= innerHeight / 2;
  }

  function detect() {
    if (document.title === CF_TITLE || document.querySelector(CF_PAGE)) return "cloudflare";
    const widget = document.querySelector(CF_WIDGET);
    if (widget && isMainContent(widget)) return "cloudflare";
    const hcaptcha = document.querySelector(HCAPTCHA);
    if (hcaptcha && isMainContent(hcaptcha)) return "hcaptcha";
    const recaptcha = document.querySelector(RECAPTCHA);
    if (recaptcha && isMainContent(recaptcha)) return "recaptcha";
    const form = document.forms.length === 1 ? document.forms[0] : null;
    if (form && onlyForm(form) && HUMAN_TEXT.test(form.textContent ?? "")) return "other";
    return null;
  }

  function report(kind) {
    if (kind === reported) return;
    reported = kind;
    const message = kind
      ? { type: "challenge", kind, origin: location.origin }
      : { type: "challenge", kind: null };
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch {
      // The extension is reloading; the background asks again when it connects.
    }
  }

  function check() {
    timer = null;
    report(detect());
  }

  /** One check per burst of changes: a busy page costs a timer, not a scan. */
  function schedule() {
    if (timer === null) timer = setTimeout(check, CHECK_DELAY_MS);
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "challenge?") return;
    const kind = detect();
    reply(kind ? { kind, origin: location.origin } : { kind: null });
  });

  document.addEventListener("DOMContentLoaded", check);
  addEventListener("load", check);
  // Leaving the page ends its check; the next document reports its own.
  addEventListener("pagehide", () => report(null));
  new MutationObserver(schedule).observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
  });
})();
