import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { MessageBlock } from "@hush/contracts";
import type { SafeFetch, SafeFetchOptions } from "@hush/core";
import {
  createMemoryRepos,
  logout,
  onboard,
  SITE_ICON_HOSTS_RECHECK_MS,
  SITE_ICON_MISS_TTL_MS,
  SITE_ICON_TTL_MS,
} from "@hush/core";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const BOT_ID = "00000000-0000-4000-8000-000000000001";
const SITE = "plume.example";
const ICON_URL = `/site-icon/${BOT_ID}/${SITE}`;
const HOME_PAGE =
  '<!doctype html><html><head><link rel="icon" type="image/png" sizes="32x32" href="/icon.png"></head><body></body></html>';

interface Page {
  status?: number;
  text?: string;
  bytes?: Uint8Array;
  contentType?: string;
}

/** Holds every read until `release`; `entered` settles once the first read has begun. */
function readGate() {
  let enter = () => {};
  let release = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wait = () => {
    enter();
    return open;
  };
  return { entered, release, wait };
}

/** A scripted SafeFetch with both reads; every call is recorded. */
function fakeFetch(
  pages: Record<string, Page>,
  gate?: ReturnType<typeof readGate>,
): SafeFetch & { calls: string[] } {
  const calls: string[] = [];
  const answer = async (url: string, options: SafeFetchOptions) => {
    await gate?.wait();
    calls.push(url);
    const page = pages[url] ?? { status: 404, text: "" };
    return {
      status: page.status ?? 200,
      finalUrl: url,
      body: (page.bytes ?? new TextEncoder().encode(page.text ?? "")).subarray(0, options.maxBytes),
      contentType: page.contentType ?? "text/html",
    };
  };
  return {
    calls,
    async fetchText(url, options) {
      const { body, ...rest } = await answer(url, options);
      return { ...rest, text: new TextDecoder().decode(body) };
    },
    async fetchBytes(url, options) {
      const { body, ...rest } = await answer(url, options);
      return { ...rest, bytes: body };
    },
  };
}

const sitePages = (): Record<string, Page> => ({
  [`https://${SITE}/`]: { text: HOME_PAGE },
  [`https://${SITE}/icon.png`]: { bytes: PNG, contentType: "image/png" },
});

