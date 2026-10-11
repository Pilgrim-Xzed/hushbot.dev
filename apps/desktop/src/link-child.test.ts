import { execFileSync } from "node:child_process";
import { createHash, createHmac, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo, Server, Socket } from "node:net";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { createServer as createTlsServer } from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { LinkChildOptions } from "./link-child.js";
import { createLinkChild } from "./link-child.js";
import type { ChildStatus } from "./link-controller.js";
import { combinedStatus } from "./link-controller.js";
import { MAX_LOOKUPS_PER_LINK } from "./link-limits.js";
import type { Frame } from "./link-protocol.js";
import {
  createFrameReader,
  encodeFrame,
  encodeNameDestination,
  FRAME,
  REFUSE,
  RELAY_ALPN,
} from "./link-protocol.js";

/** The relay's secret in the shared vectors; the real one never reaches a Mac. */
const SECRET = "test-egress-secret";
const LINK_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000002";

/** What the relay recomputes for a HELLO (apps/adapters issues it the same way). */
const desktopPassword = (link: string, exp: number) =>
  createHmac("sha256", SECRET).update(`hush-relay-desktop-v1:${link}:${exp}`).digest("hex");
const sandboxPassword = (link: string) =>
  createHmac("sha256", SECRET).update(`hush-relay-sandbox-v1:${link}`).digest("hex");

describe("credential vectors", () => {
  it("are the HMACs the API issues and the relay checks; the Mac only carries them", () => {
    expect(sandboxPassword(LINK_ID)).toBe(
      "3a8e4baf330a77655df3d91ea217bc3c343ca15a6f8769f75a7010802e8ff27c",
    );
    expect(desktopPassword(LINK_ID, 1_800_000_000)).toBe(
      "cae751b5017b14cfb161c77ee8aa02033be7a944bfcf73a1b56299aec63a126f",
    );
  });
});

