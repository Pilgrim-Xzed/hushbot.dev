import { describe, expect, it } from "vitest";
import type { WordPressHandoff } from "./deep-link.js";
import {
  CONNECTIONS_WORDPRESS_PATH,
  parseWordPressHandoff,
  postWordPressHandoff,
  wordPressRequest,
} from "./deep-link.js";
import type { Fetch } from "./link-rpc.js";

const ORIGIN = "https://app.example";
const STATE = "eyJiIjoiYm90In0.k3Qx-_vA9Z";
const SITE = "https://blog.example";
const LOGIN = "editor";
/** As WordPress issues them: six groups of four, which `urlencode` joins with `+`. */
const PASSWORD = "abcd efgh ijkl mnop qrst uvwx";
const HANDOFF: WordPressHandoff = { state: STATE, siteUrl: SITE, login: LOGIN, password: PASSWORD };

/** The link as WordPress builds it: `add_query_arg` onto the API's `success_url`. */
function link(fields: Record<string, string> = {}, path = "hush://connections/wordpress"): string {
  const params = new URLSearchParams({
    state: STATE,
    site_url: SITE,
    user_login: LOGIN,
    password: PASSWORD,
    ...fields,
  });
  return `${path}?${params}`;
}

function respond(status: number): Fetch {
  return async () => new Response(status === 204 ? null : "{}", { status });
}

describe("parseWordPressHandoff", () => {
  it("reads the four fields WordPress and the API put in the link", () => {
    expect(parseWordPressHandoff(link())).toEqual(HANDOFF);
  });

  it("decodes the fields as urlencode wrote them", () => {
    const raw =
      "hush://connections/wordpress?state=eyJiIjoiYm90In0.k3Qx-_vA9Z&site_url=https%3A%2F%2Fblog.example&user_login=editor&password=abcd+efgh+ijkl+mnop+qrst+uvwx";
    expect(parseWordPressHandoff(raw)).toEqual(HANDOFF);
  });

  it("trims the fields and tolerates case in the scheme and host", () => {
    expect(
      parseWordPressHandoff(link({ user_login: " editor ", password: ` ${PASSWORD} ` })),
    ).toEqual(HANDOFF);
    expect(parseWordPressHandoff(link({}, "HUSH://Connections/wordpress"))).toEqual(HANDOFF);
  });

  it("ignores every other route", () => {
    for (const path of [
      "hush://connections/google",
      "hush://connections/wordpress/",
      "hush://connections/wordpress/extra",
      "hush://connections",
      "hush://settings/wordpress",
      "hush://connections.evil/wordpress",
      "hush://connections:80/wordpress",
      "hush://user:pw@connections/wordpress",
      "hush:connections/wordpress",
      "hush:///connections/wordpress",
      "https://connections/wordpress",
      "http://127.0.0.1:5175/connections/wordpress",
    ]) {
      expect(parseWordPressHandoff(link({}, path)), path).toBeNull();
    }
    expect(parseWordPressHandoff("not a url")).toBeNull();
    expect(parseWordPressHandoff("")).toBeNull();
  });

  it("refuses a missing, blank or repeated field", () => {
    for (const name of ["state", "site_url", "user_login", "password"]) {
      const url = new URL(link());
      url.searchParams.delete(name);
      expect(parseWordPressHandoff(url.href), `${name} missing`).toBeNull();
      expect(parseWordPressHandoff(link({ [name]: "" })), `${name} blank`).toBeNull();
      expect(parseWordPressHandoff(link({ [name]: "   " })), `${name} spaces`).toBeNull();
      expect(parseWordPressHandoff(`${link()}&${name}=again`), `${name} twice`).toBeNull();
    }
  });

  it("refuses fields longer than the API takes", () => {
    expect(parseWordPressHandoff(link({ state: "s".repeat(512) }))).not.toBeNull();
    expect(parseWordPressHandoff(link({ state: "s".repeat(513) }))).toBeNull();
    expect(parseWordPressHandoff(link({ user_login: "u".repeat(200) }))).not.toBeNull();
    expect(parseWordPressHandoff(link({ user_login: "u".repeat(201) }))).toBeNull();
    expect(parseWordPressHandoff(link({ password: "p".repeat(200) }))).not.toBeNull();
    expect(parseWordPressHandoff(link({ password: "p".repeat(201) }))).toBeNull();
    const site = "https://blog.example/";
    expect(
      parseWordPressHandoff(link({ site_url: site + "a".repeat(500 - site.length) })),
    ).not.toBeNull();
    expect(
      parseWordPressHandoff(link({ site_url: site + "a".repeat(501 - site.length) })),
    ).toBeNull();
  });

  it("refuses a state that is not the API's", () => {
    for (const state of ["a b", "a\tb", "a\nb", "é", "s\u0000", "a\u007fb"]) {
      expect(parseWordPressHandoff(link({ state })), JSON.stringify(state)).toBeNull();
    }
    expect(parseWordPressHandoff(link({ state: "A-z0.9_~:/=" }))?.state).toBe("A-z0.9_~:/=");
  });

  it("refuses a site that is not https or carries credentials", () => {
    for (const site_url of [
      "http://blog.example",
      "http://localhost:8080",
      "https://user:pw@blog.example",
      "ftp://blog.example",
      "blog.example",
      "javascript:alert(1)",
    ]) {
      expect(parseWordPressHandoff(link({ site_url })), site_url).toBeNull();
    }
    expect(parseWordPressHandoff(link({ site_url: "https://blog.example:8443/wp" }))?.siteUrl).toBe(
      "https://blog.example:8443/wp",
    );
  });
});

