import { execFileSync, spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo, Server, Socket } from "node:net";
import { connect, createServer, isIPv4 } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { connect as tlsConnect } from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { egressPasswordFor, relayDesktopPasswordFor, relaySandboxPasswordFor } from "./auth.js";
import type { Limits } from "./limits.js";
import { DEFAULT_LIMITS } from "./limits.js";
import type { Frame } from "./link.js";
import { createFrameReader, encodeFrame, FRAME, MAX_PAYLOAD } from "./link.js";
import type { DestinationPolicy } from "./policy.js";
import { createDestinationPolicy, ipv6Bytes, isPrivateAddress } from "./policy.js";
import type { Lookup } from "./resolve.js";
import type { EgressServer, EgressServerOptions } from "./server.js";
import { createEgressServer } from "./server.js";
import type { Reader } from "./socks.js";
import { createReader } from "./socks.js";
import type { TlsMaterial } from "./tls.js";
import { ALPN, createTlsMaterial, loadTlsMaterial, RELAY_ALPN } from "./tls.js";

// TLS suites need a throwaway certificate, made here at test time and never committed.
const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;

const SECRET = "fake-egress-secret-for-tests-0123456789";
const MACHINE = "machine-1";

interface Pem {
  certPath: string;
  keyPath: string;
  cert: string;
  key: string;
}

let dir = "";
let pem: Pem;
let other: Pem;
let material: TlsMaterial;

function generate(name: string): Pem {
  const certPath = join(dir, `${name}-cert.pem`);
  const keyPath = join(dir, `${name}-key.pem`);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      // LibreSSL otherwise writes explicit curve parameters, which TLS refuses.
      "-pkeyopt",
      "ec_param_enc:named_curve",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=test",
      "-keyout",
      keyPath,
      "-out",
      certPath,
    ],
    { stdio: "ignore" },
  );
  return {
    certPath,
    keyPath,
    cert: readFileSync(certPath, "utf8"),
    key: readFileSync(keyPath, "utf8"),
  };
}

beforeAll(() => {
  if (!hasOpenssl) return;
  dir = mkdtempSync(join(tmpdir(), "hush-egress-test-"));
  pem = generate("server");
  other = generate("other");
  material = createTlsMaterial(pem.cert, pem.key);
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A loopback site that echoes and honours half-close. */
async function startSite(): Promise<number> {
  const site: Server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => {});
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => site.close());
  return (site.address() as AddressInfo).port;
}

/** A loopback port with nothing listening. */
async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** The real address rules plus 127.0.0.1, for the echo site; only the given ports. */
function loopbackPolicy(ports: number[]): DestinationPolicy {
  return {
    allowsPort: (port) => ports.includes(port),
    allowsAddress: (ip) => ip === "127.0.0.1" || !isPrivateAddress(ip),
  };
}

interface Proxy {
  port: number;
  server: EgressServer;
}

async function startProxy(
  options: Partial<Omit<EgressServerOptions, "limits">> & { limits?: Partial<Limits> } = {},
): Promise<Proxy> {
  const server = createEgressServer({
    secret: SECRET,
    secureContext: material.secureContext,
    policy:
      options.policy ?? createDestinationPolicy({ ports: new Set([80, 443]), publicIp: null }),
    lookup: options.lookup,
    now: options.now,
    limits: { ...DEFAULT_LIMITS, ...options.limits },
  });
  const address = await server.listen(0, "127.0.0.1");
  cleanups.push(() => server.close());
  return { port: address.port, server };
}

function tlsOpen(
  port: number,
  options: { alpn?: string[]; maxVersion?: "TLSv1.2" | "TLSv1.3"; host?: string } = {},
): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({
      host: options.host ?? "127.0.0.1",
      port,
      rejectUnauthorized: false,
      ALPNProtocols: options.alpn ?? [ALPN],
      maxVersion: options.maxVersion ?? "TLSv1.3",
    });
    cleanups.push(() => socket.destroy());
    socket.once("secureConnect", () => {
      socket.off("error", reject);
      socket.on("error", () => {});
      resolve(socket);
    });
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("closed")));
  });
}

function closed(socket: TLSSocket): Promise<void> {
  if (socket.destroyed) return Promise.resolve();
  return new Promise((resolve) => socket.once("close", () => resolve()));
}

function portBytes(port: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(port);
  return bytes;
}

/** A request naming the host (ATYP 3), whatever it looks like. */
function nameRequest(host: string, port: number, command = 1): Buffer {
  const name = Buffer.from(host, "latin1");
  return Buffer.concat([Buffer.from([5, command, 0, 3, name.length]), name, portBytes(port)]);
}

