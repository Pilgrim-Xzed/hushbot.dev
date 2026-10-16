import type { WorkflowBlock, WorkflowPhase } from "@hush/contracts";
import {
  CMO_PAGE_TITLES,
  findBotTemplate,
  WORKFLOW_BRIEF_PHASE,
  WORKFLOW_LABEL_MAX_LENGTH,
  WORKFLOW_PHASES_MAX,
  WORKFLOW_SITEMAP_STEP,
  WORKFLOW_STEP_COUNT_MAX,
  WORKFLOW_STEPS_MAX,
  WorkflowBlockSchema,
  WorkflowPhaseSchema,
} from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { FakeSafeFetch } from "./jobs/test-support.js";
import { createFakeSafeFetch } from "./jobs/test-support.js";
import type { ResearchBrief, ResearchStepEvent } from "./research.js";
import {
  BRIEF_HEADINGS,
  briefStepLabel,
  crawlForBrief,
  createBriefMirror,
  pickResearchPages,
  productResearchPrompt,
  RESEARCH_PAGES_MAX,
  RESEARCH_READ_NOTE,
  RESEARCH_SITE_PHASE_MS,
  RESEARCH_UNREAD_NOTE,
  researchPrompt,
  sanitizeWorkflow,
  settleWorkflow,
} from "./research.js";
import type { SafeFetch } from "./safe-fetch.js";

const ORIGIN = "https://example.com";
const SITE = `${ORIGIN}/`;

const page = (title: string, body: string, links: readonly string[] = []) =>
  `<html><head><title>${title}</title><script>var x = "<p>never in the text</p>";</script></head><body><h1>${title}</h1><p>${body}</p>${links
    .map((href) => `<a href="${href}">${href}</a>`)
    .join("")}</body></html>`;

const SITEMAP = (urls: readonly string[]) =>
  `<?xml version="1.0"?><urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;

const LONG_TITLE = `Pricing · ${"x".repeat(100)}`;

function routes() {
  return {
    [SITE]: page("Home", "Plans from nine dollars.", ["/about", "/pricing", "/blog/one"]),
    [`${ORIGIN}/sitemap.xml`]: {
      text: SITEMAP([
        `${ORIGIN}/pricing?plan=team`,
        `${ORIGIN}/docs?x=1`,
        `${ORIGIN}/logo.png`,
        "https://other.example.org/pricing",
        `${ORIGIN}/brochure`,
      ]),
      contentType: "application/xml",
    },
    [`${ORIGIN}/pricing`]: page(LONG_TITLE, "Team plans."),
    [`${ORIGIN}/about`]: page("About", "A small team."),
    [`${ORIGIN}/docs`]: { status: 404, text: "" },
    [`${ORIGIN}/blog/one`]: page("One", "First post."),
    [`${ORIGIN}/brochure`]: { text: "%PDF-1.7", contentType: "application/pdf" },
  };
}

/** Routes `url` to a promise that never settles; everything else to `base`. */
function hanging(base: FakeSafeFetch, url: string): SafeFetch {
  return {
    fetchText: (target, options) =>
      target === url ? new Promise(() => {}) : base.fetchText(target, options),
  };
}

async function crawl(
  fetch: SafeFetch,
  options: Parameters<typeof crawlForBrief>[4] = {},
  signal: AbortSignal = new AbortController().signal,
) {
  const events: ResearchStepEvent[] = [];
  const pages = await crawlForBrief(
    fetch,
    SITE,
    (event) => void events.push(event),
    signal,
    options,
  );
  return { events, pages };
}

const started = (events: readonly ResearchStepEvent[]) =>
  events.flatMap((event) => (event.type === "step.started" ? [event.label] : []));
const finished = (events: readonly ResearchStepEvent[]) =>
  Object.fromEntries(
    events.flatMap((event) =>
      event.type === "step.finished"
        ? [[event.id, { ok: event.ok, ...("detail" in event ? { detail: event.detail } : {}) }]]
        : [],
    ),
  );

describe("productResearchPrompt", () => {
  it("is the research instruction the owner's site message stands for", () => {
    expect(productResearchPrompt(SITE)).toBe(
      "Research my product website: https://example.com/\n\nRead the public pages, prepare our product brief with sources, and bring it to me for review. Recommend the most useful next marketing action. If you cannot access the site, ask me for its content.",
    );
  });

  it("carries the pages read as sections, or says the site could not be read", () => {
    expect(researchPrompt(SITE, null)).toBe(productResearchPrompt(SITE));
    expect(researchPrompt(SITE, [])).toBe(
      `${productResearchPrompt(SITE)}\n\n${RESEARCH_UNREAD_NOTE}`,
    );
    expect(researchPrompt(SITE, PAGES)).toBe(
      `${productResearchPrompt(SITE)}\n\n${RESEARCH_READ_NOTE}\n\n## Site pages\n\n### / — Home\nPlans from nine dollars.\n\n### /pricing — Pricing\nTeam plans.`,
    );
  });
});

