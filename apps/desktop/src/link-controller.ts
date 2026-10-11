import type { EgressBotStatus, EgressLinkState } from "./bridge.js";
import type { EgressLinkResult, LinkCredential, RelayAddress } from "./link-rpc.js";
import { isLinkId, MAX_LINKS } from "./link-rpc.js";

/**
 * "Through your Mac" in main: which links this install holds, as a state
 * machine with the fetch, the child process and the clock injected, so every
 * transition is unit-testable without Electron (as updater-controller.ts is).
 *
 * `sync` asks the API for this install's links: none stops the link child
 * (status `off`); some start or update it. Credentials are renewed at two
 * thirds of their life, or soon after a link goes offline, and reach a live
 * link as REAUTH. A signed-out session stops everything; a failed fetch keeps
 * whatever runs and retries with backoff. Sleep stops the child; waking syncs
 * again. A link another install took over stays down here, whatever restarts
 * the child, for as long as the API names it: allowing the bot again mints a
 * new link, and that one is dialed.
 *
 * The renderer hears each carried bot's status, mapped from its link.
 */

/** What the link child reports for one link. */
export type ChildStatus = EgressBotStatus;

/** Main → child over the parent port; the only place link credentials travel. */
export type ChildMessage =
  | { type: "links"; relay: RelayAddress; links: LinkCredential[] }
  | { type: "reauth"; links: LinkCredential[] }
  | { type: "stop" };

/** Child → main: each link's status by link id, nothing else. */
export type ChildState = { type: "state"; links: Record<string, ChildStatus> };

const CHILD_STATUSES: ReadonlySet<string> = new Set([
  "connecting",
  "connected",
  "offline",
  "replaced",
]);

/** Best first: a bot, and the Mac, read "connected" while any of their links is up. */
const STATUS_ORDER: readonly ChildStatus[] = ["connected", "connecting", "offline", "replaced"];

export function combinedStatus(statuses: Iterable<ChildStatus>): ChildStatus | null {
  const seen = new Set(statuses);
  return STATUS_ORDER.find((status) => seen.has(status)) ?? null;
}

/** The child's report as link id → status; null for anything else. */
export function parseChildState(raw: unknown): Map<string, ChildStatus> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { type, links } = raw as Record<string, unknown>;
  if (type !== "state" || typeof links !== "object" || links === null || Array.isArray(links)) {
    return null;
  }
  const entries = Object.entries(links);
  if (entries.length > MAX_LINKS) return null;
  const statuses = new Map<string, ChildStatus>();
  for (const [id, status] of entries) {
    if (!isLinkId(id) || typeof status !== "string" || !CHILD_STATUSES.has(status)) return null;
    statuses.set(id, status as ChildStatus);
  }
  return statuses;
}

export interface LinkChild {
  post(message: ChildMessage): void;
  /** Closes every link and ends the process. */
  stop(): void;
}

export interface LinkChildEvents {
  state(statuses: ReadonlyMap<string, ChildStatus>): void;
  /** The process ended, whether asked to or not. */
  exit(): void;
}

export interface Clock {
  now(): number;
  /** Runs `run` after `ms`; returns the cancel function. */
  schedule(run: () => void, ms: number): () => void;
}

export interface LinkControllerOptions {
  fetchLink(): Promise<EgressLinkResult>;
  spawn(events: LinkChildEvents): LinkChild;
  clock?: Clock;
}

export interface LinkController {
  state(): EgressLinkState;
  /** Calls the listener at once with the current state, then after every change. */
  subscribe(listener: (state: EgressLinkState) => void): () => void;
  /** Coalesced: a call during a fetch runs one more fetch after it. */
  sync(): Promise<void>;
  /** The machine is going to sleep: stop the child and every timer. */
  suspend(): void;
  resume(): Promise<void>;
  /** The app is quitting: stop for good. */
  stop(): void;
}

/** The API issues credentials for thirty minutes. */
export const LINK_LIFETIME_MS = 30 * 60_000;
const REFRESH_MIN_MS = 60_000;
const REFRESH_MAX_MS = (LINK_LIFETIME_MS * 2) / 3;
export const RETRY_MIN_MS = 5_000;
export const RETRY_MAX_MS = 5 * 60_000;

/**
 * When to renew: two thirds of the way to the earliest deadline, kept between
 * a minute and two thirds of the issued lifetime, so a Mac clock that is off
 * neither spins nor lets the relay's deadline pass.
 */
export function refreshDelay(links: readonly LinkCredential[], now: number): number {
  const exp = Math.min(...links.map((link) => link.exp)) * 1000;
  return Math.round(Math.min(REFRESH_MAX_MS, Math.max(REFRESH_MIN_MS, ((exp - now) * 2) / 3)));
}