/** A request with an address literal as its own type, or a name. */
function request(host: string, port: number, command = 1): Buffer {
  if (isIPv4(host)) {
    return Buffer.concat([
      Buffer.from([5, command, 0, 1, ...host.split(".").map(Number)]),
      portBytes(port),
    ]);
  }
  const v6 = ipv6Bytes(host);
  if (v6) return Buffer.concat([Buffer.from([5, command, 0, 4]), v6, portBytes(port)]);
  return nameRequest(host, port, command);
}

interface Session {
  socket: TLSSocket;
  reader: Reader;
}

/** The greeting and an RFC 1929 login, as one write. */
function greetAndLogin(machine: string, password: string): Buffer {
  const user = Buffer.from(machine);
  const pass = Buffer.from(password);
  return Buffer.concat([
    Buffer.from([5, 1, 2, 1, user.length]),
    user,
    Buffer.from([pass.length]),
    pass,
  ]);
}

/** Logs in on an open connection; resolves once the proxy accepted the login. */
async function loginOn(socket: TLSSocket, machine = MACHINE): Promise<Session> {
  const reader = createReader(socket);
  socket.write(greetAndLogin(machine, egressPasswordFor(SECRET, machine)));
  expect(await reader.read(4)).toEqual(Buffer.from([5, 2, 1, 0]));
  return { socket, reader };
}

/** TLS, the greeting and the login; resolves once the proxy accepted the login. */
async function login(port: number, machine = MACHINE): Promise<Session> {
  return loginOn(await tlsOpen(port), machine);
}

/** A full CONNECT: the reply code, with the session still open on success. */
async function socksConnect(port: number, bytes: Buffer): Promise<Session & { reply: number }> {
  const session = await login(port);
  session.socket.write(bytes);
  const answer = await session.reader.read(10);
  expect(answer.subarray(2)).toEqual(Buffer.from([0, 1, 0, 0, 0, 0, 0, 0]));
  return { ...session, reply: answer[1] ?? -1 };
}

/** Everything left on the socket until the peer ends it. */
function drain(session: Session): Promise<Buffer> {
  const chunks = [session.reader.detach()];
  return new Promise((resolve) => {
    const done = (): void => resolve(Buffer.concat(chunks));
    session.socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    session.socket.once("end", done);
    session.socket.once("close", done);
  });
}

