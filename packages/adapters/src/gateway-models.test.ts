import { describe, expect, it } from "vitest";
import { fetchGatewayModels, GATEWAY_MODELS_URL } from "./gateway-runtime.js";

const IDS = ["example/fast-model", "example/deep-model"];
const CATALOG = {
  object: "list",
  data: [
    {
      id: "example/deep-model",
      name: "Deep Model",
      context_window: 262144,
      description: "A fictional catalog entry.",
    },
    { id: "example/other", name: "Not asked for", context_window: 8192 },
    { id: "example/fast-model", name: " Fast Model ", context_window: 1048576 },
  ],
};

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(respond: (init: RequestInit | undefined) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return respond(init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const fallback = (ids: readonly string[]) =>
  ids.map((id) => ({ id, name: id, contextWindow: null }));

describe("fetchGatewayModels", () => {
  it("names each model and its context window in the order given, sending no credentials", async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json(CATALOG));
    expect(await fetchGatewayModels(IDS, { fetchImpl })).toEqual([
      { id: "example/fast-model", name: "Fast Model", contextWindow: 1048576 },
      { id: "example/deep-model", name: "Deep Model", contextWindow: 262144 },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(GATEWAY_MODELS_URL);
    expect(calls[0]?.init?.method ?? "GET").toBe("GET");
    expect(calls[0]?.init?.redirect).toBe("error");
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(calls[0]?.init?.headers);
    expect([...headers.keys()]).toEqual(["accept"]);
  });

  it("falls back to the id for a model the catalog lacks or describes badly", async () => {
    const { fetchImpl } = fakeFetch(() =>
      Response.json({
        data: [
          { id: "example/fast-model", name: "x".repeat(121), context_window: 0 },
          { id: "example/deep-model", name: "   ", context_window: "large" },
          null,
          "example/missing",
        ],
      }),
    );
    expect(await fetchGatewayModels([...IDS, "example/missing"], { fetchImpl })).toEqual(
      fallback([...IDS, "example/missing"]),
    );
  });

  it.each([
    ["an unreachable catalog", () => Promise.reject(new TypeError("fetch failed"))],
    ["an error status", () => Response.json({ error: "unavailable" }, { status: 503 })],
    ["malformed JSON", () => new Response("{not json")],
    ["an unexpected shape", () => Response.json({ data: { id: "example/fast-model" } })],
    [
      "an oversized body",
      () =>
        new Response(JSON.stringify(CATALOG), {
          headers: { "content-length": String(64 * 1024 * 1024) },
        }),
    ],
  ])("falls back to every id on %s", async (_case, respond) => {
    const { fetchImpl } = fakeFetch(respond);
    expect(await fetchGatewayModels(IDS, { fetchImpl })).toEqual(fallback(IDS));
  });

  it("gives up after its timeout instead of holding startup", async () => {
    const { fetchImpl } = fakeFetch(
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    const startedAt = Date.now();
    expect(await fetchGatewayModels(IDS, { fetchImpl, timeoutMs: 20 })).toEqual(fallback(IDS));
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("reads nothing for an empty list", async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json(CATALOG));
    expect(await fetchGatewayModels([], { fetchImpl })).toEqual([]);
    expect(calls).toEqual([]);
  });
});
