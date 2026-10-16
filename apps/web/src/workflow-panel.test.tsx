import type {
  Run,
  WorkflowBlock,
  WorkflowPhase,
  WorkflowStep,
  WorkflowStepStatus,
} from "@hush/contracts";
import { WORKFLOW_BRIEF_PHASE, WORKFLOW_SITE_PHASE, WORKFLOW_SITEMAP_STEP } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { renderWithProps } from "./test-solid";
import type { WorkflowDocument } from "./WorkflowPanel";
import { formatTokens, passingActivity, WorkflowPanel, workflowTally } from "./WorkflowPanel";
import styles from "./workflow-panel.css?raw";

const step = (
  id: string,
  label: string,
  status: WorkflowStepStatus,
  extra: Partial<WorkflowStep> = {},
): WorkflowStep => ({ id, label, status, ...extra });
const site = (
  status: WorkflowPhase["status"],
  steps: WorkflowStep[],
  durationMs?: number,
): WorkflowPhase => ({
  ...WORKFLOW_SITE_PHASE,
  status,
  steps,
  ...(durationMs === undefined ? {} : { durationMs }),
});
const brief = (
  status: WorkflowPhase["status"],
  steps: WorkflowStep[],
  durationMs?: number,
): WorkflowPhase => ({
  ...WORKFLOW_BRIEF_PHASE,
  status,
  steps,
  ...(durationMs === undefined ? {} : { durationMs }),
});
const sitemap = step(WORKFLOW_SITEMAP_STEP.id, WORKFLOW_SITEMAP_STEP.label, "done", {
  detail: "12 pages listed",
  durationMs: 800,
});
const LONG_TITLE = "Acme - Sell more with the assistant your whole sales team will actually use";
const pages = [
  sitemap,
  step("home", "/", "done", { detail: LONG_TITLE, durationMs: 1_200 }),
  step("pricing", "/pricing", "done", { detail: "Pricing", durationMs: 900 }),
  step("about", "/about", "error", { durationMs: 10_000 }),
];

const reading: WorkflowBlock = {
  kind: "workflow",
  id: "research",
  title: "acme.example",
  status: "running",
  phases: [
    site("running", [
      ...pages.slice(0, 3),
      step("about", "/about", "running"),
      step("faq", "/faq", "pending"),
    ]),
    brief("pending", []),
  ],
};
const writing: WorkflowBlock = {
  ...reading,
  phases: [
    site("done", pages, 7_100),
    brief("running", [
      step("space", "Reading the Space", "done", { count: 3, durationMs: 1_500 }),
      step("write", "Writing the brief", "running"),
    ]),
  ],
};
const read: WorkflowBlock = {
  ...writing,
  status: "done",
  durationMs: 72_000,
  phases: [
    site("done", pages, 7_100),
    brief(
      "done",
      [
        step("space", "Reading the Space", "done", { count: 3, durationMs: 1_500 }),
        step("write", "Writing the brief", "done", { durationMs: 30_000 }),
      ],
      64_000,
    ),
  ],
};
const run = (status: Run["status"], extra: Partial<Run> = {}): Run => ({
  id: "research-run",
  status,
  tokens: 12_400,
  createdAt: "2026-10-12T09:00:00.000Z",
  ...extra,
});
const BRIEF_DOCUMENT: WorkflowDocument = {
  id: "brief-card",
  type: "brief",
  title: "Product brief",
  version: 1,
};

const baseProps = {
  activity: "Thinking",
  run: null,
  runId: "research-run",
  documents: [] as WorkflowDocument[],
  onOpenDocument: () => {},
  retrying: false,
  sendFailed: false,
};

/** The tiles as label → value, in order. */
const tiles = () =>
  [...document.querySelectorAll<HTMLElement>(".workflow-stat")].map((tile) => [
    tile.querySelector("dt")?.textContent,
    tile.querySelector("dd")?.textContent,
  ]);
const phaseHead = (name: "Site" | "Brief") =>
  screen.getByRole("button", { name: new RegExp(`^${name}`) });
const steps = (name: "Site" | "Brief") =>
  document.getElementById(phaseHead(name).getAttribute("aria-controls") ?? "") as HTMLElement;
