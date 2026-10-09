import type { Duplex } from "node:stream";
import { duplexPair } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { relayDesktopPasswordFor, relaySandboxPasswordFor } from "./auth.js";
import type { Limits } from "./limits.js";
import { DEFAULT_LIMITS } from "./limits.js";
import type { Frame, LinkStream } from "./link.js";
import { createFrameReader, encodeFrame, FRAME } from "./link.js";
import type { Relay } from "./relay.js";
import { createRelay, seenAddress } from "./relay.js";
import { encodeAddress } from "./socks.js";

const SECRET = "fake-egress-secret-for-tests-0123456789";
const LINK = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const EXP = 1_800_000_000;
const ADDRESS = encodeAddress({ atyp: 3, host: "example.com", port: 443 });
const linkId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A wall clock that reads `at` now and runs on in real time. */
function clockFrom(at: number): () => number {
  const started = performance.now();
  return () => at + (performance.now() - started);
}

function startRelay(options: { limits?: Partial<Limits>; clock?: () => number } = {}): Relay {
  const relay = createRelay({
    secret: SECRET,
    limits: { ...DEFAULT_LIMITS, ...options.limits },
    now: () => performance.now(),
    clock: options.clock ?? clockFrom((EXP - 600) * 1000),
  });
  cleanups.push(() => relay.close());
  return relay;
}

interface Desktop {
  side: Duplex;
  frames: Frame[];
  proven: number;
  closed: boolean;
  /** Whether it answers PING, as a live desktop does. */
  answers: boolean;
  send(type: number, stream: number, payload?: Buffer): void;
}

const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));

const hello = (
  link = LINK,
  exp = EXP,
  password = relayDesktopPasswordFor(SECRET, link, exp),
): Buffer => encodeFrame(FRAME.HELLO, 0, json({ v: 1, link, exp, password }));

/**
 * A desktop's connection, handed to the relay; `first` is what it sends with
 * its handshake, and `source` the address it came from.
 */
function connect(
  relay: Relay,
  first: Buffer = hello(),
  early: Buffer = Buffer.alloc(0),
  source?: string,
): Desktop {
  const [near, far] = duplexPair();
  near.on("error", () => near.destroy());
  far.on("error", () => {});
  // A socket pair's ends close together, as a TCP connection's do.
  near.once("close", () => far.destroy());
  far.once("close", () => near.destroy());
  cleanups.push(() => far.destroy());
  const reader = createFrameReader();
  const desktop: Desktop = {
    side: far,
    frames: [],
    proven: 0,
    closed: false,
    answers: false,
    send: (type, stream, payload) => far.write(encodeFrame(type, stream, payload)),
  };
  far.on("data", (chunk: Buffer) => {
    reader.push(chunk);
    for (let frame = reader.next(); frame; frame = reader.next()) {
      desktop.frames.push(frame);
      if (frame.type === FRAME.PING && desktop.answers) desktop.send(FRAME.PONG, 0, frame.payload);
    }
  });
  // As the desktop does once the relay has said GOAWAY and ended its side.
  far.once("end", () => far.end());
  far.once("close", () => {
    desktop.closed = true;
  });
  relay.accept(
    near,
    early,
    () => {
      desktop.proven += 1;
    },
    source,
  );
  if (first.length > 0) far.write(first);
  return desktop;
}

function frameWhere(desktop: Desktop, match: (frame: Frame) => boolean): Promise<Frame> {
  return vi.waitFor(() => {
    const found = desktop.frames.find(match);
    if (!found) throw new Error("no such frame yet");
    return found;
  });
}

const welcomed = (desktop: Desktop): Promise<Frame> =>
  frameWhere(desktop, (f) => f.type === FRAME.WELCOME);

/** Opens a stream through the relay and has whichever desktop got the OPEN answer it. */
async function openOn(relay: Relay, desktop: Desktop, link = LINK): Promise<LinkStream> {
  const seen = new Set(desktop.frames);
  const pending = relay.open(link, ADDRESS, new AbortController().signal);
  const open = await frameWhere(desktop, (f) => f.type === FRAME.OPEN && !seen.has(f));
  desktop.send(FRAME.OPENED, open.stream);
  const stream = await pending;
  if (typeof stream === "number") throw new Error(`refused ${stream}`);
  return stream;
}

