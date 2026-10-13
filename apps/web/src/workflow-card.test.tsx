import type {
  Run,
  WorkflowBlock,
  WorkflowPhase,
  WorkflowStep,
  WorkflowStepStatus,
} from "@hush/contracts";
import { WORKFLOW_BRIEF_PHASE, WORKFLOW_SITE_PHASE, WORKFLOW_SITEMAP_STEP } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal, Show } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { ACTIVITY_DWELL_MS } from "./ChatThread";
import activityStyles from "./chat-activity.css?raw";
import type { MarketingReviewContextValue, MarketingTrayItem } from "./MarketingReview";
import { MarketingReviewProvider, useMarketingReview } from "./MarketingReview";
import { MARKETING_BRIEF } from "./test-marketing";
import { flush, renderWithProps } from "./test-solid";
import { formatElapsed, spokenDuration, WorkflowCard } from "./WorkflowCard";
import styles from "./workflow-card.css?raw";
import panelStyles from "./workflow-panel.css?raw";

const CREATED_AT = "2026-10-12T09:00:00.000Z";
const startedAt = () => new Date(CREATED_AT).getTime();

const step = (
  id: string,
  label: string,
  status: WorkflowStepStatus,
  extra: Partial<WorkflowStep> = {},
): WorkflowStep => ({ id, label, status, ...extra });
const site = (status: WorkflowPhase["status"], steps: WorkflowStep[], durationMs?: number) => ({
  ...WORKFLOW_SITE_PHASE,
  status,
  steps,
  ...(durationMs === undefined ? {} : { durationMs }),
});
const brief = (status: WorkflowPhase["status"], steps: WorkflowStep[], durationMs?: number) => ({
  ...WORKFLOW_BRIEF_PHASE,
  status,
  steps,
  ...(durationMs === undefined ? {} : { durationMs }),
});
const sitemap = step(WORKFLOW_SITEMAP_STEP.id, WORKFLOW_SITEMAP_STEP.label, "done", {
  detail: "12 pages listed",
  durationMs: 800,
});

const reading: WorkflowBlock = {
  kind: "workflow",
  id: "research",
  title: "acme.example",
  status: "running",
  phases: [
    site("running", [
      sitemap,
      step("home", "/", "done", { detail: "Acme - Sell more", durationMs: 1_200 }),
      step("pricing", "/pricing", "running"),
      step("about", "/about", "pending"),
    ]),
    brief("pending", []),
  ],
};
const sitePhase = site(
  "done",
  [
    sitemap,
    step("home", "/", "done", { detail: "Acme - Sell more", durationMs: 1_200 }),
    step("pricing", "/pricing", "done", { durationMs: 900 }),
    step("about", "/about", "error", { durationMs: 10_000 }),
  ],
  4_200,
);
const writing: WorkflowBlock = {
  ...reading,
  phases: [
    sitePhase,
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
    sitePhase,
    brief(
      "done",
      [
        step("space", "Reading the Space", "done", { count: 3, durationMs: 1_500 }),
        step("write", "Writing the brief", "done", { durationMs: 30_000 }),
      ],
      68_000,
    ),
  ],
};
const doneRun: Run = { id: "research-run", status: "done", tokens: 12_400, createdAt: CREATED_AT };

const card = () => document.querySelector<HTMLElement>(".workflow-card");
const caption = () => document.querySelector<HTMLElement>(".workflow-caption");
const opener = () => document.querySelector<HTMLButtonElement>(".workflow-open");
const segments = () => [...document.querySelectorAll<HTMLElement>(".workflow-bar-phase")];
const cells = (segment: HTMLElement | undefined) =>
  [...(segment?.querySelectorAll<HTMLElement>(".workflow-bar-track > i") ?? [])].map(
    (cell) => cell.dataset.status,
  );
const chips = () =>
  [...document.querySelectorAll<HTMLElement>(".workflow-outcome > *")].map(
    (chip) => chip.textContent,
  );

