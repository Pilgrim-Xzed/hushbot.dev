import { CMO_CHANGED_HEADING, CMO_PAGE_TITLES } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { cmoPageId } from "../cmo-structure.js";
import type { JobDeps } from "../jobs.js";
import { createMemoryRepos } from "../memory.js";
import { seedEntitlement } from "../test-support.js";
import { cwvPullJob, WEB_VITALS_HEADING, WEB_VITALS_LINES_MAX, webVitalsLine } from "./cwv-pull.js";
import { renderSnapshotPage, SITE_PAGES_HEADING, trailingSections } from "./site-snapshot.js";
import { createFakeAudit, createFakeHub, createFakeSafeFetch } from "./test-support.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const SITE = `What the site looks like to a crawler.

${CMO_CHANGED_HEADING}

${SITE_PAGES_HEADING}

- https://example.com/ · Home · meta 0 · h1 1 · canonical ok
`;

async function setup(options: { audit?: ReturnType<typeof createFakeAudit> } = {}) {
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "user-1");
  await repos.bots.create({
    id: "bot-1",
    userId: "user-1",
    name: "CMO",
    description: "",
    character: "hush",
    templateId: "cmo",
    templateSpaceId: "space",
    templateSetup: "ready",
    createdAt: NOW,
  });
  await repos.pages.create({
    id: cmoPageId("space", "site"),
    teamId,
    spaceId: "space",
    parentId: null,
    title: CMO_PAGE_TITLES.site,
    body: SITE,
    position: 0,
    revision: 1,
    updatedBy: "bot",
    createdAt: NOW,
    updatedAt: NOW,
  });
  const hub = createFakeHub(repos, () => NOW, options);
  const deps: JobDeps = {
    repos,
    now: () => NOW,
    fetch: createFakeSafeFetch(),
    connections: hub.deps,
  };
  return {
    repos,
    hub,
    deps,
    teamId,
    site: async () => (await repos.pages.findById(teamId, cmoPageId("space", "site")))?.body ?? "",
  };
}

describe("cwvPullJob", () => {
  it("appends a mobile and a desktop reading to the Site snapshot page's web vitals", async () => {
    const t = await setup();
    await cwvPullJob(t.deps, { botId: "bot-1", url: "https://example.com/" });
    expect(await t.site()).toBe(`${SITE}
${WEB_VITALS_HEADING}

- 2026-10-11 · mobile · performance 82 · LCP 2.1 s · CLS 0.03 · INP 180 ms
- 2026-10-11 · desktop · performance 97 · LCP 1.2 s · CLS 0.03 · INP 180 ms
`);
    expect(t.hub.audit.calls).toEqual([
      { url: "https://example.com/", strategy: "mobile" },
      { url: "https://example.com/", strategy: "desktop" },
    ]);
  });

  it("keeps only the latest readings, survives a snapshot rewrite, and notes an audit that failed", async () => {
    const t = await setup();
    for (let run = 0; run < 7; run += 1)
      await cwvPullJob(t.deps, { botId: "bot-1", url: "https://example.com/" });
    const lines = (await t.site())
      .split(WEB_VITALS_HEADING)[1]
      ?.split("\n")
      .filter((line) => line.startsWith("- "));
    expect(lines).toHaveLength(WEB_VITALS_LINES_MAX);
    // The snapshot job's rewrite keeps the section after the pages list.
    const current = await t.site();
    const rebuilt = renderSnapshotPage(
      "What the site looks like to a crawler.",
      ["- New: https://example.com/about"],
      { files: null, pages: [] },
      trailingSections(current),
    );
    expect(rebuilt.endsWith(`${trailingSections(current)}\n`)).toBe(true);
    expect(trailingSections(SITE)).toBe("");

    const failing = await setup({
      audit: createFakeAudit({ fail: new Error("quota for key secret-psi-key") }),
    });
    await cwvPullJob(failing.deps, { botId: "bot-1", url: "https://example.com/" });
    expect(await failing.site()).toContain("- 2026-10-11 · mobile · no reading");
    expect(await failing.site()).not.toContain("secret-psi-key");
  });

  it("does nothing for a disallowed URL, without a hub, or without an audit adapter", async () => {
    const t = await setup();
    await cwvPullJob(t.deps, { botId: "bot-1", url: "http://localhost/" });
    await cwvPullJob(t.deps, { botId: "bot-1" });
    await cwvPullJob(
      { ...t.deps, connections: null },
      { botId: "bot-1", url: "https://example.com/" },
    );
    expect(await t.site()).toBe(SITE);
    expect(t.hub.audit.calls).toEqual([]);
    expect(webVitalsLine("2026-10-11", "mobile", { scores: {}, issues: [], at: NOW })).toBe(
      "- 2026-10-11 · mobile",
    );
    expect(
      webVitalsLine("2026-10-11", "mobile", {
        scores: { performance: 0.915 },
        issues: [],
        at: NOW,
      }),
    ).toBe("- 2026-10-11 · mobile · performance 92");
  });
});