describe.skipIf(!hasOpenssl)("TLS material", () => {
  it("pins the certificate's DER hash, lowercase hex", () => {
    const expected = new X509Certificate(pem.cert).fingerprint256.replaceAll(":", "").toLowerCase();
    expect(material.fingerprint).toBe(expected);
    expect(material.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(loadTlsMaterial(pem.certPath, pem.keyPath).fingerprint).toBe(expected);
  });

  it("fails on bad certificate or key config, naming the variable", () => {
    const missing = join(dir, "missing.pem");
    expect(() => loadTlsMaterial(missing, pem.keyPath)).toThrow(
      "HUSH_EGRESS_TLS_CERT does not name a readable file",
    );
    expect(() => loadTlsMaterial(pem.certPath, missing)).toThrow(
      "HUSH_EGRESS_TLS_KEY does not name a readable file",
    );
    expect(() => createTlsMaterial("not a certificate", pem.key)).toThrow(
      "HUSH_EGRESS_TLS_CERT is not a PEM certificate",
    );
    expect(() => createTlsMaterial(pem.cert, "not a key")).toThrow(
      "HUSH_EGRESS_TLS_KEY is not an unencrypted PEM private key",
    );
    expect(() => createTlsMaterial(pem.cert, other.key)).toThrow(
      "HUSH_EGRESS_TLS_KEY does not match HUSH_EGRESS_TLS_CERT",
    );
  });
});

describe.skipIf(!hasOpenssl)("egress proxy", () => {
  it("tunnels to a site and respects half-close, logging nothing", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    try {
      const site = await startSite();
      const proxy = await startProxy({ policy: loopbackPolicy([site]) });
      const session = await socksConnect(proxy.port, request("127.0.0.1", site));
      expect(session.reply).toBe(0);
      const echoed = drain(session);
      session.socket.end("hello through the proxy");
      expect((await echoed).toString()).toBe("hello through the proxy");
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("presents the pinned certificate", async () => {
    const proxy = await startProxy();
    const socket = await tlsOpen(proxy.port);
    const der = socket.getPeerCertificate().raw;
    expect(createHash("sha256").update(der).digest("hex")).toBe(material.fingerprint);
    expect(socket.getProtocol()).toBe("TLSv1.3");
    expect(socket.alpnProtocol).toBe(ALPN);
  });

  it("issues session tickets that resume", async () => {
    const proxy = await startProxy();
    const open = (session?: Buffer): TLSSocket => {
      const socket = tlsConnect({
        host: "127.0.0.1",
        port: proxy.port,
        rejectUnauthorized: false,
        ALPNProtocols: [ALPN],
        session,
      });
      cleanups.push(() => socket.destroy());
      socket.on("error", () => {});
      // TLS 1.3 tickets arrive after the handshake, so the client must be reading.
      socket.resume();
      return socket;
    };
    const ticket = await new Promise<Buffer>((resolve) => open().once("session", resolve));
    const resumed = open(ticket);
    await new Promise((resolve) => resumed.once("secureConnect", resolve));
    expect(resumed.isSessionReused()).toBe(true);
  });

  it("forwards bytes sent right behind the request", async () => {
    const site = await startSite();
    const proxy = await startProxy({ policy: loopbackPolicy([site]) });
    const session = await login(proxy.port);
    session.socket.write(Buffer.concat([request("127.0.0.1", site), Buffer.from("early")]));
    expect(await session.reader.read(10)).toEqual(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
    expect((await session.reader.read(5)).toString()).toBe("early");
  });

  it("keeps an established tunnel past the dial deadline", async () => {
    const site = await startSite();
    const proxy = await startProxy({
      policy: loopbackPolicy([site]),
      limits: { dialTimeoutMs: 50 },
    });
    const session = await socksConnect(proxy.port, request("127.0.0.1", site));
    expect(session.reply).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    session.socket.write("still here");
    expect((await session.reader.read(10)).toString()).toBe("still here");
  });

  it("resolves names on the proxy and dials the checked IPv4 answer", async () => {
    const site = await startSite();
    const asked: string[] = [];
    const lookup: Lookup = async (name) => {
      asked.push(name);
      return ["2606:4700:4700::1111", "127.0.0.1"];
    };
    const proxy = await startProxy({ policy: loopbackPolicy([site]), lookup });
    const session = await socksConnect(proxy.port, request("site.test.invalid", site));
    expect(session.reply).toBe(0);
    expect(asked).toEqual(["site.test.invalid"]);
    const echoed = drain(session);
    session.socket.end("named");
    expect((await echoed).toString()).toBe("named");
  });

  it("refuses private destinations, private answers and unlisted ports with 0x02", async () => {
    const lookup: Lookup = async (name) => {
      if (name === "metadata.google.internal") return ["169.254.169.254"];
      if (name === "mixed.test.invalid") return ["93.184.216.34", "10.0.0.1"];
      if (name === "mapped.test.invalid") return ["::ffff:127.0.0.1"];
      throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    };
    const proxy = await startProxy({
      policy: createDestinationPolicy({ ports: new Set([80, 443]), publicIp: "192.0.2.200" }),
      lookup,
    });
    const refused = [
      request("127.0.0.1", 443),
      request("169.254.169.254", 80),
      request("10.0.0.1", 443),
      request("::1", 443),
      request("::ffff:127.0.0.1", 443),
      request("64:ff9b::a9fe:a9fe", 80),
      request("2002:7f00:1::", 443),
      request("metadata.google.internal", 80),
      request("mixed.test.invalid", 443),
      request("mapped.test.invalid", 443),
      request("93.184.216.34", 22),
      request("93.184.216.34", 0),
    ];
    for (const bytes of refused) {
      const session = await socksConnect(proxy.port, bytes);
      expect(session.reply, bytes.toString("hex")).toBe(2);
      await closed(session.socket);
    }
  });

  it("maps dial failures to SOCKS replies", async () => {
    const refusedPort = await closedPort();
    const failing = (code: string): Promise<never> =>
      Promise.reject(Object.assign(new Error(code), { code }));
    const lookup: Lookup = (name) => {
      if (name === "slow.test.invalid") return new Promise(() => {});
      if (name === "late.test.invalid") return failing("ETIMEOUT");
      if (name === "v6only.test.invalid") return failing("ENODATA");
      // c-ares's code for a resolver that refused us, not the destination.
      if (name === "dnsdown.test.invalid") return failing("ECONNREFUSED");
      if (name === "empty.test.invalid") return Promise.resolve([]);
      return failing("ENOTFOUND");
    };
    const proxy = await startProxy({
      policy: loopbackPolicy([refusedPort, 443]),
      lookup,
      limits: { dialTimeoutMs: 100 },
    });
    expect((await socksConnect(proxy.port, request("127.0.0.1", refusedPort))).reply).toBe(5);
    expect((await socksConnect(proxy.port, request("nowhere.test.invalid", 443))).reply).toBe(4);
    expect((await socksConnect(proxy.port, request("v6only.test.invalid", 443))).reply).toBe(4);
    expect((await socksConnect(proxy.port, request("dnsdown.test.invalid", 443))).reply).toBe(4);
    expect((await socksConnect(proxy.port, request("empty.test.invalid", 443))).reply).toBe(4);
    expect((await socksConnect(proxy.port, request("late.test.invalid", 443))).reply).toBe(6);
    expect((await socksConnect(proxy.port, request("slow.test.invalid", 443))).reply).toBe(6);
  });

  it("takes a name that is an IP literal as that address, never a query", async () => {
    const site = await startSite();
    const asked: string[] = [];
    const lookup: Lookup = async (name) => {
      asked.push(name);
      return ["93.184.216.34"];
    };
    const strict = await startProxy({ lookup });
    for (const literal of ["127.0.0.1", "169.254.169.254", "10.0.0.1"]) {
      const session = await socksConnect(strict.port, nameRequest(literal, 80));
      expect(session.reply, literal).toBe(2);
    }
    const open = await startProxy({ policy: loopbackPolicy([site]), lookup });
    const session = await socksConnect(open.port, nameRequest("127.0.0.1", site));
    expect(session.reply).toBe(0);
    expect(asked).toEqual([]);
  });

  it("cancels a lookup at the dial deadline, freeing its slot", async () => {
    const site = await startSite();
    const signals: AbortSignal[] = [];
    const lookup: Lookup = (name, signal) => {
      signals.push(signal);
      if (name !== "slow.test.invalid") return Promise.resolve(["127.0.0.1"]);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () =>
          reject(Object.assign(new Error("cancelled"), { code: "ECANCELLED" })),
        );
      });
    };
    const proxy = await startProxy({
      policy: loopbackPolicy([site]),
      lookup,
      limits: { dialTimeoutMs: 100, resolutionsPerMachine: 1 },
    });
    expect((await socksConnect(proxy.port, request("slow.test.invalid", site))).reply).toBe(6);
    expect(signals[0]?.aborted).toBe(true);
    expect((await socksConnect(proxy.port, request("fast.test.invalid", site))).reply).toBe(0);
  });

  it("lets one machine resolve only so many names at once, without holding up another", async () => {
    const site = await startSite();
    const asked: string[] = [];
    const answer = new Map<string, () => void>();
    const lookup: Lookup = (name) =>
      new Promise((resolve) => {
        asked.push(name);
        answer.set(name, () => resolve(["127.0.0.1"]));
      });
    const proxy = await startProxy({
      policy: loopbackPolicy([site]),
      lookup,
      limits: { resolutionsPerMachine: 2 },
    });
    const sessions: Session[] = [];
    for (const name of ["one.test.invalid", "two.test.invalid"]) {
      const session = await login(proxy.port);
      session.socket.write(request(name, site));
      sessions.push(session);
      await vi.waitFor(() => expect(asked).toContain(name));
    }
    const third = await login(proxy.port);
    third.socket.write(request("three.test.invalid", site));
    sessions.push(third);
    const other = await login(proxy.port, "machine-2");
    other.socket.write(request("other.test.invalid", site));
    sessions.push(other);
    await vi.waitFor(() => expect(asked).toContain("other.test.invalid"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).not.toContain("three.test.invalid");

    answer.get("one.test.invalid")?.();
    await vi.waitFor(() => expect(asked).toContain("three.test.invalid"));
    for (const name of ["two.test.invalid", "three.test.invalid", "other.test.invalid"]) {
      answer.get(name)?.();
    }
    for (const session of sessions) {
      expect(await session.reader.read(10)).toEqual(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
    }
  });

  it("serves CONNECT only, and refuses address types it cannot read", async () => {
    const proxy = await startProxy();
    expect((await socksConnect(proxy.port, request("93.184.216.34", 443, 2))).reply).toBe(7);
    expect((await socksConnect(proxy.port, request("93.184.216.34", 443, 3))).reply).toBe(7);
    expect((await socksConnect(proxy.port, request("bad name.test", 443))).reply).toBe(8);
    const session = await login(proxy.port);
    session.socket.write(Buffer.from([5, 1, 0, 2, 1, 2, 3, 4, 0, 80]));
    expect(await session.reader.read(10)).toEqual(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0]));
  });

  it("answers a wrong password with 0x01 and closes", async () => {
    const proxy = await startProxy();
    const socket = await tlsOpen(proxy.port);
    const reader = createReader(socket);
    socket.write(Buffer.from([5, 1, 2]));
    expect(await reader.read(2)).toEqual(Buffer.from([5, 2]));
    const user = Buffer.from(MACHINE);
    const pass = Buffer.from(egressPasswordFor(SECRET, "machine-2"));
    socket.write(
      Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]),
    );
    expect(await reader.read(2)).toEqual(Buffer.from([1, 1]));
    await closed(socket);
  });

  it("answers a greeting without username/password with 0xFF and closes", async () => {
    const proxy = await startProxy();
    const socket = await tlsOpen(proxy.port);
    const reader = createReader(socket);
    socket.write(Buffer.from([5, 1, 0]));
    expect(await reader.read(2)).toEqual(Buffer.from([5, 0xff]));
    await closed(socket);
  });

  it("refuses another ALPN protocol, none at all, and TLS 1.2", async () => {
    const proxy = await startProxy();
    for (const alpn of [["h2"], []]) {
      const outcome = await tlsOpen(proxy.port, { alpn }).then(
        async (socket) => {
          const reader = createReader(socket);
          socket.write(Buffer.from([5, 1, 2]));
          return reader.read(2).then(
            () => "answered",
            () => "closed",
          );
        },
        () => "refused",
      );
      expect(outcome, alpn.join(",") || "no ALPN").not.toBe("answered");
    }
    await expect(tlsOpen(proxy.port, { maxVersion: "TLSv1.2" })).rejects.toThrow();
  });

  it("caps tunnels per machine and new tunnels per second with 0x01", async () => {
    const site = await startSite();
    const capped = await startProxy({
      policy: loopbackPolicy([site]),
      limits: { tunnelsPerMachine: 1 },
    });
    const held = await socksConnect(capped.port, request("127.0.0.1", site));
    expect(held.reply).toBe(0);
    expect((await socksConnect(capped.port, request("127.0.0.1", site))).reply).toBe(1);
    held.socket.destroy();
    await closed(held.socket);
    await vi.waitFor(async () => {
      const again = await socksConnect(capped.port, request("127.0.0.1", site));
      again.socket.destroy();
      expect(again.reply).toBe(0);
    });

    const rated = await startProxy({
      policy: loopbackPolicy([site]),
      limits: { connectsPerSecond: 1, connectBurst: 2 },
      now: () => 0,
    });
    for (let i = 0; i < 2; i += 1) {
      const session = await socksConnect(rated.port, request("127.0.0.1", site));
      expect(session.reply).toBe(0);
      session.socket.destroy();
    }
    expect((await socksConnect(rated.port, request("127.0.0.1", site))).reply).toBe(1);
  });

  it("never shuts out a source for failed logins", async () => {
    const proxy = await startProxy();
    for (let i = 0; i < 12; i += 1) {
      const socket = await tlsOpen(proxy.port);
      const reader = createReader(socket);
      socket.write(greetAndLogin("x", "y"));
      expect(await reader.read(4)).toEqual(Buffer.from([5, 2, 1, 1]));
      await closed(socket);
    }
    const session = await login(proxy.port);
    expect(session.socket.destroyed).toBe(false);
  });

  it("never caps one source address on its own", async () => {
    // Every machine behind a provider's shared NAT arrives from one address.
    const proxy = await startProxy({ limits: { pendingLogins: 64 } });
    const idle = await Promise.all(Array.from({ length: 32 }, () => tlsOpen(proxy.port)));
    const session = await login(proxy.port);
    expect(session.socket.destroyed).toBe(false);
    for (const socket of idle) socket.destroy();
  });

  it("frees the place of a peer that sends FIN before its handshake", async () => {
    const proxy = await startProxy({ limits: { pendingLogins: 1, negotiationTimeoutMs: 60_000 } });
    const raw = connect(proxy.port, "127.0.0.1");
    await once(raw, "connect");
    raw.end();
    await vi.waitFor(() => tlsOpen(proxy.port), { timeout: 2_000 });
    raw.destroy();
  });

  it("caps connections not logged in yet across every source", async () => {
    const proxy = await startProxy({ limits: { pendingLogins: 1 } });
    const first = await tlsOpen(proxy.port);
    await expect(tlsOpen(proxy.port)).rejects.toThrow();
    await loginOn(first);
    await tlsOpen(proxy.port);
  });

  it("cuts a peer that stalls before its request", async () => {
    const proxy = await startProxy({ limits: { negotiationTimeoutMs: 100 } });
    const socket = await tlsOpen(proxy.port);
    await closed(socket);
  });

  it("closes an idle tunnel", async () => {
    const site = await startSite();
    const proxy = await startProxy({
      policy: loopbackPolicy([site]),
      limits: { idleTimeoutMs: 100 },
    });
    const session = await socksConnect(proxy.port, request("127.0.0.1", site));
    expect(session.reply).toBe(0);
    await closed(session.socket);
  });

  it("destroys open tunnels on close", async () => {
    const site = await startSite();
    const proxy = await startProxy({ policy: loopbackPolicy([site]) });
    const session = await socksConnect(proxy.port, request("127.0.0.1", site));
    expect(session.reply).toBe(0);
    proxy.server.close();
    await closed(session.socket);
  });
});

