import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRendererHandler } from "./renderer-bundle.js";
import { INDEX_CSP } from "./renderer-policy.js";

const ORIGIN = "https://app.example";
const HTML = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

let root: string;
let passed: Request[];
let handle: (request: Request) => Promise<Response>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hush-renderer-"));
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Hush</title>");
  writeFileSync(join(root, "hush-appearance.js"), "(function(){})();");
  mkdirSync(join(root, "assets", "brand"), { recursive: true });
  writeFileSync(join(root, "assets", "index-BvCcdkmS.js"), "console.log(1)");
  writeFileSync(join(root, "assets", "brand", "app-icon.svg"), "<svg/>");
  writeFileSync(join(root, "secret.txt"), "never served");
  passed = [];
  handle = createRendererHandler({
    origin: ORIGIN,
    root,
    passThrough: async (request) => {
      passed.push(request);
      const body = request.method === "POST" ? await request.text() : "";
      return new Response(`passed:${request.method}:${body}`, {
        status: 202,
        headers: { "x-from": "api" },
      });
    },
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("createRendererHandler", () => {
  it("serves the page with its CSP for the root, the pet query and any navigation", async () => {
    for (const path of ["/", "/?view=pet", "/bots", "/index.html"]) {
      const response = await handle(new Request(`${ORIGIN}${path}`, { headers: { accept: HTML } }));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("content-security-policy")).toBe(INDEX_CSP);
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(await response.text()).toContain("<title>Hush</title>");
    }
    expect(passed).toHaveLength(0);
  });

  it("serves the appearance script and assets with their types and lengths", async () => {
    const script = await handle(new Request(`${ORIGIN}/hush-appearance.js`));
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("content-security-policy")).toBeNull();
    expect(await script.text()).toBe("(function(){})();");

    const bundle = await handle(new Request(`${ORIGIN}/assets/index-BvCcdkmS.js`));
    expect(bundle.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(bundle.headers.get("content-length")).toBe("14");
    expect(await bundle.text()).toBe("console.log(1)");

    const icon = await handle(new Request(`${ORIGIN}/assets/brand/app-icon.svg`));
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(icon.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("answers HEAD with headers and no body", async () => {
    const response = await handle(
      new Request(`${ORIGIN}/assets/index-BvCcdkmS.js`, { method: "HEAD" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("14");
    expect(await response.text()).toBe("");
  });

  it("404s a missing asset and a directory instead of falling back to the page or the API", async () => {
    expect((await handle(new Request(`${ORIGIN}/assets/missing.png`))).status).toBe(404);
    expect((await handle(new Request(`${ORIGIN}/assets/brand`))).status).toBe(404);
    expect((await handle(new Request(`${ORIGIN}/assets/brand/`))).status).toBe(404);
    expect(passed).toHaveLength(0);
  });

  it("never serves a file outside the bundle paths", async () => {
    // The URL class normalizes dot segments; the policy rejects what is left.
    for (const path of [
      "/assets/../secret.txt",
      "/assets/%2e%2e/secret.txt",
      "/assets/..%2Fsecret.txt",
      "/assets/a%5C..%5Csecret.txt",
    ]) {
      const response = await handle(new Request(`${ORIGIN}${path}`));
      expect(response.status === 404 || response.status === 202, path).toBe(true);
      expect(await response.text()).not.toContain("never served");
    }
    const direct = await handle(new Request(`${ORIGIN}/secret.txt`));
    expect(direct.status).toBe(202);
    // The two dot-segment URLs normalized to /secret.txt before the handler saw them,
    // and an unknown non-navigation path goes to the API, never to disk.
    expect(passed.map((request) => new URL(request.url).pathname)).toEqual([
      "/secret.txt",
      "/secret.txt",
      "/secret.txt",
    ]);
  });

  it("passes API requests through with their method, headers and body intact", async () => {
    const response = await handle(
      new Request(`${ORIGIN}/rpc/chat.send`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "*/*" },
        body: '{"text":"hi"}',
      }),
    );
    expect(response.status).toBe(202);
    expect(response.headers.get("x-from")).toBe("api");
    expect(await response.text()).toBe('passed:POST:{"text":"hi"}');
    expect(passed).toHaveLength(1);
    expect(passed[0]?.headers.get("content-type")).toBe("application/json");
  });

  it("restores the app origin's Origin header on its own non-GET requests only", async () => {
    await handle(new Request(`${ORIGIN}/rpc/chat.send`, { method: "POST", body: "{}" }));
    await handle(
      new Request(`${ORIGIN}/rpc/chat.send`, {
        method: "POST",
        body: "{}",
        headers: { origin: "https://elsewhere.example" },
      }),
    );
    await handle(new Request(`${ORIGIN}/healthz`));
    await handle(new Request("https://other.example/rpc", { method: "POST", body: "{}" }));
    expect(passed.map((request) => request.headers.get("origin"))).toEqual([
      ORIGIN,
      "https://elsewhere.example",
      null,
      null,
    ]);
  });

  it("passes streams, unknown non-navigation paths and other origins through", async () => {
    const requests = [
      new Request(`${ORIGIN}/rpc/events.subscribe`, { headers: { accept: "text/event-stream" } }),
      new Request(`${ORIGIN}/computers/bot-1/stream`),
      new Request(`${ORIGIN}/healthz`, { headers: { accept: "application/json" } }),
      new Request("https://other.example/assets/index-BvCcdkmS.js", { headers: { accept: HTML } }),
      new Request("https://other.example/", { headers: { accept: HTML } }),
    ];
    for (const request of requests) {
      const response = await handle(request);
      expect(response.status, request.url).toBe(202);
    }
    expect(passed).toHaveLength(requests.length);
    expect(passed.at(-1)?.url).toBe("https://other.example/");
  });
});
