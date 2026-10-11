import { describe, expect, it } from "vitest";
import type { EgressBotStatus, EgressLinkState, EgressStatus } from "./bridge.js";
import type { ChildMessage, ChildStatus, Clock, LinkChildEvents } from "./link-controller.js";
import {
  combinedStatus,
  createLinkController,
  LINK_LIFETIME_MS,
  parseChildState,
  RETRY_MAX_MS,
  RETRY_MIN_MS,
  refreshDelay,
} from "./link-controller.js";
import type { EgressLinkResult, GrantedLink, LinkCredential, RelayAddress } from "./link-rpc.js";

const RELAY: RelayAddress = { host: "34.19.49.85", port: 443, fingerprint: "ab".repeat(32) };
const START = 1_000_000_000_000;
const exp = (ms: number) => (START + ms) / 1000;
const idOf = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
/** Link n carries bot n unless told otherwise. */
const link = (n: number, password = "a", bot = n): GrantedLink => ({
  botId: `bot-${bot}`,
  link: idOf(n),
  exp: exp(LINK_LIFETIME_MS),
  password: password.repeat(64),
});
const links = (...items: GrantedLink[]): EgressLinkResult => ({
  kind: "links",
  relay: RELAY,
  links: items,
});
/** What the child is handed: the credentials, never the bot. */
const credential = ({ link, exp, password }: GrantedLink): LinkCredential => ({
  link,
  exp,
  password,
});
/** The child's report: link n's status, for each n given. */
const report = (statuses: Record<number, ChildStatus>): ReadonlyMap<string, ChildStatus> =>
  new Map(Object.entries(statuses).map(([n, status]) => [idOf(Number(n)), status]));
const state = (
  status: EgressStatus,
  bots: Record<number, EgressBotStatus> = {},
): EgressLinkState => ({
  status,
  bots: Object.fromEntries(Object.entries(bots).map(([n, bot]) => [`bot-${n}`, bot])),
});