const LINK = "00000000-0000-4000-8000-000000000001";

/** An owner's desktop on its link, as the relay sees it. */
interface Desktop {
  socket: TLSSocket;
  frames: Frame[];
  /** The site each stream reached, for a desktop that dials. */
  sites: Map<number, Socket>;
  send(type: number, stream: number, payload?: Buffer): void;
}

/** What a desktop does with an OPEN. */
type Answer = (open: Frame, desktop: Desktop) => void;

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

/** The name an OPEN asks for (ATYP 3), or "". */
function openedName(open: Frame): string {
  return open.payload[0] === 3
    ? open.payload.subarray(2, 2 + (open.payload[1] ?? 0)).toString()
    : "";
}

/** Dials the loopback port an OPEN names, as the real desktop dials the site, and pumps bytes. */
const dialLoopback: Answer = (open, desktop) => {
  const port = open.payload.readUInt16BE(open.payload.length - 2);
  const site = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
  site.on("error", () => desktop.send(FRAME.RESET, open.stream));
  site.once("connect", () => {
    desktop.sites.set(open.stream, site);
    desktop.send(FRAME.OPENED, open.stream);
  });
  site.on("data", (chunk: Buffer) => {
    for (let at = 0; at < chunk.length; at += MAX_PAYLOAD) {
      desktop.send(FRAME.DATA, open.stream, chunk.subarray(at, at + MAX_PAYLOAD));
    }
  });
  site.on("end", () => desktop.send(FRAME.CLOSE, open.stream));
};