const SYSTEM_CLOCK: Clock = {
  now: () => Date.now(),
  schedule(run, ms) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/** Which links a child holds: the relay and the ids, not the credentials. */
function shapeOf(relay: RelayAddress, links: readonly LinkCredential[]): string {
  const ids = links.map((link) => link.link).sort();
  return JSON.stringify([relay.host, relay.port, relay.fingerprint, ids]);
}

/** One link the API names for this install. */
type Carried = { botIds: string[]; status: ChildStatus };

export function createLinkController(options: LinkControllerOptions): LinkController {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const listeners = new Set<(state: EgressLinkState) => void>();
  /** The links the API last named for this install, by link id. */
  let carried = new Map<string, Carried>();
  /** The status while no link is known: off, or offline when the API could not be asked. */
  let idle: "off" | "offline" = "off";
  /** Links another install took over (GOAWAY 1): never dialed from here while the API names them. */
  const replaced = new Set<string>();
  let published: EgressLinkState = { status: "off", bots: {} };
  let child: LinkChild | null = null;
  let shape = "";
  let cancelTimer: (() => void) | undefined;
  let retryDelay = RETRY_MIN_MS;
  let pending: Promise<void> | undefined;
  let again = false;
  let suspended = false;
  let stopped = false;
  /** Bumped on suspend and stop, so a fetch that started before is ignored. */
  let epoch = 0;

  /** Tells the listeners when a bot's status or the Mac's has changed. */
  const publish = (): void => {
    const byBot = new Map<string, ChildStatus[]>();
    for (const { botIds, status } of carried.values()) {
      for (const botId of botIds) byBot.set(botId, [...(byBot.get(botId) ?? []), status]);
    }
    const bots = Object.fromEntries(
      [...byBot].map(([botId, statuses]) => [botId, combinedStatus(statuses) ?? "offline"]),
    );
    const status = combinedStatus([...carried.values()].map((link) => link.status)) ?? idle;
    const next: EgressLinkState = { status, bots };
    if (JSON.stringify(next) === JSON.stringify(published)) return;
    published = next;
    for (const listener of listeners) listener(published);
  };

  /** Every link this Mac still dials is offline; replaced ones stay replaced. */
  const allOffline = (): void => {
    for (const link of carried.values()) {
      if (link.status !== "replaced") link.status = "offline";
    }
  };

  const schedule = (ms: number): void => {
    cancelTimer?.();
    cancelTimer = clock.schedule(() => {
      cancelTimer = undefined;
      void sync();
    }, ms);
  };

  const cancel = (): void => {
    cancelTimer?.();
    cancelTimer = undefined;
  };

  const retryLater = (): void => {
    schedule(retryDelay);
    retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
  };

  const stopChild = (): void => {
    const current = child;
    child = null;
    shape = "";
    current?.stop();
  };

  const spawn = (): LinkChild => {
    const spawned: LinkChild = options.spawn({
      state(statuses) {
        if (child !== spawned) return;
        let connected = false;
        let wentOffline = false;
        for (const [id, next] of statuses) {
          const link = carried.get(id);
          if (!link || link.status === "replaced") continue;
          if (next === "replaced") replaced.add(id);
          if (next === "connected") connected = true;
          // A link that cannot get through may hold stale credentials: ask once, soon.
          if (next === "offline" && link.status !== "offline") wentOffline = true;
          link.status = next;
        }
        if (connected) retryDelay = RETRY_MIN_MS;
        if (wentOffline) retryLater();
        // Every link taken over: nothing is left for the child to hold.
        if ([...carried.values()].every((link) => link.status === "replaced")) stopChild();
        publish();
      },
      exit() {
        if (child !== spawned) return;
        // Ended without being asked: start over after a pause.
        child = null;
        shape = "";
        idle = "offline";
        allOffline();
        publish();
        retryLater();
      },
    });
    return spawned;
  };

  const apply = (result: EgressLinkResult): void => {
    if (result.kind === "failed") {
      if (!child) {
        idle = "offline";
        allOffline();
        publish();
      }
      retryLater();
      return;
    }
    if (result.kind === "unauthorized" || result.relay === null || result.links.length === 0) {
      stopChild();
      retryDelay = RETRY_MIN_MS;
      // Signed out, the grants still stand; otherwise none is left to remember.
      if (result.kind !== "unauthorized") replaced.clear();
      carried = new Map();
      idle = "off";
      publish();
      return;
    }
    const { relay, links } = result;
    const named = new Set(links.map((link) => link.link));
    for (const id of replaced) if (!named.has(id)) replaced.delete(id);
    const previous = carried;
    carried = new Map(
      links.map(({ botId, botIds, link }): [string, Carried] => [
        link,
        {
          botIds: botIds ?? [botId],
          status: replaced.has(link)
            ? "replaced"
            : child
              ? (previous.get(link)?.status ?? "connecting")
              : "connecting",
        },
      ]),
    );
    idle = "off";
    // Only main learns which bot a link carries; the child gets the credentials alone.
    const active = links
      .filter((link) => !replaced.has(link.link))
      .map(({ link, exp, password }) => ({ link, exp, password }));
    if (active.length === 0) {
      stopChild();
    } else {
      const next = shapeOf(relay, active);
      if (!child) {
        child = spawn();
        child.post({ type: "links", relay, links: active });
      } else if (next === shape) {
        child.post({ type: "reauth", links: active });
      } else {
        child.post({ type: "links", relay, links: active });
      }
      shape = next;
    }
    publish();
    schedule(refreshDelay(links, clock.now()));
  };

  const fetchOnce = async (): Promise<void> => {
    cancel();
    const at = epoch;
    let result: EgressLinkResult;
    try {
      result = await options.fetchLink();
    } catch {
      result = { kind: "failed" };
    }
    if (at === epoch && !stopped && !suspended) apply(result);
  };

  function sync(): Promise<void> {
    if (stopped || suspended) return Promise.resolve();
    if (pending) {
      again = true;
      return pending;
    }
    pending = (async () => {
      do {
        again = false;
        await fetchOnce();
      } while (again && !stopped && !suspended);
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  }

  return {
    state: () => published,
    subscribe(listener) {
      listeners.add(listener);
      listener(published);
      return () => {
        listeners.delete(listener);
      };
    },
    sync,
    suspend() {
      if (stopped) return;
      suspended = true;
      epoch += 1;
      cancel();
      if (child) {
        stopChild();
        allOffline();
        publish();
      }
    },
    resume() {
      if (stopped) return Promise.resolve();
      suspended = false;
      retryDelay = RETRY_MIN_MS;
      return sync();
    },
    stop() {
      stopped = true;
      epoch += 1;
      cancel();
      stopChild();
      carried = new Map();
      idle = "off";
      publish();
    },
  };
}