const baseProps = {
  createdAt: CREATED_AT,
  activity: "Thinking",
  run: null,
  runId: "research-run",
};

/** The card where the app keeps it: inside the conversation's review pane. */
function InPane(props: Parameters<typeof WorkflowCard>[0]) {
  return (
    <MarketingReviewProvider scope="test">
      <WorkflowCard {...props} />
    </MarketingReviewProvider>
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The review layout's width, as its ResizeObserver reports it: 900 and up splits a panel. */
function observeWidth() {
  let callback: ResizeObserverCallback = () => {};
  let target: Element | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(next: ResizeObserverCallback) {
        callback = next;
      }
      observe(node: Element) {
        target = node;
      }
      disconnect() {}
    },
  );
  return (width: number) =>
    callback([{ target, contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
}

/**
 * A conversation in its review layout: the composer, a brief the owner can
 * open, and a card that arrives when the test shows it.
 */
function mountChat() {
  const resize = observeWidth();
  const [card, setCard] = createSignal<Parameters<typeof WorkflowCard>[0]>();
  let review!: MarketingReviewContextValue;
  function Chat() {
    review = useMarketingReview() as MarketingReviewContextValue;
    return (
      <>
        <textarea class="message-composer-input" aria-label="Message" />
        <button
          type="button"
          onClick={(event) =>
            review.open({
              id: "brief",
              title: "Product brief",
              trigger: event.currentTarget,
              content: () => <p>Brief</p>,
            })
          }
        >
          Review brief
        </button>
        <Show when={card()} keyed>
          {(shown) => <WorkflowCard {...shown} />}
        </Show>
      </>
    );
  }
  render(() => (
    <MarketingReviewProvider scope="test">
      <Chat />
    </MarketingReviewProvider>
  ));
  return {
    resize,
    review: () => review,
    /** The card arrives (or leaves, with nothing). */
    show: (props?: Parameters<typeof WorkflowCard>[0]) => setCard(props),
    composer: () => screen.getByRole("textbox", { name: "Message" }),
  };
}

test("the clock counts whole seconds, then the same minutes as a settled duration, and says them in words", () => {
  expect(formatElapsed(0)).toBe("0s");
  expect(formatElapsed(9_900)).toBe("9s");
  expect(formatElapsed(12_400)).toBe("12s");
  expect(formatElapsed(72_000)).toBe("1m 12s");
  expect(formatElapsed(120_000)).toBe("2m");
  expect(formatElapsed(Number.NaN)).toBe("0s");
  expect(formatElapsed(-5)).toBe("0s");
  expect(spokenDuration("24s")).toBe("24 seconds");
  expect(spokenDuration("1s")).toBe("1 second");
  expect(spokenDuration("0.8s")).toBe("0.8 seconds");
  expect(spokenDuration("1m 12s")).toBe("1 minute 12 seconds");
  expect(spokenDuration("2m")).toBe("2 minutes");
});

/**
 * The brief's own card in the same reply, offering its document as
 * MarketingCard does while it waits on the owner: its open shows the document
 * in the pane. `offered: false` is the card once answered.
 */
function BriefCard(props: { offered: boolean; onOpen?: (trigger: HTMLElement) => void }) {
  const review = useMarketingReview() as MarketingReviewContextValue;
  const open = (trigger: HTMLElement) => {
    props.onOpen?.(trigger);
    review.open({
      id: "brief-card:1",
      title: "Product brief",
      trigger,
      content: () => <p>Brief</p>,
    });
  };
  const item = (): MarketingTrayItem | undefined =>
    props.offered
      ? {
          id: "brief-card:1",
          type: "brief",
          title: "Product brief",
          version: 1,
          status: "review",
          entering: false,
          open,
          retry: () => {},
        }
      : undefined;
  review.offer("brief-card:1", item);
  return null;
}

/** A research reply that carries the brief: the workflow's card and the brief's. */
function ReplyWithBrief(
  props: Parameters<typeof WorkflowCard>[0] & {
    offered: boolean;
    onOpen?: (trigger: HTMLElement) => void;
  },
) {
  return (
    <MarketingReviewProvider scope="test">
      <BriefCard offered={props.offered} onOpen={props.onOpen} />
      <WorkflowCard {...props} documents={[MARKETING_BRIEF]} />
    </MarketingReviewProvider>
  );
}

test("the title says what the workflow did, for every way it can end", () => {
  const title = () => document.querySelector(".workflow-title")?.textContent;
  const view = renderWithProps(WorkflowCard, { ...baseProps, block: reading, active: true });
  expect(title()).toBe("Reading acme.example");
  view.setProps({ block: read, active: false });
  expect(title()).toBe("Read acme.example");
  view.setProps({ block: { ...writing, status: "failed", durationMs: 40_000 } });
  expect(title()).toBe("Stopped before the brief");
  expect(card()?.dataset.status).toBe("failed");
  view.setProps({ block: { ...writing, status: "stopped", durationMs: 40_000 } });
  expect(title()).toBe("Stopped");
  view.setProps({
    block: {
      ...read,
      phases: [site("done", [sitemap, step("home", "/", "error")]), brief("done", [])],
    },
  });
  expect(title()).toBe("Couldn't read acme.example");
  // No step rows and no timeline in the chat: the pane holds them.
  expect(document.querySelector(".workflow-step")).toBeNull();
  expect(document.querySelector(".workflow-phase")).toBeNull();
  // The title is set in the display face.
  expect(styles).toMatch(/\.workflow-open \{[^}]*var\(--font-display\)/);
});

test("the avatar is the site's own icon from the app's origin, its first letter while it loads and when it fails", () => {
  const avatar = () => document.querySelector<HTMLElement>(".workflow-avatar .site-icon");
  const monogram = () => avatar()?.querySelector(".site-icon-monogram")?.textContent;
  const view = render(() => <InPane {...baseProps} block={read} active={false} />);
  expect(avatar()?.getAttribute("aria-hidden")).toBe("true");
  const img = avatar()?.querySelector("img") as HTMLImageElement;
  // Asked of the app's own route, under the conversation's bot and the site's host.
  expect(img.getAttribute("src")).toBe("/site-icon/test/acme.example");
  expect(img.getAttribute("alt")).toBe("");
  expect(monogram()).toBe("A");
  fireEvent.error(img);
  expect(avatar()?.querySelector("img")).toBeNull();
  expect(monogram()).toBe("A");
  view.unmount();

  // Outside a conversation there is no bot to ask under: the letter stands alone.
  render(() => <WorkflowCard {...baseProps} block={read} active={false} />);
  expect(avatar()?.querySelector("img")).toBeNull();
  expect(monogram()).toBe("A");
  // On the app's surfaces, not a results page's.
  expect(styles).toMatch(/\.workflow-avatar \.site-icon \{\s*background: var\(--canvas\)/);
});

test("running, the second line is the research's live activity and its clock, and the card's name carries the state", () => {
  vi.useFakeTimers();
  vi.setSystemTime(startedAt() + 3_000);
  const view = renderWithProps(WorkflowCard, { ...baseProps, block: reading, active: true });
  expect(caption()?.textContent).toBe("Research · Reading pages · 3s");
  expect(screen.getByRole("status").textContent).toBe("Reading pages");
  expect(caption()?.querySelector(".workflow-elapsed")?.getAttribute("aria-hidden")).toBe("true");
  expect(opener()?.getAttribute("aria-label")).toBe("Reading acme.example, workflow, running");
  vi.advanceTimersByTime(1_000);
  expect(caption()?.textContent).toBe("Research · Reading pages · 4s");
  // The clock ticks on screen only: a focused card's name holds still, or it
  // would be read out again every second.
  expect(opener()?.getAttribute("aria-label")).toBe("Reading acme.example, workflow, running");

  // The brief: the step at work names the line, paced like the status line.
  view.setProps({ block: writing });
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(screen.getByRole("status").textContent).toBe("Writing the brief");
  // Words arriving and a standing question show over the step.
  view.setProps({ activity: "Typing" });
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(screen.getByRole("status").textContent).toBe("Typing");
  view.setProps({ activity: "Waiting for you" });
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(screen.getByRole("status").textContent).toBe("Waiting for you");
  // Between tool calls, the thinking.
  view.setProps({
    activity: "Thinking",
    block: {
      ...writing,
      phases: [sitePhase, brief("running", [step("space", "Reading the Space", "done")])],
    },
  });
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(screen.getByRole("status").textContent).toBe("Thinking");
  // Once the last state has rolled away, the line reads whole.
  vi.advanceTimersByTime(ACTIVITY_DWELL_MS);
  expect(caption()?.textContent).toMatch(/^Research · Thinking · \d+s$/);
  expect(document.querySelector(".workflow-card .chat-activity")).toBeNull();
  // Nothing to show for it yet.
  expect(document.querySelector(".workflow-outcome")).toBeNull();
});

test("settled, the second line says how long the research took, whatever the ending", () => {
  const view = renderWithProps(WorkflowCard, { ...baseProps, block: read, active: false });
  expect(caption()?.textContent).toBe("Research · 1m 12s");
  expect(screen.queryByRole("status")).toBeNull();
  expect(opener()?.getAttribute("aria-label")).toBe(
    "Read acme.example, workflow, done, 1 minute 12 seconds",
  );
  // Done is done: nothing to try again.
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  view.setProps({ block: { ...writing, status: "failed", durationMs: 40_000 } });
  expect(caption()?.textContent).toBe("Research · 40s");
  view.setProps({ block: { ...read, durationMs: undefined } });
  expect(caption()?.textContent).toBe("Research");
});

test("the bar has a segment per phase, as wide as its steps, each filling as its steps finish", () => {
  const view = renderWithProps(WorkflowCard, { ...baseProps, block: reading, active: true });
  expect(document.querySelector(".workflow-bar")?.getAttribute("aria-hidden")).toBe("true");
  expect(
    segments().map((segment) => segment.querySelector(".workflow-bar-label")?.textContent),
  ).toEqual(["Site", "Brief"]);
  // Widths in proportion to the steps; a phase with none yet still holds its place.
  const steps = () =>
    segments().map((segment) => segment.style.getPropertyValue("--workflow-steps"));
  expect(steps()).toEqual(["4", "1"]);
  expect(styles).toMatch(
    /\.workflow-bar-phase \{[^}]*flex: var\(--workflow-steps, 1\) 1 0%;[^}]*min-inline-size: var\(--space-16\)/,
  );
  expect(cells(segments()[0])).toEqual(["done", "done", "running", "pending"]);
  expect(cells(segments()[1])).toEqual([]);
  expect(segments().map((segment) => segment.dataset.status)).toEqual(["running", "pending"]);

  // The site done with an error, the brief at work.
  view.setProps({ block: writing });
  expect(steps()).toEqual(["4", "2"]);
  expect(cells(segments()[0])).toEqual(["done", "done", "done", "error"]);
  expect(cells(segments()[1])).toEqual(["done", "running"]);
  expect(segments().map((segment) => segment.dataset.status)).toEqual(["done", "running"]);
  // Done in ink, the step at work breathing in the primary color, an error in red, on a hairline track.
  expect(styles).toMatch(/\.workflow-bar-track \{[^}]*background: var\(--line\)/);
  expect(styles).toMatch(
    /\.workflow-bar-track > i\[data-status="done"\] \{\s*background: var\(--ink\)/,
  );
  expect(styles).toMatch(
    /\.workflow-bar-track > i\[data-status="running"\] \{\s*background: var\(--primary\);\s*animation: workflow-breathe/,
  );
  expect(styles).toMatch(
    /\.workflow-bar-track > i\[data-status="error"\] \{\s*background: var\(--danger\)/,
  );
  expect(styles).toMatch(
    /\.workflow-bar-phase\[data-status="running"\] \.workflow-bar-label \{\s*color: var\(--ink\)/,
  );
});

test("settled, the outcome counts the pages read and opens the reply's brief in the pane, not the workflow", async () => {
  const onOpen = vi.fn();
  const view = renderWithProps(ReplyWithBrief, {
    ...baseProps,
    block: writing,
    active: true,
    offered: true,
    onOpen,
  });
  // While the work runs, it has produced nothing yet.
  expect(document.querySelector(".workflow-outcome")).toBeNull();

  view.setProps({ block: read, active: false });
  expect(chips()).toEqual(["2 pages read", "Product brief v1"]);
  // The count is a quiet word; the brief is a control above the card's button.
  expect(document.querySelector(".workflow-outcome > span.workflow-chip")?.textContent).toBe(
    "2 pages read",
  );
  const chip = screen.getByRole("button", { name: "Product brief v1" });
  fireEvent.click(chip);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(chip);
  expect(screen.getByRole("dialog", { name: "Product brief" })).toBeTruthy();
  expect(opener()?.getAttribute("aria-expanded")).toBe("false");
  expect(styles).toMatch(/button\.workflow-chip \{[^}]*z-index: 1/);
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  await flush();
  expect(document.activeElement).toBe(chip);

  // Once its card stops offering it (answered, or passed), the chip goes with it.
  view.setProps({ offered: false });
  expect(chips()).toEqual(["2 pages read"]);
  // One page, said as one.
  view.setProps({
    block: {
      ...read,
      phases: [site("done", [sitemap, step("home", "/", "done")]), brief("done", [])],
    },
  });
  expect(chips()).toEqual(["1 page read"]);
});

test("no brief chip without a card in the reply, and no outcome when the work read and made nothing", () => {
  const view = renderWithProps<Parameters<typeof WorkflowCard>[0]>(InPane, {
    ...baseProps,
    block: read,
    active: false,
  });
  expect(chips()).toEqual(["2 pages read"]);
  // The reply carries the brief, but no card of it is mounted to open it.
  view.setProps({ documents: [MARKETING_BRIEF] });
  expect(chips()).toEqual(["2 pages read"]);
  view.setProps({
    block: {
      ...read,
      phases: [site("done", [sitemap, step("home", "/", "error")]), brief("done", [])],
    },
  });
  expect(document.querySelector(".workflow-outcome")).toBeNull();
});

test("the card opens its workflow in the side pane with every phase open, says so while it is open, and closes it again", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(startedAt() + 24_000);
  const view = renderWithProps(InPane, { ...baseProps, block: writing, active: true });
  const button = screen.getByRole("button", { name: /^Reading acme\.example, workflow, running/ });
  expect(button.getAttribute("aria-haspopup")).toBe("dialog");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);

  const pane = screen.getByRole("dialog", { name: "Reading acme.example" });
  expect(pane.querySelector(".marketing-review-eyebrow")?.textContent).toBe("Workflow");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(card()?.hasAttribute("data-open")).toBe(true);
  const panel = within(pane);
  const phase = (name: string) => panel.getByRole("button", { name: new RegExp(`^${name}`) });
  expect(panel.getByRole("status").textContent).toBe("Running");
  expect(pane.querySelector('[data-stat="time"] dd')?.textContent).toBe("24s");
  expect(panel.getByText("Writing the brief")).toBeTruthy();
  // Every phase opens with the pane, the finished site as much as the brief at work.
  expect(phase("Site").getAttribute("aria-expanded")).toBe("true");
  expect(phase("Brief").getAttribute("aria-expanded")).toBe("true");
  // The owner closes one; it stays closed while the pane follows the run.
  fireEvent.click(phase("Site"));
  expect(phase("Site").getAttribute("aria-expanded")).toBe("false");

  // Live: the pane follows the run, heading and all.
  view.setProps({ block: read, active: false });
  expect(screen.getByRole("dialog", { name: "Read acme.example" })).toBe(pane);
  expect(panel.getByRole("status").textContent).toBe("Done");
  expect(pane.querySelector('[data-stat="time"] dd')?.textContent).toBe("1m 12s");
  expect(phase("Site").getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(panel.getByRole("button", { name: "Close workflow" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await flush();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button);

  // Opened again, every phase is open again.
  fireEvent.click(button);
  const reopened = within(screen.getByRole("dialog"));
  expect(reopened.getByRole("button", { name: /^Site/ }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(reopened.getByRole("button", { name: /^Brief/ }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  // The card toggles its own pane.
  fireEvent.click(button);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the pane's result opens the reply's brief in its place, and closing it hands focus to the card", async () => {
  render(() => <ReplyWithBrief {...baseProps} block={read} active={false} offered />);
  fireEvent.click(opener() as HTMLButtonElement);
  const pane = within(screen.getByRole("dialog", { name: "Read acme.example" }));
  const result = pane.getByRole("heading", { name: "Result" }).closest("section") as HTMLElement;
  fireEvent.click(within(result).getByRole("button", { name: "Product brief v1" }));
  expect(screen.getByRole("dialog", { name: "Product brief" })).toBeTruthy();
  expect(opener()?.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  await flush();
  expect(document.activeElement).toBe(opener());
});

test("the pane shows a tokens tile once the reply's own run settles", () => {
  const view = renderWithProps(InPane, {
    ...baseProps,
    block: read,
    active: false,
    run: { ...doneRun, id: "another-run" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Read acme\.example/ }));
  const tokens = () => document.querySelector('[data-stat="tokens"] dd')?.textContent;
  expect(document.querySelector('[data-stat="pages"] dd')?.textContent).toBe("2");
  expect(document.querySelector('[data-stat="steps"] dd')?.textContent).toBe("2");
  expect(tokens()).toBeUndefined();
  view.setProps({ run: doneRun });
  expect(tokens()).toBe("12.4k");
});

test("Try again on a failed or stopped card sends the site again without opening the pane", () => {
  const onRetry = vi.fn();
  const view = renderWithProps(InPane, {
    ...baseProps,
    block: { ...writing, status: "failed", durationMs: 40_000 },
    active: false,
    onRetry,
  });
  expect(caption()?.textContent).toBe("Research · 40s");
  expect(chips()).toEqual(["2 pages read", "Try again"]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(opener()?.getAttribute("aria-expanded")).toBe("false");

  view.setProps({ block: { ...writing, status: "stopped", durationMs: 40_000 } });
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  // Without a handler the card stands alone.
  view.setProps({ onRetry: undefined });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(chips()).toEqual(["2 pages read"]);
});

test("Try again waits for its send, then clears or says it failed", async () => {
  let settle!: (ok: boolean) => void;
  const onRetry = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        settle = (ok) => (ok ? resolve() : reject(new Error("Sample")));
      }),
  );
  render(() => (
    <WorkflowCard
      {...baseProps}
      block={{ ...writing, status: "failed", durationMs: 30_000 }}
      active={false}
      onRetry={onRetry}
    />
  ));
  const retry = screen.getByRole("button", { name: "Try again" });
  fireEvent.click(retry);
  expect(retry.hasAttribute("disabled")).toBe(true);
  fireEvent.click(retry);
  expect(onRetry).toHaveBeenCalledOnce();
  settle(true);
  await flush(2);
  expect(retry.hasAttribute("disabled")).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();

  fireEvent.click(retry);
  settle(false);
  await flush(2);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t send. Try again.");
  expect(retry.hasAttribute("disabled")).toBe(false);
  // Once more, and the line goes while the send is out.
  fireEvent.click(retry);
  expect(screen.queryByRole("alert")).toBeNull();
  settle(true);
  await flush(2);
  expect(onRetry).toHaveBeenCalledTimes(3);
});

test("a block still running once its run ended reads as stopped", () => {
  render(() => <WorkflowCard {...baseProps} block={writing} active={false} />);
  expect(card()?.dataset.status).toBe("stopped");
  expect(document.querySelector(".workflow-title")?.textContent).toBe("Stopped");
  expect(screen.queryByRole("status")).toBeNull();
  expect(cells(segments()[0])).toEqual(["done", "done", "done", "error"]);
  expect(cells(segments()[1])).toEqual(["done", "error"]);
  expect(segments()[1]?.dataset.status).toBe("failed");
});

test("a card arriving live rises in and breathes a shadow; history sits still and flat", () => {
  const view = renderWithProps(WorkflowCard, {
    ...baseProps,
    block: reading,
    active: true,
    entering: true,
  });
  expect(card()?.hasAttribute("data-entering")).toBe(true);
  view.setProps({ entering: false });
  expect(card()?.hasAttribute("data-entering")).toBe(false);
  expect(styles).toMatch(/\.workflow-card\[data-entering\] \{\s*animation: question-arrive/);
  expect(styles).toMatch(/\.workflow-card \{[^}]*box-shadow: var\(--shadow-card\)/);
  expect(styles).toMatch(/\.workflow-card:not\(\[data-status="running"\]\) \{\s*box-shadow: none/);
});

test("work that starts while the owner watches opens beside the chat once, without taking focus", async () => {
  const chat = mountChat();
  chat.resize(1100);
  chat.composer().focus();
  chat.show({ ...baseProps, block: reading, active: true, entering: true });

  const pane = screen.getByRole("complementary", { name: "Reading acme.example" });
  expect(pane.querySelector(".marketing-review-eyebrow")?.textContent).toBe("Workflow");
  expect(screen.queryByRole("dialog")).toBeNull();
  // A panel: today's sidebar and header, not a document to expand over the chat.
  expect(pane.dataset.size).toBe("panel");
  expect(pane.querySelector(".marketing-review-header")).toBeTruthy();
  expect(within(pane).queryByRole("button", { name: "Expand document" })).toBeNull();
  // The owner keeps typing: focus stays in the composer.
  expect(document.activeElement).toBe(chat.composer());
  expect(opener()?.getAttribute("aria-expanded")).toBe("true");
  expect(card()?.hasAttribute("data-open")).toBe(true);

  // One action closes it, and focus returns to its card.
  fireEvent.click(within(pane).getByRole("button", { name: "Close workflow" }));
  expect(screen.queryByRole("complementary")).toBeNull();
  await flush();
  expect(document.activeElement).toBe(opener());
  // Closed, it never opens itself again, even if its card arrives once more.
  chat.show();
  chat.show({ ...baseProps, block: reading, active: true, entering: true });
  expect(screen.queryByRole("complementary")).toBeNull();

  // Opened by hand, the pane takes focus to its close button; Escape inside closes it.
  fireEvent.click(opener() as HTMLButtonElement);
  const opened = screen.getByRole("complementary", { name: "Reading acme.example" });
  expect(document.activeElement).toBe(
    within(opened).getByRole("button", { name: "Close workflow" }),
  );
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("an auto-opened pane closes on Escape from inside it, and stays closed", () => {
  const chat = mountChat();
  chat.resize(1100);
  chat.show({ ...baseProps, block: reading, active: true, entering: true });
  const pane = screen.getByRole("complementary");
  fireEvent.keyDown(within(pane).getByRole("button", { name: "Close workflow" }), {
    key: "Escape",
  });
  expect(screen.queryByRole("complementary")).toBeNull();
  chat.show();
  chat.show({ ...baseProps, block: writing, active: true, entering: true });
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("history, a narrow layout, settled work and an open review keep a workflow from opening itself", () => {
  const chat = mountChat();
  chat.resize(1100);
  // History loaded with the conversation sits still.
  chat.show({ ...baseProps, block: reading, active: true });
  expect(screen.queryByRole("complementary")).toBeNull();
  // Work already over has nothing to watch.
  chat.show({ ...baseProps, block: { ...read, id: "settled" }, active: false, entering: true });
  expect(screen.queryByRole("complementary")).toBeNull();

  // Narrow, the pane would be a modal over the chat: the card stays the way in. A
  // panel needs 900px where a document splits from 780px.
  chat.resize(800);
  chat.show({ ...baseProps, block: { ...reading, id: "between" }, active: true, entering: true });
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(chat.review().activeId()).toBeUndefined();
  chat.resize(600);
  chat.show({ ...baseProps, block: { ...reading, id: "narrow" }, active: true, entering: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(chat.review().activeId()).toBeUndefined();

  // A review the owner is reading is never replaced.
  chat.resize(1100);
  fireEvent.click(screen.getByRole("button", { name: "Review brief" }));
  chat.show({ ...baseProps, block: { ...reading, id: "behind" }, active: true, entering: true });
  expect(screen.getByRole("complementary", { name: "Product brief" })).toBeTruthy();
  expect(chat.review().activeId()).toBe("brief");
});

test("Try again from the pane closes it, hands focus back to its card and sends once", async () => {
  const chat = mountChat();
  const onRetry = vi.fn();
  chat.show({
    ...baseProps,
    block: { ...writing, status: "failed", durationMs: 40_000 },
    active: false,
    onRetry,
  });
  fireEvent.click(opener() as HTMLButtonElement);
  const pane = screen.getByRole("dialog", { name: "Stopped before the brief" });
  fireEvent.click(within(pane).getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  await flush();
  expect(document.activeElement).toBe(opener());
});

test("the stylesheets keep to the design system and carry the reduced-motion and forced-colors rules", () => {
  for (const sheet of [styles, panelStyles]) {
    expect(sheet).toContain("@media (prefers-reduced-motion: reduce)");
    expect(sheet).toContain("@media (forced-colors: active)");
    // Colors come only from tokens: no product hex anywhere.
    expect(sheet).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    // Faces by role and sizes from the type scale: never a named face or a raw size.
    expect(sheet).not.toMatch(/font-family:\s*["a-z]/i);
    expect(sheet).not.toMatch(/font(-size)?:[^;]*\d+px/);
  }
  // Under reduced motion the step at work stops breathing and the card stops rising.
  expect(styles).toMatch(
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.workflow-card\[data-entering\],\s*\.workflow-bar-track > i\[data-status="running"\] \{\s*animation: none/,
  );
  // The activity's shimmer and roll stop under reduced motion with the status line's.
  expect(activityStyles).toMatch(
    /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.activity-label \{\s*background: none/,
  );
  // Forced colors: the track keeps its edge, done solid, at work highlighted, an error hatched.
  expect(styles).toMatch(
    /@media \(forced-colors: active\) \{\s*\.workflow-bar-track \{[^}]*border: 1px solid CanvasText;[^}]*forced-color-adjust: none/,
  );
  expect(styles).toMatch(/i\[data-status="done"\] \{\s*background: CanvasText/);
  expect(styles).toMatch(/i\[data-status="running"\] \{\s*background: Highlight/);
  // A long activity ends in an ellipsis inside the card instead of running past it.
  expect(styles).toMatch(/\.workflow-caption \.activity-label \{[^}]*text-overflow: ellipsis/);
  // The chips' insets come from the space scale.
  expect(styles).toMatch(/\.workflow-chip \{[^}]*padding: 0 var\(--space-3\)/);
});
