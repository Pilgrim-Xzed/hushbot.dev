// The hush computer's cookie bridge, browser side. Every screen runs its own
// Chromium profile; control.py (browser.py) keeps their cookies on one shared
// set by reading and writing this browser's cookies through this extension,
// over native messaging (cookie-host.py). Over the same host it reports one
// thing of its own: whether the page on screen is a human check (challenge.js),
// so the bot stops and its owner takes over. Asked, it also names the site of
// the tab on screen, so a run nobody watches never clicks or types on the
// owner's social or mail accounts (control.py). No network, nothing stored,
// and unlike a DevTools connection it leaves the browser an ordinary one, so
// sign-in pages do not see it as automated.

const HOST = "com.hush.cookies";
// Chromium's floor for a repeating alarm: a dropped connection is retried this often.
const RECONNECT_MINUTES = 0.5;
const KINDS = new Set(["cloudflare", "hcaptcha", "recaptcha", "other"]);
const PAGES = ["http://*/*", "https://*/*"];

let port = null;
// Per tab, the human check its page reports; gone as the tab navigates or closes.
const challenges = new Map();
// The last report the host was given, encoded; undefined makes the next one go out.
let published;
let publishing = Promise.resolve();

function connect() {
  if (port !== null) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch {
    port = null;
    return;
  }
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => {
    // Reading lastError marks the disconnect as handled.
    void chrome.runtime.lastError;
    port = null;
  });
  // A new host, or a restarted worker, starts from nothing: ask every page.
  published = undefined;
  void rescan();
}

async function setCookie(details) {
  try {
    return (await chrome.cookies.set(details)) !== null;
  } catch {
    return false;
  }
}

async function removeCookie(details) {
  try {
    return (await chrome.cookies.remove(details)) !== null;
  } catch {
    return false;
  }
}

/** Pages that loaded before this browser had the machine's sign-ins load again. */
async function reloadPages() {
  const tabs = await chrome.tabs.query({ url: PAGES });
  await Promise.all(tabs.map((tab) => chrome.tabs.reload(tab.id).catch(() => {})));
}

/**
 * The site of the tab on screen (the focused window's active tab): its web
 * origin, which a site's blob: page shares, else null (no window, a new tab,
 * or a browser page). Answered when asked and never kept; no path, query or
 * title leaves the browser. A tab whose address Chromium withholds (no "tabs"
 * permission) is no answer at all, so control.py refuses rather than take it
 * for no site.
 */
async function activeOrigin() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab === undefined) return { origin: null };
  if (typeof tab.url !== "string") throw new Error("address withheld");
  let origin;
  try {
    ({ origin } = new URL(tab.url));
  } catch {
    return { origin: null };
  }
  return { origin: /^https?:\/\//.test(origin) ? origin : null };
}

async function answer(op, message) {
  if (op === "getAll") return chrome.cookies.getAll({});
  if (op === "set") return Promise.all((message.cookies ?? []).map(setCookie));
  if (op === "remove") return Promise.all((message.cookies ?? []).map(removeCookie));
  if (op === "seeded") return reloadPages();
  if (op === "active") return activeOrigin();
  throw new Error("unknown op");
}

async function onMessage(message) {
  const id = message?.id;
  let reply;
  try {
    reply = { id, ok: true, result: (await answer(message?.op, message)) ?? null };
  } catch {
    reply = { id, ok: false };
  }
  try {
    port?.postMessage(reply);
  } catch {
    // The host went away; the alarm reconnects.
  }
}

/** A page's report, kept only in its one shape: a known kind and an origin. */
function remember(tabId, report) {
  if (KINDS.has(report?.kind) && typeof report.origin === "string") {
    challenges.set(tabId, { kind: report.kind, origin: report.origin });
  } else {
    challenges.delete(tabId);
  }
}

/** Tells the host what the screen's active tab shows, once per change, in order. */
function publish() {
  publishing = publishing
    .then(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const challenge = (tab && challenges.get(tab.id)) ?? null;
      const encoded = JSON.stringify(challenge);
      if (encoded === published || port === null) return;
      port.postMessage({ event: "challenge", challenge });
      published = encoded;
    })
    .catch(() => {});
}

/** Every open page says what it shows now; pages without the script say nothing. */
async function rescan() {
  challenges.clear();
  const tabs = await chrome.tabs.query({ url: PAGES });
  await Promise.all(
    tabs.map(async (tab) => {
      try {
        remember(tab.id, await chrome.tabs.sendMessage(tab.id, { type: "challenge?" }));
      } catch {
        // A page from before the extension loaded, or one it cannot reach.
      }
    }),
  );
  publish();
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || message?.type !== "challenge") return;
  remember(sender.tab.id, message);
  publish();
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (challenges.delete(tabId)) publish();
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  // A new document is loading and will report for itself; the old report ends here.
  if (change.status === "loading" && challenges.delete(tabId)) publish();
});
chrome.tabs.onActivated.addListener(() => publish());
chrome.windows.onFocusChanged.addListener(() => publish());

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.onAlarm.addListener(connect);
chrome.alarms.create("hush-connect", { periodInMinutes: RECONNECT_MINUTES });
connect();