/** Proves the link with HELLO on an open connection; resolves once the relay welcomed it. */
async function helloOn(socket: TLSSocket, answer: Answer = () => {}): Promise<Desktop> {
  const reader = createFrameReader();
  const desktop: Desktop = {
    socket,
    frames: [],
    sites: new Map(),
    send: (type, stream, payload) => socket.write(encodeFrame(type, stream, payload)),
  };
  cleanups.push(() => {
    for (const site of desktop.sites.values()) site.destroy();
  });
  socket.on("data", (chunk: Buffer) => {
    reader.push(chunk);
    for (let frame = reader.next(); frame; frame = reader.next()) {
      desktop.frames.push(frame);
      const site = desktop.sites.get(frame.stream);
      if (frame.type === FRAME.OPEN) answer(frame, desktop);
      else if (frame.type === FRAME.DATA) {
        site?.write(frame.payload);
        desktop.send(FRAME.WINDOW, frame.stream, u32(frame.payload.length));
      } else if (frame.type === FRAME.CLOSE) site?.end();
      else if (frame.type === FRAME.RESET) site?.destroy();
    }
  });
  const exp = Math.floor(Date.now() / 1000) + 1_800;
  const password = relayDesktopPasswordFor(SECRET, LINK, exp);
  desktop.send(FRAME.HELLO, 0, Buffer.from(JSON.stringify({ v: 1, link: LINK, exp, password })));
  await vi.waitFor(() => {
    if (!desktop.frames.some((f) => f.type === FRAME.WELCOME)) throw new Error("not welcomed yet");
  });
  return desktop;
}

