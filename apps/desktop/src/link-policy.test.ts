import { once } from "node:events";
import type { AddressInfo, Server, Socket } from "node:net";
import { createServer } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DestinationPolicy, Interfaces, Lookup } from "./link-policy.js";
import {
  ADDRESS_FALLBACK_MS,
  ALLOWED_PORTS,
  createDestinationPolicy,
  DIAL_TIMEOUT_MS,
  dialDestination,
  isLocalName,
  isPrivateAddress,
  LOOKUP_TIMEOUT_MS,
  limitLookups,
} from "./link-policy.js";
import { REFUSE } from "./link-protocol.js";

/** hush's static egress address: the relay, which a stream must never loop back into. */
const RELAY_IP = "34.19.49.85";
/** A Mac with no network: only the fixed classes and the relay are refused. */
const NO_INTERFACES: Interfaces = () => ({});

/** An interface entry as os.networkInterfaces() reports it. */
function entry(cidr: string): NetworkInterfaceInfo {
  const [address = "", prefix = ""] = cidr.split("/");
  const v4 = !address.includes(":");
  return v4
    ? { address, cidr, family: "IPv4", internal: false, mac: "", netmask: `/${prefix}` }
    : {
        address,
        cidr,
        family: "IPv6",
        internal: false,
        mac: "",
        netmask: `/${prefix}`,
        scopeid: 0,
      };
}

describe("isPrivateAddress", () => {
  it("refuses everything outside the public internet, in every spelling", () => {
    const refused = [
      "127.0.0.1",
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "100.127.255.254",
      "169.254.1.1",
      "169.254.169.254", // cloud metadata
      "172.16.0.9",
      "172.31.255.255",
      "192.0.0.1",
      "192.0.2.1",
      "192.168.1.1", // the owner's router
      "198.18.0.1",
      "198.51.100.1",
      "199.36.153.4",
      "203.0.113.5",
      "224.0.0.251", // mDNS
      "239.255.255.250", // SSDP
      "255.255.255.255",
      "::",
      "::1",
      "0:0:0:0:0:0:0:1",
      "fe80::1",
      "fe80::1%en0",
      "fd00::1",
      "fc00::1",
      "fec0::1",
      "ff02::1",
      "2001:db8::1",
      "100::1",
      "64:ff9b:1::1",
      // IPv4 embedded in IPv6: mapped (dotted, hex, long form), compatible, NAT64, 6to4.
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "::ffff:192.168.1.1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "::7f00:1",
      "::10.0.0.1",
      "64:ff9b::7f00:1",
      "64:ff9b::192.168.0.1",
      "64:ff9b::a9fe:a9fe",
      "2002:7f00:1::",
      "2002:c0a8:101::1",
      "2002:a9fe:a9fe::",
      // Garbage is refused, never dialed.
      "not-an-ip",
      "1.2.3",
      "010.0.0.1",
      "",
    ];
    const allowed = [
      "93.184.216.34",
      "1.1.1.1",
      "100.63.255.255",
      "100.128.0.1",
      "172.32.0.1",
      "198.20.0.1",
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
      "::ffff:93.184.216.34",
      "64:ff9b::5db8:d822",
      "2002:5db8:d822::",
    ];
    for (const ip of refused) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of allowed) expect(isPrivateAddress(ip), ip).toBe(false);
  });
});

