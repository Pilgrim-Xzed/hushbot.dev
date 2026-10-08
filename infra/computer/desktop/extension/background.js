// The hush computer's cookie bridge, browser side. Every screen runs its own
// Chromium profile; control.py (browser.py) keeps their cookies on one shared
// set by reading and writing this browser's cookies through this extension,
// over native messaging (cookie-host.py). It does nothing else: no page access,
// no network, nothing stored. Unlike a DevTools connection it leaves the
// browser an ordinary one, so sign-in pages do not see it as automated.

const HOST = "com.hush.cookies";
// Chromium's floor for a repeating alarm: a dropped connection is retried this often.
const RECONNECT_MINUTES = 0.5;

let port = null;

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
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.all(tabs.map((tab) => chrome.tabs.reload(tab.id).catch(() => {})));
}

async function answer(op, message) {
  if (op === "getAll") return chrome.cookies.getAll({});
  if (op === "set") return Promise.all((message.cookies ?? []).map(setCookie));
  if (op === "remove") return Promise.all((message.cookies ?? []).map(removeCookie));
  if (op === "seeded") return reloadPages();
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

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.onAlarm.addListener(connect);
chrome.alarms.create("hush-connect", { periodInMinutes: RECONNECT_MINUTES });
connect();