/** Sends a HELLO for `link`: whether the relay welcomed it or closed the connection. */
function helloResult(socket: TLSSocket, link: string): Promise<"welcomed" | "closed"> {
  const reader = createFrameReader();
  const exp = Math.floor(Date.now() / 1000) + 1_800;
  const password = relayDesktopPasswordFor(SECRET, link, exp);
  return new Promise((resolve) => {
    socket.on("data", (chunk: Buffer) => {
      reader.push(chunk);
      for (let frame = reader.next(); frame; frame = reader.next()) {
        if (frame.type === FRAME.WELCOME) resolve("welcomed");
      }
    });
    socket.once("close", () => resolve("closed"));
    socket.write(
      encodeFrame(FRAME.HELLO, 0, Buffer.from(JSON.stringify({ v: 1, link, exp, password }))),
    );
  });
}

async function startDesktop(port: number, answer?: Answer): Promise<Desktop> {
  return helloOn(await tlsOpen(port, { alpn: [RELAY_ALPN] }), answer);
}

/** A sandbox's link login; resolves once the proxy accepted it. */
async function linkLogin(port: number): Promise<Session> {
  const socket = await tlsOpen(port);
  const reader = createReader(socket);
  socket.write(greetAndLogin(`link:${LINK}`, relaySandboxPasswordFor(SECRET, LINK)));
  expect(await reader.read(4)).toEqual(Buffer.from([5, 2, 1, 0]));
  return { socket, reader };
}

