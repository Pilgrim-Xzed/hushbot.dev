import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import type { SafeFetchOptions } from "@hush/core";
import { UnsafeUrlError } from "@hush/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RawResponse, ResolvedAddress, Transport } from "./safe-fetch.js";
import { createSafeFetch, decodeBody, nodeTransport, SAFE_FETCH_USER_AGENT } from "./safe-fetch.js";

const PUBLIC: ResolvedAddress = { address: "93.184.216.34", family: 4 };
const PUBLIC_6: ResolvedAddress = { address: "2606:4700:4700::1111", family: 6 };
const PRIVATE: ResolvedAddress = { address: "10.0.0.1", family: 4 };
const OPTIONS = { maxBytes: 1024, timeoutMs: 5_000 };
/** A PNG signature and two bytes that are not UTF-8: text decoding would mangle them. */
const BINARY = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);

interface FakeResponse {
  status?: number;
  headers?: Record<string, string | undefined>;
  text?: string;
  bytes?: Uint8Array;
}

function fakeNetwork(responses: Record<string, FakeResponse>) {
  const names: Record<string, ResolvedAddress[]> = {
    "example.com": [PUBLIC],
    "six.example": [PUBLIC_6],
    "mixed.example": [PUBLIC, PRIVATE],
    "private.example": [PRIVATE],
    "empty.example": [],
  };
  const lookups: string[] = [];
  const sent: { url: string; address: ResolvedAddress; userAgent: string; maxBytes: number }[] = [];
  const lookup = async (hostname: string) => {
    lookups.push(hostname);
    const found = names[hostname];
    if (!found) throw new Error("ENOTFOUND");
    return found;
  };
  const transport: Transport = async (url, address, options) => {
    sent.push({
      url: url.href,
      address,
      userAgent: options.userAgent,
      maxBytes: options.maxBytes,
    });
    const response = responses[url.href] ?? { status: 404 };
    return {
      status: response.status ?? 200,
      headers: response.headers ?? {},
      body: response.bytes ?? new TextEncoder().encode(response.text ?? ""),
    };
  };
  return { lookup, transport, lookups, sent };
}

/** Either read, its body as UTF-8 text so one suite can check both. */
type Read = (
  fetch: ReturnType<typeof createSafeFetch>,
  url: string,
  options: SafeFetchOptions,
) => Promise<{ status: number; finalUrl: string; contentType: string; body: string }>;

const READS: [name: string, read: Read][] = [
  [
    "fetchText",
    async (fetch, url, options) => {
      const { text, ...rest } = await fetch.fetchText(url, options);
      return { ...rest, body: text };
    },
  ],
  [
    "fetchBytes",
    async (fetch, url, options) => {
      const { bytes, ...rest } = await fetch.fetchBytes(url, options);
      return { ...rest, body: new TextDecoder().decode(bytes) };
    },
  ],
];

