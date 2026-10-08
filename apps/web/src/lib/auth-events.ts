/**
 * Session changes the signed-in screens must hear about: a refused session
 * in this tab ("signed out"), and sign-ins or sign-outs in other tabs
 * ("changed"). Only event names cross tabs, never credentials or ids.
 */

const SIGNED_OUT = "hush:signed-out";
const CHANNEL = "hush-auth";
const CHANGED = "changed";

/** Procedures that answer UNAUTHORIZED without meaning a session ended. */
const PUBLIC_PATHS = new Set(["auth.onboard", "auth.login", "auth.logout", "health.ping"]);

const events = new EventTarget();
// Set while a session is believed live; the first refusal spends it, so a
// burst of failing requests signs out once.
let armed = false;

/** A session is live (a sign-in, or a boot that found one). */
export function armSignedOut(): void {
  armed = true;
}

/** The session ended on purpose; refusals that follow are expected. */
export function disarmSignedOut(): void {
  armed = false;
}

/** A procedure answered UNAUTHORIZED: the session is gone. */
export function reportUnauthorized(path: readonly string[]): void {
  if (!armed || PUBLIC_PATHS.has(path.join("."))) return;
  armed = false;
  events.dispatchEvent(new Event(SIGNED_OUT));
}

export function onSignedOut(listener: () => void): () => void {
  events.addEventListener(SIGNED_OUT, listener);
  return () => events.removeEventListener(SIGNED_OUT, listener);
}

function openChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
}

// One channel per tab while anyone listens: a channel never hears its own
// posts, so this tab's changes reach only the others.
const changeListeners = new Set<() => void>();
let listening: BroadcastChannel | null = null;

/** Tell other tabs this tab signed in or out. */
export function broadcastAuthChange(): void {
  if (listening) {
    listening.postMessage(CHANGED);
    return;
  }
  const channel = openChannel();
  if (!channel) return;
  try {
    channel.postMessage(CHANGED);
  } finally {
    channel.close();
  }
}

/** Another tab signed in or out. */
export function onAuthChange(listener: () => void): () => void {
  if (!listening) {
    listening = openChannel();
    if (!listening) return () => {};
    listening.onmessage = (event: MessageEvent) => {
      if (event.data !== CHANGED) return;
      for (const notify of [...changeListeners]) notify();
    };
  }
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
    if (changeListeners.size === 0 && listening) {
      listening.close();
      listening = null;
    }
  };
}