const PAGES = [
  { path: "/", title: "Home", text: "Plans from nine dollars." },
  { path: "/pricing", title: "Pricing", text: "Team plans." },
];
const NEW_BRIEF: ResearchBrief = {
  id: "brief-page",
  revision: 1,
  unset: true,
  today: "2026-10-12",
};

describe("researchPrompt with the Product brief", () => {
  it("names the brief's headings from the template page, the one copy of them", () => {
    const body = findBotTemplate("cmo")?.pages.find(
      (page) => page.title === CMO_PAGE_TITLES.brief,
    )?.body;
    expect(BRIEF_HEADINGS).toEqual([
      "## Summary",
      "## Product and audience",
      "## Problem and promise",
      "## Supported claims and sources",
      "## Voice and constraints",
      "## Assumptions and decisions",
    ]);
    expect(body?.split("\n").filter((line) => line.startsWith("## "))).toEqual(BRIEF_HEADINGS);
  });

  it("has a new Space's brief written in one call and presented, reading nothing first", () => {
    expect(researchPrompt(SITE, PAGES, NEW_BRIEF)).toBe(
      [
        productResearchPrompt(SITE),
        RESEARCH_READ_NOTE,
        "The Space is new: Product brief (page brief-page, revision 1), Campaign and Results are still templates, so there is nothing to read there. Do this in two steps: write the Product brief with one page_write to page brief-page at revision 1, keeping its headings (## Summary, ## Product and audience, ## Problem and promise, ## Supported claims and sources, ## Voice and constraints, ## Assumptions and decisions) and citing each claim with its page path and today's date (2026-10-12); then present it with present_marketing, naming the most useful next marketing action in the intro. Don't search or read the Space, don't read a playbook, and don't open the site in your browser or shell unless something essential is missing below; if it is, say what and ask after the review.",
        "## Site pages\n\n### / — Home\nPlans from nine dollars.\n\n### /pricing — Pricing\nTeam plans.",
      ].join("\n\n"),
    );
  });

  it("has a new Space's run get the facts first when the server read nothing, browser allowed", () => {
    const brief = { ...NEW_BRIEF, id: "p-9", revision: 3 };
    expect(researchPrompt(SITE, null, brief)).toBe(
      [
        productResearchPrompt(SITE),
        "The Space is new: Product brief (page p-9, revision 3), Campaign and Results are still templates, so there is nothing to read there. Once you have the site's facts, write the Product brief with one page_write to page p-9 at revision 3, keeping its headings (## Summary, ## Product and audience, ## Problem and promise, ## Supported claims and sources, ## Voice and constraints, ## Assumptions and decisions) and citing each claim with its page path and today's date (2026-10-12); then present it with present_marketing, naming the most useful next marketing action in the intro. Don't search or read the Space, and don't read a playbook.",
      ].join("\n\n"),
    );
    // Tried and read nothing: the same, then the note that sends the bot to its owner.
    expect(researchPrompt(SITE, [], brief)).toBe(
      `${researchPrompt(SITE, null, brief)}\n\n${RESEARCH_UNREAD_NOTE}`,
    );
    for (const pages of [[], null]) {
      const prompt = researchPrompt(SITE, pages, brief);
      // Nothing to write from yet, so never "two steps": a brief is never invented.
      expect(prompt).not.toContain("two steps");
      expect(prompt).not.toContain("browser");
      expect(prompt).not.toContain(RESEARCH_READ_NOTE);
      expect(prompt).not.toContain("## Site pages");
    }
  });

  it("has a brief already set read once and updated, with no don'ts", () => {
    const set = { ...NEW_BRIEF, id: "p-7", revision: 4, unset: false };
    expect(researchPrompt(SITE, PAGES, set)).toBe(
      [
        productResearchPrompt(SITE),
        RESEARCH_READ_NOTE,
        "Read the Product brief once (page p-7), update what the site changed while keeping the owner's edits, then present it.",
        "## Site pages\n\n### / — Home\nPlans from nine dollars.\n\n### /pricing — Pricing\nTeam plans.",
      ].join("\n\n"),
    );
    for (const pages of [PAGES, [], null]) {
      const prompt = researchPrompt(SITE, pages, set);
      expect(prompt).toContain("Read the Product brief once (page p-7)");
      expect(prompt).not.toContain("Don't");
      expect(prompt).not.toContain("The Space is new");
    }
  });
});