// The SSRF guarantees are one exchange's: every read runs the same suite.
describe.each(READS)("createSafeFetch().%s", (_name, read) => {
  it("resolves once, pins the address and reports the final URL and media type", async () => {
    const net = fakeNetwork({
      "https://example.com/a": {
        text: "<title>A</title>",
        headers: { "content-type": "Text/HTML; charset=UTF-8" },
      },
    });
    const fetch = createSafeFetch(net);
    await expect(read(fetch, "https://example.com/a", OPTIONS)).resolves.toEqual({
      status: 200,
      finalUrl: "https://example.com/a",
      body: "<title>A</title>",
      contentType: "text/html",
    });
    expect(net.lookups).toEqual(["example.com"]);
    expect(net.sent).toEqual([
      {
        url: "https://example.com/a",
        address: PUBLIC,
        userAgent: SAFE_FETCH_USER_AGENT,
        maxBytes: OPTIONS.maxBytes,
      },
    ]);
  });

  it("connects to a public IP literal without a lookup, IPv6 included", async () => {
    const net = fakeNetwork({});
    const fetch = createSafeFetch(net);
    await read(fetch, "https://93.184.216.34/", OPTIONS);
    await read(fetch, "https://[2606:4700:4700::1111]/x", OPTIONS);
    await read(fetch, "https://six.example/", OPTIONS);
    expect(net.lookups).toEqual(["six.example"]);
    expect(net.sent.map((call) => call.address)).toEqual([PUBLIC, PUBLIC_6, PUBLIC_6]);
  });

  it("refuses a name that resolves to any private address, and a refused URL, before connecting", async () => {
    const net = fakeNetwork({});
    const fetch = createSafeFetch(net);
    for (const url of [
      "https://private.example/",
      "https://mixed.example/",
      "http://localhost/",
      "http://169.254.169.254/",
      "https://example.com:8443/",
      "https://user:pass@example.com/",
      "file:///etc/passwd",
    ]) {
      await expect(read(fetch, url, OPTIONS)).rejects.toBeInstanceOf(UnsafeUrlError);
    }
    expect(net.sent).toEqual([]);
    expect(net.lookups).toEqual(["private.example", "mixed.example"]);
  });

  it("reports a name that does not resolve as a network failure", async () => {
    const fetch = createSafeFetch(fakeNetwork({}));
    await expect(read(fetch, "https://nowhere.example/", OPTIONS)).rejects.toMatchObject({
      name: "FetchFailedError",
      reason: "network",
    });
    await expect(read(fetch, "https://empty.example/", OPTIONS)).rejects.toMatchObject({
      reason: "network",
    });
  });

  it("follows redirects through the same gate, five hops at most", async () => {
    const net = fakeNetwork({
      "https://example.com/start": { status: 301, headers: { location: "/next" } },
      "https://example.com/next": { status: 302, headers: { location: "https://six.example/end" } },
      "https://six.example/end": { text: "done", headers: { "content-type": "text/plain" } },
      "https://example.com/private": { status: 307, headers: { location: "http://10.0.0.1/" } },
      "https://example.com/name": {
        status: 307,
        headers: { location: "https://private.example/" },
      },
      "https://example.com/scheme": { status: 308, headers: { location: "ftp://example.com/" } },
      "https://example.com/bad": { status: 302, headers: { location: "http://[/" } },
      "https://example.com/stay": { status: 302, text: "no location" },
      "https://example.com/loop": { status: 302, headers: { location: "/loop" } },
    });
    const fetch = createSafeFetch(net);
    await expect(read(fetch, "https://example.com/start", OPTIONS)).resolves.toMatchObject({
      status: 200,
      finalUrl: "https://six.example/end",
      body: "done",
      contentType: "text/plain",
    });
    expect(net.sent.map((call) => [call.url, call.address.address])).toEqual([
      ["https://example.com/start", PUBLIC.address],
      ["https://example.com/next", PUBLIC.address],
      ["https://six.example/end", PUBLIC_6.address],
    ]);
    await expect(read(fetch, "https://example.com/private", OPTIONS)).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    await expect(read(fetch, "https://example.com/name", OPTIONS)).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    await expect(read(fetch, "https://example.com/scheme", OPTIONS)).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    await expect(read(fetch, "https://example.com/bad", OPTIONS)).rejects.toMatchObject({
      reason: "protocol",
    });
    await expect(read(fetch, "https://example.com/stay", OPTIONS)).resolves.toMatchObject({
      status: 302,
      body: "no location",
    });
    const before = net.sent.length;
    await expect(read(fetch, "https://example.com/loop", OPTIONS)).rejects.toMatchObject({
      reason: "redirects",
    });
    expect(net.sent.length - before).toBe(6);
    expect(net.sent.some((call) => call.address.address === PRIVATE.address)).toBe(false);
  });

  it("gives up when the deadline passes between hops", async () => {
    const net = fakeNetwork({});
    const fetch = createSafeFetch(net);
    await expect(
      read(fetch, "https://example.com/", { ...OPTIONS, timeoutMs: 0 }),
    ).rejects.toMatchObject({
      reason: "timeout",
    });
    expect(net.sent).toEqual([]);
  });

  it("never puts the URL in an error", async () => {
    const fetch = createSafeFetch(fakeNetwork({}));
    for (const url of [
      "https://private.example/secret?token=1",
      "https://nowhere.example/secret",
    ]) {
      const error = await read(fetch, url, OPTIONS).catch((caught: unknown) => caught);
      expect(String(error)).not.toContain("secret");
      expect(JSON.stringify(error)).not.toContain("secret");
    }
  });
});

describe("createSafeFetch reads", () => {
  it("decodes text in its declared charset and hands bytes back untouched", async () => {
    const net = fakeNetwork({
      "https://example.com/latin": {
        bytes: new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
        headers: { "content-type": "text/html; charset=iso-8859-1" },
      },
      "https://example.com/icon.png": { bytes: BINARY, headers: { "content-type": "image/png" } },
    });
    const fetch = createSafeFetch(net);
    expect((await fetch.fetchText("https://example.com/latin", OPTIONS)).text).toBe("café");
    await expect(fetch.fetchBytes("https://example.com/icon.png", OPTIONS)).resolves.toEqual({
      status: 200,
      finalUrl: "https://example.com/icon.png",
      bytes: BINARY,
      contentType: "image/png",
    });
  });
});

