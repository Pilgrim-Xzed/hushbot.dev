import { describe, expect, it } from "vitest";
import { createPsiSiteAudit, PSI_API_URL } from "./psi-site-audit.js";
import type { StubFetch } from "./publisher-conformance.js";
import { createStubFetch, siteAuditConformance, stubSimulation } from "./publisher-conformance.js";

const KEY = "AIza-psi-key-0001";
const now = () => new Date("2026-01-02T00:00:00.000Z");

const RESULT = {
  lighthouseResult: {
    categories: {
      performance: { score: 0.823 },
      seo: { score: 1 },
      accessibility: { score: 0.9 },
      "best-practices": { score: null },
    },
    audits: {
      "largest-contentful-paint": {
        id: "largest-contentful-paint",
        title: "Largest Contentful Paint",
        score: 0.6,
        scoreDisplayMode: "numeric",
        displayValue: "2.4 s",
        numericValue: 2412.7,
      },
      "cumulative-layout-shift": {
        id: "cumulative-layout-shift",
        title: "Cumulative Layout Shift",
        score: 1,
        scoreDisplayMode: "numeric",
        numericValue: 0.02,
      },
      "render-blocking-resources": {
        id: "render-blocking-resources",
        title: "Eliminate render-blocking resources",
        score: 0.3,
        scoreDisplayMode: "metricSavings",
        displayValue: "Potential savings of 300 ms",
      },
      "is-on-https": {
        id: "is-on-https",
        title: "Uses HTTPS",
        score: 1,
        scoreDisplayMode: "binary",
      },
      "meta-description": {
        id: "meta-description",
        title: "Document has a meta description",
        score: 0,
        scoreDisplayMode: "binary",
      },
      "network-requests": {
        id: "network-requests",
        title: "Network Requests",
        score: null,
        scoreDisplayMode: "informative",
      },
    },
  },
  loadingExperience: { metrics: { INTERACTION_TO_NEXT_PAINT: { percentile: 190 } } },
};

async function make(options: { apiKey?: string } = { apiKey: KEY }) {
  const stub: StubFetch = createStubFetch((call) => {
    if (call.method === "GET" && `${call.url.origin}${call.url.pathname}` === PSI_API_URL) {
      return { json: RESULT };
    }
    return undefined;
  });
  const audit = createPsiSiteAudit({ fetch: stub.fetch, now, ...options });
  return { audit, stub, secret: options.apiKey, simulate: stubSimulation(stub, new Set()) };
}

siteAuditConformance("psi", make);

describe("psi-site-audit", () => {
  it("asks for every category, sends the key in a header, and reads scores and vitals", async () => {
    const target = await make();
    const result = await target.audit.audit({
      url: "https://example.com/page",
      strategy: "desktop",
    });
    const call = target.stub.calls[0]!;
    expect(call.url.searchParams.get("url")).toBe("https://example.com/page");
    expect(call.url.searchParams.get("strategy")).toBe("desktop");
    expect(call.url.searchParams.getAll("category")).toEqual([
      "performance",
      "seo",
      "accessibility",
      "best-practices",
    ]);
    expect(call.headers.get("x-goog-api-key")).toBe(KEY);
    expect(call.headers.get("authorization")).toBeNull();
    expect(result).toEqual({
      lcpMs: 2413,
      cls: 0.02,
      inp: 190,
      scores: { performance: 82, seo: 100, accessibility: 90 },
      issues: [
        { id: "meta-description", title: "Document has a meta description", score: 0 },
        {
          id: "render-blocking-resources",
          title: "Eliminate render-blocking resources",
          score: 0.3,
          displayValue: "Potential savings of 300 ms",
        },
        {
          id: "largest-contentful-paint",
          title: "Largest Contentful Paint",
          score: 0.6,
          displayValue: "2.4 s",
        },
      ],
      at: now(),
    });
  });
  it("works without a key", async () => {
    const target = await make({});
    await target.audit.audit({ url: "https://example.com/", strategy: "mobile" });
    expect(target.stub.calls[0]?.headers.has("x-goog-api-key")).toBe(false);
  });
});