function hasOpenssl(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function until(predicate: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Connection = { socket: TLSSocket; frames: Frame[]; closed: boolean };

describe.skipIf(!hasOpenssl())("link child against a relay on loopback", () => {
  let dir = "";
  let cert = "";
  let key = "";
  let fingerprint = "";
  const servers: Server[] = [];
  const sockets: Socket[] = [];
  const children: { handle(raw: unknown): void }[] = [];

  beforeAll(() => {
    // A throwaway certificate, made for this run and deleted after it.
    dir = mkdtempSync(join(tmpdir(), "hush-link-"));
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256"],
        ...["-pkeyopt", "ec_param_enc:named_curve", "-nodes", "-days", "1"],
        ...["-subj", "/CN=relay.test", "-keyout", join(dir, "key.pem")],
        ...["-out", join(dir, "cert.pem")],
      ],
      { stdio: "ignore" },
    );
    cert = readFileSync(join(dir, "cert.pem"), "utf8");
    key = readFileSync(join(dir, "key.pem"), "utf8");
    fingerprint = createHash("sha256").update(new X509Certificate(cert).raw).digest("hex");
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    for (const child of children.splice(0)) child.handle({ type: "stop" });
    for (const socket of sockets.splice(0)) socket.destroy();
    for (const server of servers.splice(0)) server.close();
  });

  /**
   * A relay that checks HELLO the way apps/egress does (the first frame, the
   * HMAC, an unexpired deadline) and welcomes the link; the test drives the rest.
   */
  async function relay(welcome = true, extra: Record<string, unknown> = {}) {
    const connections: Connection[] = [];
    const server = createTlsServer(
      { cert, key, ALPNProtocols: [RELAY_ALPN], minVersion: "TLSv1.3" },
      (socket) => {
        socket.on("error", () => {});
        sockets.push(socket);
        const connection: Connection = { socket, frames: [], closed: false };
        connections.push(connection);
        socket.on("close", () => {
          connection.closed = true;
        });
        const read = createFrameReader();
        socket.on("data", (chunk: Buffer) => {
          for (const frame of read(chunk) ?? []) {
            if (connection.frames.length === 0) {
              const hello = JSON.parse(frame.payload.toString()) as Record<string, unknown>;
              const valid =
                frame.type === FRAME.HELLO &&
                frame.stream === 0 &&
                hello.v === 1 &&
                typeof hello.link === "string" &&
                typeof hello.exp === "number" &&
                hello.exp > Date.now() / 1000 &&
                hello.password === desktopPassword(hello.link, hello.exp);
              if (!valid) socket.destroy();
              else if (welcome) {
                const body = JSON.stringify({ v: 1, maxStreams: 64, window: 65_536, ...extra });
                socket.write(encodeFrame(FRAME.WELCOME, 0, Buffer.from(body)));
              }
            }
            connection.frames.push(frame);
          }
        });
      },
    );
    let attempts = 0;
    server.on("connection", () => {
      attempts += 1;
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    return {
      connections,
      /** TCP connections, handshaken or not. */
      attempts: () => attempts,
      address: { host: "127.0.0.1", port, fingerprint },
      send: (connection: Connection | undefined, frame: Buffer) => connection?.socket.write(frame),
    };
  }

  function credential(link = LINK_ID, lifetime = 1800) {
    const exp = Math.floor(Date.now() / 1000) + lifetime;
    return { link, exp, password: desktopPassword(link, exp) };
  }

  function start(options: Partial<LinkChildOptions> = {}) {
    /** Every status the links had together, as the panel would show it. */
    const states: ChildStatus[] = [];
    const reports: Record<string, ChildStatus>[] = [];
    let exited = false;
    const child = createLinkChild({
      post: (message) => {
        reports.push(message.links);
        const status = combinedStatus(Object.values(message.links));
        if (status && status !== states.at(-1)) states.push(status);
      },
      exit: () => {
        exited = true;
      },
      timing: { retryMinMs: 20, retryMaxMs: 40 },
      ...options,
    });
    children.push(child);
    return { child, states, reports, exited: () => exited };
  }

  const framesOf = (connection: Connection | undefined, type: number) =>
    (connection?.frames ?? []).filter((frame) => frame.type === type);

  it("pins the relay's certificate before a byte is sent, and keeps trying", async () => {
    const fake = await relay();
    const { child, states } = start();
    const link = credential();
    child.handle({
      type: "links",
      relay: { ...fake.address, fingerprint: "00".repeat(32) },
      links: [link],
    });
    await until(() => fake.attempts() >= 3);
    await sleep(30);
    for (const connection of fake.connections) expect(connection.frames).toEqual([]);
    expect(states).toEqual(["connecting", "offline"]);
    // The same relay under its real fingerprint gets the HELLO at once.
    child.handle({ type: "links", relay: fake.address, links: [link] });
    await until(() => states.at(-1) === "connected");
    expect(fake.connections.filter((c) => c.frames.length > 0)).toHaveLength(1);
  });

  it("says HELLO with the credentials and is connected once welcomed", async () => {
    const fake = await relay();
    const { child, states } = start();
    const link = credential();
    child.handle({ type: "links", relay: fake.address, links: [link] });
    await until(() => states.includes("connected"));
    expect(states).toEqual(["connecting", "connected"]);
    const [hello] = fake.connections[0]?.frames ?? [];
    expect(hello?.type).toBe(FRAME.HELLO);
    expect(JSON.parse(hello?.payload.toString() ?? "")).toEqual({ v: 1, ...link });
  });

  it("dials a stream the relay opens and pumps bytes both ways", async () => {
    const site = createServer({ allowHalfOpen: true }, (socket) => {
      socket.on("error", () => {});
      socket.pipe(socket);
    });
    servers.push(site);
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    const sitePort = (site.address() as AddressInfo).port;
    const fake = await relay();
    const { child, states } = start({
      // The site is on loopback, which the real policy refuses; the name resolves only here.
      policy: { allowsPort: () => true, allowsAddress: () => true },
      lookup: async (name) => (name === "site.test" ? ["127.0.0.1"] : []),
    });
    child.handle({ type: "links", relay: fake.address, links: [credential()] });
    await until(() => states.includes("connected"));
    const connection = fake.connections[0];
    fake.send(connection, encodeFrame(FRAME.OPEN, 1, encodeNameDestination("site.test", sitePort)));
    await until(() => framesOf(connection, FRAME.OPENED).length === 1);
    fake.send(connection, encodeFrame(FRAME.DATA, 1, Buffer.from("hello through the Mac")));
    await until(() => framesOf(connection, FRAME.DATA).length > 0);
    expect(Buffer.concat(framesOf(connection, FRAME.DATA).map((f) => f.payload)).toString()).toBe(
      "hello through the Mac",
    );
    fake.send(connection, encodeFrame(FRAME.CLOSE, 1));
    await until(() => framesOf(connection, FRAME.CLOSE).length === 1);
    expect(framesOf(connection, FRAME.CLOSE)[0]?.stream).toBe(1);
  });

  it("refuses loopback, LAN and other ports with the real policy, before connecting", async () => {
    const fake = await relay();
    const { child, states } = start();
    child.handle({ type: "links", relay: fake.address, links: [credential()] });
    await until(() => states.includes("connected"));
    const connection = fake.connections[0];
    const destinations: [Buffer, number][] = [
      [Buffer.from("017f00000101bb", "hex"), REFUSE.RULESET], // 127.0.0.1:443
      [Buffer.from("01c0a801010050", "hex"), REFUSE.RULESET], // 192.168.1.1:80
      [Buffer.from("01a9fea9fe0050", "hex"), REFUSE.RULESET], // 169.254.169.254:80
      [Buffer.from(`04${"00000000000000000000ffffc0a80101"}01bb`, "hex"), REFUSE.RULESET],
      [Buffer.from("015db8d8220016", "hex"), REFUSE.RULESET], // 93.184.216.34:22
      // Names only the LAN knows are never asked, and read as names that do not exist.
      [encodeNameDestination("localhost", 443), REFUSE.HOST],
      [encodeNameDestination("saids-macbook-pro.local", 443), REFUSE.HOST],
      [encodeNameDestination("nas", 80), REFUSE.HOST],
    ];
    destinations.forEach(([destination], i) => {
      fake.send(connection, encodeFrame(FRAME.OPEN, i * 2 + 1, destination));
    });
    await until(() => framesOf(connection, FRAME.REFUSED).length === destinations.length);
    for (const frame of framesOf(connection, FRAME.REFUSED)) {
      const [, code] = destinations[(frame.stream - 1) / 2] ?? [];
      expect([...frame.payload], String(frame.stream)).toEqual([code]);
    }
    expect(framesOf(connection, FRAME.OPENED)).toEqual([]);
  });

  it("refuses this Mac's public address once the relay says what it saw", async () => {
    // The owner's router answers on its WAN address; a name may point there too.
    const wan = "93.184.216.34";
    const fake = await relay(true, { seen: wan });
    const asked: string[] = [];
    const { child, states } = start({
      lookup: async (name) => {
        asked.push(name);
        return name === "router.example" ? [wan] : [];
      },
    });
    child.handle({ type: "links", relay: fake.address, links: [credential()] });
    await until(() => states.includes("connected"));
    const connection = fake.connections[0];
    fake.send(connection, encodeFrame(FRAME.OPEN, 1, Buffer.from("015db8d82201bb", "hex")));
    fake.send(connection, encodeFrame(FRAME.OPEN, 3, encodeNameDestination("router.example", 80)));
    await until(() => framesOf(connection, FRAME.REFUSED).length === 2);
    expect(
      framesOf(connection, FRAME.REFUSED).map((frame) => [frame.stream, ...frame.payload]),
    ).toEqual([
      [1, REFUSE.RULESET],
      [3, REFUSE.HOST],
    ]);
    expect(asked).toEqual(["router.example"]);
  });

  it("runs only a few of a link's name lookups at once", async () => {
    const fake = await relay();
    let lookups = 0;
    const { child, states } = start({
      policy: { allowsPort: () => true, allowsAddress: () => true },
      // Every lookup hangs, as getaddrinfo does against a resolver that never answers.
      lookup: () => {
        lookups += 1;
        return new Promise(() => {});
      },
    });
    child.handle({ type: "links", relay: fake.address, links: [credential()] });
    await until(() => states.includes("connected"));
    const connection = fake.connections[0];
    for (let id = 1; id <= 10; id += 1) {
      fake.send(connection, encodeFrame(FRAME.OPEN, id, encodeNameDestination(`n${id}.test`, 443)));
    }
    await until(() => lookups === MAX_LOOKUPS_PER_LINK);
    await sleep(50);
    expect(lookups).toBe(MAX_LOOKUPS_PER_LINK);
    expect(MAX_LOOKUPS_PER_LINK).toBe(4);
  });

  it("caps new streams at 60 at once and 64 in all", async () => {
    const fake = await relay();
    const { child, states } = start({
      policy: { allowsPort: () => true, allowsAddress: () => true },
      // Every dial hangs, so each stream stays held.
      lookup: () => new Promise(() => {}),
    });
    child.handle({ type: "links", relay: fake.address, links: [credential()] });
    await until(() => states.includes("connected"));
    const connection = fake.connections[0];
    const open = (id: number) =>
      fake.send(connection, encodeFrame(FRAME.OPEN, id, encodeNameDestination("slow.test", 443)));
    for (let id = 1; id <= 61; id += 1) open(id);
    await until(() => framesOf(connection, FRAME.REFUSED).length === 1);
    expect(framesOf(connection, FRAME.REFUSED)[0]?.stream).toBe(61);
    // Enough new-stream credit comes back for six more; the cap admits four.
    await sleep(300);
    for (let id = 62; id <= 67; id += 1) open(id);
    await until(() => framesOf(connection, FRAME.REFUSED).length === 3);
    expect(framesOf(connection, FRAME.REFUSED).map((frame) => frame.stream)).toEqual([61, 66, 67]);
  });

  it("answers PING, pings on its own, and drops a silent link to reconnect", async () => {
    const fake = await relay();
    const { child, states } = start({
      timing: { retryMinMs: 20, retryMaxMs: 40, pingMs: 30, silenceMs: 200 },
    });
    child.handle({ type: "links", relay: fake.address, links: [credential()] });
    await until(() => states.includes("connected"));
    const first = fake.connections[0];
    const probe = Buffer.from("0102030405060708", "hex");
    fake.send(first, encodeFrame(FRAME.PING, 0, probe));
    await until(() => framesOf(first, FRAME.PONG).length === 1);
    expect(framesOf(first, FRAME.PONG)[0]?.payload).toEqual(probe);
    await until(() => framesOf(first, FRAME.PING).length >= 2);
    // The relay says nothing more: the link is dropped and made again.
    await until(() => first?.closed === true && fake.connections.length >= 2);
    await until(() => states.length === 4);
    expect(framesOf(fake.connections[1], FRAME.HELLO)).toHaveLength(1);
    expect(states).toEqual(["connecting", "connected", "connecting", "connected"]);
  });

  it("reconnects after the relay expires or restarts a link, and stays down once replaced", async () => {
    const fake = await relay();
    const { child, states } = start();
    child.handle({ type: "links", relay: fake.address, links: [credential()] });
    await until(() => states.includes("connected"));
    fake.send(fake.connections[0], encodeFrame(FRAME.GOAWAY, 0, Buffer.from([2])));
    await until(() => fake.connections.length === 2 && states.at(-1) === "connected");
    fake.send(fake.connections[1], encodeFrame(FRAME.GOAWAY, 0, Buffer.from([1])));
    await until(() => states.at(-1) === "replaced");
    await sleep(150);
    expect(fake.connections).toHaveLength(2);
  });

  it("reports each link's status by its id", async () => {
    const fake = await relay();
    const { child, reports } = start();
    child.handle({
      type: "links",
      relay: fake.address,
      links: [credential(LINK_ID), credential(OTHER_ID)],
    });
    await until(() => fake.connections.filter((c) => c.frames.length > 0).length === 2);
    await until(
      () => reports.at(-1)?.[LINK_ID] === "connected" && reports.at(-1)?.[OTHER_ID] === "connected",
    );
    const helloOf = (connection: Connection) =>
      JSON.parse(connection.frames[0]?.payload.toString() ?? "{}").link as string;
    const other = fake.connections.find((connection) => helloOf(connection) === OTHER_ID);
    fake.send(other, encodeFrame(FRAME.GOAWAY, 0, Buffer.from([1])));
    await until(() => reports.at(-1)?.[OTHER_ID] === "replaced");
    expect(reports.at(-1)).toEqual({ [LINK_ID]: "connected", [OTHER_ID]: "replaced" });
    expect(reports[0]).toEqual({ [LINK_ID]: "connecting", [OTHER_ID]: "connecting" });
  });

  it("renews a live link with REAUTH instead of reconnecting", async () => {
    const fake = await relay();
    const { child, states } = start();
    child.handle({ type: "links", relay: fake.address, links: [credential(LINK_ID, 600)] });
    await until(() => states.includes("connected"));
    const renewed = credential(LINK_ID, 1800);
    child.handle({ type: "reauth", links: [renewed] });
    const connection = fake.connections[0];
    await until(() => framesOf(connection, FRAME.REAUTH).length === 1);
    expect(JSON.parse(framesOf(connection, FRAME.REAUTH)[0]?.payload.toString() ?? "")).toEqual({
      exp: renewed.exp,
      password: renewed.password,
    });
    // The same credentials again change nothing.
    child.handle({ type: "links", relay: fake.address, links: [renewed] });
    await sleep(30);
    expect(framesOf(connection, FRAME.REAUTH)).toHaveLength(1);
    expect(fake.connections).toHaveLength(1);
  });

  it("closes a link main no longer names, and everything on stop", async () => {
    const fake = await relay();
    const { child, states, exited } = start();
    child.handle({
      type: "links",
      relay: fake.address,
      links: [credential(LINK_ID), credential(OTHER_ID)],
    });
    await until(() => fake.connections.filter((c) => c.frames.length > 0).length === 2);
    await until(() => states.at(-1) === "connected");
    const helloOf = (connection: Connection) =>
      JSON.parse(connection.frames[0]?.payload.toString() ?? "{}").link as string;
    const other = fake.connections.find((connection) => helloOf(connection) === OTHER_ID);
    const kept = fake.connections.find((connection) => helloOf(connection) === LINK_ID);
    child.handle({ type: "links", relay: fake.address, links: [credential(LINK_ID)] });
    await until(() => other?.closed === true);
    expect(kept?.closed).toBe(false);
    child.handle({ type: "stop" });
    await until(() => kept?.closed === true && exited());
    // Messages after stop are ignored; nothing reconnects.
    child.handle({ type: "links", relay: fake.address, links: [credential(LINK_ID)] });
    await sleep(60);
    expect(fake.connections).toHaveLength(2);
  });

  it("ignores malformed messages", async () => {
    const fake = await relay();
    const { child, states } = start();
    for (const raw of [
      null,
      "links",
      { type: "links", relay: fake.address, links: [] },
      { type: "links", relay: { ...fake.address, fingerprint: "nope" }, links: [credential()] },
      { type: "links", relay: fake.address, links: [{ ...credential(), password: "x" }] },
      { type: "connect", relay: fake.address, links: [credential()] },
    ]) {
      child.handle(raw);
    }
    await sleep(60);
    expect(fake.connections).toEqual([]);
    expect(states).toEqual([]);
  });
});
