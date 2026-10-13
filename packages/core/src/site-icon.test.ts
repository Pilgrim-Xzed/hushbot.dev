import type { MarketingBlock, MessageBlock } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { Message } from "./domain.js";
import { SITE_SNAPSHOT_PAGE_BYTES, SITE_SNAPSHOT_TIMEOUT_MS } from "./jobs/site-crawl.js";
import type { SafeFetch, SafeFetchOptions } from "./safe-fetch.js";
import { FetchFailedError, SAFE_FETCH_REDIRECTS_MAX, UnsafeUrlError } from "./safe-fetch.js";
import type { SiteIcon } from "./site-icon.js";
import {
  checkSiteIcon,
  createSiteIcons,
  fetchSiteIcon,
  SITE_ICON_CACHE_MAX,
  SITE_ICON_HOSTS_RECHECK_MS,
  SITE_ICON_HOSTS_TTL_MS,
  SITE_ICON_MAX_BYTES,
  SITE_ICON_MESSAGES_MAX,
  SITE_ICON_MISS_TTL_MS,
  SITE_ICON_TTL_MS,
  siteIconAllowed,
  siteIconHost,
  siteIconHosts,
  siteIconLinks,
} from "./site-icon.js";
import { parseAllowedUrl } from "./url-policy.js";