describe("createDestinationPolicy", () => {
  it("allows ports 80 and 443 only", () => {
    const policy = createDestinationPolicy(() => [], NO_INTERFACES);
    expect([...ALLOWED_PORTS].sort()).toEqual([443, 80]);
    for (const port of [80, 443]) expect(policy.allowsPort(port)).toBe(true);
    for (const port of [0, 22, 25, 53, 8080, 8443, 65_535])
      expect(policy.allowsPort(port)).toBe(false);
  });

  it("refuses the relay's own address in every form, and reads it on every check", () => {
    const relay: string[] = [];
    const policy = createDestinationPolicy(() => relay, NO_INTERFACES);
    expect(policy.allowsAddress(RELAY_IP)).toBe(true);
    relay.push(RELAY_IP);
    for (const form of [RELAY_IP, "::ffff:34.19.49.85", "::ffff:2213:3155", "64:ff9b::2213:3155"]) {
      expect(policy.allowsAddress(form), form).toBe(false);
    }
    expect(policy.allowsAddress("34.19.49.86")).toBe(true);
    expect(policy.allowsAddress("127.0.0.1")).toBe(false);
    relay.length = 0;
    relay.push("2600:1900:4000::1");
    expect(policy.allowsAddress("2600:1900:4000:0:0:0:0:1")).toBe(false);
  });

  it("refuses this Mac's own addresses and every host on its networks, read on every check", () => {
    const table: ReturnType<Interfaces> = {
      // A home network with IPv6: the Mac's global address, on a /64 its router shares.
      en0: [entry("192.168.1.23/24"), entry("2001:470:e7b:4310:1c2b:3d4e:5f60:7182/64")],
      // A campus network on public IPv4.
      en7: [entry("130.94.10.20/16")],
    };
    const policy = createDestinationPolicy(
      () => [],
      () => table,
    );
    for (const ip of [
      "2001:470:e7b:4310:1c2b:3d4e:5f60:7182", // the Mac itself
      "2001:470:e7b:4310::1", // the router
      "2001:470:e7b:4310:0:0:0:abcd", // a neighbour
      "130.94.10.20",
      "130.94.200.1",
      "::ffff:130.94.200.1",
    ]) {
      expect(policy.allowsAddress(ip), ip).toBe(false);
    }
    for (const ip of ["2001:470:e7b:4311::1", "130.95.0.1", "93.184.216.34"]) {
      expect(policy.allowsAddress(ip), ip).toBe(true);
    }
    // The Mac joins another network: the old one is reachable as any site, the new one is not.
    table.en7 = [entry("150.1.2.3/24")];
    expect(policy.allowsAddress("130.94.200.1")).toBe(true);
    expect(policy.allowsAddress("150.1.2.99")).toBe(false);
    // Interfaces that cannot be read refuse everything.
    const unreadable = createDestinationPolicy(
      () => [],
      () => {
        throw new Error("getifaddrs failed");
      },
    );
    expect(unreadable.allowsAddress("93.184.216.34")).toBe(false);
  });
});

describe("isLocalName", () => {
  it("is true for names only a local network answers for", () => {
    for (const name of [
      "nas",
      "nas.",
      "localhost",
      "Saids-MacBook-Pro.local",
      "printer.LOCAL.",
      "router.home.arpa",
      "home.arpa",
      "tv.lan",
      "db.internal",
      "app.localhost",
    ]) {
      expect(isLocalName(name), name).toBe(true);
    }
    for (const name of [
      "example.com",
      "example.com.",
      "nairaland.com",
      "local.example",
      "lan.io",
    ]) {
      expect(isLocalName(name), name).toBe(false);
    }
  });
});