const rows = (name: "Site" | "Brief") => [
  ...steps(name).querySelectorAll<HTMLElement>(".workflow-steps > li"),
];
const node = (name: "Site" | "Brief") =>
  phaseHead(name).querySelector<HTMLElement>(".workflow-node");

test("tallies, tokens and the passing activity follow their rules", () => {
  // A merged step (×3) counts once, as the timeline's done/total counts it.
  expect(workflowTally(read)).toEqual({ pages: 2, steps: 2 });
  expect(workflowTally({ phases: [site("running", [sitemap])] })).toEqual({ pages: 0, steps: 0 });
  expect(
    workflowTally({ phases: [brief("done", [step("one", "Writing the brief", "done")])] }),
  ).toEqual({ pages: 0, steps: 1 });
  expect(formatTokens(940)).toBe("940");
  expect(formatTokens(12_400)).toBe("12.4k");
  expect(formatTokens(12_000)).toBe("12k");
  expect(formatTokens(999_960)).toBe("1M");
  expect(formatTokens(2_340_000)).toBe("2.3M");
  // Words arriving and a standing question always pass; thinking only between steps; never on the site.
  expect(passingActivity(reading, "Typing")).toBeUndefined();
  expect(passingActivity(writing, "Thinking")).toBeUndefined();
  expect(passingActivity(writing, "Typing")).toBe("Typing");
  expect(passingActivity(writing, "Waiting for you")).toBe("Waiting for you");
  expect(
    passingActivity(
      {
        ...writing,
        phases: [
          site("done", pages),
          brief("running", [step("space", "Reading the Space", "done")]),
        ],
      },
      "Thinking",
    ),
  ).toBe("Thinking");
  expect(passingActivity(read, "Typing")).toBeUndefined();
});

