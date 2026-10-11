import { describe, expect, it } from "vitest";
import type { Fetch } from "./link-rpc.js";
import {
  EGRESS_LINK_PATH,
  egressLinkRequest,
  fetchEgressLink,
  isSessionCookie,
  MAX_LINKS,
  parseEgressLink,
  parseLinks,
  prepareEgress,
} from "./link-rpc.js";

const ORIGIN = "https://app.example";
const DEVICE = "3f2b8c1e-9a4d-4e7b-8c2f-1d5e6a7b8c9d";
const FINGERPRINT = "ab".repeat(32);
const LINK = {
  botId: "5d0c6b8e-2f1a-4c3d-9e8f-7a6b5c4d3e2f",
  link: "00000000-0000-4000-8000-000000000001",
  exp: 1_800_000_000,
  password: "cae751b5017b14cfb161c77ee8aa02033be7a944bfcf73a1b56299aec63a126f",
};
const RELAY = { host: "203.0.113.9", port: 443, fingerprint: FINGERPRINT };

function respond(status: number, body: unknown): Fetch {
  return async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

describe("egressLinkRequest", () => {
  it("is the oRPC POST the API's request guard accepts, on the app origin, with the device id only", () => {
    const { url, init } = egressLinkRequest(ORIGIN, DEVICE);
    expect(url).toBe("https://app.example/rpc/computer/egressLink");
    expect(EGRESS_LINK_PATH).toBe("/rpc/computer/egressLink");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/json", origin: ORIGIN });
    expect(JSON.parse(String(init.body))).toEqual({ json: { deviceId: DEVICE } });
    expect(init.credentials).toBe("include");
    expect(init.redirect).toBe("error");
  });
});

describe("parseEgressLink", () => {
  it("maps a shared workspace link to its bots without duplicating credentials", () => {
    const shared = { ...LINK, botIds: [LINK.botId, "second-bot", "subtask"] };
    expect(parseEgressLink({ json: { relay: RELAY, links: [shared] } })?.links).toEqual([shared]);
    const { botId: _bot, ...credential } = LINK;
    expect(parseLinks([shared])).toEqual([credential]);
    for (const botIds of [[], ["__proto__"], ["wrong-owner"], [LINK.botId, 7]]) {
      expect(
        parseEgressLink({ json: { relay: RELAY, links: [{ ...LINK, botIds }] } })?.links,
      ).toEqual([]);
    }
  });
  it("reads the procedure's output from oRPC's envelope", () => {
    expect(parseEgressLink({ json: { relay: RELAY, links: [LINK] } })).toEqual({
      relay: RELAY,
      links: [LINK],
    });
    expect(parseEgressLink({ json: { relay: null, links: [] } })).toEqual({
      relay: null,
      links: [],
    });
  });

  it("rejects a malformed envelope, relay or list instead of half-trusting it", () => {
    const bad: unknown[] = [
      null,
      { relay: RELAY, links: [] },
      { json: { relay: { ...RELAY, fingerprint: "AB".repeat(32) }, links: [] } },
      { json: { relay: { ...RELAY, port: 0 }, links: [] } },
      { json: { relay: { ...RELAY, host: "relay example" }, links: [] } },
      { json: { relay: RELAY, links: {} } },
      {
        json: {
          relay: RELAY,
          links: Array.from({ length: MAX_LINKS + 1 }, (_, i) => ({
            ...LINK,
            link: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          })),
        },
      },
    ];
    for (const body of bad) expect(parseEgressLink(body)).toBeNull();
  });

  it("drops a malformed item and keeps every other bot this Mac carries", () => {
    const good = { ...LINK, botId: "bot_2", link: "00000000-0000-4000-8000-000000000002" };
    const odd: unknown[] = [
      { ...LINK, link: "not-a-uuid" },
      { ...LINK, exp: 1.5 },
      { ...LINK, password: "short" },
      { ...LINK, botId: undefined },
      { ...LINK, botId: "" },
      { ...LINK, botId: "__proto__" },
      { ...LINK, botId: 7 },
    ];
    for (const item of odd) {
      expect(parseEgressLink({ json: { relay: RELAY, links: [item, good] } })?.links).toEqual([
        good,
      ]);
    }
    // The same link twice is carried once.
    expect(parseEgressLink({ json: { relay: RELAY, links: [LINK, LINK] } })?.links).toEqual([LINK]);
    // Main's own messages to the child stay strict.
    expect(parseLinks([{ ...LINK, password: "short" }])).toBeNull();
  });

  it("names the bot each link carries; the credentials the child gets do not", () => {
    const other = { ...LINK, botId: "bot_2", link: "00000000-0000-4000-8000-000000000002" };
    expect(parseEgressLink({ json: { relay: RELAY, links: [LINK, other] } })?.links).toEqual([
      LINK,
      other,
    ]);
    const { botId: _bot, ...credential } = LINK;
    expect(parseLinks([LINK])).toEqual([credential]);
  });
});

describe("fetchEgressLink", () => {
  it("sends the request and returns the links", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetch: Fetch = async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ json: { relay: RELAY, links: [LINK] } }));
    };
    expect(await fetchEgressLink(fetch, ORIGIN, DEVICE)).toEqual({
      kind: "links",
      relay: RELAY,
      links: [LINK],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(`${ORIGIN}${EGRESS_LINK_PATH}`);
    expect(seen[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("tells a signed-out session from a failure, and an API without the procedure from both", async () => {
    const unauthorized = { json: { defined: false, code: "UNAUTHORIZED", status: 401 } };
    expect(await fetchEgressLink(respond(401, unauthorized), ORIGIN, DEVICE)).toEqual({
      kind: "unauthorized",
    });
    expect(await fetchEgressLink(respond(404, {}), ORIGIN, DEVICE)).toEqual({
      kind: "links",
      relay: null,
      links: [],
    });
    for (const status of [403, 415, 500, 502]) {
      expect(await fetchEgressLink(respond(status, {}), ORIGIN, DEVICE)).toEqual({
        kind: "failed",
      });
    }
  });

  it("fails on a network error, a malformed body or an oversized one, and never throws", async () => {
    const offline: Fetch = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await fetchEgressLink(offline, ORIGIN, DEVICE)).toEqual({ kind: "failed" });
    expect(await fetchEgressLink(respond(200, "not json"), ORIGIN, DEVICE)).toEqual({
      kind: "failed",
    });
    expect(await fetchEgressLink(respond(200, { json: { relay: RELAY } }), ORIGIN, DEVICE)).toEqual(
      { kind: "failed" },
    );
    const huge = JSON.stringify({ json: { relay: RELAY, links: [] }, pad: "x".repeat(70_000) });
    expect(await fetchEgressLink(respond(200, huge), ORIGIN, DEVICE)).toEqual({ kind: "failed" });
  });
});

describe("isSessionCookie", () => {
  it("matches the API's session cookie names only", () => {
    expect(isSessionCookie("__Host-hush_session")).toBe(true);
    expect(isSessionCookie("hush_session_3202")).toBe(true);
    for (const name of ["hush_session", "hush_session_x", "__Host-other", "theme", ""]) {
      expect(isSessionCookie(name)).toBe(false);
    }
  });
});

describe("prepareEgress", () => {
  it("initializes through the app session before the pet can send", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch: Fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          json: calls.length === 1 ? { computers: { egress: true } } : { ok: true },
        }),
      );
    };
    expect(await prepareEgress(fetch, ORIGIN, DEVICE)).toBe(true);
    expect(calls.map(({ url }) => url)).toEqual([
      `${ORIGIN}/rpc/system/status`,
      `${ORIGIN}/rpc/computer/initializeEgress`,
    ]);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ json: { deviceId: DEVICE } });
    for (const { init } of calls) {
      expect(init.credentials).toBe("include");
      expect(init.redirect).toBe("error");
      expect(init.headers).toEqual({ "content-type": "application/json", origin: ORIGIN });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("keeps self-hosting independent of the optional relay", async () => {
    let count = 0;
    const fetch: Fetch = async () => {
      count++;
      return new Response(JSON.stringify({ json: { computers: { egress: false } } }));
    };
    expect(await prepareEgress(fetch, ORIGIN, DEVICE)).toBe(true);
    expect(count).toBe(1);
  });

  it("refuses unknown, missing, refused, and malformed preparation responses", async () => {
    for (const second of [
      new Response("{}"),
      new Response("", { status: 404 }),
      new Response("", { status: 401 }),
      new Response("not json"),
      new Response(JSON.stringify({ json: { ok: false } })),
    ]) {
      let count = 0;
      const fetch: Fetch = async () =>
        ++count === 1
          ? new Response(JSON.stringify({ json: { computers: { egress: true } } }))
          : second;
      expect(await prepareEgress(fetch, ORIGIN, DEVICE)).toBe(false);
    }
    expect(await prepareEgress(respond(200, {}), ORIGIN, DEVICE)).toBe(false);
    expect(
      await prepareEgress(
        async () => {
          throw new Error("offline");
        },
        ORIGIN,
        DEVICE,
      ),
    ).toBe(false);
  });
});