describe("relay HELLO", () => {
  it("welcomes a desktop with a current credential and routes its link's streams to it", async () => {
    const relay = startRelay();
    const desktop = connect(relay);
    const welcome = await welcomed(desktop);
    expect(desktop.frames[0]).toBe(welcome);
    expect(welcome.stream).toBe(0);
    expect(JSON.parse(welcome.payload.toString())).toEqual({
      v: 1,
      maxStreams: 64,
      window: 65_536,
    });
    expect(desktop.proven).toBe(1);
    await openOn(relay, desktop);
    expect(await relay.open(OTHER, ADDRESS, new AbortController().signal)).toBe(3);
  });

  it("takes a HELLO that came with the handshake, split, or with frames behind it", async () => {
    const relay = startRelay();
    const early = connect(relay, Buffer.alloc(0), hello());
    await welcomed(early);
    const bytes = Buffer.concat([hello(OTHER), encodeFrame(FRAME.PING, 0, Buffer.alloc(8, 1))]);
    const split = connect(relay, bytes.subarray(0, 9));
    await pause(10);
    expect(split.frames).toEqual([]);
    split.side.write(bytes.subarray(9));
    await frameWhere(split, (f) => f.type === FRAME.PONG);
    expect(split.frames.map((f) => f.type)).toEqual([FRAME.WELCOME, FRAME.PONG]);
  });

  it("closes a connection whose first frame is not a genuine, current HELLO", async () => {
    const relay = startRelay({ clock: clockFrom(EXP * 1000) });
    const later = EXP + 60;
    const cases: Buffer[] = [
      hello(LINK, EXP),
      hello(LINK, later, relayDesktopPasswordFor(SECRET, OTHER, later)),
      hello(LINK, later, relayDesktopPasswordFor("another-secret", LINK, later)),
      hello(LINK, later, relaySandboxPasswordFor(SECRET, LINK)),
      hello(LINK, later + 1, relayDesktopPasswordFor(SECRET, LINK, later)),
      encodeFrame(
        FRAME.HELLO,
        0,
        json({
          v: 2,
          link: LINK,
          exp: later,
          password: relayDesktopPasswordFor(SECRET, LINK, later),
        }),
      ),
      encodeFrame(FRAME.HELLO, 0, Buffer.from("not json")),
      encodeFrame(FRAME.HELLO, 1, json({ v: 1, link: LINK, exp: later })),
      encodeFrame(FRAME.PING, 0, Buffer.alloc(8)),
      Buffer.alloc(16, 0xff),
    ];
    for (const first of cases) {
      const desktop = connect(relay, first);
      await vi.waitFor(() => expect(desktop.closed, first.toString("hex")).toBe(true));
      expect(desktop.proven).toBe(0);
      expect(desktop.frames).toEqual([]);
    }
    expect(await relay.open(LINK, ADDRESS, new AbortController().signal)).toBe(3);
    const good = connect(relay, hello(LINK, later));
    await welcomed(good);
  });

  it("caps live links, but a replacement takes its predecessor's place", async () => {
    const relay = startRelay({ limits: { links: 1 } });
    await welcomed(connect(relay));
    const other = connect(relay, hello(OTHER));
    await vi.waitFor(() => expect(other.closed).toBe(true));
    expect(other.proven).toBe(0);
    await welcomed(connect(relay));
  });

  it("lets one source take only its share of the links, so another owner still gets in", async () => {
    const relay = startRelay();
    const attempts = Array.from({ length: DEFAULT_LIMITS.links + 1 }, (_, i) =>
      connect(relay, hello(linkId(i + 100)), Buffer.alloc(0), "198.51.100.7"),
    );
    await vi.waitFor(() => expect(attempts.every((d) => d.proven > 0 || d.closed)).toBe(true));
    expect(attempts.filter((d) => d.proven > 0)).toHaveLength(DEFAULT_LIMITS.linksPerSource);
    const owner = connect(relay, hello(LINK), Buffer.alloc(0), "203.0.113.9");
    await welcomed(owner);
    await openOn(relay, owner);
  });

  it("holds a source to its share, replacements included, until one of its links closes", async () => {
    const relay = startRelay({ limits: { linksPerSource: 2 } });
    const home = "198.51.100.7";
    const first = connect(relay, hello(LINK), Buffer.alloc(0), home);
    await welcomed(first);
    await welcomed(connect(relay, hello(OTHER), Buffer.alloc(0), home));
    const third = connect(relay, hello(linkId(3)), Buffer.alloc(0), home);
    const replacement = connect(relay, hello(LINK), Buffer.alloc(0), home);
    await vi.waitFor(() => expect(third.closed && replacement.closed).toBe(true));
    expect(third.proven + replacement.proven).toBe(0);
    await openOn(relay, first);
    // A household on another address is not held to this one's share.
    await welcomed(connect(relay, hello(linkId(3)), Buffer.alloc(0), "203.0.113.9"));
    first.side.destroy();
    await vi.waitFor(() => expect(first.closed).toBe(true));
    await welcomed(connect(relay, hello(LINK), Buffer.alloc(0), home));
  });
});