test("the tiles say how the run stands, how long, and what it got through; then what the workflow does", () => {
  const view = renderWithProps(WorkflowPanel, {
    ...baseProps,
    run: null as Run | null,
    block: writing,
    elapsed: "24s",
  });
  expect(tiles()).toEqual([
    ["Status", "Running"],
    ["Time", "24s"],
    ["Pages", "2"],
    ["Steps", "2"],
  ]);
  expect(document.querySelector(".workflow-stats")?.tagName).toBe("DL");
  expect(document.querySelector(".workflow-panel-about")?.textContent).toBe(
    "Reads acme.example’s public pages, writes the Product brief, and brings it to you for review.",
  );
  // Only the status word is live; the clock ticks without a word.
  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(screen.getByRole("status").textContent).toBe("Running");
  expect(screen.getByRole("status").closest("[data-stat]")?.getAttribute("data-stat")).toBe(
    "status",
  );

  view.setProps({ block: read, elapsed: "1m 12s" });
  expect(tiles().slice(0, 2)).toEqual([
    ["Status", "Done"],
    ["Time", "1m 12s"],
  ]);
  expect(screen.getByRole("status").textContent).toBe("Done");
  // Phases that ran to their end for a run that ended short (no brief) never read Done.
  view.setProps({ run: run("done", { outcome: "incomplete", reason: "unverified" }) });
  expect(screen.getByRole("status").textContent).toBe("Incomplete");
  // Another run's conclusion is not this reply's.
  view.setProps({
    run: run("done", { id: "later-run", outcome: "incomplete", reason: "unverified" }),
  });
  expect(screen.getByRole("status").textContent).toBe("Done");
  view.setProps({ run: run("done", { outcome: "achieved", reason: "check" }) });
  expect(screen.getByRole("status").textContent).toBe("Done");
  view.setProps({ run: null });
  view.setProps({ block: { ...writing, status: "failed" }, elapsed: "40s" });
  expect(screen.getByRole("status").textContent).toBe("Failed");
  expect(styles).toMatch(
    /\.workflow-panel\[data-status="failed"\] \.workflow-stat\[data-stat="status"\] dd \{\s*color: var\(--danger\)/,
  );
  view.setProps({ block: { ...writing, status: "stopped" }, elapsed: undefined });
  expect(tiles().map(([label]) => label)).toEqual(["Status", "Pages", "Steps"]);
  expect(screen.getByRole("status").textContent).toBe("Stopped");
  // Tiles share the row and wrap when the pane is narrow.
  expect(styles).toMatch(/\.workflow-stats \{[^}]*flex-wrap: wrap/);
});

test("a tokens tile shows only once the reply's own run has settled with them", () => {
  const view = renderWithProps(WorkflowPanel, {
    ...baseProps,
    block: read,
    elapsed: "1m 12s",
    run: run("running"),
  });
  const spent = () => Object.fromEntries(tiles()).Tokens;
  expect(spent()).toBeUndefined();
  view.setProps({ run: run("done", { id: "another-run" }) });
  expect(spent()).toBeUndefined();
  view.setProps({ run: run("done", { tokens: undefined }) });
  expect(spent()).toBeUndefined();
  view.setProps({ run: run("done") });
  expect(spent()).toBe("12.4k");
  expect(tiles().at(-1)?.[0]).toBe("Tokens");
  view.setProps({ run: run("failed", { tokens: 1 }) });
  expect(spent()).toBe("1");
  // A run that never reached the model spent nothing worth a word.
  view.setProps({ run: run("failed", { tokens: 0 }) });
  expect(spent()).toBeUndefined();
  // A block still at work says nothing of tokens, whatever the run says.
  view.setProps({ block: writing, run: run("done") });
  expect(spent()).toBeUndefined();
});

test("every phase opens with the panel; the owner's closing one holds while it stays open, and a new panel opens them all", () => {
  const view = renderWithProps(WorkflowPanel, { ...baseProps, block: read, elapsed: "1m 12s" });
  expect(screen.getByRole("heading", { name: "Phases" })).toBeTruthy();
  for (const name of ["Site", "Brief"] as const) {
    expect(phaseHead(name).getAttribute("aria-expanded")).toBe("true");
    expect(steps(name).hidden).toBe(false);
  }
  // The owner closes the site; it stays closed as the panel follows the run.
  fireEvent.click(phaseHead("Site"));
  expect(phaseHead("Site").getAttribute("aria-expanded")).toBe("false");
  expect(steps("Site").hidden).toBe(true);
  view.setProps({ block: { ...read, durationMs: 73_000 } });
  expect(phaseHead("Site").getAttribute("aria-expanded")).toBe("false");
  expect(phaseHead("Brief").getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(phaseHead("Site"));
  expect(steps("Site").hidden).toBe(false);
  fireEvent.click(phaseHead("Brief"));

  // A panel opened again, on any run, starts with every phase open.
  view.unmount();
  const next = renderWithProps(WorkflowPanel, { ...baseProps, block: reading, elapsed: "3s" });
  expect(phaseHead("Site").getAttribute("aria-expanded")).toBe("true");
  // A phase waiting its turn has nothing to show yet: no rows, no chevron, and
  // nothing to open or close.
  const waiting = phaseHead("Brief");
  expect(waiting.closest(".workflow-phase")?.hasAttribute("data-empty")).toBe(true);
  expect(waiting.hasAttribute("aria-expanded")).toBe(false);
  expect(waiting.hasAttribute("aria-controls")).toBe(false);
  expect(waiting.getAttribute("aria-disabled")).toBe("true");
  expect(
    waiting.closest(".workflow-phase")?.querySelector(".workflow-steps")?.hasAttribute("hidden"),
  ).toBe(true);
  expect(styles).toMatch(
    /\.workflow-phase\[data-empty\] \.workflow-phase-head > \.workflow-chevron \{\s*visibility: hidden/,
  );
  // A click on it then does not leave it shut once its steps arrive.
  fireEvent.click(waiting);
  next.setProps({ block: writing });
  expect(phaseHead("Brief").getAttribute("aria-expanded")).toBe("true");
  expect(phaseHead("Brief").hasAttribute("aria-disabled")).toBe(false);
  expect(steps("Brief").hidden).toBe(false);
});

test("each phase is a node on the timeline: its state, how far it got and how long", () => {
  const view = renderWithProps(WorkflowPanel, { ...baseProps, block: reading, elapsed: "3s" });
  // At work: the turning mark in a ring; waiting: hollow.
  expect(node("Site")?.dataset.status).toBe("running");
  expect(node("Site")?.querySelector(".activity-mark")).toBeTruthy();
  expect(node("Brief")?.dataset.status).toBe("pending");
  expect(node("Brief")?.childElementCount).toBe(0);
  expect(node("Site")?.getAttribute("aria-hidden")).toBe("true");
  // Done steps over all, without a time while it runs; the state in words.
  expect(phaseHead("Site").querySelector(".workflow-phase-meta")?.textContent).toBe("3/5");
  expect(phaseHead("Site").querySelector(".workflow-phase-meta")?.getAttribute("aria-hidden")).toBe(
    "true",
  );
  expect(phaseHead("Site").textContent).toContain(", running, 3 of 5 done");
  expect(phaseHead("Brief").textContent).toContain(", waiting");
  expect(phaseHead("Brief").querySelector(".workflow-phase-meta")?.textContent).toBe("");

  // Done: filled with a check, and how long it took.
  view.setProps({ block: read });
  expect(node("Site")?.dataset.status).toBe("done");
  expect(node("Site")?.querySelector("svg path")?.getAttribute("d")).toBe("m4 8.5 2.5 2.5 5.5-6");
  expect(phaseHead("Site").querySelector(".workflow-phase-meta")?.textContent).toBe("3/4 · 7.1s");
  expect(phaseHead("Brief").querySelector(".workflow-phase-meta")?.textContent).toBe("2/2 · 1m 4s");
  expect(phaseHead("Brief").textContent).toContain(", done, 2 of 2 done");

  // Failed: red, with a cross.
  view.setProps({
    block: {
      ...read,
      status: "failed",
      phases: [
        read.phases[0] as WorkflowPhase,
        brief("failed", [step("write", "Writing the brief", "error")]),
      ],
    },
  });
  expect(node("Brief")?.dataset.status).toBe("failed");
  expect(node("Brief")?.querySelector("svg path")?.getAttribute("d")).toBe("m5 5 6 6m0-6-6 6");

  // One rail joins the nodes; the title takes the display face.
  expect(document.querySelector(".workflow-phases")?.tagName).toBe("OL");
  expect(document.querySelector(".workflow-phases")?.getAttribute("role")).toBe("list");
  expect(styles).toMatch(
    /\.workflow-phase:not\(:last-child\)::before \{[^}]*background: var\(--line\)/,
  );
  expect(styles).toMatch(/\.workflow-node\[data-status="done"\] \{[^}]*background: var\(--ink\)/);
  expect(styles).toMatch(
    /\.workflow-node\[data-status="running"\] \{[^}]*border-color: var\(--primary\)/,
  );
  expect(styles).toMatch(
    /\.workflow-node\[data-status="failed"\] \{[^}]*background: var\(--danger\)/,
  );
  expect(styles).toMatch(/\.workflow-phase-title \{[^}]*var\(--font-display\)/);
});

test("rows carry a mark per state, the merged count, the page title clipped with its whole text kept, and the time", () => {
  render(() => (
    <WorkflowPanel
      {...baseProps}
      block={{
        ...reading,
        phases: [
          site("running", [
            ...pages,
            step("faq", "/faq", "running"),
            step("blog", "/blog", "pending"),
          ]),
          brief("pending", [
            step("space", "Reading the Space", "done", { count: 3, durationMs: 1_500 }),
          ]),
        ],
      }}
      elapsed="3s"
    />
  ));
  // A list of rows in reading order, with no header row.
  const list = steps("Site");
  expect(list.tagName).toBe("UL");
  // Said outright: WebKit drops the role of a list without markers.
  expect(list.getAttribute("role")).toBe("list");
  expect(list.querySelector(".workflow-row-head")).toBeNull();

  const [map, home, pricing, about, faq, blog] = rows("Site");
  const mark = (row: HTMLElement | undefined) => row?.querySelector<HTMLElement>(".workflow-mark");
  expect(mark(map)?.dataset.status).toBe("done");
  expect(mark(map)?.querySelector("svg path")?.getAttribute("d")).toBe("m3.5 8.5 3 3 6-7");
  expect(mark(faq)?.querySelector(".activity-mark")).toBeTruthy();
  expect(mark(about)?.dataset.status).toBe("error");
  expect(mark(about)?.querySelector("svg path")?.getAttribute("d")).toBe("m4.5 4.5 7 7m0-7-7 7");
  expect(mark(blog)?.querySelector("i")).toBeTruthy();
  expect(mark(blog)?.querySelector("svg, .activity-mark")).toBeNull();
  // Each row's state reaches assistive tech in words, its mark does not.
  expect(map?.textContent).toBe("DoneSitemap12 pages listed0.8s");
  expect(faq?.textContent).toBe("Running/faq");
  expect(blog?.textContent).toBe("Waiting/blog");
  expect(about?.textContent).toBe("Failed/about10s");

  // The page title ends in an ellipsis on screen; its whole text stays in the title.
  const detail = home?.querySelector<HTMLElement>(".workflow-step-detail");
  expect(detail?.textContent).toBe(LONG_TITLE);
  expect(detail?.getAttribute("title")).toBe(LONG_TITLE);
  expect(styles).toMatch(/\.workflow-step-detail \{[^}]*text-overflow: ellipsis/);
  // A row without a detail lets its label run on.
  expect(about?.hasAttribute("data-detail")).toBe(false);
  expect(home?.hasAttribute("data-detail")).toBe(true);
  expect(styles).toMatch(
    /\.workflow-step:not\(\[data-detail\]\) \.workflow-step-label \{\s*grid-column: 2 \/ 4/,
  );
  expect(pricing?.querySelector(".workflow-step-time")?.textContent).toBe("0.9s");
  // Blank while it runs.
  expect(faq?.querySelector(".workflow-step-time")?.textContent).toBe("");
  expect(styles).toMatch(/\.workflow-step-time \{[^}]*text-align: end/);
  // The step at work is softly lit.
  expect(faq?.dataset.status).toBe("running");
  expect(styles).toMatch(
    /\.workflow-step\[data-status="running"\]:not\(\[data-live\]\) \{\s*background: var\(--primary-soft\)/,
  );

  // A merged step: "×3" in muted type, "3 times" in words.
  const [merged] = rows("Brief");
  expect(merged?.querySelector(".workflow-step-count")?.textContent).toBe("×3");
  expect(merged?.querySelector(".workflow-step-count")?.getAttribute("aria-hidden")).toBe("true");
  expect(merged?.textContent).toBe("DoneReading the Space×3, 3 times1.5s");
  expect(merged?.querySelector(".workflow-step-detail")).toBeNull();
});

test("the phase at work ends with what the run is doing between steps, live only", () => {
  const live = () => document.querySelector<HTMLElement>(".workflow-step[data-live]");
  const between: WorkflowBlock = {
    ...writing,
    phases: [site("done", pages), brief("running", [step("space", "Reading the Space", "done")])],
  };
  const view = renderWithProps(WorkflowPanel, { ...baseProps, block: reading, elapsed: "3s" });
  // The server reading the site has nothing to think about.
  expect(live()).toBeNull();
  view.setProps({ block: writing });
  // A step at work says it; nothing passes beside it.
  expect(live()).toBeNull();
  view.setProps({ activity: "Typing" });
  expect(live()?.textContent).toBe("Typing");
  expect(live()?.querySelector(".activity-mark")).toBeTruthy();
  expect(live()?.closest(".workflow-steps")).toBe(steps("Brief"));
  view.setProps({ activity: "Thinking", block: between });
  expect(live()?.textContent).toBe("Thinking");
  view.setProps({ activity: "Waiting for you" });
  expect(live()?.textContent).toBe("Waiting for you");
  expect(rows("Brief").at(-1)).toBe(live());
  // Settled, nothing passes, whatever a phase still says.
  view.setProps({ block: { ...between, status: "done" } });
  expect(live()).toBeNull();
});

test("the result opens what the run made in the pane; nothing shows for it while the run works", () => {
  const onOpenDocument = vi.fn();
  const view = renderWithProps(WorkflowPanel, {
    ...baseProps,
    block: writing,
    elapsed: "24s",
    onOpenDocument,
  });
  expect(screen.queryByRole("heading", { name: "Result" })).toBeNull();
  view.setProps({ block: read, elapsed: "1m 12s", documents: [BRIEF_DOCUMENT] });
  const result = screen.getByRole("heading", { name: "Result" }).closest("section") as HTMLElement;
  expect(result.getAttribute("aria-labelledby")).toBe(
    screen.getByRole("heading", { name: "Result" }).id,
  );
  const open = within(result).getByRole("button", { name: "Product brief v1" });
  expect(open.textContent).toBe("Product brief v1Open");
  expect(open.querySelector(".workflow-document-open")?.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(open);
  expect(onOpenDocument).toHaveBeenCalledExactlyOnceWith("brief-card");
  // Done with nothing left to open: no result to show.
  view.setProps({ documents: [] });
  expect(screen.queryByRole("heading", { name: "Result" })).toBeNull();
});

test("a failed or stopped result says why in a line, ends with Try again, and says when it could not send", () => {
  const onRetry = vi.fn();
  const view = renderWithProps(WorkflowPanel, {
    ...baseProps,
    block: { ...writing, status: "failed" },
    elapsed: "40s",
    onRetry,
  });
  const result = () => screen.getByRole("heading", { name: "Result" }).closest("section");
  expect(result()?.querySelector(".workflow-result-reason")?.textContent).toBe(
    "Something went wrong before the brief was written.",
  );
  const retry = screen.getByRole<HTMLButtonElement>("button", { name: "Try again" });
  expect(retry.closest(".workflow-panel-footer")?.closest("section")).toBe(result());
  fireEvent.click(retry);
  expect(onRetry).toHaveBeenCalledOnce();
  view.setProps({ retrying: true });
  expect(retry.disabled).toBe(true);
  view.setProps({ retrying: false, sendFailed: true });
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t send. Try again.");

  view.setProps({ block: { ...writing, status: "stopped" }, sendFailed: false });
  expect(result()?.querySelector(".workflow-result-reason")?.textContent).toBe(
    "The run stopped before the brief was written.",
  );
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  view.setProps({ block: read });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  // Without a handler the reason still stands, alone.
  view.setProps({ block: { ...writing, status: "failed" }, onRetry: undefined });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(result()?.querySelector(".workflow-result-reason")).toBeTruthy();
});

test("phase headers are buttons that name what they control; the stylesheet keeps to the design system", () => {
  render(() => <WorkflowPanel {...baseProps} block={writing} elapsed="24s" />);
  // The pane's content padding, which narrows with its header on small screens.
  expect(
    document.querySelector(".workflow-panel")?.classList.contains("marketing-review-content"),
  ).toBe(true);
  expect(styles).not.toMatch(/\.workflow-panel \{[^}]*padding/);
  for (const name of ["Site", "Brief"] as const) {
    const head = phaseHead(name);
    expect(head.tagName).toBe("BUTTON");
    expect(steps(name)).toBeTruthy();
  }
  // Fonts by role and sizes from the scale only: no named face, no raw size.
  expect(styles).not.toMatch(/font-family:\s*["a-z]/i);
  expect(styles).not.toMatch(/font(-size)?:[^;]*\d+px/);
  expect(styles).toMatch(/\.workflow-step \{[^}]*var\(--font-sans\)/);
  expect(styles).toMatch(/\.workflow-stat dd \{[^}]*var\(--font\)/);
  // Colors come only from tokens (system colors only where colors are forced).
  expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  expect(styles).not.toMatch(/rgb\(/);
  expect(styles).toMatch(
    /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.workflow-phase-head > \.workflow-chevron,[^{]*\{\s*transition: none/,
  );
  // Without colors the nodes and marks keep their edges.
  expect(styles).toMatch(
    /@media \(forced-colors: active\) \{[^@]*\.workflow-node \{\s*border: 1px dotted/,
  );
  expect(styles).toMatch(
    /@media \(forced-colors: active\) \{[^@]*\.workflow-mark > i \{\s*border: 1px dotted/,
  );
  // The turning mark keeps its squares at work, as the app's own marks lose them.
  expect(styles).toMatch(
    /@media \(forced-colors: active\) \{[^@]*\.workflow-node \.activity-mark i,\s*\.workflow-mark \.activity-mark i \{\s*background: CanvasText;\s*forced-color-adjust: none/,
  );
});
