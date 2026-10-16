// The hush computer's cookie bridge, browser side. Every screen runs its own
// Chromium profile; control.py (browser.py) keeps their cookies on one shared
// set by reading and writing this browser's cookies through this extension,
// over native messaging (cookie-host.py). Over the same host it reports one
// thing of its own: whether the page on screen is a human check (challenge.js),
// so the bot stops and its owner takes over. The active-site query stays for
// compatibility with older control services; current input handling does not
// restrict sites.
//
// The same host is the bot's text channel: "page" answers what the tab on
// screen shows as text (page.js) and "open" loads an address, in the tab on
// screen or a new one. Both answer the one call and keep nothing. No network,
// nothing stored, and unlike a DevTools connection it leaves the browser an
// ordinary one, so sign-in pages do not see it as automated.

const HOST = "com.hush.cookies";
// Chromium's floor for a repeating alarm: a dropped connection is retried this often.
const RECONNECT_MINUTES = 0.5;
const KINDS = new Set(["cloudflare", "hcaptcha", "recaptcha", "other"]);
const PAGES = ["http://*/*", "https://*/*"];
// An "open" answers once the document is complete, or after this long.
const LOAD_TIMEOUT_MS = 8000;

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

function isWeb(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

/** The tab on screen: the focused window's active tab, or undefined. */
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

/**
 * What the tab on screen shows as text, asked of its page (page.js): the
 * address, title, a slice of the text and, when asked, its links. null for
 * a tab without a web page (a new tab, a browser page) and for a page the
 * script is not in (open since before the extension loaded).
 */
async function readPage(args) {
  const tab = await activeTab();
  if (tab === undefined || !isWeb(tab.url)) return { page: null };
  try {
    const page = await chrome.tabs.sendMessage(tab.id, {
      type: "page?",
      offset: args.offset,
      limit: args.limit,
      links: args.links === true,
    });
    return { page: page ?? null };
  } catch {
    return { page: null };
  }
}

/**
 * Starts a navigation and waits for its document to complete, or for
 * LOAD_TIMEOUT_MS: {tabId, loaded}. The listener is in place before the
 * navigation starts, so a load that finishes at once is not missed.
 */
function loadTab(start) {
  return new Promise((resolve, reject) => {
    let tabId;
    const completed = new Set();
    let timer;
    const stop = () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
    };
    const finish = (loaded) => {
      stop();
      resolve({ tabId, loaded });
    };
    function onUpdated(id, change) {
      if (change.status !== "complete") return;
      if (id === tabId) finish(true);
      else if (tabId === undefined) completed.add(id);
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    timer = setTimeout(() => finish(false), LOAD_TIMEOUT_MS);
    start().then(
      (tab) => {
        tabId = tab.id;
        if (completed.has(tabId)) finish(true);
      },
      (error) => {
        stop();
        reject(error);
      },
    );
  });
}

/**
 * Loads a web address on screen: in a new tab when asked, when the tab on
 * screen is a human check (which the bot never touches), or when no web page
 * is on screen; else in the tab on screen. Answers once the page is complete
 * or the wait is up, with the tab's address by then.
 */
async function openPage(args) {
  const url = args.url;
  if (!isWeb(url)) throw new Error("not a web address");
  const current = await activeTab();
  const replace =
    args.newTab !== true && current !== undefined && isWeb(current.url) && !challenges.has(current.id);
  const { tabId, loaded } = await loadTab(() =>
    replace ? chrome.tabs.update(current.id, { url, active: true }) : chrome.tabs.create({ url, active: true }),
  );
  let after;
  try {
    ({ url: after } = await chrome.tabs.get(tabId));
  } catch {
    after = undefined;
  }
  return { tabId, url: isWeb(after) ? after : url, loaded };
}

async function answer(op, message) {
  const args = typeof message?.args === "object" && message.args !== null ? message.args : {};
  if (op === "getAll") return chrome.cookies.getAll({});
  if (op === "set") return Promise.all((message.cookies ?? []).map(setCookie));
  if (op === "remove") return Promise.all((message.cookies ?? []).map(removeCookie));
  if (op === "seeded") return reloadPages();
  if (op === "active") return activeOrigin();
  if (op === "page") return readPage(args);
  if (op === "open") return openPage(args);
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
