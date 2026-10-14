import { CMO_CHANGED_HEADING, CMO_PAGE_TITLES } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import { cmoPageId, cmoSectionId } from "../cmo-structure.js";
import type { JobDeps } from "../jobs.js";
import { createMemoryRepos } from "../memory.js";
import { seedEntitlement } from "../test-support.js";
import { replaceSection } from "./page-sections.js";
import {
  crawlSite,
  parseSnapshotPage,
  renderSnapshotPage,
  SITE_CONTENT_TEXT_MAX,
  SITE_PAGES_HEADING,
  SITE_SNAPSHOT_PAGE_BYTES,
  SITE_SNAPSHOT_PAGES_MAX,
  SITE_SNAPSHOT_TIMEOUT_MS,
  siteContentFingerprint,
  siteSnapshotJob,
  snapshotChangeLines,
  snapshotChanges,
  snapshotCheckedAt,
  snapshotCheckedLine,
} from "./site-snapshot.js";
import { createFakeSafeFetch, createTestItemRepo, testItem } from "./test-support.js";

const ORIGIN = "https://example.com";
const PURPOSE = "What the site looks like to a crawler, refreshed by the Measure slot.";
const TEMPLATE_BODY = `${PURPOSE}\n\n${CMO_CHANGED_HEADING}\n\n${SITE_PAGES_HEADING}\n`;
const NOW = new Date("2026-10-11T07:05:00.000Z");
const DAY = 86_400_000;
/** The template Space's Site snapshot page: found by its role's id. */
const SITE_PAGE = cmoPageId("space-1", "site");

const page = (title: string, extra = "") =>
  `<html><head><title>${title}</title><meta name="description" content="About ${title} here"><link rel="canonical" href="${ORIGIN}/${title.toLowerCase()}"></head><body><h1>${title}</h1>${extra}</body></html>`;

const SITEMAP = (urls: string[]) =>
  `<?xml version="1.0"?><urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;

function routes() {
  return {
    [`${ORIGIN}/`]: `<html><head><title>Home</title><link rel="canonical" href="${ORIGIN}/"></head><body><h1>Hi</h1><a href="/about">about</a><a href="/hidden">hidden</a></body></html>`,
    [`${ORIGIN}/sitemap.xml`]: {
      text: SITEMAP([
        `${ORIGIN}/about`,
        `${ORIGIN}/pricing`,
        "https://other.example.org/x",
        `${ORIGIN}/logo.png`,
        `${ORIGIN}/about#team`,
      ]),
      contentType: "application/xml",
    },
    [`${ORIGIN}/about`]: page("About"),
    [`${ORIGIN}/pricing`]: { status: 404, text: "" },
    [`${ORIGIN}/hidden`]: page("Hidden"),
    [`${ORIGIN}/robots.txt`]: { text: "User-agent: *", contentType: "text/plain" },
    [`${ORIGIN}/llms.txt`]: { status: 404, text: "" },
  };
}

async function setup(table: Parameters<typeof createFakeSafeFetch>[0] = routes()) {
  const marketingItems = createTestItemRepo();
  const repos = { ...createMemoryRepos(), marketingItems };
  const { teamId } = await seedEntitlement(repos, "owner");
  const createdAt = new Date("2026-10-01T00:00:00.000Z");
  await repos.bots.create({
    id: "bot-1",
    userId: "owner",
    name: "CMO",
    description: "",
    character: { look: "default", tone: "balanced" },
    templateId: "cmo",
    templateSpaceId: "space-1",
    templateSetup: "ready",
    createdAt,
  } as never);
  await repos.spaces.create({
    id: "space-1",
    teamId,
    name: "CMO · Marketing",
    createdAt,
    updatedAt: createdAt,
  });
  await repos.pages.create({
    id: SITE_PAGE,
    teamId,
    spaceId: "space-1",
    parentId: cmoSectionId("space-1", "measure"),
    title: CMO_PAGE_TITLES.site,
    body: TEMPLATE_BODY,
    position: 0,
    revision: 1,
    updatedBy: "owner",
    createdAt,
    updatedAt: createdAt,
  });
  const fetch = createFakeSafeFetch(table);
  const clock = { now: NOW };
  const deps: JobDeps = { repos, now: () => clock.now, fetch };
  return {
    deps,
    repos,
    fetch,
    clock,
    teamId,
    marketingItems,
    page: async () => (await repos.pages.findById(teamId, SITE_PAGE))!,
    run: (url: string | null = `${ORIGIN}/`) =>
      siteSnapshotJob(deps, { botId: "bot-1", ...(url === null ? {} : { url }) }),
  };
}