describe("wordPressRequest", () => {
  it("is a JSON POST on the app origin, in the contract's names, and never a query", () => {
    const { url, init } = wordPressRequest(ORIGIN, HANDOFF);
    expect(url).toBe("https://app.example/connections/wordpress");
    expect(CONNECTIONS_WORDPRESS_PATH).toBe("/connections/wordpress");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/json", origin: ORIGIN });
    expect(JSON.parse(String(init.body))).toEqual({
      state: STATE,
      siteUrl: SITE,
      login: LOGIN,
      password: PASSWORD,
    });
    expect(init.credentials).toBe("include");
    expect(init.cache).toBe("no-store");
    expect(init.redirect).toBe("error");
  });

  it("carries nothing beside the four fields", () => {
    const extra = { ...HANDOFF, botId: "b1", label: "Blog" } as WordPressHandoff;
    expect(Object.keys(JSON.parse(String(wordPressRequest(ORIGIN, extra).init.body)))).toEqual([
      "state",
      "siteUrl",
      "login",
      "password",
    ]);
  });
});

describe("postWordPressHandoff", () => {
  it("posts the handoff to the configured API with a timeout", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch: Fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response("{}", { status: 200 });
    };
    expect(await postWordPressHandoff(fetch, ORIGIN, HANDOFF)).toBe("connected");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://app.example/connections/wordpress");
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      state: STATE,
      siteUrl: SITE,
      login: LOGIN,
      password: PASSWORD,
    });
  });

  it("maps the API's answer without reading its body", async () => {
    expect(await postWordPressHandoff(respond(200), ORIGIN, HANDOFF)).toBe("connected");
    expect(await postWordPressHandoff(respond(204), ORIGIN, HANDOFF)).toBe("connected");
    expect(await postWordPressHandoff(respond(400), ORIGIN, HANDOFF)).toBe("rejected");
    expect(await postWordPressHandoff(respond(401), ORIGIN, HANDOFF)).toBe("rejected");
    expect(await postWordPressHandoff(respond(404), ORIGIN, HANDOFF)).toBe("rejected");
    expect(await postWordPressHandoff(respond(409), ORIGIN, HANDOFF)).toBe("rejected");
    expect(await postWordPressHandoff(respond(500), ORIGIN, HANDOFF)).toBe("failed");
    expect(await postWordPressHandoff(respond(302), ORIGIN, HANDOFF)).toBe("failed");
  });

  it("never throws and never carries the password into what it returns", async () => {
    const thrown: Fetch = async () => {
      throw new Error(`refused ${PASSWORD}`);
    };
    const result = await postWordPressHandoff(thrown, ORIGIN, HANDOFF);
    expect(result).toBe("failed");
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    const rejected: Fetch = () => Promise.reject(new TypeError("fetch failed"));
    expect(await postWordPressHandoff(rejected, ORIGIN, HANDOFF)).toBe("failed");
  });
});