describe("pickResearchPages", () => {
  const candidates = [
    `${ORIGIN}/team`,
    `${ORIGIN}/blog/post`,
    `${ORIGIN}/pricing`,
    `${ORIGIN}/about`,
    `${ORIGIN}/pricing?plan=team`,
    `${ORIGIN}/docs/intro#top`,
    `${ORIGIN}/features`,
    `${ORIGIN}/logo.png`,
    "https://other.example.org/pricing",
    `${ORIGIN}/#top`,
    `${ORIGIN}/`,
    `${ORIGIN}/careers`,
  ];

  it("takes one page per keyword in keyword order, then the first remaining, same origin only", () => {
    expect(pickResearchPages(SITE, candidates)).toEqual([
      `${ORIGIN}/pricing`,
      `${ORIGIN}/about`,
      `${ORIGIN}/features`,
      `${ORIGIN}/docs/intro`,
      `${ORIGIN}/blog/post`,
      `${ORIGIN}/team`,
      `${ORIGIN}/careers`,
    ]);
    expect(pickResearchPages(SITE, candidates)).toHaveLength(RESEARCH_PAGES_MAX - 1);
  });

  it("caps the pick, never repeats the root, and matches each keyword once", () => {
    expect(pickResearchPages(SITE, candidates, 2)).toEqual([
      `${ORIGIN}/pricing`,
      `${ORIGIN}/about`,
    ]);
    expect(pickResearchPages(`${ORIGIN}/pricing`, candidates, 2)).toEqual([
      `${ORIGIN}/about`,
      `${ORIGIN}/features`,
    ]);
    expect(
      pickResearchPages(SITE, [`${ORIGIN}/blog/a`, `${ORIGIN}/blog/b`, `${ORIGIN}/blog/c`], 2),
    ).toEqual([`${ORIGIN}/blog/a`, `${ORIGIN}/blog/b`]);
    expect(pickResearchPages(SITE, candidates, 0)).toEqual([]);
    expect(pickResearchPages("not a url", candidates)).toEqual([]);
  });
});