describe("siteSnapshotJob", () => {
  it("writes the first snapshot from the sitemap, bounded, as the bot", async () => {
    const t = await setup();
    await t.run();
    const written = await t.page();
    expect(written).toMatchObject({ revision: 2, updatedBy: "bot", updatedAt: NOW });
    expect(written.body.replace(/ · content v1:[a-f0-9]{64}/g, "")).toBe(
      [
        PURPOSE,
        "",
        CMO_CHANGED_HEADING,
        "",
        "Checked 2026-10-11T07:05:00.000Z",
        "",
        "- First snapshot: 4 pages",
        "",
        SITE_PAGES_HEADING,
        "",
        "robots.txt present · llms.txt missing",
        `- ${ORIGIN}/ · Home · meta 0 · h1 1 · canonical ok`,
        `- ${ORIGIN}/about · About · meta 16 · h1 1 · canonical ok`,
        `- ${ORIGIN}/pricing · status 404`,
        `- ${ORIGIN}/hidden · Hidden · meta 17 · h1 1 · canonical ok`,
        "",
      ].join("\n"),
    );
    const urls = t.fetch.calls.map((call) => call.url);
    expect(urls).not.toContain("https://other.example.org/x");
    expect(urls).not.toContain(`${ORIGIN}/logo.png`);
    expect(urls.filter((url) => url === `${ORIGIN}/about`)).toHaveLength(1);
    expect(t.fetch.calls[0]).toEqual({
      url: `${ORIGIN}/`,
      options: { maxBytes: SITE_SNAPSHOT_PAGE_BYTES, timeoutMs: SITE_SNAPSHOT_TIMEOUT_MS },
    });
  });

  it("reports what changed since the last snapshot, and nothing when nothing did", async () => {
    const t = await setup();
    await t.run();
    t.fetch.set(`${ORIGIN}/about`, page("About", "<h1>Twice</h1>"));
    t.fetch.set(`${ORIGIN}/sitemap.xml`, SITEMAP([`${ORIGIN}/about`, `${ORIGIN}/blog`]));
    t.fetch.set(`${ORIGIN}/blog`, page("Blog"));
    t.fetch.set(`${ORIGIN}/pricing`, page("Pricing"));
    t.fetch.set(`${ORIGIN}/llms.txt`, { text: "# Example", contentType: "text/plain" });
    t.clock.now = new Date(NOW.getTime() + DAY);
    await t.run();
    const second = await t.page();
    expect(second.revision).toBe(3);
    const changed = second.body.slice(0, second.body.indexOf(SITE_PAGES_HEADING));
    expect(changed).toBe(
      [
        PURPOSE,
        "",
        CMO_CHANGED_HEADING,
        "",
        "Checked 2026-10-12T07:05:00.000Z",
        "",
        `- Changed: ${ORIGIN}/about (h1, content)`,
        `- New: ${ORIGIN}/blog`,
        `- Removed: ${ORIGIN}/pricing`,
        "- llms.txt now present",
        "",
        "",
      ].join("\n"),
    );
    expect(second.body).toContain(`- ${ORIGIN}/blog · Blog · meta 15 · h1 1 · canonical ok`);
    expect(second.body.slice(second.body.indexOf(SITE_PAGES_HEADING))).not.toContain("pricing");

    t.clock.now = new Date(NOW.getTime() + 2 * DAY);
    await t.run();
    const third = await t.page();
    expect(third.revision).toBe(4);
    // Nothing moved: the job's own line alone says it looked.
    expect(third.body).toContain(
      `${CMO_CHANGED_HEADING}\n\nChecked 2026-10-13T07:05:00.000Z\n\n${SITE_PAGES_HEADING}\n`,
    );
    expect(snapshotChangeLines(third.body)).toEqual([]);
    expect(third.body.slice(third.body.indexOf(SITE_PAGES_HEADING))).toBe(
      second.body.slice(second.body.indexOf(SITE_PAGES_HEADING)),
    );
  });

  it("detects pricing and feature copy changes with unchanged metadata without storing raw copy", async () => {
    const t = await setup({
      [`${ORIGIN}/`]: page(
        "Home",
        `<main><p>${"Introductory text. ".repeat(220)}</p><p>Plans $29. Exports included.</p></main>`,
      ),
    });
    await t.run();
    const first = await t.page();
    expect(first.body).toMatch(/content v1:[a-f0-9]{64}/);
    expect(first.body).not.toContain("Exports included");
    t.fetch.set(
      `${ORIGIN}/`,
      page(
        "Home",
        `<main><p>${"Introductory text. ".repeat(220)}</p><p>Plans $49. Exports included.</p></main>`,
      ),
    );
    await t.run();
    expect(snapshotChangeLines((await t.page()).body)).toEqual([`Changed: ${ORIGIN}/ (content)`]);
    t.fetch.set(
      `${ORIGIN}/`,
      page(
        "Home",
        `<main><p>${"Introductory text. ".repeat(220)}</p><p>Plans $49. Team sharing included.</p></main>`,
      ),
    );
    await t.run();
    expect(snapshotChangeLines((await t.page()).body)).toEqual([`Changed: ${ORIGIN}/ (content)`]);
    expect((await t.page()).body).not.toContain("Team sharing included");
  });

  it("baselines metadata-only snapshots without claiming the newly added fingerprint is a content change", () => {
    const previous = {
      files: null,
      pages: [{ url: `${ORIGIN}/`, parts: ["Home", "meta 0", "h1 1", "canonical ok"] }],
    };
    const next = {
      ...previous,
      pages: previous.pages.map((entry) => ({
        ...entry,
        parts: [...entry.parts, `content ${siteContentFingerprint("<p>Plans $29</p>")}`],
      })),
    };
    expect(snapshotChanges(previous, next)).toEqual([]);
    expect(parseSnapshotPage(renderSnapshotPage(PURPOSE, [], next))).toEqual(next);
  });

  it("says when a page stops answering and when it is back", async () => {
    const t = await setup();
    await t.run();
    t.fetch.set(`${ORIGIN}/about`, { error: new Error("timeout") });
    await t.run();
    expect((await t.page()).body).toContain(`- Changed: ${ORIGIN}/about (unreachable)`);
    t.fetch.set(`${ORIGIN}/about`, page("About"));
    await t.run();
    expect((await t.page()).body).toContain(`- Changed: ${ORIGIN}/about (reachable again)`);
  });

  it("falls back to the page's links without a sitemap and follows a sitemap index", async () => {
    const linked = await setup({
      ...routes(),
      [`${ORIGIN}/sitemap.xml`]: { status: 404, text: "" },
    });
    await linked.run();
    expect((await linked.page()).body).toContain(`- ${ORIGIN}/about ·`);
    expect((await linked.page()).body).toContain(`- ${ORIGIN}/hidden ·`);
    expect((await linked.page()).body).not.toContain("pricing");

    const indexed = await setup({
      ...routes(),
      [`${ORIGIN}/sitemap.xml`]: `<sitemapindex>${[1, 2, 3, 4]
        .map((n) => `<sitemap><loc>${ORIGIN}/sitemap-${n}.xml</loc></sitemap>`)
        .join("")}<sitemap><loc>https://other.example.org/s.xml</loc></sitemap></sitemapindex>`,
      [`${ORIGIN}/sitemap-1.xml`]: SITEMAP([`${ORIGIN}/pricing`]),
      [`${ORIGIN}/sitemap-2.xml`]: SITEMAP([`${ORIGIN}/about`]),
      [`${ORIGIN}/sitemap-3.xml`]: { status: 500, text: "" },
      [`${ORIGIN}/sitemap-4.xml`]: SITEMAP([`${ORIGIN}/never`]),
    });
    await indexed.run();
    const urls = indexed.fetch.calls.map((call) => call.url);
    expect(urls).toContain(`${ORIGIN}/sitemap-3.xml`);
    expect(urls).not.toContain(`${ORIGIN}/sitemap-4.xml`);
    expect(urls).not.toContain("https://other.example.org/s.xml");
    expect(urls).not.toContain(`${ORIGIN}/never`);
    const body = (await indexed.page()).body;
    expect(body.indexOf(`- ${ORIGIN}/pricing`)).toBeLessThan(body.indexOf(`- ${ORIGIN}/about`));
    expect(body).toContain(`- ${ORIGIN}/hidden`);
  });

  it("reads at most SITE_SNAPSHOT_PAGES_MAX pages", async () => {
    const many = Array.from({ length: 80 }, (_, i) => `${ORIGIN}/p${i}`);
    const table: Record<string, string> = {
      [`${ORIGIN}/`]: "<title>Home</title>",
      [`${ORIGIN}/sitemap.xml`]: SITEMAP(many),
    };
    for (const url of many) table[url] = page(url.slice(ORIGIN.length + 1));
    const t = await setup(table);
    await t.run();
    const pages = t.fetch.calls.filter((call) => /\/p\d+$/.test(call.url));
    expect(pages).toHaveLength(SITE_SNAPSHOT_PAGES_MAX - 1);
    expect((await t.page()).body).toContain(`- First snapshot: ${SITE_SNAPSHOT_PAGES_MAX} pages`);
  });

  it("notes an unreachable site and keeps the last pages", async () => {
    const t = await setup();
    await t.run();
    const before = (await t.page()).body;
    t.fetch.set(`${ORIGIN}/`, { error: new Error("down") });
    await t.run();
    const body = (await t.page()).body;
    expect(body).toContain(
      `${CMO_CHANGED_HEADING}\n\n${snapshotCheckedLine(NOW)}\n\n- Site unreachable this run\n`,
    );
    expect(body.slice(body.indexOf(SITE_PAGES_HEADING))).toBe(
      before.slice(before.indexOf(SITE_PAGES_HEADING)),
    );
    t.fetch.set(`${ORIGIN}/`, { status: 503, text: "" });
    await t.run();
    expect((await t.page()).body).toContain("- Site unreachable this run");
    expect(t.fetch.calls.filter((call) => call.url === `${ORIGIN}/sitemap.xml`)).toHaveLength(1);
  });

  it("refuses a missing or non-public site URL without fetching", async () => {
    const t = await setup();
    await t.run("http://127.0.0.1/");
    await t.run("ftp://example.com/");
    await t.run(null);
    expect(t.fetch.calls).toHaveLength(0);
    expect((await t.page()).body).toContain(
      `${CMO_CHANGED_HEADING}\n\n${snapshotCheckedLine(NOW)}\n\n- No site URL to read\n`,
    );
    expect((await t.page()).revision).toBe(4);
  });

  it("does nothing for a bot without a ready template Space or snapshot page", async () => {
    const t = await setup();
    // A renamed page is still the snapshot page: it is found by its role.
    await t.deps.repos.pages.update({ ...(await t.page()), title: "Renamed", revision: 2 }, 1);
    await t.run(null);
    expect((await t.page()).revision).toBe(3);
    await t.deps.repos.pages.deleteMany(t.teamId, [SITE_PAGE]);
    await t.run();
    expect(t.fetch.calls).toHaveLength(0);
    await siteSnapshotJob(t.deps, { botId: "unknown", url: `${ORIGIN}/` });
    expect(t.fetch.calls).toHaveLength(0);
  });

  it("expires the bot's week-old proposals before crawling", async () => {
    const t = await setup();
    const old = new Date(NOW.getTime() - 8 * DAY);
    const young = new Date(NOW.getTime() - 2 * DAY);
    await t.marketingItems.create(
      testItem({ id: "old", status: "waiting", remoteId: undefined, createdAt: old }),
    );
    await t.marketingItems.create(
      testItem({ id: "young", status: "proposed", remoteId: undefined, createdAt: young }),
    );
    await t.marketingItems.create(
      testItem({ id: "other", botId: "bot-2", status: "waiting", createdAt: old }),
    );
    await t.run();
    expect((await t.marketingItems.findById("old"))?.status).toBe("expired");
    expect((await t.marketingItems.findById("young"))?.status).toBe("proposed");
    expect((await t.marketingItems.findById("other"))?.status).toBe("waiting");
  });

  it("dates its changes with its own line, which other writers of the page leave be", async () => {
    const t = await setup();
    expect(snapshotCheckedAt(TEMPLATE_BODY)).toBeNull();
    await t.run();
    const written = (await t.page()).body;
    expect(snapshotCheckedAt(written)).toEqual(NOW);
    expect(snapshotChangeLines(written)).toEqual(["First snapshot: 4 pages"]);
    // The vitals job rewrites its own section a day later: the snapshot's date stands.
    const vitals = replaceSection(written, "## Web vitals", ["- 2026-10-12 · mobile · no reading"]);
    expect(snapshotCheckedAt(vitals)).toEqual(NOW);
    expect(snapshotChangeLines(vitals)).toEqual(["First snapshot: 4 pages"]);
    // An owner who edits the line into something else leaves no date at all.
    expect(snapshotCheckedAt(written.replace("Checked 2026", "Checked on 2026"))).toBeNull();
  });

  it("keeps a move made during the crawl: the page is read again before it is written", async () => {
    const t = await setup();
    const fetchText = t.fetch.fetchText.bind(t.fetch);
    let moved = false;
    t.fetch.fetchText = async (url, options) => {
      if (!moved) {
        moved = true;
        const page = await t.page();
        await t.repos.pages.update({ ...page, parentId: "elsewhere", position: 5 }, page.revision);
      }
      return fetchText(url, options);
    };
    await t.run();
    expect(moved).toBe(true);
    expect(await t.page()).toMatchObject({ parentId: "elsewhere", position: 5, revision: 2 });
    expect(snapshotChangeLines((await t.page()).body)).toEqual(["First snapshot: 4 pages"]);
  });

  it("retries once over a concurrent edit and then yields", async () => {
    const t = await setup();
    const update = vi.spyOn(t.deps.repos.pages, "update");
    update.mockResolvedValueOnce(false);
    await t.run();
    expect(update).toHaveBeenCalledTimes(2);
    expect((await t.page()).revision).toBe(2);
    update.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await t.run();
    expect((await t.page()).revision).toBe(2);
  });
});