describe("nodeTransport", () => {
  const seen: { host?: string; agent?: string; encoding?: string }[] = [];
  const server = createServer((req, res) => {
    seen.push({
      host: req.headers.host,
      agent: req.headers["user-agent"],
      encoding: req.headers["accept-encoding"] as string | undefined,
    });
    switch (req.url) {
      case "/text":
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end("héllo");
        return;
      case "/latin":
        res.writeHead(200, { "content-type": "text/html; charset=iso-8859-1" });
        res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
        return;
      case "/binary":
        res.writeHead(200, { "content-type": "image/png" });
        res.end(Buffer.from(BINARY));
        return;
      case "/gzip":
        res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
        res.end(gzipSync("<title>zipped</title>"));
        return;
      case "/big": {
        res.writeHead(200, { "content-type": "text/plain" });
        const chunk = Buffer.alloc(64 * 1024, "a");
        let sent = 0;
        const push = () => {
          while (sent < 4 * 1024 * 1024) {
            sent += chunk.length;
            if (!res.write(chunk)) {
              res.once("drain", push);
              return;
            }
          }
          res.end();
        };
        push();
        return;
      }
      case "/slow":
        return; // never answers; closed in afterAll
      case "/redirect":
        res.writeHead(302, { location: "/text" });
        res.end();
        return;
      default:
        res.writeHead(404, { "content-type": "text/html" });
        res.end("<h1>gone</h1>");
    }
  });
  let port = 0;
  const loopback: ResolvedAddress = { address: "127.0.0.1", family: 4 };
  const textOf = (response: RawResponse) =>
    decodeBody(response.body, response.headers["content-type"]);
  const get = (path: string, options: { maxBytes?: number; timeoutMs?: number } = {}) =>
    nodeTransport(new URL(`http://pinned.example:${port}${path}`), loopback, {
      maxBytes: options.maxBytes ?? 1024 * 1024,
      deadline: Date.now() + (options.timeoutMs ?? 5_000),
      userAgent: SAFE_FETCH_USER_AGENT,
    });

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("connects to the pinned address while presenting the URL's host", async () => {
    const response = await get("/text");
    expect(response.status).toBe(200);
    expect(textOf(response)).toBe("héllo");
    expect(response.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(seen.at(-1)).toEqual({
      host: `pinned.example:${port}`,
      agent: SAFE_FETCH_USER_AGENT,
      encoding: "gzip, deflate, br",
    });
  });

  it("decodes the declared charset and compressed bodies, and keeps binary bodies exact", async () => {
    expect(textOf(await get("/latin"))).toBe("café");
    expect(textOf(await get("/gzip"))).toBe("<title>zipped</title>");
    expect((await get("/binary")).body).toEqual(BINARY);
  });

  it("stops reading at maxBytes and drops the rest", async () => {
    const started = Date.now();
    const response = await get("/big", { maxBytes: 1000 });
    expect(response.status).toBe(200);
    expect(response.body.byteLength).toBe(1000);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("returns redirects and errors to the caller untouched", async () => {
    const redirect = await get("/redirect");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toBe("/text");
    const missing = await get("/missing");
    expect(missing.status).toBe(404);
    expect(textOf(missing)).toBe("<h1>gone</h1>");
  });

  it("times out on a silent server and on a deadline already passed", async () => {
    await expect(get("/slow", { timeoutMs: 100 })).rejects.toMatchObject({ reason: "timeout" });
    await expect(get("/text", { timeoutMs: -1 })).rejects.toMatchObject({ reason: "timeout" });
  });

  it("reports a refused connection as a network failure", async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const free = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    await expect(
      nodeTransport(new URL(`http://pinned.example:${free}/`), loopback, {
        maxBytes: 1024,
        deadline: Date.now() + 2_000,
        userAgent: SAFE_FETCH_USER_AGENT,
      }),
    ).rejects.toMatchObject({ reason: "network" });
  });

  it("works end to end behind createSafeFetch with a scripted resolver", async () => {
    // Policy still applies: the loopback address is refused, so the pinned
    // path is exercised through the transport seam, not a real connection.
    const fetch = createSafeFetch({ lookup: async () => [loopback] });
    await expect(fetch.fetchText("https://example.com/", OPTIONS)).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    await expect(fetch.fetchBytes("https://example.com/", OPTIONS)).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    vi.restoreAllMocks();
  });
});