describe("relay links", () => {
  it("replaces a link's connection with a newer one, telling the old one why", async () => {
    const relay = startRelay();
    const old = connect(relay);
    await welcomed(old);
    const stream = await openOn(relay, old);
    const [client, browser] = duplexPair();
    browser.on("error", () => {});
    client.once("close", () => browser.destroy());
    const cut = new Promise((resolve) => browser.once("close", resolve));
    stream.attach(client, Buffer.alloc(0));

    const newer = connect(relay);
    await welcomed(newer);
    const goaway = await frameWhere(old, (f) => f.type === FRAME.GOAWAY);
    expect(goaway.payload).toEqual(Buffer.from([1]));
    await cut;
    await vi.waitFor(() => expect(old.closed).toBe(true));
    // The old connection's close leaves its successor in place.
    await openOn(relay, newer);
    expect(old.frames.filter((f) => f.type === FRAME.OPEN)).toHaveLength(1);
  });

  it("ends a link at its expiry with GOAWAY 2", async () => {
    const relay = startRelay({ clock: clockFrom(EXP * 1000 - 100) });
    const desktop = connect(relay);
    await welcomed(desktop);
    const goaway = await frameWhere(desktop, (f) => f.type === FRAME.GOAWAY);
    expect(goaway.payload).toEqual(Buffer.from([2]));
    await vi.waitFor(() => expect(desktop.closed).toBe(true));
    expect(await relay.open(LINK, ADDRESS, new AbortController().signal)).toBe(3);
  });

  it("extends a link's deadline on a genuine REAUTH, without dropping its streams", async () => {
    const relay = startRelay({ clock: clockFrom(EXP * 1000 - 100) });
    const desktop = connect(relay);
    await welcomed(desktop);
    const stream = await openOn(relay, desktop);
    const [client, browser] = duplexPair();
    stream.attach(client, Buffer.alloc(0));
    const later = EXP + 1_800;
    desktop.send(
      FRAME.REAUTH,
      0,
      json({ exp: later, password: relayDesktopPasswordFor(SECRET, LINK, later) }),
    );
    await pause(250);
    expect(desktop.frames.some((f) => f.type === FRAME.GOAWAY)).toBe(false);
    expect(desktop.closed).toBe(false);
    browser.write("still open");
    const data = await frameWhere(desktop, (f) => f.type === FRAME.DATA);
    expect(data.payload.toString()).toBe("still open");
  });

  it("ignores a REAUTH that does not verify", async () => {
    const relay = startRelay({ clock: clockFrom(EXP * 1000 - 100) });
    const desktop = connect(relay);
    await welcomed(desktop);
    const later = EXP + 1_800;
    for (const body of [
      { exp: later, password: relayDesktopPasswordFor(SECRET, OTHER, later) },
      { exp: later, password: relaySandboxPasswordFor(SECRET, LINK) },
      { exp: later + 1, password: relayDesktopPasswordFor(SECRET, LINK, later) },
      { exp: String(later), password: relayDesktopPasswordFor(SECRET, LINK, later) },
    ]) {
      desktop.send(FRAME.REAUTH, 0, json(body));
    }
    desktop.send(FRAME.REAUTH, 0, Buffer.from("not json"));
    const goaway = await frameWhere(desktop, (f) => f.type === FRAME.GOAWAY);
    expect(goaway.payload).toEqual(Buffer.from([2]));
  });

  it("pings each link, and drops one that stays silent", async () => {
    const relay = startRelay({ limits: { linkPingMs: 20, linkSilenceMs: 100 } });
    const silent = connect(relay);
    const answering = connect(relay, hello(OTHER));
    answering.answers = true;
    await welcomed(silent);
    const ping = await frameWhere(silent, (f) => f.type === FRAME.PING);
    expect(ping.payload).toHaveLength(8);
    await vi.waitFor(() => expect(silent.closed).toBe(true));
    await pause(150);
    expect(answering.closed).toBe(false);
    expect(await relay.open(LINK, ADDRESS, new AbortController().signal)).toBe(3);
  });

  it("sends every link GOAWAY 3 on close and takes no more", async () => {
    const relay = startRelay();
    const desktops = [connect(relay), connect(relay, hello(OTHER))];
    for (const desktop of desktops) await welcomed(desktop);
    relay.close();
    for (const desktop of desktops) {
      const goaway = await frameWhere(desktop, (f) => f.type === FRAME.GOAWAY);
      expect(goaway.payload).toEqual(Buffer.from([3]));
    }
    const late = connect(relay);
    await vi.waitFor(() => expect(late.closed).toBe(true));
    expect(late.proven).toBe(0);
  });
});

describe("seenAddress", () => {
  it("unwraps IPv4-mapped peers and refuses anything that is not an address", () => {
    expect(seenAddress("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(seenAddress("203.0.113.7")).toBe("203.0.113.7");
    expect(seenAddress("2001:db8::1")).toBe("2001:db8::1");
    expect(seenAddress("")).toBeNull();
    expect(seenAddress("not an address")).toBeNull();
  });
});