describe("limitLookups", () => {
  /** A lookup the test answers by hand. */
  function manual() {
    const calls: { name: string; answer: (addresses: string[]) => void }[] = [];
    const lookup: Lookup = (name) =>
      new Promise((resolve) => {
        calls.push({ name, answer: resolve });
      });
    return { lookup, calls };
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  it("runs a few at once and the rest in order as each returns", async () => {
    const { lookup, calls } = manual();
    const limited = limitLookups(lookup, 2);
    const signal = new AbortController().signal;
    const results = ["a.test", "b.test", "c.test", "d.test"].map((name) => limited(name, signal));
    await tick();
    expect(calls.map((call) => call.name)).toEqual(["a.test", "b.test"]);
    calls[1]?.answer(["93.184.216.34"]);
    await tick();
    expect(calls.map((call) => call.name)).toEqual(["a.test", "b.test", "c.test"]);
    expect(await results[1]).toEqual(["93.184.216.34"]);
    calls[0]?.answer([]);
    calls[2]?.answer([]);
    await tick();
    expect(calls.map((call) => call.name)).toEqual(["a.test", "b.test", "c.test", "d.test"]);
  });

  it("drops a waiter that gives up, and keeps a slot until its lookup returns, whoever gave up", async () => {
    const { lookup, calls } = manual();
    const limited = limitLookups(lookup, 1);
    const first = new AbortController();
    const waiter = new AbortController();
    const running = limited("slow.test", first.signal);
    const waiting = limited("queued.test", waiter.signal);
    waiter.abort();
    await expect(waiting).rejects.toBeDefined();
    // getaddrinfo cannot be cancelled: the slow lookup holds its slot after its caller left.
    first.abort();
    const next = limited("next.test", new AbortController().signal);
    await tick();
    expect(calls.map((call) => call.name)).toEqual(["slow.test"]);
    calls[0]?.answer([]);
    await running;
    await tick();
    expect(calls.map((call) => call.name)).toEqual(["slow.test", "next.test"]);
    calls[1]?.answer(["93.184.216.34"]);
    expect(await next).toEqual(["93.184.216.34"]);
  });
});

describe("dialDestination", () => {
  const servers: Server[] = [];
  const sockets: Socket[] = [];
  afterEach(() => {
    vi.useRealTimers();
    for (const socket of sockets.splice(0)) socket.destroy();
    for (const server of servers.splice(0)) server.close();
  });

  /** A loopback "site" that greets and closes. */
  async function site(): Promise<number> {
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.end("hello");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as AddressInfo).port;
  }

  const OPEN: DestinationPolicy = { allowsPort: () => true, allowsAddress: () => true };
  const signal = () => new AbortController().signal;
  const named = (host: string, port = 443) => ({ atyp: 3 as const, host, port });
  const answers =
    (table: Record<string, string[]>): Lookup =>
    async (name) => {
      const found = table[name];
      if (!found) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      return found;
    };

  /** No network: the test decides when each checked address connects or fails. */
  function manualConnections() {
    const calls: {
      host: string;
      signal: AbortSignal;
      resolve: (socket: Socket) => void;
      reject: (error: unknown) => void;
    }[] = [];
    const connect = (host: string, _port: number, signal: AbortSignal): Promise<Socket> =>
      new Promise((resolve, reject) => calls.push({ host, signal, resolve, reject }));
    const connected = (remoteAddress: string) =>
      ({ remoteAddress, destroy: vi.fn() }) as unknown as Socket;
    return { calls, connect, connected };
  }

  it.each([
    ["2606:4700:4700::1111", "1.1.1.1"],
    ["1.1.1.1", "2606:4700:4700::1111"],
  ])(
    "tries the other family while %s is stalled, and closes late connections",
    async (first, second) => {
      vi.useFakeTimers();
      const { calls, connect, connected } = manualConnections();
      const result = dialDestination(named("site.test"), {
        policy: createDestinationPolicy(() => [], NO_INTERFACES),
        lookup: answers({ "site.test": [first, second] }),
        connect,
        signal: signal(),
      });
      await vi.advanceTimersByTimeAsync(ADDRESS_FALLBACK_MS - 1);
      expect(calls.map((call) => call.host)).toEqual([first]);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls.map((call) => call.host)).toEqual([first, second]);
      const winner = connected(second);
      calls[1]?.resolve(winner);
      expect(await result).toBe(winner);
      expect(calls[0]?.signal.aborted).toBe(true);
      expect(calls[1]?.signal.aborted).toBe(false);
      const late = connected(first);
      calls[0]?.resolve(late);
      await vi.advanceTimersByTimeAsync(0);
      expect(late.destroy).toHaveBeenCalledOnce();
      expect(winner.destroy).not.toHaveBeenCalled();
    },
  );

  it("keeps the preferred family when it connects before the fallback starts", async () => {
    vi.useFakeTimers();
    const { calls, connect, connected } = manualConnections();
    const result = dialDestination(named("site.test"), {
      policy: OPEN,
      lookup: answers({ "site.test": ["2606:4700:4700::1111", "1.1.1.1"] }),
      connect,
      signal: signal(),
    });
    await vi.advanceTimersByTimeAsync(0);
    const winner = connected("2606:4700:4700::1111");
    calls[0]?.resolve(winner);
    expect(await result).toBe(winner);
    await vi.advanceTimersByTimeAsync(ADDRESS_FALLBACK_MS);
    expect(calls).toHaveLength(1);
  });

  it("tries the other family immediately after a refusal", async () => {
    vi.useFakeTimers();
    const { calls, connect, connected } = manualConnections();
    const result = dialDestination(named("site.test"), {
      policy: OPEN,
      lookup: answers({ "site.test": ["2606:4700:4700::1111", "1.1.1.1"] }),
      connect,
      signal: signal(),
    });
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.reject(Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => call.host)).toEqual(["2606:4700:4700::1111", "1.1.1.1"]);
    const winner = connected("1.1.1.1");
    calls[1]?.resolve(winner);
    expect(await result).toBe(winner);
  });

  it.each([0, ADDRESS_FALLBACK_MS])(
    "cancels every attempt on reset after %i ms",
    async (elapsed) => {
      vi.useFakeTimers();
      const { calls, connect, connected } = manualConnections();
      const abort = new AbortController();
      const result = dialDestination(named("site.test"), {
        policy: OPEN,
        lookup: answers({ "site.test": ["2606:4700:4700::1111", "1.1.1.1"] }),
        connect,
        signal: abort.signal,
      });
      await vi.advanceTimersByTimeAsync(elapsed);
      expect(calls).toHaveLength(elapsed === 0 ? 1 : 2);
      abort.abort();
      expect(await result).toBe(REFUSE.GENERAL);
      expect(calls.every((call) => call.signal.aborted)).toBe(true);
      const late = connected("1.1.1.1");
      calls.at(-1)?.resolve(late);
      await vi.advanceTimersByTimeAsync(ADDRESS_FALLBACK_MS);
      expect(late.destroy).toHaveBeenCalledOnce();
      expect(calls).toHaveLength(elapsed === 0 ? 1 : 2);
    },
  );

  it("keeps the shared deadline while a connection attempt is stalled", async () => {
    const { calls, connect } = manualConnections();
    const result = await dialDestination(named("site.test"), {
      policy: OPEN,
      lookup: answers({ "site.test": ["2606:4700:4700::1111", "1.1.1.1"] }),
      connect,
      signal: signal(),
      timeoutMs: 20,
    });
    expect(result).toBe(REFUSE.TTL);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal.aborted).toBe(true);
  });

  it("returns a refusal after both families fail without waiting for the deadline", async () => {
    vi.useFakeTimers();
    const { calls, connect } = manualConnections();
    const result = dialDestination(named("site.test"), {
      policy: OPEN,
      lookup: answers({ "site.test": ["2606:4700:4700::1111", "1.1.1.1"] }),
      connect,
      signal: signal(),
    });
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.reject(Object.assign(new Error("unreachable"), { code: "ENETUNREACH" }));
    await vi.advanceTimersByTimeAsync(0);
    calls[1]?.reject(Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
    expect(await result).toBe(REFUSE.REFUSED);
  });

  it("refuses a port other than 80 or 443 before anything else", async () => {
    let looked = false;
    const policy = createDestinationPolicy(() => [], NO_INTERFACES);
    const lookup: Lookup = async () => {
      looked = true;
      return ["93.184.216.34"];
    };
    expect(
      await dialDestination(named("example.com", 22), { policy, lookup, signal: signal() }),
    ).toBe(REFUSE.RULESET);
    expect(looked).toBe(false);
  });

  it("refuses a private literal without resolving or connecting", async () => {
    const policy = createDestinationPolicy(() => [], NO_INTERFACES);
    for (const destination of [
      { atyp: 1 as const, host: "127.0.0.1", port: 443 },
      { atyp: 1 as const, host: "169.254.169.254", port: 80 },
      { atyp: 4 as const, host: "0:0:0:0:0:ffff:c0a8:101", port: 443 },
      named("192.168.1.1"),
    ]) {
      const lookup: Lookup = async () => {
        throw new Error("resolved a literal");
      };
      expect(await dialDestination(destination, { policy, lookup, signal: signal() })).toBe(
        REFUSE.RULESET,
      );
    }
  });

  it("refuses a name when any answer is private or the relay, as if it did not exist", async () => {
    const policy = createDestinationPolicy(() => [RELAY_IP], NO_INTERFACES);
    const lookup = answers({
      "mixed.test": ["93.184.216.34", "192.168.1.10"],
      "metadata.test": ["169.254.169.254"],
      "mapped.test": ["::ffff:10.0.0.1"],
      "nat64.test": ["64:ff9b::7f00:1"],
      "sixtofour.test": ["2002:c0a8:101::1"],
      "relay.test": [RELAY_IP],
    });
    for (const name of [
      "mixed.test",
      "metadata.test",
      "mapped.test",
      "nat64.test",
      "sixtofour.test",
      "relay.test",
    ]) {
      expect(await dialDestination(named(name), { policy, lookup, signal: signal() }), name).toBe(
        REFUSE.HOST,
      );
    }
    // The same reply as a name that does not exist: no way to tell the LAN's names apart.
    expect(await dialDestination(named("missing.test"), { policy, lookup, signal: signal() })).toBe(
      REFUSE.HOST,
    );
  });

  it("never looks up a name only the local network knows", async () => {
    const policy = createDestinationPolicy(() => [], NO_INTERFACES);
    const asked: string[] = [];
    const lookup: Lookup = async (name) => {
      asked.push(name);
      return ["93.184.216.34"];
    };
    for (const name of [
      "nas",
      "saids-macbook-pro.local",
      "router.home.arpa",
      "tv.lan",
      "db.internal",
    ]) {
      expect(await dialDestination(named(name), { policy, lookup, signal: signal() }), name).toBe(
        REFUSE.HOST,
      );
    }
    expect(asked).toEqual([]);
  });

  it("maps resolution failures and the deadline to SOCKS replies", async () => {
    const policy = createDestinationPolicy(() => [], NO_INTERFACES);
    expect(
      await dialDestination(named("missing.test"), {
        policy,
        lookup: answers({}),
        signal: signal(),
      }),
    ).toBe(REFUSE.HOST);
    expect(
      await dialDestination(named("empty.test"), {
        policy,
        lookup: answers({ "empty.test": [] }),
        signal: signal(),
      }),
    ).toBe(REFUSE.HOST);
    const never: Lookup = () => new Promise(() => {});
    expect(
      await dialDestination(named("slow.test"), {
        policy,
        lookup: never,
        signal: signal(),
        timeoutMs: 20,
      }),
    ).toBe(REFUSE.TTL);
    expect(
      await dialDestination(named("slow.test"), {
        policy,
        lookup: never,
        signal: signal(),
        lookupTimeoutMs: 20,
      }),
    ).toBe(REFUSE.TTL);
    expect(DIAL_TIMEOUT_MS).toBe(10_000);
    expect(LOOKUP_TIMEOUT_MS).toBeLessThan(DIAL_TIMEOUT_MS);
  });

  it("stops when the stream is reset, without calling it a timeout", async () => {
    const abort = new AbortController();
    const dialing = dialDestination(named("slow.test"), {
      policy: createDestinationPolicy(() => [], NO_INTERFACES),
      lookup: () => new Promise(() => {}),
      signal: abort.signal,
    });
    abort.abort();
    expect(await dialing).toBe(REFUSE.GENERAL);
  });

  it("connects to the checked address, never the name, and checks the peer it reached", async () => {
    const port = await site();
    // "site.test" resolves nowhere but here: a socket that reconnected by name would fail.
    const lookup = answers({ "site.test": ["127.0.0.1"] });
    const socket = await dialDestination(named("site.test", port), {
      policy: OPEN,
      lookup,
      signal: signal(),
    });
    expect(typeof socket).toBe("object");
    sockets.push(socket as Socket);
    expect((socket as Socket).remoteAddress).toBe("127.0.0.1");

    let checks = 0;
    const once: DestinationPolicy = { allowsPort: () => true, allowsAddress: () => checks++ === 0 };
    expect(
      await dialDestination(
        { atyp: 1, host: "127.0.0.1", port },
        { policy: once, signal: signal() },
      ),
    ).toBe(REFUSE.RULESET);
    expect(checks).toBe(2);
  });

  /** A public address of the machine running the tests (a global IPv6 one, say), if it has one. */
  const own = Object.values(networkInterfaces())
    .flat()
    .find((info) => info && !info.internal && !isPrivateAddress(info.address));

  it.skipIf(!own)(
    "refuses this machine's own public address with the real interfaces",
    async () => {
      const address = own?.address ?? "";
      let reached = false;
      const server = createServer((socket) => {
        reached = true;
        socket.destroy();
      });
      servers.push(server);
      server.listen(0, address);
      await once(server, "listening");
      const port = (server.address() as AddressInfo).port;
      // Any port, so a server needs no privileges; the address is what is checked.
      const policy = { ...createDestinationPolicy(() => []), allowsPort: () => true };
      const atyp = address.includes(":") ? (4 as const) : (1 as const);
      expect(
        await dialDestination({ atyp, host: address, port }, { policy, signal: signal() }),
      ).toBe(REFUSE.RULESET);
      expect(
        await dialDestination(named("mac.test", port), {
          policy,
          lookup: answers({ "mac.test": [address] }),
          signal: signal(),
        }),
      ).toBe(REFUSE.HOST);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(reached).toBe(false);
    },
  );

  it("reports a refused connection as refused", async () => {
    const port = await site();
    await new Promise<void>((resolve) => servers.pop()?.close(() => resolve()));
    expect(
      await dialDestination(
        { atyp: 1, host: "127.0.0.1", port },
        { policy: OPEN, signal: signal() },
      ),
    ).toBe(REFUSE.REFUSED);
  });
});