describe("crawlForBrief", () => {
  it("reads the sitemap, the page given, then the pages picked, a step each, labelled by path", async () => {
    const fetch = createFakeSafeFetch(routes());
    const { events, pages } = await crawl(fetch);
    expect(started(events)).toEqual([
      WORKFLOW_SITEMAP_STEP.label,
      "/",
      "/pricing",
      "/about",
      "/docs",
      "/blog/one",
      "/brochure",
    ]);
    expect(events[0]).toEqual({
      type: "step.started",
      id: WORKFLOW_SITEMAP_STEP.id,
      label: WORKFLOW_SITEMAP_STEP.label,
    });
    expect(finished(events)).toEqual({
      sitemap: { ok: true, detail: "5 pages listed" },
      "page-1": { ok: true, detail: "Home" },
      "page-2": { ok: true, detail: `Pricing - ${"x".repeat(WORKFLOW_LABEL_MAX_LENGTH - 11)}…` },
      "page-3": { ok: true, detail: "About" },
      "page-4": { ok: false },
      "page-5": { ok: true, detail: "One" },
      "page-6": { ok: false },
    });
    expect(finished(events)["page-2"]?.detail).toHaveLength(WORKFLOW_LABEL_MAX_LENGTH);
    // Pages in step order, the query never in a label or a fetch, the script never in the text.
    expect(pages.map((page) => page.path)).toEqual(["/", "/pricing", "/about", "/blog/one"]);
    expect(pages[0]).toEqual({
      path: "/",
      title: "Home",
      text: "Home\nPlans from nine dollars.\n/about/pricing/blog/one",
    });
    expect(fetch.calls.map((call) => call.url)).toContain(`${ORIGIN}/pricing`);
    expect(fetch.calls.some((call) => call.url.includes("?"))).toBe(false);
    expect(fetch.calls.some((call) => call.url.endsWith("logo.png"))).toBe(false);
    expect(fetch.calls.some((call) => call.url.includes("other.example.org"))).toBe(false);
    expect(JSON.stringify(events)).not.toContain("never in the text");
    expect(JSON.stringify(events)).not.toContain("nine dollars");
    for (const call of fetch.calls) {
      expect(call.options).toEqual({ maxBytes: 512 * 1024, timeoutMs: 10_000 });
    }
  });

  it("says when the sitemap lists nothing, or one page", async () => {
    const none = await crawl(createFakeSafeFetch({ [SITE]: page("Home", "Hi.") }));
    expect(finished(none.events)).toEqual({
      sitemap: { ok: true, detail: "none found" },
      "page-1": { ok: true, detail: "Home" },
    });
    expect(none.pages).toHaveLength(1);
    const one = await crawl(
      createFakeSafeFetch({
        [SITE]: page("Home", "Hi."),
        [`${ORIGIN}/sitemap.xml`]: SITEMAP([`${ORIGIN}/about`]),
        [`${ORIGIN}/about`]: page("About", "Us."),
      }),
    );
    expect(finished(one.events).sitemap).toEqual({ ok: true, detail: "1 page listed" });
    expect(one.pages.map((page) => page.path)).toEqual(["/", "/about"]);
  });

  it("marks every failure a step error and never throws, reading nothing from a dead site", async () => {
    const fetch = createFakeSafeFetch({
      [SITE]: { error: new Error("boom") },
      [`${ORIGIN}/sitemap.xml`]: { error: new Error("boom") },
    });
    const { events, pages } = await crawl(fetch);
    expect(pages).toEqual([]);
    expect(finished(events)).toEqual({
      sitemap: { ok: true, detail: "none found" },
      "page-1": { ok: false },
    });
  });

  it("caps how many pages it reads", async () => {
    const { events, pages } = await crawl(createFakeSafeFetch(routes()), { pagesMax: 3 });
    expect(started(events)).toEqual([WORKFLOW_SITEMAP_STEP.label, "/", "/pricing", "/about"]);
    expect(pages.map((page) => page.path)).toEqual(["/", "/pricing", "/about"]);
  });

  it("stops scheduling at the abort signal, failing the page in flight and reporting nothing after", async () => {
    const base = createFakeSafeFetch(routes());
    const controller = new AbortController();
    const events: ResearchStepEvent[] = [];
    const running = crawlForBrief(
      hanging(base, SITE),
      SITE,
      (event) => {
        events.push(event);
        if (event.type === "step.started" && event.label === "/") controller.abort();
      },
      controller.signal,
    );
    await expect(running).resolves.toEqual([]);
    expect(events).toEqual([
      { type: "step.started", id: "sitemap", label: "Sitemap" },
      { type: "step.finished", id: "sitemap", ok: true, detail: "5 pages listed" },
      { type: "step.started", id: "page-1", label: "/" },
      { type: "step.finished", id: "page-1", ok: false },
    ]);
    // A crawl told to stop before it began reads and reports nothing.
    const aborted = new AbortController();
    aborted.abort();
    const quiet = await crawl(base, {}, aborted.signal);
    expect(quiet).toEqual({ events: [], pages: [] });
  });

  it("gives the whole phase one budget, failing the page still in flight when it runs out", async () => {
    vi.useFakeTimers();
    try {
      const base = createFakeSafeFetch(routes());
      const events: ResearchStepEvent[] = [];
      const running = crawlForBrief(
        hanging(base, `${ORIGIN}/about`),
        SITE,
        (event) => void events.push(event),
        new AbortController().signal,
      );
      await vi.advanceTimersByTimeAsync(RESEARCH_SITE_PHASE_MS - 1);
      expect(finished(events)).not.toHaveProperty("page-3");
      await vi.advanceTimersByTimeAsync(1);
      const pages = await running;
      expect(finished(events)["page-3"]).toEqual({ ok: false });
      expect(pages.map((page) => page.path)).toEqual(["/", "/pricing", "/blog/one"]);
      expect(events.filter((event) => event.type === "step.started")).toHaveLength(7);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("briefStepLabel", () => {
  it("names the model's tools as the Brief phase shows them", () => {
    expect(briefStepLabel("page_read")).toBe("Reading the Space");
    expect(briefStepLabel("pages_search")).toBe("Searching the Space");
    expect(briefStepLabel("spaces_list")).toBe("Listing spaces");
    expect(briefStepLabel("items_list")).toBe("Checking the ledger");
    expect(briefStepLabel("skill_read")).toBe("Reading a playbook");
    expect(briefStepLabel("page_write")).toBe("Writing the brief");
    expect(briefStepLabel("present_marketing")).toBe("Preparing the review");
    for (const name of ["computer_observe", "computer_act", "shell"]) {
      expect(briefStepLabel(name)).toBe("Opening the site");
    }
    expect(briefStepLabel("ask")).toBe("Asking you");
    expect(briefStepLabel("delegate")).toBe("Delegate");
    expect(briefStepLabel("some_other")).toBe("some other");
  });
});

describe("createBriefMirror", () => {
  const phase = (): WorkflowPhase => ({ ...WORKFLOW_BRIEF_PHASE, status: "running", steps: [] });
  const rows = (brief: WorkflowPhase) =>
    brief.steps.map(({ label, count }) => (count ? `${label} ×${count}` : label));

  it("folds a call into the last step when the labels match, and starts a step otherwise", () => {
    const brief = phase();
    const mirror = createBriefMirror(brief);
    for (const [id, name] of [
      ["a1", "page_read"],
      ["a2", "page_read"],
      ["b1", "page_write"],
      ["a3", "page_read"],
      ["c1", "computer_observe"],
      ["c2", "shell"],
    ] as const) {
      mirror.call(id, name);
    }
    expect(rows(brief)).toEqual([
      "Reading the Space ×2",
      "Writing the brief",
      "Reading the Space",
      "Opening the site ×2",
    ]);
    expect(brief.steps.map((step) => step.id)).toEqual(["tool-1", "tool-2", "tool-3", "tool-4"]);
    // One call has no count at all, and a call seen twice is one call.
    mirror.call("b1", "page_write");
    expect(brief.steps[1]).toEqual({ id: "tool-2", label: "Writing the brief", status: "running" });
    expect(WorkflowPhaseSchema.safeParse(brief).success).toBe(true);
  });

  it("runs while any call runs, then errs if any failed, timed by the calls' sum", () => {
    const brief = phase();
    const mirror = createBriefMirror(brief);
    for (const id of ["r1", "r2", "r3"]) mirror.call(id, "page_read");
    mirror.settle("r1", "page_read", true, 40);
    mirror.settle("r2", "page_read", false, 25);
    expect(brief.steps[0]).toEqual({
      id: "tool-1",
      label: "Reading the Space",
      status: "running",
      count: 3,
      durationMs: 65,
    });
    mirror.settle("r3", "page_read", true, 10.4);
    expect(brief.steps[0]).toMatchObject({ status: "error", count: 3, durationMs: 75 });
    // A call settles once: a repeat changes nothing.
    mirror.settle("r3", "page_read", false, 500);
    expect(brief.steps[0]).toMatchObject({ status: "error", durationMs: 75 });

    mirror.call("w1", "page_write");
    mirror.call("w2", "page_write");
    mirror.settle("w1", "page_write", true, 5);
    mirror.settle("w2", "page_write", true);
    expect(brief.steps[1]).toEqual({
      id: "tool-2",
      label: "Writing the brief",
      status: "done",
      count: 2,
      durationMs: 5,
    });
    // A runtime that reports a call only once it ends still gets its step.
    mirror.settle("p1", "present_marketing", true, 3);
    expect(brief.steps[2]).toEqual({
      id: "tool-3",
      label: "Preparing the review",
      status: "done",
      durationMs: 3,
    });
  });

  it("a call retried after it failed leaves its step done once a retry succeeds", () => {
    const brief = phase();
    const mirror = createBriefMirror(brief);
    // The model's card fails validation, then it presents a fixed one.
    mirror.call("p1", "present_marketing");
    mirror.settle("p1", "present_marketing", false, 0);
    mirror.call("p2", "present_marketing");
    mirror.settle("p2", "present_marketing", false, 0);
    expect(brief.steps[0]).toMatchObject({ status: "error", count: 2 });
    mirror.call("p3", "present_marketing");
    expect(brief.steps[0]).toMatchObject({ status: "running", count: 3 });
    mirror.settle("p3", "present_marketing", true, 4);
    expect(brief.steps[0]).toEqual({
      id: "tool-1",
      label: "Preparing the review",
      status: "done",
      count: 3,
      durationMs: 4,
    });
    // A failure after the last success is still an error.
    mirror.call("w1", "page_write");
    mirror.settle("w1", "page_write", true, 5);
    mirror.call("w2", "page_write");
    mirror.settle("w2", "page_write", false, 5);
    expect(brief.steps[1]).toMatchObject({ status: "error", count: 2 });
  });

  it("never gives two steps one id, even after the writer drops one", () => {
    const brief = phase();
    const mirror = createBriefMirror(brief);
    mirror.call("a", "page_read");
    // A tool name with no label left once trimmed: the writer drops its step.
    mirror.call("b", "__");
    mirror.call("c", "page_write");
    const block: WorkflowBlock = {
      kind: "workflow",
      id: "w-1",
      title: "example.com",
      status: "running",
      phases: [brief],
    };
    sanitizeWorkflow(block);
    expect(brief.steps.map((step) => step.id)).toEqual(["tool-1", "tool-3"]);
    mirror.call("d", "present_marketing");
    expect(brief.steps.map((step) => step.id)).toEqual(["tool-1", "tool-3", "tool-4"]);
    expect(WorkflowBlockSchema.safeParse(block).success).toBe(true);
  });

  it("keeps the row cap, counting rows, not calls", () => {
    const brief = phase();
    const mirror = createBriefMirror(brief);
    for (let index = 0; index < WORKFLOW_STEPS_MAX; index += 1) {
      mirror.call(`c${index}`, index % 2 === 0 ? "page_read" : "page_write");
    }
    expect(brief.steps).toHaveLength(WORKFLOW_STEPS_MAX);
    // A new label past the cap is not shown, and its end is a no-op.
    mirror.call("over", "page_read");
    mirror.settle("over", "page_read", false, 9);
    expect(brief.steps).toHaveLength(WORKFLOW_STEPS_MAX);
    expect(brief.steps.some((step) => step.status === "error")).toBe(false);
    // The last row's label still folds in.
    mirror.call("more", "page_write");
    expect(brief.steps).toHaveLength(WORKFLOW_STEPS_MAX);
    expect(brief.steps.at(-1)).toMatchObject({ label: "Writing the brief", count: 2 });
    for (let index = 0; index < WORKFLOW_STEP_COUNT_MAX + 5; index += 1) {
      mirror.call(`many-${index}`, "page_write");
    }
    expect(brief.steps.at(-1)?.count).toBe(WORKFLOW_STEP_COUNT_MAX);
    expect(WorkflowPhaseSchema.safeParse(brief).success).toBe(true);
  });
});

describe("sanitizeWorkflow", () => {
  const block = (): WorkflowBlock => ({
    kind: "workflow",
    id: "w-1",
    title: `example.com/${"p".repeat(200)}`,
    status: "running",
    phases: [
      {
        id: "x".repeat(40),
        title: `${"t".repeat(60)}`,
        status: "running",
        durationMs: -4,
        steps: [
          { id: "s1", label: `/${"a".repeat(200)}`, detail: "·".repeat(200), status: "done" },
          { id: "s2", label: "   ", status: "done" },
          { id: "s3", label: "/ok", detail: "   ", status: "running", durationMs: 2.6 },
          ...Array.from({ length: WORKFLOW_STEPS_MAX + 5 }, (_, i) => ({
            id: `extra-${i}`,
            label: `/extra/${i}`,
            status: "pending" as const,
          })),
        ],
      },
      ...Array.from({ length: WORKFLOW_PHASES_MAX + 2 }, (_, i) => ({
        id: `phase-${i}`,
        title: `Phase ${i}`,
        status: "pending" as const,
        steps: [],
      })),
    ],
  });

  it("clips, cuts, caps and drops until the block parses", () => {
    const sanitized = block();
    sanitizeWorkflow(sanitized);
    expect(WorkflowBlockSchema.safeParse(sanitized).success).toBe(true);
    expect(sanitized.title).toHaveLength(WORKFLOW_LABEL_MAX_LENGTH);
    expect(sanitized.title.endsWith("…")).toBe(true);
    expect(sanitized.phases).toHaveLength(WORKFLOW_PHASES_MAX);
    const [first] = sanitized.phases;
    expect(first?.id).toBe("x".repeat(32));
    expect(first?.title).toHaveLength(40);
    expect(first?.durationMs).toBe(0);
    expect(first?.steps).toHaveLength(WORKFLOW_STEPS_MAX);
    expect(first?.steps[0]).toEqual({
      id: "s1",
      label: `/${"a".repeat(WORKFLOW_LABEL_MAX_LENGTH - 2)}…`,
      detail: `${"·".repeat(WORKFLOW_LABEL_MAX_LENGTH - 1)}…`,
      status: "done",
    });
    // The blank label is dropped; the blank detail is removed from its step.
    expect(first?.steps[1]).toEqual({ id: "s3", label: "/ok", status: "running", durationMs: 3 });
    expect(first?.steps.map((step) => step.id)).not.toContain("s2");
  });

  it("leaves a well-formed block as it is", () => {
    const fine: WorkflowBlock = {
      kind: "workflow",
      id: "w-1",
      title: "example.com",
      status: "done",
      durationMs: 1200,
      phases: [
        {
          id: "site",
          title: "Site",
          status: "done",
          durationMs: 800,
          steps: [{ id: "page-1", label: "/", detail: "Home", status: "done", durationMs: 300 }],
        },
      ],
    };
    const copy = structuredClone(fine);
    sanitizeWorkflow(copy);
    expect(copy).toEqual(fine);
  });
});

describe("settleWorkflow", () => {
  const running = (): WorkflowBlock => ({
    kind: "workflow",
    id: "w-1",
    title: "example.com",
    status: "running",
    phases: [
      {
        id: "site",
        title: "Site",
        status: "done",
        durationMs: 500,
        steps: [{ id: "page-1", label: "/", status: "done", durationMs: 500 }],
      },
      {
        id: "brief",
        title: "Brief",
        status: "running",
        steps: [
          { id: "tool-1", label: "Reading the Space", status: "done", durationMs: 20 },
          { id: "tool-2", label: "Writing the brief", status: "running" },
        ],
      },
      { id: "later", title: "Later", status: "pending", steps: [] },
    ],
  });

  it("ends running steps as errors and running phases by the run's outcome, timed by id", () => {
    const clock: Record<string, number> = { "w-1": 900, brief: 400, "tool-2": 50 };
    const done = running();
    settleWorkflow(done, "done", (id) => clock[id]);
    expect(done.status).toBe("done");
    expect(done.durationMs).toBe(900);
    expect(done.phases[1]).toMatchObject({ status: "done", durationMs: 400 });
    expect(done.phases[1]?.steps[1]).toEqual({
      id: "tool-2",
      label: "Writing the brief",
      status: "error",
      durationMs: 50,
    });
    expect(done.phases[0]).toEqual(running().phases[0]);
    expect(done.phases[2]).toEqual(running().phases[2]);

    for (const status of ["failed", "stopped"] as const) {
      const ended = running();
      settleWorkflow(ended, status);
      expect(ended.status).toBe(status);
      expect(ended).not.toHaveProperty("durationMs");
      expect(ended.phases[1]).toMatchObject({ status: "failed" });
      expect(ended.phases[1]).not.toHaveProperty("durationMs");
      expect(ended.phases[1]?.steps[1]).toEqual({
        id: "tool-2",
        label: "Writing the brief",
        status: "error",
      });
    }
  });
});