async function harness(
  options: {
    pages?: Record<string, Page>;
    fetch?: boolean;
    webDist?: string;
    gate?: ReturnType<typeof readGate>;
  } = {},
) {
  const repos = createMemoryRepos();
  let clock = Date.parse("2026-10-12T09:00:00.000Z");
  const now = () => new Date(clock);
  const services = { repos, now };
  const owner = await onboard(services);
  const other = await onboard(services);
  await repos.bots.create({
    id: BOT_ID,
    userId: owner.user.id,
    name: "CMO",
    description: "",
    character: "lens",
    createdAt: now(),
  });
  const say = (blocks: MessageBlock[]) =>
    repos.messages.append(BOT_ID, (seq) => ({
      id: `message-${seq}`,
      botId: BOT_ID,
      seq,
      role: seq === 1 ? "user" : "bot",
      blocks,
      createdAt: now(),
    }));
  await say([{ kind: "site", id: "site", url: `https://${SITE}/` }]);
  const fetch = fakeFetch(options.pages ?? sitePages(), options.gate);
  const app = createApp({
    repos,
    now,
    secureCookies: false,
    scheduleTickMs: 0,
    ...(options.fetch === false ? {} : { fetch }),
    ...(options.webDist ? { webDist: options.webDist } : {}),
  });
  const headers = { cookie: `hush_session_3102=${owner.session.token}` };
  return {
    app,
    fetch,
    headers,
    owner,
    other,
    services,
    say,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("GET /site-icon/:botId/:host", () => {
  it("serves the icon of the bot's site as a checked image with strict headers", async () => {
    const { app, fetch, headers } = await harness();
    const response = await app.request(ICON_URL, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-length")).toBe(String(PNG.byteLength));
    expect(response.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(fetch.calls).toEqual([`https://${SITE}/`, `https://${SITE}/icon.png`]);
  });

  it("needs a session, the bot's owner and a same-site caller, before reading anything", async () => {
    const { app, fetch, headers, other, owner, services } = await harness();
    expect((await app.request(ICON_URL)).status).toBe(401);
    const foreign = await app.request(ICON_URL, {
      headers: { cookie: `hush_session_3102=${other.session.token}` },
    });
    expect(foreign.status).toBe(404);
    expect(foreign.headers.get("cache-control")).toBe("no-store");
    expect(
      (
        await app.request(ICON_URL, {
          headers: { ...headers, origin: "https://untrusted.example" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await app.request(ICON_URL, { headers: { ...headers, "sec-fetch-site": "cross-site" } }))
        .status,
    ).toBe(403);
    for (const url of [
      `/site-icon/00000000-0000-4000-8000-000000000099/${SITE}`,
      `/site-icon/..%2Fbot/${SITE}`,
      `/site-icon/${BOT_ID}`,
    ]) {
      expect((await app.request(url, { headers })).status).toBe(404);
    }
    await logout(services, owner.session.token);
    expect((await app.request(ICON_URL, { headers })).status).toBe(401);
    expect(fetch.calls).toEqual([]);
  });

  it("reads only hosts the bot names: its site, www. of it, and its fix pages", async () => {
    const { app, fetch, headers, say, advance } = await harness({
      pages: {
        ...sitePages(),
        "https://www.plume.example/": { text: HOME_PAGE },
        "https://www.plume.example/icon.png": { bytes: PNG, contentType: "image/png" },
        "https://blog.example.org/": { text: HOME_PAGE },
        "https://blog.example.org/icon.png": { bytes: PNG, contentType: "image/png" },
      },
    });
    for (const host of [
      "other.example.com",
      "localhost",
      "127.0.0.1",
      "169.254.169.254",
      "plume.example:8080",
      "plume.example%2Fadmin",
      "%2e%2e",
    ]) {
      const response = await app.request(`/site-icon/${BOT_ID}/${host}`, { headers });
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).not.toContain("image");
      // A fixed body (the route's, or the router's for a path it never matches): no host in it.
      expect(['{"error":"not found"}', "404 Not Found"]).toContain(await response.text());
    }
    expect(fetch.calls).toEqual([]);
    expect((await app.request(`/site-icon/${BOT_ID}/WWW.Plume.Example`, { headers })).status).toBe(
      200,
    );
    await say([
      {
        kind: "marketing",
        id: "fixes",
        version: 1,
        card: {
          type: "fixes",
          objective: "Clearer search results.",
          fixes: [
            {
              id: "title",
              url: "https://blog.example.org/post",
              kind: "title",
              before: "Old",
              after: "New",
              why: "Clearer.",
              path: "manual",
            },
          ],
        },
      },
    ]);
    // The bot's hosts were just read; a card that names a new host counts once they are re-read.
    const blog = `/site-icon/${BOT_ID}/blog.example.org`;
    expect((await app.request(blog, { headers })).status).toBe(404);
    advance(SITE_ICON_HOSTS_RECHECK_MS);
    expect((await app.request(blog, { headers })).status).toBe(200);
    expect(fetch.calls.some((url) => url.includes("other.example.com"))).toBe(false);
  });

  it("drops an icon whose slow read outlived the owner's session", async () => {
    const gate = readGate();
    const { app, fetch, headers, owner, services } = await harness({ gate });
    const pending = app.request(ICON_URL, { headers });
    await gate.entered;
    await logout(services, owner.session.token);
    gate.release();
    const response = await pending;
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).not.toContain("image");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetch.calls).toContain(`https://${SITE}/icon.png`);
  });

  it("serves a cached icon without fetching again, for a day", async () => {
    const { app, fetch, headers, advance } = await harness();
    expect((await app.request(ICON_URL, { headers })).status).toBe(200);
    const calls = fetch.calls.length;
    const again = await app.request(ICON_URL, { headers });
    expect(again.status).toBe(200);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(PNG);
    expect(fetch.calls).toHaveLength(calls);
    advance(SITE_ICON_TTL_MS);
    expect((await app.request(ICON_URL, { headers })).status).toBe(200);
    expect(fetch.calls.length).toBeGreaterThan(calls);
  });

  it("answers 404 for a site without an icon, and remembers that for an hour", async () => {
    const { app, fetch, headers, advance } = await harness({
      pages: {
        [`https://${SITE}/`]: { text: "<title>No icon</title>" },
        [`https://${SITE}/favicon.ico`]: { text: "<svg></svg>", contentType: "image/svg+xml" },
      },
    });
    const first = await app.request(ICON_URL, { headers });
    expect(first.status).toBe(404);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("content-type")).not.toContain("image");
    expect(fetch.calls).toEqual([`https://${SITE}/`, `https://${SITE}/favicon.ico`]);
    expect((await app.request(ICON_URL, { headers })).status).toBe(404);
    expect(fetch.calls).toHaveLength(2);
    advance(SITE_ICON_MISS_TTL_MS);
    expect((await app.request(ICON_URL, { headers })).status).toBe(404);
    expect(fetch.calls).toHaveLength(4);
  });

  it("serves no icon when the server has no fetch", async () => {
    const { app, headers } = await harness({ fetch: false });
    expect((await app.request(ICON_URL, { headers })).status).toBe(404);
  });
});

describe("/site-icon on the API origin", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("is never answered by the web app", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "hush-web-"));
    await writeFile(path.join(dir, "index.html"), "<!doctype html><title>Hush</title>");
    const { app } = await harness({ webDist: dir });
    const response = await app.request(ICON_URL);
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("<title>Hush</title>");
  });
});