/** A CONNECT through the owner's link: the reply code, with the session still open on success. */
async function linkConnect(port: number, bytes: Buffer): Promise<Session & { reply: number }> {
  const session = await linkLogin(port);
  session.socket.write(bytes);
  const answer = await session.reader.read(10);
  expect(answer.subarray(2)).toEqual(Buffer.from([0, 1, 0, 0, 0, 0, 0, 0]));
  return { ...session, reply: answer[1] ?? -1 };
}

describe.skipIf(!hasOpenssl)("owner links through the relay", () => {
  it("carries a link login's CONNECT over the owner's desktop and back, logging nothing", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    try {
      const site = await startSite();
      const asked: string[] = [];
      const lookup: Lookup = async (name) => {
        asked.push(name);
        return ["127.0.0.1"];
      };
      const proxy = await startProxy({ policy: loopbackPolicy([site]), lookup });
      const desktop = await startDesktop(proxy.port, dialLoopback);
      const session = await linkLogin(proxy.port);
      session.socket.write(
        Buffer.concat([request("site.test.invalid", site), Buffer.from("early ")]),
      );
      expect(await session.reader.read(10)).toEqual(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      const echoed = drain(session);
      session.socket.end("and the rest");
      expect((await echoed).toString()).toBe("early and the rest");
      // The name goes to the desktop as it arrived; the relay resolves nothing.
      const open = desktop.frames.find((f) => f.type === FRAME.OPEN);
      expect(open?.payload).toEqual(request("site.test.invalid", site).subarray(3));
      expect(asked).toEqual([]);
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("answers 0x03 while the owner's link is down, never dialing on its own", async () => {
    const site = await startSite();
    const proxy = await startProxy({ policy: loopbackPolicy([site]) });
    expect((await linkConnect(proxy.port, request("127.0.0.1", site))).reply).toBe(3);
    const desktop = await startDesktop(proxy.port, dialLoopback);
    // A name: the desktop connects from 127.0.0.1, which the relay refuses as a literal.
    expect((await linkConnect(proxy.port, request("site.test.invalid", site))).reply).toBe(0);
    desktop.socket.destroy();
    await vi.waitFor(async () => {
      expect((await linkConnect(proxy.port, request("site.test.invalid", site))).reply).toBe(3);
    });
  });

  it("tells the desktop the address it connects from, and refuses that address as a destination", async () => {
    const site = await startSite();
    const proxy = await startProxy({ policy: loopbackPolicy([site]) });
    const desktop = await startDesktop(proxy.port, dialLoopback);
    const welcome = desktop.frames.find((frame) => frame.type === FRAME.WELCOME);
    expect(JSON.parse(welcome?.payload.toString("utf8") ?? "{}").seen).toBe("127.0.0.1");
    // Through hairpin NAT the owner's own public address is their router.
    expect((await linkConnect(proxy.port, request("127.0.0.1", site))).reply).toBe(2);
    expect((await linkConnect(proxy.port, request("site.test.invalid", site))).reply).toBe(0);
    // A machine login is not a link: its own rules apply.
    expect((await socksConnect(proxy.port, request("127.0.0.1", site))).reply).toBe(0);
  });

  it("passes the desktop's refusals on, and answers 0x06 to an OPEN left unanswered", async () => {
    const proxy = await startProxy({ limits: { openTimeoutMs: 100 } });
    await startDesktop(proxy.port, (open, desktop) => {
      const name = openedName(open);
      if (name === "refused.test.invalid")
        desktop.send(FRAME.REFUSED, open.stream, Buffer.from([5]));
      if (name === "nowhere.test.invalid")
        desktop.send(FRAME.REFUSED, open.stream, Buffer.from([4]));
      if (name === "lan.test.invalid") desktop.send(FRAME.REFUSED, open.stream, Buffer.from([2]));
    });
    expect((await linkConnect(proxy.port, request("refused.test.invalid", 443))).reply).toBe(5);
    expect((await linkConnect(proxy.port, request("nowhere.test.invalid", 443))).reply).toBe(4);
    expect((await linkConnect(proxy.port, request("lan.test.invalid", 80))).reply).toBe(2);
    expect((await linkConnect(proxy.port, request("slow.test.invalid", 443))).reply).toBe(6);
  });

  it("refuses unlisted ports and private literals before asking the desktop", async () => {
    const proxy = await startProxy({
      policy: createDestinationPolicy({ ports: new Set([80, 443]), publicIp: "192.0.2.200" }),
    });
    const desktop = await startDesktop(proxy.port, dialLoopback);
    for (const bytes of [
      request("10.0.0.1", 443),
      request("169.254.169.254", 80),
      request("::ffff:127.0.0.1", 443),
      request("192.0.2.200", 443),
      nameRequest("127.0.0.1", 443),
      request("93.184.216.34", 22),
      request("example.test.invalid", 8080),
    ]) {
      const session = await linkConnect(proxy.port, bytes);
      expect(session.reply, bytes.toString("hex")).toBe(2);
      await closed(session.socket);
    }
    expect(desktop.frames.some((f) => f.type === FRAME.OPEN)).toBe(false);
  });

  it("answers a link login with any other password with 0x01", async () => {
    const proxy = await startProxy();
    const exp = Math.floor(Date.now() / 1000) + 60;
    for (const password of [
      egressPasswordFor(SECRET, `link:${LINK}`),
      relayDesktopPasswordFor(SECRET, LINK, exp),
      relaySandboxPasswordFor(SECRET, "00000000-0000-4000-8000-000000000002"),
      relaySandboxPasswordFor("another-secret", LINK),
    ]) {
      const socket = await tlsOpen(proxy.port);
      const reader = createReader(socket);
      socket.write(greetAndLogin(`link:${LINK}`, password));
      expect(await reader.read(4)).toEqual(Buffer.from([5, 2, 1, 1]));
      await closed(socket);
    }
  });

  it("caps a link's tunnels as it caps a machine's, apart from the machine's own", async () => {
    const site = await startSite();
    const proxy = await startProxy({
      policy: loopbackPolicy([site]),
      limits: { tunnelsPerMachine: 1 },
    });
    await startDesktop(proxy.port, dialLoopback);
    const held = await linkConnect(proxy.port, request("site.test.invalid", site));
    expect(held.reply).toBe(0);
    expect((await linkConnect(proxy.port, request("site.test.invalid", site))).reply).toBe(1);
    expect((await socksConnect(proxy.port, request("127.0.0.1", site))).reply).toBe(0);
  });

  it("holds a desktop to the pre-login cap and deadline until its HELLO proves it", async () => {
    const capped = await startProxy({ limits: { pendingLogins: 1 } });
    const unproven = await tlsOpen(capped.port, { alpn: [RELAY_ALPN] });
    await expect(tlsOpen(capped.port)).rejects.toThrow();
    await helloOn(unproven);
    await tlsOpen(capped.port);

    const hurried = await startProxy({ limits: { negotiationTimeoutMs: 100 } });
    const silent = await tlsOpen(hurried.port, { alpn: [RELAY_ALPN] });
    await closed(silent);
    const desktop = await startDesktop(hurried.port);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(desktop.socket.destroyed).toBe(false);
  });

  it("holds one source to its share of links, and no other source", async ({ skip }) => {
    const server = createEgressServer({
      secret: SECRET,
      secureContext: material.secureContext,
      policy: createDestinationPolicy({ ports: new Set([80, 443]), publicIp: null }),
      limits: { ...DEFAULT_LIMITS, linksPerSource: 1 },
    });
    cleanups.push(() => server.close());
    // Two sources on one machine: its IPv4 and IPv6 loopbacks, on one dual-stack listener.
    const port = await server.listen(0, "::").then(
      (address) => address.port,
      () => 0,
    );
    const v6 = port
      ? await tlsOpen(port, { alpn: [RELAY_ALPN], host: "::1" }).catch(() => null)
      : null;
    if (!v6) return skip("no IPv6 loopback");
    const other = "00000000-0000-4000-8000-000000000002";
    expect(await helloResult(await tlsOpen(port, { alpn: [RELAY_ALPN] }), LINK)).toBe("welcomed");
    expect(await helloResult(await tlsOpen(port, { alpn: [RELAY_ALPN] }), other)).toBe("closed");
    expect(await helloResult(v6, other)).toBe("welcomed");
  });

  it("sends every link GOAWAY 3 when the proxy closes", async () => {
    const proxy = await startProxy();
    const desktop = await startDesktop(proxy.port);
    proxy.server.close();
    await vi.waitFor(() => {
      const goaway = desktop.frames.find((f) => f.type === FRAME.GOAWAY);
      expect(goaway?.payload).toEqual(Buffer.from([3]));
    });
  });
});