describe("public visible-text fingerprints", () => {
  it("ignores scripts, styling, attributes, hidden UI, navigation and footer noise", () => {
    const original = `<html><head><style>.x{color:red}</style></head><body><nav>Menu 1</nav><main><p>Plans $29 &amp; exports.</p></main><script>nonce=1</script><footer>2025</footer><div hidden><p>Old price</p></div></body></html>`;
    const cosmetic = `<html><head><style>.x{color:blue}</style></head><body><nav>Menu 2</nav><main class="new"><p> Plans <strong>$29</strong> &amp; exports. </p></main><script>nonce=2</script><footer>2026</footer><div aria-hidden="true"><p>New hidden price</p></div></body></html>`;
    expect(siteContentFingerprint(original)).toBe(siteContentFingerprint(cosmetic));
    expect(siteContentFingerprint(original)).not.toBe(
      siteContentFingerprint(original.replace("Plans $29", "Plans $49")),
    );
  });

  it("bounds normalized visible text and remains stable beyond that window", () => {
    const prefix = "x".repeat(SITE_CONTENT_TEXT_MAX);
    expect(siteContentFingerprint(`<p>${prefix}old</p>`)).toBe(
      siteContentFingerprint(`<p>${prefix}new</p>`),
    );
    expect(siteContentFingerprint(`<p>${prefix}</p>`)).not.toBe(
      siteContentFingerprint(`<p>y${prefix}</p>`),
    );
  });
});