const SITE = "plume.example";
const HOME = `https://${SITE}/`;
/** A real 1×1 PNG. */
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
/** An ICO header with one 16-byte directory entry. */
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, ...new Array<number>(16).fill(0x10)]);
const GIF = new Uint8Array([...Buffer.from("GIF89a"), 1, 0, 1, 0, 0, 0, 0]);
const WEBP = new Uint8Array([...Buffer.from("RIFF"), 8, 0, 0, 0, ...Buffer.from("WEBPVP8 ")]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const HTML = new TextEncoder().encode("<!doctype html><title>Not an image</title>");

interface Route {
  status?: number;
  text?: string;
  bytes?: Uint8Array;
  contentType?: string;
  redirectTo?: string;
  error?: Error;
}

interface Call {
  read: "text" | "bytes";
  url: string;
  options: SafeFetchOptions;
}

/** A scripted SafeFetch with both reads: redirects through the URL policy, bodies cut at maxBytes. */
function fakeFetch(routes: Record<string, Route | string>, { bytes = true } = {}) {
  const calls: Call[] = [];
  const answer = (url: string, options: SafeFetchOptions) => {
    let current = url;
    for (let hop = 0; hop <= SAFE_FETCH_REDIRECTS_MAX; hop += 1) {
      if (!parseAllowedUrl(current)) throw new UnsafeUrlError();
      const found = routes[current] ?? { status: 404, text: "" };
      const route = typeof found === "string" ? { text: found } : found;
      if (route.error) throw route.error;
      if (route.redirectTo) {
        current = new URL(route.redirectTo, current).href;
        continue;
      }
      const body = route.bytes ?? new TextEncoder().encode(route.text ?? "");
      return {
        status: route.status ?? 200,
        finalUrl: current,
        body: body.subarray(0, options.maxBytes),
        contentType: route.contentType ?? "text/html",
      };
    }
    throw new FetchFailedError("redirects");
  };
  const fetch: SafeFetch = {
    async fetchText(url, options) {
      calls.push({ read: "text", url, options });
      const { body, ...rest } = answer(url, options);
      return { ...rest, text: new TextDecoder().decode(body) };
    },
    ...(bytes
      ? {
          async fetchBytes(url: string, options: SafeFetchOptions) {
            calls.push({ read: "bytes", url, options });
            const { body, ...rest } = answer(url, options);
            return { ...rest, bytes: body };
          },
        }
      : {}),
  };
  return { fetch, calls };
}

const page = (head: string) =>
  `<!doctype html><html><head>${head}</head><body><h1>Hi</h1></body></html>`;
const png = (bytes: Uint8Array = PNG): Route => ({ bytes, contentType: "image/png" });

describe("siteIconHost", () => {
  it("accepts a lowercased public host and refuses anything else", () => {
    expect(siteIconHost("plume.example")).toBe("plume.example");
    expect(siteIconHost("WWW.Plume.Example")).toBe("www.plume.example");
    expect(siteIconHost("xn--bcher-kva.de")).toBe("xn--bcher-kva.de");
    for (const value of [
      "",
      "localhost",
      "printer.local",
      "intranet",
      "127.0.0.1",
      "[::1]",
      "169.254.169.254",
      "plume.example:8443",
      "plume.example/path",
      "user@plume.example",
      "plume.example.",
      "bücher.de",
      "plume.example?x=1",
      `${"a".repeat(250)}.com`,
    ]) {
      expect(siteIconHost(value)).toBeNull();
    }
  });
});

describe("checkSiteIcon", () => {
  it("accepts a raster image whose bytes are its declared type, served as the checked type", () => {
    expect(checkSiteIcon(PNG, "image/png")).toEqual({ bytes: PNG, mediaType: "image/png" });
    expect(checkSiteIcon(ICO, "image/x-icon")?.mediaType).toBe("image/x-icon");
    expect(checkSiteIcon(ICO, "image/vnd.microsoft.icon")?.mediaType).toBe("image/x-icon");
    // An .ico that is really a PNG is common; it is served as what it is.
    expect(checkSiteIcon(PNG, "image/x-icon")?.mediaType).toBe("image/png");
    expect(checkSiteIcon(GIF, "image/gif")?.mediaType).toBe("image/gif");
    expect(checkSiteIcon(WEBP, "image/webp")?.mediaType).toBe("image/webp");
    expect(checkSiteIcon(JPEG, "image/jpeg")?.mediaType).toBe("image/jpeg");
  });

  it("refuses SVG, unknown types, mismatched magic bytes, empty and oversized bodies", () => {
    expect(checkSiteIcon(SVG, "image/svg+xml")).toBeNull();
    expect(checkSiteIcon(SVG, "image/png")).toBeNull();
    expect(checkSiteIcon(HTML, "image/png")).toBeNull();
    expect(checkSiteIcon(GIF, "image/png")).toBeNull();
    expect(checkSiteIcon(PNG, "image/gif")).toBeNull();
    expect(checkSiteIcon(ICO, "image/png")).toBeNull();
    expect(checkSiteIcon(PNG, "application/octet-stream")).toBeNull();
    expect(checkSiteIcon(PNG, "")).toBeNull();
    expect(checkSiteIcon(PNG.subarray(0, 12), "image/png")).toBeNull();
    // A cursor is an ICO with type 2.
    expect(
      checkSiteIcon(new Uint8Array([0, 0, 2, 0, ...ICO.subarray(4)]), "image/x-icon"),
    ).toBeNull();
    expect(checkSiteIcon(new Uint8Array(), "image/png")).toBeNull();
    const big = new Uint8Array(SITE_ICON_MAX_BYTES + 1);
    big.set(PNG);
    expect(checkSiteIcon(big, "image/png")).toBeNull();
    expect(checkSiteIcon(big.subarray(0, SITE_ICON_MAX_BYTES), "image/png")).not.toBeNull();
  });
});

describe("siteIconLinks", () => {
  it("ranks the page's icons: the smallest sharp PNG first, never SVG", () => {
    const html = page(`
      <link rel="mask-icon" href="/mask.svg" color="#000">
      <link rel="icon" type="image/svg+xml" href="/icon.svg">
      <link rel="icon" href="/vector.svg">
      <link rel="shortcut icon" href="/favicon.ico">
      <link rel="icon" type="image/png" sizes="16x16" href="/16.png">
      <link rel="apple-touch-icon" href="/apple-touch-icon.png">
      <link rel="icon" type="image/png" sizes="32x32" href="/32.png#v2">
      <link rel="icon" type="image/avif" href="/icon.avif">
      <link rel="stylesheet" href="/site.css">
    `);
    expect(siteIconLinks(html, HOME, SITE)).toEqual([
      "https://plume.example/32.png",
      "https://plume.example/apple-touch-icon.png",
      "https://plume.example/favicon.ico",
      "https://plume.example/16.png",
    ]);
  });

  it("prefers an unsized PNG over an ICO and reads sizes in any order", () => {
    const html = page(`
      <link rel="icon" href="/favicon.ico" sizes="48x48">
      <link rel="icon" href="/icon.png">
      <link rel="icon" href="/big.png" sizes="16x16 192x192">
    `);
    expect(siteIconLinks(html, HOME, SITE)).toEqual([
      "https://plume.example/big.png",
      "https://plume.example/icon.png",
      "https://plume.example/favicon.ico",
    ]);
  });

  it("keeps icons on the site and its subdomains, never another site or a parent domain", () => {
    const html = page(`
      <link rel="icon" type="image/png" sizes="32x32" href="https://cdn.other.com/icon.png">
      <link rel="icon" type="image/png" sizes="32x32" href="//evil.example/icon.png">
      <link rel="icon" type="image/png" sizes="32x32" href="https://plume.example.evil.com/i.png">
      <link rel="icon" type="image/png" sizes="32x32" href="http://10.0.0.1/i.png">
      <link rel="icon" type="image/png" sizes="32x32" href="data:image/png;base64,AAAA">
      <link rel="icon" type="image/png" sizes="64x64" href="https://static.plume.example/i.png">
    `);
    expect(siteIconLinks(html, HOME, SITE)).toEqual(["https://static.plume.example/i.png"]);
    const sub = page('<link rel="icon" type="image/png" href="https://github.io/i.png">');
    expect(siteIconLinks(sub, "https://you.github.io/", "you.github.io")).toEqual([]);
  });

  it("resolves against the first <base href> and stops at the body", () => {
    const html = `<head><base href="/assets/"><base href="/other/"><link rel="icon" href="i.png"></head><body><link rel="icon" href="/late.png"></body>`;
    expect(siteIconLinks(html, HOME, SITE)).toEqual(["https://plume.example/assets/i.png"]);
  });
});

describe("fetchSiteIcon", () => {
  it("reads the home page, then the best icon, within the crawl's caps", async () => {
    const { fetch, calls } = fakeFetch({
      [HOME]: page(`
        <link rel="icon" href="/favicon.ico">
        <link rel="icon" type="image/png" sizes="32x32" href="/32.png">
      `),
      "https://plume.example/32.png": png(),
    });
    await expect(fetchSiteIcon(fetch, SITE)).resolves.toEqual({
      bytes: PNG,
      mediaType: "image/png",
    });
    expect(calls.map((call) => [call.read, call.url])).toEqual([
      ["text", HOME],
      ["bytes", "https://plume.example/32.png"],
    ]);
    expect(calls[0]?.options.maxBytes).toBe(SITE_SNAPSHOT_PAGE_BYTES);
    expect(calls[0]?.options.timeoutMs).toBeLessThanOrEqual(SITE_SNAPSHOT_TIMEOUT_MS);
    expect(calls[1]?.options.maxBytes).toBe(SITE_ICON_MAX_BYTES + 1);
  });

  it("falls back to /favicon.ico when the page names no usable icon", async () => {
    const { fetch, calls } = fakeFetch({
      [HOME]: page('<link rel="icon" type="image/svg+xml" href="/icon.svg">'),
      "https://plume.example/favicon.ico": { bytes: ICO, contentType: "image/vnd.microsoft.icon" },
    });
    await expect(fetchSiteIcon(fetch, SITE)).resolves.toEqual({
      bytes: ICO,
      mediaType: "image/x-icon",
    });
    expect(calls.map((call) => call.url)).toEqual([HOME, "https://plume.example/favicon.ico"]);
  });

  it("serves the icon where the home page landed on the site", async () => {
    const { fetch, calls } = fakeFetch({
      [HOME]: { redirectTo: "https://www.plume.example/" },
      "https://www.plume.example/": page('<link rel="icon" type="image/png" href="icon.png">'),
      "https://www.plume.example/icon.png": { status: 404 },
      "https://www.plume.example/favicon.ico": { bytes: GIF, contentType: "image/gif" },
    });
    await expect(fetchSiteIcon(fetch, SITE)).resolves.toMatchObject({ mediaType: "image/gif" });
    expect(calls.map((call) => call.url)).toEqual([
      HOME,
      "https://www.plume.example/icon.png",
      "https://www.plume.example/favicon.ico",
    ]);
  });

  it("refuses an off-site icon href without fetching it", async () => {
    const { fetch, calls } = fakeFetch({
      [HOME]: page(
        '<link rel="icon" type="image/png" sizes="32x32" href="https://cdn.other.com/i.png">',
      ),
      "https://cdn.other.com/i.png": png(),
    });
    await expect(fetchSiteIcon(fetch, SITE)).resolves.toBeNull();
    expect(calls.map((call) => call.url)).toEqual([HOME, "https://plume.example/favicon.ico"]);
  });

  it("refuses an SVG favicon, a mismatched type and an oversized image", async () => {
    const oversized = new Uint8Array(SITE_ICON_MAX_BYTES + 10);
    oversized.set(PNG);
    for (const icon of [
      { bytes: SVG, contentType: "image/svg+xml" },
      { bytes: SVG, contentType: "image/x-icon" },
      { bytes: HTML, contentType: "image/png" },
      { bytes: GIF, contentType: "image/png" },
      { bytes: PNG, contentType: "text/html" },
      { bytes: oversized, contentType: "image/png" },
      { bytes: PNG, contentType: "image/png", status: 500 },
    ]) {
      const { fetch } = fakeFetch({
        [HOME]: page('<link rel="icon" type="image/png" href="/icon.png">'),
        "https://plume.example/icon.png": icon,
        "https://plume.example/favicon.ico": icon,
      });
      await expect(fetchSiteIcon(fetch, SITE)).resolves.toBeNull();
    }
  });

  it("tries the next link when the best one fails, two links at most", async () => {
    const { fetch, calls } = fakeFetch({
      [HOME]: page(`
        <link rel="icon" type="image/png" sizes="32x32" href="/a.png">
        <link rel="icon" type="image/png" sizes="48x48" href="/b.png">
        <link rel="icon" type="image/png" sizes="64x64" href="/c.png">
      `),
      "https://plume.example/a.png": { error: new FetchFailedError("timeout") },
      "https://plume.example/c.png": png(),
    });
    await expect(fetchSiteIcon(fetch, SITE)).resolves.toBeNull();
    expect(calls.map((call) => call.url)).toEqual([
      HOME,
      "https://plume.example/a.png",
      "https://plume.example/b.png",
      "https://plume.example/favicon.ico",
    ]);
  });

  it("reads nothing for a refused host, an unreachable site or a fetch without bytes", async () => {
    const reachable = fakeFetch({ [HOME]: page(""), "https://plume.example/favicon.ico": png() });
    await expect(fetchSiteIcon(reachable.fetch, "localhost")).resolves.toBeNull();
    await expect(fetchSiteIcon(reachable.fetch, "10.0.0.1")).resolves.toBeNull();
    expect(reachable.calls).toEqual([]);
    const textOnly = fakeFetch({ [HOME]: page("") }, { bytes: false });
    await expect(fetchSiteIcon(textOnly.fetch, SITE)).resolves.toBeNull();
    expect(textOnly.calls).toEqual([]);
    const down = fakeFetch({ [HOME]: { error: new FetchFailedError("network") } });
    await expect(fetchSiteIcon(down.fetch, SITE)).resolves.toBeNull();
    expect(down.calls.map((call) => call.url)).toEqual([HOME]);
    const refused = fakeFetch({ [HOME]: { error: new UnsafeUrlError() } });
    await expect(fetchSiteIcon(refused.fetch, SITE)).resolves.toBeNull();
  });
});

let seq = 0;
function message(blocks: MessageBlock[]): Message {
  seq += 1;
  return {
    id: `message-${seq}`,
    botId: "bot-1",
    seq,
    role: "bot",
    blocks,
    createdAt: new Date("2026-10-12T09:00:00.000Z"),
  };
}

function fixesBlock(urls: string[]): MarketingBlock {
  return {
    kind: "marketing",
    id: `fixes-${urls.length}`,
    version: 1,
    card: {
      type: "fixes",
      objective: "Make the home page clearer in search.",
      fixes: urls.map((url, index) => ({
        id: `fix-${index}`,
        url,
        kind: "title",
        before: "Old",
        after: "New",
        why: "Clearer.",
        path: "manual",
      })),
    },
  };
}

function publishBlock(body: string): MarketingBlock {
  return {
    kind: "marketing",
    id: "publish-1",
    version: 1,
    card: {
      type: "publish",
      objective: "Launch.",
      items: [{ id: "item-1", kind: "post", channel: "x", title: "Launch", body, path: "handoff" }],
    },
  };
}

describe("siteIconHosts", () => {
  it("names the site block's host and fix pages, never links in post copy", () => {
    const hosts = siteIconHosts([
      message([{ kind: "site", url: "https://plume.example/" }]),
      message([fixesBlock(["https://www.plume.example/exams", "https://blog.plume.example/a"])]),
      message([
        publishBlock(
          "Try it at https://plume.example/pricing. Docs: https://docs.example.org/x, ok",
        ),
      ]),
      message([{ kind: "text", text: "Also see https://mentioned.example.com/" }]),
      message([
        {
          kind: "marketing",
          id: "drafts-1",
          version: 1,
          card: {
            type: "drafts",
            objective: "Draft.",
            drafts: [{ id: "d", channel: "X", title: "T", body: "https://drafted.example.com/" }],
          },
        },
      ]),
      message([
        publishBlock("Local http://localhost/admin and http://10.0.0.1/ and http://intranet/"),
      ]),
    ]);
    // The publish card's own-site link is named by the site block already; the stranger's is not.
    expect([...hosts].sort()).toEqual(["blog.plume.example", "plume.example", "www.plume.example"]);
  });

  it("reads only the newest messages", () => {
    const old = message([{ kind: "site", url: "https://old.example.com/" }]);
    const recent = Array.from({ length: SITE_ICON_MESSAGES_MAX }, () =>
      message([{ kind: "text", text: "hi" }]),
    );
    expect(siteIconHosts([old, ...recent]).size).toBe(0);
    expect(siteIconHosts([old, ...recent.slice(1)]).has("old.example.com")).toBe(true);
  });

  it("treats www. and the bare name as one site", () => {
    const hosts = new Set(["plume.example"]);
    expect(siteIconAllowed(hosts, "www.plume.example")).toBe(true);
    expect(siteIconAllowed(new Set(["www.plume.example"]), "plume.example")).toBe(true);
    expect(siteIconAllowed(hosts, "blog.plume.example")).toBe(false);
    expect(siteIconAllowed(hosts, "other.com")).toBe(false);
    // One `www.` comes or goes, never two: that would read a host nobody named.
    expect(siteIconAllowed(new Set(["www.plume.example"]), "www.www.plume.example")).toBe(false);
    expect(siteIconAllowed(hosts, "www.www.plume.example")).toBe(false);
    expect(siteIconAllowed(new Set(["www.www.plume.example"]), "www.www.plume.example")).toBe(true);
  });
});

describe("createSiteIcons", () => {
  const ICON: SiteIcon = { bytes: PNG, mediaType: "image/png" };

  function harness(named: string[] = [SITE], answer: SiteIcon | null = ICON) {
    let clock = Date.parse("2026-10-12T09:00:00.000Z");
    const messages = [message([{ kind: "site", url: `https://${named[0] ?? SITE}/` }])];
    if (named.length > 1) {
      messages.push(message([fixesBlock(named.slice(1).map((host) => `https://${host}/`))]));
    }
    const lists: string[] = [];
    const reads: string[] = [];
    let icon = answer;
    const icons = createSiteIcons({
      messages: {
        async listByBot(botId) {
          lists.push(botId);
          return messages;
        },
      },
      fetch: fakeFetch({}).fetch,
      now: () => new Date(clock),
      async read(_fetch, host) {
        reads.push(host);
        return icon;
      },
    });
    return {
      icons,
      lists,
      reads,
      messages,
      advance: (ms: number) => {
        clock += ms;
      },
      answer: (next: SiteIcon | null) => {
        icon = next;
      },
    };
  }

  it("reads a named host's icon once and keeps it for a day", async () => {
    const { icons, reads, lists, advance } = harness();
    await expect(icons.get("bot-1", SITE)).resolves.toEqual(ICON);
    await expect(icons.get("bot-1", "PLUME.example")).resolves.toEqual(ICON);
    advance(SITE_ICON_TTL_MS - 1);
    await expect(icons.get("bot-1", SITE)).resolves.toEqual(ICON);
    expect(reads).toEqual([SITE]);
    advance(1);
    await icons.get("bot-1", SITE);
    expect(reads).toEqual([SITE, SITE]);
    // The host list was read again once its five minutes were up, not per request.
    expect(lists.length).toBeLessThan(5);
  });

  it("keeps an absent icon for an hour", async () => {
    const { icons, reads, advance, answer } = harness([SITE], null);
    await expect(icons.get("bot-1", SITE)).resolves.toBeNull();
    advance(SITE_ICON_MISS_TTL_MS - 1);
    await expect(icons.get("bot-1", SITE)).resolves.toBeNull();
    expect(reads).toEqual([SITE]);
    answer(ICON);
    advance(1);
    await expect(icons.get("bot-1", SITE)).resolves.toEqual(ICON);
    expect(reads).toEqual([SITE, SITE]);
  });

  it("reads nothing for a host the bot never named, or an invalid one", async () => {
    const { icons, reads } = harness();
    await expect(icons.get("bot-1", "other.com")).resolves.toBeNull();
    await expect(icons.get("bot-1", "localhost")).resolves.toBeNull();
    await expect(icons.get("bot-1", "plume.example:8080")).resolves.toBeNull();
    expect(reads).toEqual([]);
  });

  it("caches the named hosts briefly, and re-reads for a host a new card may have named", async () => {
    const { icons, lists, messages, advance } = harness();
    await icons.get("bot-1", SITE);
    await icons.get("bot-1", SITE);
    expect(lists).toHaveLength(1);
    messages.push(message([fixesBlock(["https://new.example.com/"])]));
    // Within the recheck window a miss trusts the list.
    await expect(icons.get("bot-1", "new.example.com")).resolves.toBeNull();
    expect(lists).toHaveLength(1);
    advance(SITE_ICON_HOSTS_RECHECK_MS);
    await expect(icons.get("bot-1", "new.example.com")).resolves.toEqual(ICON);
    expect(lists).toHaveLength(2);
    advance(SITE_ICON_HOSTS_TTL_MS);
    await icons.get("bot-1", SITE);
    expect(lists).toHaveLength(3);
  });

  it("keeps each bot's icons to itself: another owner's read never answers, fast or slow", async () => {
    const { icons, reads, advance } = harness();
    await expect(icons.get("bot-1", SITE)).resolves.toEqual(ICON);
    // A cached answer here would come back at once, telling bot-2's owner that
    // someone else's bot names the site.
    await expect(icons.get("bot-2", SITE)).resolves.toEqual(ICON);
    expect(reads).toEqual([SITE, SITE]);
    advance(1);
    await icons.get("bot-1", SITE);
    await icons.get("bot-2", SITE);
    expect(reads).toEqual([SITE, SITE]);
  });

  it("shares one read between concurrent asks", async () => {
    const { icons, reads, lists } = harness();
    const all = await Promise.all([1, 2, 3].map(() => icons.get("bot-1", SITE)));
    expect(all).toEqual([ICON, ICON, ICON]);
    expect(reads).toEqual([SITE]);
    expect(lists).toHaveLength(1);
  });

  it("drops the least recently used host past the cap", async () => {
    const hosts = Array.from({ length: SITE_ICON_CACHE_MAX + 1 }, (_, i) => `site${i}.example.com`);
    const { icons, reads } = harness(hosts);
    for (const host of hosts) await icons.get("bot-1", host);
    expect(reads).toHaveLength(SITE_ICON_CACHE_MAX + 1);
    // The first host was the oldest: it was dropped and is read again.
    await icons.get("bot-1", hosts[1] ?? "");
    expect(reads).toHaveLength(SITE_ICON_CACHE_MAX + 1);
    await icons.get("bot-1", hosts[0] ?? "");
    expect(reads).toHaveLength(SITE_ICON_CACHE_MAX + 2);
  });

  it("answers null without a fetch, and when the messages cannot be read", async () => {
    const none = createSiteIcons({
      messages: { listByBot: async () => [message([{ kind: "site", url: HOME }])] },
      fetch: null,
      now: () => new Date(0),
    });
    await expect(none.get("bot-1", SITE)).resolves.toBeNull();
    let fail = true;
    const flaky = createSiteIcons({
      messages: {
        async listByBot() {
          if (fail) throw new Error("db down");
          return [message([{ kind: "site", url: HOME }])];
        },
      },
      fetch: fakeFetch({}).fetch,
      now: () => new Date(0),
      read: async () => ICON,
    });
    await expect(flaky.get("bot-1", SITE)).resolves.toBeNull();
    fail = false;
    // A failed read was not kept.
    await expect(flaky.get("bot-1", SITE)).resolves.toEqual(ICON);
  });
});
