import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import {
  clientAddressBehind,
  keepAliveBehind,
  resolveListenHost,
  resolveTrustedProxy,
  resolveWebDist,
} from "./hosting.js";

describe("resolveListenHost", () => {
  it("binds loopback unless API_HOST says otherwise", () => {
    expect(resolveListenHost({})).toBe("127.0.0.1");
    expect(resolveListenHost({ API_HOST: " " })).toBe("127.0.0.1");
    expect(resolveListenHost({ API_HOST: "0.0.0.0" })).toBe("0.0.0.0");
  });
});

describe("resolveTrustedProxy", () => {
  it("trusts no proxy by default", () => {
    expect(resolveTrustedProxy({})).toBe("none");
    expect(resolveTrustedProxy({ HUSH_TRUSTED_PROXY: "none" })).toBe("none");
    expect(resolveTrustedProxy({ HUSH_TRUSTED_PROXY: "gclb" })).toBe("gclb");
  });

  it("refuses an unknown proxy", () => {
    expect(() => resolveTrustedProxy({ HUSH_TRUSTED_PROXY: "nginx" })).toThrow(
      /HUSH_TRUSTED_PROXY/,
    );
  });
});

describe("keepAliveBehind", () => {
  it("outlasts the Google load balancer's 600 s idle reuse, and only behind it", () => {
    expect(keepAliveBehind("gclb")).toBeGreaterThan(600_000);
    expect(keepAliveBehind("none")).toBeNull();
  });
});

describe("clientAddressBehind", () => {
  it("uses the socket peer without a trusted proxy", () => {
    expect(clientAddressBehind("none", "10.0.0.9", "203.0.113.7, 10.0.0.1")).toBe("10.0.0.9");
  });

  it("takes the second-to-last forwarded hop behind the Google balancer", () => {
    expect(clientAddressBehind("gclb", "35.191.0.2", "203.0.113.7, 34.0.0.1")).toBe("203.0.113.7");
    expect(clientAddressBehind("gclb", "35.191.0.2", "spoofed, 203.0.113.7, 34.0.0.1")).toBe(
      "203.0.113.7",
    );
  });

  it("falls back to the socket peer without a usable header", () => {
    expect(clientAddressBehind("gclb", "35.191.0.2", undefined)).toBe("35.191.0.2");
    expect(clientAddressBehind("gclb", "35.191.0.2", "203.0.113.7")).toBe("35.191.0.2");
    expect(clientAddressBehind("gclb", undefined, " , ")).toBeUndefined();
  });
});

describe("web app on the API origin", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const build = async () => {
    dir = await mkdtemp(path.join(tmpdir(), "hush-web-"));
    await writeFile(path.join(dir, "index.html"), "<!doctype html><title>Hush</title>");
    await mkdir(path.join(dir, "assets"));
    await writeFile(path.join(dir, "assets", "app-abc123.js"), "console.log('hi')");
    return dir;
  };

  it("resolves HUSH_WEB_DIST only when it holds a built app", async () => {
    expect(resolveWebDist({})).toBeNull();
    expect(() => resolveWebDist({ HUSH_WEB_DIST: path.join(tmpdir(), "nope-hush") })).toThrow(
      /HUSH_WEB_DIST/,
    );
    const root = await build();
    expect(resolveWebDist({ HUSH_WEB_DIST: root })).toBe(root);
  });

  it("serves files, falls back to index.html, and leaves API paths alone", async () => {
    const root = await build();
    const app = createApp({ repos: createMemoryRepos(), scheduleTickMs: 0, webDist: root });

    const index = await app.request("/");
    expect(index.status).toBe(200);
    expect(await index.text()).toContain("<title>Hush</title>");
    expect(index.headers.get("cache-control")).toBe("no-cache");
    expect(index.headers.get("x-frame-options")).toBe("DENY");
    expect(index.headers.get("referrer-policy")).toBe("no-referrer");
    expect(index.headers.get("x-content-type-options")).toBe("nosniff");

    const asset = await app.request("/assets/app-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    const deep = await app.request("/anything/else");
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain("<title>Hush</title>");

    expect((await app.request("/healthz")).headers.get("content-type")).toContain("json");
    expect((await app.request("/rpc/nothing")).status).toBe(404);
    expect((await app.request("/computers/x/frame")).status).not.toBe(200);
    expect((await app.request("/anything", { method: "POST" })).status).toBe(404);
  });

  it("stays out of the way without HUSH_WEB_DIST", async () => {
    const app = createApp({ repos: createMemoryRepos(), scheduleTickMs: 0 });
    expect((await app.request("/")).status).toBe(404);
  });
});
