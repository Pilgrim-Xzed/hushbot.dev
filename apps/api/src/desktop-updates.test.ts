import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDesktopUpdatesApp,
  DESKTOP_UPDATE_ASSET,
  DESKTOP_UPDATES_CHANNEL_FILE,
  DESKTOP_UPDATES_PREFIX,
} from "./desktop-updates.js";

const UPSTREAM = "https://releases.example.test/hush/latest/download";

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  signal: AbortSignal | null | undefined;
}

interface FakeUpstream {
  fetchImpl: typeof fetch;
  seen: Seen[];
}

/** Records every upstream call; `respond` builds the reply from what was asked. */
function fakeUpstream(respond: (seen: Seen) => Response | Promise<Response>): FakeUpstream {
  const seen: Seen[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const call: Seen = {
      url: input instanceof URL ? input.href : input instanceof Request ? input.url : input,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      signal: init?.signal,
    };
    seen.push(call);
    return respond(call);
  };
  return { fetchImpl, seen };
}

/** A body that arrives in chunks, so streaming (not buffering) is what is tested. */
function chunked(parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
}

const YML = ["version: 1.2.3\n", "files:\n", "  - url: Hush-1.2.3-universal.zip\n"];

function withUpstream(respond: (seen: Seen) => Response | Promise<Response>) {
  const upstream = fakeUpstream(respond);
  const app = createDesktopUpdatesApp({ upstream: UPSTREAM, fetchImpl: upstream.fetchImpl });
  return { app, ...upstream };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("desktop updates feed", () => {
  it("names the prefix the API must mount and exempt", () => {
    expect(DESKTOP_UPDATES_PREFIX).toBe("/desktop/updates");
    expect(DESKTOP_UPDATES_CHANNEL_FILE).toBe("latest-mac.yml");
  });

  it("streams the channel file through with no-cache", async () => {
    const { app, seen } = withUpstream(
      () =>
        new Response(chunked(YML), {
          status: 200,
          headers: {
            "content-type": "text/yaml",
            etag: '"abc"',
            "last-modified": "Mon, 06 Oct 2025 00:00:00 GMT",
          },
        }),
    );
    const response = await app.request("/latest-mac.yml");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("content-type")).toBe("text/yaml; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(response.headers.get("etag")).toBe('"abc"');
    expect(response.headers.get("last-modified")).toBe("Mon, 06 Oct 2025 00:00:00 GMT");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe(YML.join(""));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(`${UPSTREAM}/latest-mac.yml`);
    expect(seen[0]?.method).toBe("GET");
  });

  it("ignores the updater's cache-busting query and never forwards it", async () => {
    const { app, seen } = withUpstream(() => new Response("version: 1.2.3\n"));
    const response = await app.request("/latest-mac.yml?noCache=1abc2def");
    expect(response.status).toBe(200);
    expect(seen[0]?.url).toBe(`${UPSTREAM}/latest-mac.yml`);
  });

  it("accepts an upstream base with a trailing slash", async () => {
    const upstream = fakeUpstream(() => new Response("ok"));
    const app = createDesktopUpdatesApp({
      upstream: `${UPSTREAM}/`,
      fetchImpl: upstream.fetchImpl,
    });
    await app.request("/Hush-1.2.3-universal.zip");
    expect(upstream.seen[0]?.url).toBe(`${UPSTREAM}/Hush-1.2.3-universal.zip`);
  });

  it("serves versioned assets as immutable and streams the body", async () => {
    const { app, seen } = withUpstream(
      () =>
        new Response(chunked(["zip-", "bytes"]), {
          status: 200,
          headers: {
            "content-type": "application/zip",
            "content-length": "9",
            "accept-ranges": "bytes",
          },
        }),
    );
    for (const name of ["Hush-1.2.3-universal.zip", "Hush-1.2.3-universal.zip.blockmap"]) {
      const response = await app.request(`/${name}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(response.headers.get("content-type")).toBe("application/octet-stream");
      expect(response.headers.get("content-disposition")).toBe("attachment");
      expect(response.headers.get("content-length")).toBe("9");
      expect(response.headers.get("accept-ranges")).toBe("bytes");
      expect(await response.text()).toBe("zip-bytes");
    }
    expect(seen.map((call) => call.url)).toEqual([
      `${UPSTREAM}/Hush-1.2.3-universal.zip`,
      `${UPSTREAM}/Hush-1.2.3-universal.zip.blockmap`,
    ]);
  });

  it("passes Range through and keeps the multipart type the updater parses", async () => {
    const { app, seen } = withUpstream((call) => {
      expect(call.headers.get("range")).toBe("bytes=0-3, 8-11");
      expect(call.headers.get("if-range")).toBe('"abc"');
      return new Response(chunked(["part"]), {
        status: 206,
        headers: {
          "content-type": "multipart/byteranges; boundary=x",
          "content-range": "bytes 0-3/9",
          "accept-ranges": "bytes",
        },
      });
    });
    const response = await app.request("/Hush-1.2.3-universal.zip", {
      headers: { range: "bytes=0-3, 8-11", "if-range": '"abc"' },
    });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-3/9");
    expect(response.headers.get("content-type")).toBe("multipart/byteranges; boundary=x");
    expect(await response.text()).toBe("part");
    expect(seen).toHaveLength(1);
  });

  it("pins the type on a single-range 206 and on anything that is not multipart", async () => {
    const types = [
      "application/zip",
      "text/html",
      "multipart/byteranges",
      "multipart/x-mixed; boundary=x",
    ];
    const { app } = withUpstream(
      (call) =>
        new Response("part", {
          status: 206,
          headers: {
            "content-type": types[Number(call.headers.get("range")?.at(-1))] ?? "",
            "content-range": "bytes 0-3/9",
          },
        }),
    );
    for (const index of types.keys()) {
      const response = await app.request("/Hush-1.2.3-universal.zip", {
        headers: { range: `bytes=0-${index}` },
      });
      expect(response.status, types[index]).toBe(206);
      expect(response.headers.get("content-type"), types[index]).toBe("application/octet-stream");
    }
  });

  it("relays a bad range (416) as status only and a conditional miss (304) without a body", async () => {
    const { app } = withUpstream((call) =>
      call.headers.has("range")
        ? new Response("<html>upstream</html>", {
            status: 416,
            headers: { "content-range": "bytes */9", "content-type": "text/html" },
          })
        : new Response(null, { status: 304, headers: { etag: '"abc"' } }),
    );
    const bad = await app.request("/Hush-1.2.3-universal.zip", { headers: { range: "bytes=99-" } });
    expect(bad.status).toBe(416);
    expect(bad.headers.get("content-range")).toBeNull();
    expect(bad.headers.get("content-type")).toBe("application/json");
    expect(bad.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await bad.text()).toBe('{"error":"range"}');
    const same = await app.request("/latest-mac.yml", { headers: { "if-none-match": '"abc"' } });
    expect(same.status).toBe(304);
    expect(same.headers.get("etag")).toBe('"abc"');
    expect(same.body).toBeNull();
  });

  it("answers HEAD by asking upstream for HEAD and sends headers only", async () => {
    const { app, seen } = withUpstream(
      () =>
        new Response(null, {
          status: 200,
          headers: {
            "content-length": "4096",
            "accept-ranges": "bytes",
            "content-type": "application/zip",
          },
        }),
    );
    const response = await app.request("/Hush-1.2.3-universal.zip", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("4096");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(response.body).toBeNull();
    expect(seen[0]?.method).toBe("HEAD");
  });

  it("never forwards cookies, authorization or the updater's identifying headers", async () => {
    const { app, seen } = withUpstream(() => new Response("ok"));
    await app.request("/latest-mac.yml", {
      headers: {
        cookie: "hush_session_3102=secret",
        authorization: "Bearer secret",
        "x-user-staging-id": "0",
        "user-agent": "electron-updater/6",
        range: "bytes=0-1",
        "if-none-match": '"abc"',
        "if-modified-since": "Mon, 06 Oct 2025 00:00:00 GMT",
      },
    });
    const forwarded = seen[0]?.headers;
    expect(forwarded?.has("cookie")).toBe(false);
    expect(forwarded?.has("authorization")).toBe(false);
    expect(forwarded?.has("x-user-staging-id")).toBe(false);
    expect(forwarded?.has("user-agent")).toBe(false);
    expect([...(forwarded?.keys() ?? [])].sort()).toEqual([
      "accept-encoding",
      "if-modified-since",
      "if-none-match",
      "range",
    ]);
  });

  it("strips Set-Cookie and every other upstream header it does not need", async () => {
    const { app } = withUpstream(
      () =>
        new Response("ok", {
          headers: {
            "set-cookie": "tracker=1; Path=/",
            "x-amz-request-id": "abc",
            server: "nginx",
            "cache-control": "max-age=1",
            "content-type": "text/plain",
          },
        }),
    );
    const response = await app.request("/latest-mac.yml");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-amz-request-id")).toBeNull();
    expect(response.headers.get("server")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("content-type")).toBe("text/yaml; charset=utf-8");
  });

  it("asks upstream for identity bytes so lengths and bodies match", async () => {
    const { app, seen } = withUpstream(() => new Response("ok"));
    await app.request("/Hush-1.2.3-universal.zip");
    await app.request("/latest-mac.yml");
    for (const call of seen) expect(call.headers.get("accept-encoding")).toBe("identity");
  });

  it("drops the upstream length when upstream compressed anyway", async () => {
    const { app } = withUpstream(
      (call) =>
        new Response(chunked(YML), {
          headers: {
            "content-length": "84",
            "content-encoding": call.url.endsWith(".yml") ? "gzip" : "identity",
            "accept-ranges": "bytes",
          },
        }),
    );
    const decoded = await app.request("/latest-mac.yml");
    expect(decoded.status).toBe(200);
    expect(decoded.headers.get("content-length")).toBeNull();
    expect(decoded.headers.get("content-encoding")).toBeNull();
    expect(await decoded.text()).toBe(YML.join(""));
    const plain = await app.request("/Hush-1.2.3-universal.zip");
    expect(plain.headers.get("content-length")).toBe("84");
  });

  it("aborts the upstream request when the client goes away", async () => {
    const { app, seen } = withUpstream(
      (call) =>
        new Promise<Response>((_, reject) => {
          call.signal?.addEventListener("abort", () => reject(call.signal?.reason), { once: true });
        }),
    );
    const controller = new AbortController();
    const pending = app.request("/Hush-1.2.3-universal.zip", { signal: controller.signal });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.signal?.aborted).toBe(false);
    controller.abort();
    expect(seen[0]?.signal?.aborted).toBe(true);
    expect((await pending).status).toBe(502);
  });

  it("rejects every name that is not the channel file or a Hush universal asset", async () => {
    const { app, seen } = withUpstream(() => new Response("leak"));
    const names = [
      "latest.yml",
      "latest-linux.yml",
      "beta-mac.yml",
      "Hush-1.2.3-arm64.zip",
      "Hush-1.2.3-universal.dmg",
      "Hush-1.2.3-universal.zip.sig",
      "Hush-1.2-universal.zip",
      "hush-1.2.3-universal.zip",
      "Other-1.2.3-universal.zip",
      "Hush-1.2.3-universal.zip.blockmap.blockmap",
      "..%2Flatest-mac.yml",
      "..%2F..%2FHush-1.2.3-universal.zip",
      "Hush-1.2.3-universal.zip%2F..%2Flatest-mac.yml",
      "Hush-1.2.3-universal.zip/",
      "nested/Hush-1.2.3-universal.zip",
      "Hush-1.2.3-universal.zip%00.txt",
      "",
    ];
    for (const name of names) {
      const response = await app.request(`/${name}`);
      expect(response.status, name).toBe(404);
      expect(await response.text(), name).not.toContain("leak");
    }
    expect(seen).toHaveLength(0);
  });

  it("only allows the three-part universal zip and its blockmap", () => {
    expect(DESKTOP_UPDATE_ASSET.test("Hush-0.1.0-universal.zip")).toBe(true);
    expect(DESKTOP_UPDATE_ASSET.test("Hush-10.20.30-universal.zip.blockmap")).toBe(true);
    expect(DESKTOP_UPDATE_ASSET.test("Hush-1.2.3-universal.zip\n")).toBe(false);
    expect(DESKTOP_UPDATE_ASSET.test("Hush-1.2.3-beta-universal.zip")).toBe(false);
  });

  it("refuses other methods under the prefix", async () => {
    const { app, seen } = withUpstream(() => new Response("ok"));
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const response = await app.request("/latest-mac.yml", { method });
      expect(response.status, method).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });

  it("is 404 for everything when no upstream is configured, without calling out", async () => {
    const upstream = fakeUpstream(() => new Response("ok"));
    const app = createDesktopUpdatesApp({ upstream: null, fetchImpl: upstream.fetchImpl });
    for (const name of [
      "latest-mac.yml",
      "Hush-1.2.3-universal.zip",
      "Hush-1.2.3-universal.zip.blockmap",
    ]) {
      const response = await app.request(`/${name}`);
      expect(response.status).toBe(404);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    expect(upstream.seen).toHaveLength(0);
  });

  it("answers 502 when upstream is unreachable or misbehaves, saying nothing about it", async () => {
    const spies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "info"),
    ];
    const { app } = withUpstream((call) => {
      if (call.url.endsWith(".blockmap")) return new Response("boom", { status: 500 });
      if (call.url.endsWith(".zip")) return new Response("moved", { status: 302 });
      throw new Error("ECONNREFUSED https://releases.example.test");
    });
    const down = await app.request("/latest-mac.yml");
    expect(down.status).toBe(502);
    expect(await down.text()).toBe('{"error":"upstream"}');
    const broken = await app.request("/Hush-1.2.3-universal.zip.blockmap");
    expect(broken.status).toBe(502);
    expect(await broken.text()).not.toContain("boom");
    const unfollowed = await app.request("/Hush-1.2.3-universal.zip");
    expect(unfollowed.status).toBe(502);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("relays an upstream 404 as status only, so a missing old blockmap is told apart", async () => {
    const { app } = withUpstream(
      () =>
        new Response("<html><script>fetch('/rpc/whoami')</script></html>", {
          status: 404,
          headers: { "content-type": "text/html", "set-cookie": "logged_in=no" },
        }),
    );
    const response = await app.request("/Hush-1.0.0-universal.zip.blockmap");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toBe('{"error":"not found"}');
  });

  it("works mounted at the prefix and leaves the rest of the host app alone", async () => {
    const { app: feed, seen } = withUpstream(() => new Response("version: 1.2.3\n"));
    const host = new Hono();
    host.route(DESKTOP_UPDATES_PREFIX, feed);
    host.get("/healthz", (c) => c.json({ ok: true }));
    const yml = await host.request("/desktop/updates/latest-mac.yml?noCache=1");
    expect(yml.status).toBe(200);
    expect(await yml.text()).toBe("version: 1.2.3\n");
    expect((await host.request("/desktop/updates/other")).status).toBe(404);
    expect((await host.request("/healthz")).status).toBe(200);
    expect(seen).toHaveLength(1);
  });
});