/** A clock whose timers run only when the test advances it. */
function fakeClock() {
  let now = START;
  let timers: { at: number; run: () => void }[] = [];
  const clock: Clock = {
    now: () => now,
    schedule(run, ms) {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((other) => other !== timer);
      };
    },
  };
  return {
    clock,
    /** Delays of the timers waiting, from now. */
    pending: () => timers.map((timer) => timer.at - now),
    async advance(ms: number) {
      now += ms;
      const due = timers.filter((timer) => timer.at <= now);
      timers = timers.filter((timer) => timer.at > now);
      for (const timer of due) timer.run();
      await flush();
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(results: EgressLinkResult[]) {
  const time = fakeClock();
  const statuses: EgressStatus[] = [];
  const children: { messages: ChildMessage[]; stopped: boolean; events: LinkChildEvents }[] = [];
  let fetches = 0;
  const controller = createLinkController({
    clock: time.clock,
    async fetchLink() {
      fetches += 1;
      return results.shift() ?? { kind: "failed" };
    },
    spawn(events) {
      const child = { messages: [] as ChildMessage[], stopped: false, events };
      children.push(child);
      return {
        post: (message) => child.messages.push(message),
        stop: () => {
          child.stopped = true;
        },
      };
    },
  });
  controller.subscribe((next) => statuses.push(next.status));
  return { controller, time, statuses, children, results, fetches: () => fetches };
}

describe("link controller", () => {
  it("uses one workspace connection for every bot, including newly added bots", async () => {
    const shared = { ...link(1), botIds: ["bot-1", "bot-2"] };
    const app = setup([links(shared)]);
    await app.controller.sync();
    app.children[0]?.events.state(report({ 1: "connected" }));
    expect(app.controller.state()).toEqual(state("connected", { 1: "connected", 2: "connected" }));
    app.results.push(links({ ...shared, botIds: [...shared.botIds, "bot-3"] }));
    await app.controller.sync();
    expect(app.children).toHaveLength(1);
    expect(app.children[0]?.messages.at(-1)).toEqual({
      type: "reauth",
      links: [credential(shared)],
    });
    expect(app.controller.state()).toEqual(
      state("connected", { 1: "connected", 2: "connected", 3: "connected" }),
    );
    app.children[0]?.events.state(report({ 1: "offline" }));
    expect(app.controller.state()).toEqual(
      state("offline", { 1: "offline", 2: "offline", 3: "offline" }),
    );
    app.controller.stop();
  });
  it("starts the child with the links, reports their status, and is off with none", async () => {
    const app = setup([links(link(1))]);
    expect(app.controller.state()).toEqual(state("off"));
    await app.controller.sync();
    expect(app.children).toHaveLength(1);
    expect(app.children[0]?.messages).toEqual([
      { type: "links", relay: RELAY, links: [credential(link(1))] },
    ]);
    expect(app.controller.state()).toEqual(state("connecting", { 1: "connecting" }));
    app.children[0]?.events.state(report({ 1: "connected" }));
    expect(app.controller.state()).toEqual(state("connected", { 1: "connected" }));

    app.results.push({ kind: "links", relay: RELAY, links: [] });
    await app.controller.sync();
    expect(app.children[0]?.stopped).toBe(true);
    expect(app.statuses).toEqual(["off", "connecting", "connected", "off"]);
    expect(app.controller.state()).toEqual(state("off"));
    // A late report from the stopped child changes nothing.
    app.children[0]?.events.state(report({ 1: "offline" }));
    expect(app.controller.state()).toEqual(state("off"));
  });

  it("says which bots this Mac carries and how each is doing", async () => {
    const app = setup([links(link(1), link(2), link(3))]);
    await app.controller.sync();
    expect(app.controller.state()).toEqual(
      state("connecting", { 1: "connecting", 2: "connecting", 3: "connecting" }),
    );
    app.children[0]?.events.state(report({ 1: "connected", 2: "offline", 3: "connecting" }));
    expect(app.controller.state()).toEqual(
      state("connected", { 1: "connected", 2: "offline", 3: "connecting" }),
    );
    // Asleep, every bot this Mac carries is offline.
    app.controller.suspend();
    expect(app.controller.state()).toEqual(
      state("offline", { 1: "offline", 2: "offline", 3: "offline" }),
    );
  });

  it("stays off without a relay and never spawns", async () => {
    const app = setup([{ kind: "links", relay: null, links: [link(1)] }]);
    await app.controller.sync();
    expect(app.children).toHaveLength(0);
    expect(app.controller.state()).toEqual(state("off"));
    expect(app.time.pending()).toEqual([]);
  });

  it("renews at two thirds of the credentials' life: REAUTH for the same links, links for a new set", async () => {
    const app = setup([links(link(1)), links(link(1, "b")), links(link(1, "c"), link(2))]);
    await app.controller.sync();
    expect(app.time.pending()).toEqual([(LINK_LIFETIME_MS * 2) / 3]);
    await app.time.advance((LINK_LIFETIME_MS * 2) / 3);
    expect(app.children[0]?.messages.at(-1)).toEqual({
      type: "reauth",
      links: [credential(link(1, "b"))],
    });
    await app.time.advance((LINK_LIFETIME_MS * 2) / 3);
    expect(app.children[0]?.messages.at(-1)).toEqual({
      type: "links",
      relay: RELAY,
      links: [credential(link(1, "c")), credential(link(2))],
    });
    expect(app.children).toHaveLength(1);
    expect(app.fetches()).toBe(3);
  });

  it("stops everything when the session is gone, and schedules nothing", async () => {
    const app = setup([links(link(1)), { kind: "unauthorized" }]);
    await app.controller.sync();
    await app.controller.sync();
    expect(app.children[0]?.stopped).toBe(true);
    expect(app.controller.state()).toEqual(state("off"));
    expect(app.time.pending()).toEqual([]);
  });

  it("keeps a running child through a failed fetch and retries with backoff", async () => {
    const app = setup([links(link(1)), { kind: "failed" }, { kind: "failed" }]);
    await app.controller.sync();
    app.children[0]?.events.state(report({ 1: "connected" }));
    await app.controller.sync();
    expect(app.children[0]?.stopped).toBe(false);
    expect(app.controller.state()).toEqual(state("connected", { 1: "connected" }));
    expect(app.time.pending()).toEqual([RETRY_MIN_MS]);
    await app.time.advance(RETRY_MIN_MS);
    expect(app.time.pending()).toEqual([RETRY_MIN_MS * 2]);
    expect(app.fetches()).toBe(3);
  });

  it("is offline when the first fetch fails, and backs off to the cap", async () => {
    const app = setup([]);
    await app.controller.sync();
    expect(app.controller.state()).toEqual(state("offline"));
    let delay = RETRY_MIN_MS;
    for (let i = 0; i < 10; i += 1) {
      expect(app.time.pending()).toEqual([delay]);
      await app.time.advance(delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    }
    expect(app.time.pending()).toEqual([RETRY_MAX_MS]);
    expect(app.children).toHaveLength(0);
  });

  it("asks for fresh credentials soon after a link goes offline, once per outage", async () => {
    const app = setup([links(link(1)), links(link(1, "b"))]);
    await app.controller.sync();
    app.children[0]?.events.state(report({ 1: "connected" }));
    expect(app.time.pending()).toEqual([(LINK_LIFETIME_MS * 2) / 3]);
    app.children[0]?.events.state(report({ 1: "offline" }));
    app.children[0]?.events.state(report({ 1: "offline" }));
    expect(app.time.pending()).toEqual([RETRY_MIN_MS]);
    await app.time.advance(RETRY_MIN_MS);
    expect(app.children[0]?.messages.at(-1)).toEqual({
      type: "reauth",
      links: [credential(link(1, "b"))],
    });
    expect(app.time.pending()).toEqual([refreshDelay([link(1, "b")], START + RETRY_MIN_MS)]);
    expect(app.controller.state()).toEqual(state("offline", { 1: "offline" }));
  });

  it("coalesces syncs: one during a fetch runs exactly one more after it", async () => {
    const app = setup([links(link(1)), links(link(1)), links(link(1))]);
    const first = app.controller.sync();
    const second = app.controller.sync();
    const third = app.controller.sync();
    await Promise.all([first, second, third]);
    expect(app.fetches()).toBe(2);
    expect(app.children).toHaveLength(1);
  });

  it("stops the child on sleep, ignores a fetch in flight, and syncs on wake", async () => {
    const app = setup([links(link(1)), links(link(2))]);
    await app.controller.sync();
    app.children[0]?.events.state(report({ 1: "connected" }));
    // A refresh is in flight when the lid closes.
    const syncing = app.controller.sync();
    app.controller.suspend();
    expect(app.children[0]?.stopped).toBe(true);
    expect(app.controller.state()).toEqual(state("offline", { 1: "offline" }));
    await syncing;
    expect(app.children).toHaveLength(1);
    expect(app.children[0]?.messages).toHaveLength(1);
    expect(app.time.pending()).toEqual([]);
    await app.controller.sync();
    expect(app.fetches()).toBe(2);

    app.results.push(links(link(1)));
    await app.controller.resume();
    expect(app.children).toHaveLength(2);
    expect(app.children[1]?.messages).toEqual([
      { type: "links", relay: RELAY, links: [credential(link(1))] },
    ]);
    expect(app.controller.state()).toEqual(state("connecting", { 1: "connecting" }));
  });

  it("respawns a child that ended on its own, after a pause", async () => {
    const app = setup([links(link(1)), links(link(1))]);
    await app.controller.sync();
    app.children[0]?.events.exit();
    expect(app.controller.state()).toEqual(state("offline", { 1: "offline" }));
    expect(app.time.pending()).toEqual([RETRY_MIN_MS]);
    await app.time.advance(RETRY_MIN_MS);
    expect(app.children).toHaveLength(2);
    // The old child's exit after a requested stop is not a crash.
    app.results.push({ kind: "unauthorized" });
    await app.controller.sync();
    app.children[1]?.events.exit();
    expect(app.controller.state()).toEqual(state("off"));
    expect(app.time.pending()).toEqual([]);
  });

  it("keeps a link another install took over down through sleep, a crash and every sync", async () => {
    const app = setup([links(link(1), link(2))]);
    await app.controller.sync();
    app.children[0]?.events.state(report({ 1: "connected", 2: "connected" }));
    app.children[0]?.events.state(report({ 1: "replaced", 2: "connected" }));
    expect(app.controller.state()).toEqual(state("connected", { 1: "replaced", 2: "connected" }));

    // Wake from sleep: the new child is never handed the replaced link.
    app.controller.suspend();
    expect(app.controller.state()).toEqual(state("offline", { 1: "replaced", 2: "offline" }));
    app.results.push(links(link(1, "b"), link(2, "b")));
    await app.controller.resume();
    expect(app.children[1]?.messages).toEqual([
      { type: "links", relay: RELAY, links: [credential(link(2, "b"))] },
    ]);
    // A crash, a respawn: the same.
    app.children[1]?.events.exit();
    app.results.push(links(link(1, "c"), link(2, "c")));
    await app.time.advance(RETRY_MIN_MS);
    expect(app.children[2]?.messages).toEqual([
      { type: "links", relay: RELAY, links: [credential(link(2, "c"))] },
    ]);
    // A sync from the window (which every reload makes) changes nothing either.
    app.results.push(links(link(1, "d"), link(2, "d")));
    await app.controller.sync();
    expect(app.children[2]?.messages.at(-1)).toEqual({
      type: "reauth",
      links: [credential(link(2, "d"))],
    });
    expect(app.controller.state().bots).toEqual({ "bot-1": "replaced", "bot-2": "connecting" });
  });

  it("holds no child when every link was taken over, until the bot is allowed here again", async () => {
    const app = setup([links(link(1))]);
    await app.controller.sync();
    app.children[0]?.events.state(report({ 1: "replaced" }));
    expect(app.children[0]?.stopped).toBe(true);
    expect(app.controller.state()).toEqual(state("replaced", { 1: "replaced" }));
    app.results.push(links(link(1, "b")));
    await app.controller.sync();
    expect(app.children).toHaveLength(1);
    expect(app.controller.state()).toEqual(state("replaced", { 1: "replaced" }));
    // Allowing the bot again mints a new link for it: that one is dialed.
    app.results.push(links(link(3, "a", 1)));
    await app.controller.sync();
    expect(app.children).toHaveLength(2);
    expect(app.children[1]?.messages).toEqual([
      { type: "links", relay: RELAY, links: [credential(link(3, "a", 1))] },
    ]);
    expect(app.controller.state()).toEqual(state("connecting", { 1: "connecting" }));
  });

  it("forgets a replaced link once the API stops naming it", async () => {
    const app = setup([links(link(1))]);
    await app.controller.sync();
    app.children[0]?.events.state(report({ 1: "replaced" }));
    // Revoked, so the API names no link; were it ever named again, it would be dialed.
    app.results.push(links(), links(link(1)));
    await app.controller.sync();
    expect(app.controller.state()).toEqual(state("off"));
    await app.controller.sync();
    expect(app.children).toHaveLength(2);
    expect(app.controller.state()).toEqual(state("connecting", { 1: "connecting" }));
  });

  it("ignores a report for a link it does not hold", async () => {
    const app = setup([links(link(1))]);
    await app.controller.sync();
    app.children[0]?.events.state(report({ 2: "replaced" }));
    expect(app.controller.state()).toEqual(state("connecting", { 1: "connecting" }));
  });

  it("stops for good when the app quits", async () => {
    const app = setup([links(link(1)), links(link(1))]);
    await app.controller.sync();
    app.controller.stop();
    expect(app.children[0]?.stopped).toBe(true);
    expect(app.controller.state()).toEqual(state("off"));
    await app.controller.sync();
    await app.controller.resume();
    expect(app.fetches()).toBe(1);
    expect(app.time.pending()).toEqual([]);
  });
});

describe("refreshDelay", () => {
  it("is two thirds of the remaining life, kept between a minute and twenty minutes", () => {
    expect(refreshDelay([link(1)], START)).toBe(20 * 60_000);
    expect(refreshDelay([{ ...link(1), exp: exp(15 * 60_000) }], START)).toBe(10 * 60_000);
    expect(
      refreshDelay(
        [
          { ...link(1), exp: exp(3 * 60_000) },
          { ...link(2), exp: exp(60 * 60_000) },
        ],
        START,
      ),
    ).toBe(2 * 60_000);
    // A Mac clock far off either way neither spins nor overshoots the relay's deadline.
    expect(refreshDelay([{ ...link(1), exp: exp(-60 * 60_000) }], START)).toBe(60_000);
    expect(refreshDelay([{ ...link(1), exp: exp(24 * 60 * 60_000) }], START)).toBe(20 * 60_000);
  });
});

describe("parseChildState", () => {
  it("accepts each link's status by link id, and nothing else", () => {
    for (const status of ["connecting", "connected", "offline", "replaced"]) {
      expect(parseChildState({ type: "state", links: { [idOf(1)]: status } })).toEqual(
        new Map([[idOf(1), status]]),
      );
    }
    expect(parseChildState({ type: "state", links: {} })).toEqual(new Map());
    for (const raw of [
      null,
      "connected",
      { type: "state", status: "connected" },
      { type: "state", links: { [idOf(1)]: "off" } },
      { type: "state", links: { "not-a-link": "connected" } },
      { type: "state", links: [] },
      { type: "log", links: { [idOf(1)]: "connected" } },
      { type: "state" },
    ]) {
      expect(parseChildState(raw)).toBeNull();
    }
  });
});

describe("combinedStatus", () => {
  it("is the best of the statuses: connected, then connecting, offline, replaced", () => {
    expect(combinedStatus(["replaced", "offline", "connected"])).toBe("connected");
    expect(combinedStatus(["replaced", "connecting", "offline"])).toBe("connecting");
    expect(combinedStatus(["replaced", "offline"])).toBe("offline");
    expect(combinedStatus(["replaced"])).toBe("replaced");
    expect(combinedStatus([])).toBeNull();
  });
});