describe("snapshot page format", () => {
  const snapshot = {
    files: { robots: true, llms: false },
    pages: [
      { url: `${ORIGIN}/`, parts: ["Home", "meta 0", "h1 1", "canonical ok"] },
      { url: `${ORIGIN}/a`, parts: ["status 404"] },
    ],
  };

  it("round-trips through the page body", () => {
    const body = renderSnapshotPage(PURPOSE, ["- First snapshot: 2 pages"], snapshot);
    expect(parseSnapshotPage(body)).toEqual(snapshot);
    expect(parseSnapshotPage(TEMPLATE_BODY)).toEqual({ files: null, pages: [] });
    expect(parseSnapshotPage("no headings")).toEqual({ files: null, pages: [] });
    expect(
      parseSnapshotPage(`${SITE_PAGES_HEADING}\n- ${ORIGIN}/x · T\n## Notes\n- ${ORIGIN}/y · U`),
    ).toEqual({
      files: null,
      pages: [{ url: `${ORIGIN}/x`, parts: ["T"] }],
    });
  });

  it("names the field that changed", () => {
    const next = {
      files: { robots: false, llms: false },
      pages: [{ url: `${ORIGIN}/`, parts: ["Home", "meta 90", "h1 1", "canonical differs"] }],
    };
    expect(snapshotChanges(snapshot, next)).toEqual([
      `- Changed: ${ORIGIN}/ (meta, canonical)`,
      `- Removed: ${ORIGIN}/a`,
      "- robots.txt now missing",
    ]);
    expect(snapshotChanges({ files: null, pages: [] }, next)).toEqual([
      "- First snapshot: 1 pages",
    ]);
    expect(snapshotChanges(next, next)).toEqual([]);
  });

  it("keeps titles on one line and free of the separator", async () => {
    const fetch = createFakeSafeFetch({
      [`${ORIGIN}/`]: `<title>  A ·\n very ${"long ".repeat(40)} title</title>`,
      [`${ORIGIN}/sitemap.xml`]: { status: 404, text: "" },
    });
    const crawled = await crawlSite(fetch, `${ORIGIN}/`);
    const title = crawled?.pages[0]?.parts[0] ?? "";
    expect(title.startsWith("A - very long")).toBe(true);
    expect(title.endsWith("…")).toBe(true);
    expect(title).toHaveLength(80);
    expect(crawled?.pages[0]?.parts).toEqual([
      title,
      "meta 0",
      "h1 0",
      "canonical missing",
      `content ${siteContentFingerprint("")}`,
    ]);
  });
});
