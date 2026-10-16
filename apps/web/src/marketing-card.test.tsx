import type { MarketingAnswer, MarketingBlock, Message } from "@hush/contracts";
import { validateMarketingAnswer } from "@hush/contracts";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deviceTimeZone } from "./lib/schedule-format";
import type { MarketingIdentity } from "./MarketingCard";
import { MARKETING_TITLES, MarketingCard, marketingIdentity } from "./MarketingCard";
import { MarketingReviewProvider, MarketingTray } from "./MarketingReview";
import styles from "./marketing-card.css?raw";
import {
  CONNECTIONS,
  DESTINATIONS,
  MARKETING_BRIEF,
  MARKETING_DRAFTS,
  MARKETING_FIXES,
  MARKETING_PLAN,
  MARKETING_PUBLISH,
  MARKETING_PUBLISH_CMS,
  MARKETING_RESULTS,
} from "./test-marketing";
import { flush, renderWithProps } from "./test-solid";

const connections = vi.hoisted(() => ({ list: vi.fn() }));
const feed = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("./lib/rpc", () => ({ rpc: { connections, feed } }));

beforeEach(() => {
  connections.list.mockReset();
  connections.list.mockResolvedValue({ connections: CONNECTIONS, destinations: DESTINATIONS });
  feed.get.mockReset();
  feed.get.mockRejectedValue(new Error("no feed in this test"));
});

afterEach(() => vi.restoreAllMocks());

function ReviewCard(props: Parameters<typeof MarketingCard>[0]) {
  return (
    <MarketingReviewProvider scope="test" botName="CMO">
      <MarketingCard {...props} />
    </MarketingReviewProvider>
  );
}

const TITLES = MARKETING_TITLES;

/** The conversation's brand and site, as the workspace hands them to the review. */
const IDENTITY: MarketingIdentity = {
  product: "Morrow",
  pitch: "Keep launch work in one place.",
  siteUrl: "https://example.com/",
};

/** A card in a conversation that names its product and site. */
function showWithIdentity(block: MarketingBlock) {
  const onRespond = vi.fn(async (_answer: MarketingAnswer, _nonce: string) => true);
  render(() => (
    <MarketingReviewProvider scope="test" botName="CMO" identity={IDENTITY}>
      <MarketingCard block={structuredClone(block)} state="open" onRespond={onRespond} />
    </MarketingReviewProvider>
  ));
  return { onRespond };
}

/** The document's one line in the conversation. */
function row(type: MarketingBlock["card"]["type"]) {
  return screen.getByRole("button", { name: new RegExp(`^${TITLES[type]} v\\d`) });
}

function openReview(type: MarketingBlock["card"]["type"]) {
  fireEvent.click(row(type));
}

function show(block: MarketingBlock, overrides: Partial<Parameters<typeof MarketingCard>[0]> = {}) {
  const onRespond = vi.fn(async (_answer: MarketingAnswer, _nonce: string) => true);
  const props: Parameters<typeof MarketingCard>[0] = {
    block: structuredClone(block),
    state: "open",
    onRespond,
    ...overrides,
  };
  return { ...renderWithProps(ReviewCard, props), onRespond };
}

test("recurring browser publishing is an explicit owner choice scoped to selected channels", async () => {
  const block: MarketingBlock = {
    ...MARKETING_PLAN,
    card: {
      type: "plan",
      objective: "Find product users",
      metric: "Aggregate activations",
      budget: "No spend",
      channels: [
        {
          id: "threads",
          label: "Threads",
          rationale: "Conversations",
          deliverable: "Posts and replies",
        },
        { id: "discord", label: "Discord", rationale: "Community", deliverable: "Support" },
      ],
    },
  };
  const { onRespond } = show(block);
  openReview("plan");
  const pane = within(screen.getByRole("dialog"));
  expect(pane.queryByRole("checkbox", { name: "Publish and reply" })).toBeNull();
  fireEvent.click(pane.getByRole("radio", { name: "Keep working" }));
  const execution = pane.getByRole("checkbox", { name: "Publish and reply" }) as HTMLInputElement;
  expect(execution.checked).toBe(false);
  fireEvent.click(execution);
  expect(pane.getByText(/No approval for each post or reply/)).toBeTruthy();
  expect(pane.getByText(/Growth: daily.*Follow-up: daily/)).toBeTruthy();
  fireEvent.click(pane.getByRole("button", { name: "Use plan" }));
  await flush(3);
  expect(onRespond).toHaveBeenCalledWith(
    expect.objectContaining({
      workMode: "recurring",
      executionMode: "publish_and_reply",
      selectedIds: ["threads", "discord"],
    }),
    expect.any(String),
  );
  expect(validateMarketingAnswer(block, onRespond.mock.calls[0]?.[0])).not.toBeNull();
});

/** A plan whose channels are mostly browser platforms, listed out of channel order. */
const SOCIAL_PLAN: MarketingBlock = {
  ...MARKETING_PLAN,
  card: {
    type: "plan",
    objective: "Find product users",
    metric: "Aggregate activations",
    budget: "No spend",
    channels: [
      { id: "discord", label: "Discord", rationale: "Community", deliverable: "Support" },
      { id: "article", label: "Article", rationale: "Explain", deliverable: "One guide" },
      { id: "threads", label: "Threads", rationale: "Conversations", deliverable: "Replies" },
      { id: "x", label: "X", rationale: "Reach", deliverable: "Posts" },
    ],
  },
};
const SIGN_IN = "Sign in on the bot’s computer";

/** The social plan confirmed to keep working, publishing from the browser unless told otherwise. */
function confirmedSocialPlan(executionMode?: "review" | "publish_and_reply"): MarketingBlock {
  const response = validateMarketingAnswer(SOCIAL_PLAN, {
    blockId: SOCIAL_PLAN.id,
    version: SOCIAL_PLAN.version,
    action: "confirm",
    selectedIds: ["discord", "threads", "x"],
    workMode: "recurring",
    ...(executionMode ? { executionMode } : {}),
  });
  if (!response) throw new Error("invalid confirmation");
  return { ...SOCIAL_PLAN, response };
}

test("a confirmed publish-and-reply plan offers each browser channel's sign-in, in channel order", () => {
  const onConnectApp = vi.fn();
  show(confirmedSocialPlan("publish_and_reply"), { state: "answered", onConnectApp });
  const plan = within(screen.getByRole("region", { name: "Campaign plan" }));
  const row = plan.getByText(SIGN_IN).closest("div");
  if (!row) throw new Error("no sign-in row");
  const chips = within(row).getAllByRole<HTMLButtonElement>("button");
  expect(chips.map((chip) => chip.textContent)).toEqual(["X", "Threads", "Discord"]);
  expect(chips.some((chip) => chip.disabled)).toBe(false);
  expect(chips[0]?.getAttribute("aria-describedby")).toBe(plan.getByText(SIGN_IN).id);
  expect(
    within(row).getByText("Each opens a private sign-in. Choose Done when you’re in."),
  ).toBeTruthy();
  fireEvent.click(within(row).getByRole("button", { name: "Threads" }));
  expect(onConnectApp).toHaveBeenCalledExactlyOnceWith("threads");
  // The review pane shows the same row under the work mode.
  openReview("plan");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "X" }));
  expect(onConnectApp).toHaveBeenLastCalledWith("x");
});

test("sign-in chips wait for a confirmed publish-and-reply plan with somewhere to connect", () => {
  const onConnectApp = vi.fn();
  // Confirmed in review mode: the bot prepares, and publishes only with permission.
  const reviewed = show(confirmedSocialPlan(), { state: "answered", onConnectApp });
  expect(screen.queryByText(SIGN_IN)).toBeNull();
  reviewed.unmount();
  // Before confirmation, even once the box is ticked.
  const open = show(SOCIAL_PLAN, { onConnectApp });
  const plan = within(screen.getByRole("region", { name: "Campaign plan" }));
  fireEvent.click(plan.getByRole("radio", { name: "Keep working" }));
  fireEvent.click(plan.getByRole("checkbox", { name: "Publish and reply" }));
  expect(screen.queryByText(SIGN_IN)).toBeNull();
  open.unmount();
  // Confirmed, but rendered where nothing can connect.
  show(confirmedSocialPlan("publish_and_reply"), { state: "answered" });
  expect(screen.queryByText(SIGN_IN)).toBeNull();
  expect(screen.queryByRole("button", { name: "Threads" })).toBeNull();
  expect(onConnectApp).not.toHaveBeenCalled();
});

test.each([
  MARKETING_BRIEF,
  MARKETING_DRAFTS,
  MARKETING_RESULTS,
  MARKETING_PUBLISH,
  MARKETING_FIXES,
])("$card.type stays compact until the owner opens its review", (block) => {
  show(block);
  expect(row(block.card.type)).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit (draft|copy)$/ })).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: /^(Use brief|Use plan|Approve selected drafts|Select experiment|Authorize|Apply)/,
    }),
  ).toBeNull();
});

test("a product brief keeps evidence and assumptions visible and confirms its exact version", async () => {
  const { onRespond } = show(MARKETING_BRIEF);
  openReview("brief");
  expect(screen.getByRole("heading", { name: "Product brief" })).toBeTruthy();
  expect(screen.getByText("Small product teams")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "To validate" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use brief" }));
  await flush(3);
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(
    { blockId: "brief-card", version: 1, action: "confirm" },
    expect.any(String),
  );
});

test.each([
  [MARKETING_BRIEF, "Morrow", null],
  [MARKETING_PLAN, "Campaign plan", "Test demand for a simpler launch workflow"],
  [MARKETING_DRAFTS, "Draft review", "Introduce the shared launch brief"],
  [MARKETING_RESULTS, "Results & next test", "Week one"],
  [MARKETING_PUBLISH, "Ready to publish", "Announce the shared launch brief"],
  [MARKETING_FIXES, "Site fixes", "Make the pricing page findable"],
])(
  "a $card.type document opens as a Spaces page: a short heading, how it stands, then its subject as prose",
  (block, title, lead) => {
    show(block);
    openReview(block.card.type);
    const pane = screen.getByRole("dialog", { name: TITLES[block.card.type] });
    // One hierarchy: the pane's bar names the document, the document heads itself shortly.
    const heading = within(pane).getByRole("heading", { level: 3, name: title });
    expect(heading.className).toBe("marketing-document-title");
    expect(heading.parentElement?.classList.contains("marketing-document-head")).toBe(true);
    expect(pane.querySelector(".marketing-document-head + .marketing-review-content")).toBeTruthy();
    expect(pane.querySelector(".marketing-document-meta")?.textContent).toBe(
      `Waiting for you · Version ${block.version}`,
    );
    // The objective (or period) is never the heading: it opens the body, once, as prose.
    const opening = pane.querySelector<HTMLElement>(".marketing-document-lead");
    if (lead === null) {
      expect(opening).toBeNull();
      return;
    }
    expect(within(pane).getAllByText(lead)).toEqual([opening]);
    expect(opening?.tagName).toBe("P");
    expect(opening?.parentElement?.classList.contains("marketing-review-content")).toBe(true);
    expect(within(pane).queryByRole("heading", { name: lead })).toBeNull();
  },
);

test("a brief whose product name runs long heads as a Product brief and opens with the name", () => {
  const block = structuredClone(MARKETING_BRIEF);
  const product = "Morrow, the shared launch brief for small product teams who ship every week";
  if (block.card.type === "brief") block.card.product = product;
  show(block);
  openReview("brief");
  const pane = within(screen.getByRole("dialog", { name: "Product brief" }));
  expect(pane.getByRole("heading", { level: 3, name: "Product brief" })).toBeTruthy();
  expect(pane.getByText(product).className).toBe("marketing-lead marketing-document-lead");
  // The heading style is for short headings; the lead reads at body size, in the prose face.
  expect(styles).toMatch(
    /\.marketing-document \.marketing-document-lead \{[^}]*color: var\(--ink\);\s*font: var\(--type-body-size\) \/ var\(--type-body-leading\) var\(--font-sans\);/,
  );
});

test("a document's status line follows its response, and its sections sit under its title", () => {
  const view = show(MARKETING_BRIEF);
  openReview("brief");
  const pane = within(screen.getByRole("dialog", { name: "Product brief" }));
  expect(pane.getByRole("heading", { level: 2, name: "Product brief" })).toBeTruthy();
  expect(pane.getByRole("heading", { level: 4, name: "Constraints" })).toBeTruthy();
  view.setProps({ state: "passed" });
  expect(document.querySelector(".marketing-document-meta")?.textContent).toBe(
    "Earlier snapshot · Version 1",
  );
  // The heading is the display face at the title scale, never the controls' mono; the status line is.
  expect(styles).toMatch(
    /\.marketing-document-title \{[^}]*font: 600 var\(--type-title-size\) \/ var\(--type-title-leading\) var\(--font-display\);/,
  );
  expect(styles).toMatch(
    /\.marketing-document-meta \{[^}]*font: var\(--type-caption-size\) \/ var\(--type-caption-leading\) var\(--font\);/,
  );
  expect(styles).toMatch(
    /\.marketing-document \.spaces-mode \{\s*font: var\(--type-caption-size\) \/ var\(--type-caption-leading\) var\(--font\);/,
  );
  expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
});

test("a plan shows its steps in place, and a channel chosen there is the one its review sends", async () => {
  const { onRespond } = show(MARKETING_PLAN);
  const plan = within(screen.getByRole("region", { name: "Campaign plan" }));
  const steps = plan.getAllByRole<HTMLInputElement>("checkbox");
  expect(steps.map((step) => step.getAttribute("aria-label"))).toEqual(
    MARKETING_PLAN.card.type === "plan" ? MARKETING_PLAN.card.channels.map((c) => c.label) : [],
  );
  expect(steps.every((step) => step.checked && !step.disabled)).toBe(true);
  fireEvent.click(plan.getByRole("checkbox", { name: "Article" }));

  openReview("plan");
  const pane = within(screen.getByRole("dialog"));
  expect(pane.getByRole<HTMLInputElement>("checkbox", { name: "Article" }).checked).toBe(false);
  fireEvent.click(pane.getByRole("button", { name: "Use plan" }));
  await flush(3);
  // The confirmation carries the owner's zone: it places the daily slots.
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(
    {
      blockId: "plan-card",
      version: 2,
      action: "confirm",
      selectedIds: ["linkedin"],
      timeZone: deviceTimeZone(),
      workMode: "once",
    },
    expect.any(String),
  );
});

test("a confirmed plan shows only the channels the owner chose, locked", () => {
  const response = validateMarketingAnswer(MARKETING_PLAN, {
    blockId: MARKETING_PLAN.id,
    version: MARKETING_PLAN.version,
    action: "confirm",
    selectedIds: ["linkedin"],
  })!;
  show({ ...MARKETING_PLAN, response }, { state: "answered" });
  // The confirmed snapshot is the owner's selection itself.
  const plan = within(screen.getByRole("region", { name: "Campaign plan" }));
  const steps = plan.getAllByRole<HTMLInputElement>("checkbox");
  expect(steps.map((step) => step.getAttribute("aria-label"))).toEqual(["LinkedIn"]);
  expect(steps[0]?.checked && steps[0].disabled).toBe(true);
});

test("a plan lets the owner choose channels and cannot confirm an empty selection", async () => {
  const { onRespond } = show(MARKETING_PLAN);
  openReview("plan");
  const pane = within(screen.getByRole("dialog"));
  fireEvent.click(pane.getByRole("checkbox", { name: "Article" }));
  fireEvent.click(pane.getByRole("checkbox", { name: "LinkedIn" }));
  expect(pane.getByRole<HTMLButtonElement>("button", { name: "Use plan" }).disabled).toBe(true);
  fireEvent.click(pane.getByRole("checkbox", { name: "LinkedIn" }));
  fireEvent.click(pane.getByRole("button", { name: "Use plan" }));
  await flush(3);
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(
    {
      blockId: "plan-card",
      version: 2,
      action: "confirm",
      selectedIds: ["linkedin"],
      timeZone: deviceTimeZone(),
      workMode: "once",
    },
    expect.any(String),
  );
});

test("draft approval sends only the selected exact copy, including inline edits", async () => {
  const { onRespond } = show(MARKETING_DRAFTS);
  openReview("drafts");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Approve selected drafts" }).disabled,
  ).toBe(true);
  fireEvent.click(
    within(screen.getByRole("region", { name: "LinkedIn draft" })).getByRole("button", {
      name: "Edit draft",
    }),
  );
  fireEvent.input(screen.getByRole("textbox", { name: "Edit Launch post" }), {
    target: { value: "One brief. One focused launch." },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Approve Launch post" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve 1 draft" }));
  await flush(3);
  const answer = onRespond.mock.calls[0]?.[0];
  expect(answer).toEqual({
    blockId: "draft-card",
    version: 3,
    action: "approve",
    selectedIds: ["post"],
    edits: [{ id: "post", body: "One brief. One focused launch." }],
  });
  expect(validateMarketingAnswer(MARKETING_DRAFTS, answer)?.snapshot).toMatchObject({
    drafts: [{ id: "post", body: "One brief. One focused launch." }],
  });
});

test("an edit to an unselected draft does not enter another draft's approval", async () => {
  const { onRespond } = show(MARKETING_DRAFTS);
  openReview("drafts");
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Drafts" })).getByRole("button", {
      name: "Article",
    }),
  );
  fireEvent.click(
    within(screen.getByRole("region", { name: "Article draft" })).getByRole("button", {
      name: "Edit draft",
    }),
  );
  fireEvent.input(screen.getByRole("textbox", { name: "Edit Launch guide" }), {
    target: { value: "Unreviewed change" },
  });
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Drafts" })).getByRole("button", {
      name: "LinkedIn",
    }),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Approve Launch post" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve 1 draft" }));
  await flush(3);
  expect(onRespond.mock.calls[0]?.[0]).not.toHaveProperty("edits");
});

test("a blank draft cannot be approved and change requests carry the owner's note", async () => {
  const { onRespond } = show(MARKETING_DRAFTS);
  openReview("drafts");
  fireEvent.click(
    within(screen.getByRole("region", { name: "LinkedIn draft" })).getByRole("button", {
      name: "Edit draft",
    }),
  );
  fireEvent.input(screen.getByRole("textbox", { name: "Edit Launch post" }), {
    target: { value: "   " },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Approve Launch post" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Approve 1 draft" }).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send changes" }).disabled).toBe(
    true,
  );
  fireEvent.input(screen.getByRole("textbox", { name: "What should change?" }), {
    target: { value: "Use a concrete product example." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send changes" }));
  await flush(3);
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "draft-card",
    version: 3,
    action: "revise",
    note: "Use a concrete product example.",
  });
});

test("an uncertain response locks its content and retries the same payload and nonce", async () => {
  const onRespond = vi
    .fn(async (_answer: MarketingAnswer, _nonce: string) => true)
    .mockRejectedValueOnce(new Error("Lost response"));
  show(MARKETING_PLAN, { onRespond });
  openReview("plan");
  fireEvent.click(screen.getByRole("button", { name: "Use plan" }));
  await flush(3);
  const attempt = onRespond.mock.calls[0];
  // Locked everywhere it shows: in the thread and in the review.
  const article = screen.getAllByRole<HTMLInputElement>("checkbox", { name: "Article" });
  expect(article).toHaveLength(2);
  expect(article.every((box) => box.matches(":disabled"))).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retry response" }));
  await flush(3);
  expect(onRespond.mock.calls[1]).toEqual(attempt);
});

test("closing and reopening an uncertain draft preserves its exact edited approval and nonce", async () => {
  const onRespond = vi
    .fn(async (_answer: MarketingAnswer, _nonce: string) => true)
    .mockRejectedValueOnce(new Error("Lost response"));
  const view = show(MARKETING_DRAFTS, { onRespond });
  openReview("drafts");
  fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Edit Launch post" }), {
    target: { value: "Exact copy retained across closing the panel." },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Approve Launch post" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve 1 draft" }));
  await flush(3);
  const attempt = onRespond.mock.calls[0];
  expect(attempt?.[0].edits).toEqual([
    { id: "post", body: "Exact copy retained across closing the panel." },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  expect(screen.queryByRole("textbox", { name: "Edit Launch post" })).toBeNull();
  openReview("drafts");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit Launch post" }).value).toBe(
    "Exact copy retained across closing the panel.",
  );
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Approve Launch post" }).checked,
  ).toBe(true);
  view.setProps({ state: "passed" });
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  openReview("drafts");
  expect(screen.getByText("Exact copy retained across closing the panel.")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Edit Launch post" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Approve Launch post" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry response" }));
  await flush(3);
  expect(onRespond.mock.calls[1]).toEqual(attempt);
});

test("a historical snapshot excludes local draft edits that were never submitted", () => {
  const { setProps, onRespond } = show(MARKETING_DRAFTS);
  openReview("drafts");
  fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Edit Launch post" }), {
    target: { value: "Unsubmitted local copy must not become a historical snapshot." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  setProps({ state: "passed" });
  openReview("drafts");
  expect(screen.getByText("Launch from one shared brief.")).toBeTruthy();
  expect(
    screen.queryByText("Unsubmitted local copy must not become a historical snapshot."),
  ).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Edit Launch post" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit draft" })).toBeNull();
  expect(onRespond).not.toHaveBeenCalled();
});

test("opening another card and returning preserves the draft's local edit and selection", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1200, 900),
  );
  const onRespond = vi.fn(async (_answer: MarketingAnswer, _nonce: string) => true);
  render(() => (
    <MarketingReviewProvider scope="test">
      <MarketingCard block={MARKETING_DRAFTS} state="open" onRespond={onRespond} />
      <MarketingCard block={MARKETING_BRIEF} state="open" onRespond={onRespond} />
    </MarketingReviewProvider>
  ));
  openReview("drafts");
  expect(screen.getByRole("complementary", { name: "Draft review" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Edit Launch post" }), {
    target: { value: "Work in progress kept for this draft only." },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Approve Launch post" }));
  openReview("brief");
  expect(screen.queryByRole("textbox", { name: "Edit Launch post" })).toBeNull();
  expect(screen.getByRole("button", { name: "Use brief" })).toBeTruthy();
  openReview("drafts");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit Launch post" }).value).toBe(
    "Work in progress kept for this draft only.",
  );
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Approve Launch post" }).checked,
  ).toBe(true);
  expect(onRespond).not.toHaveBeenCalled();
});

test("answered drafts render the canonical edited snapshot and never offer another approval", () => {
  const response = validateMarketingAnswer(MARKETING_DRAFTS, {
    blockId: MARKETING_DRAFTS.id,
    version: 3,
    action: "approve",
    selectedIds: ["post"],
    edits: [{ id: "post", body: "Approved edited copy" }],
  })!;
  show({ ...MARKETING_DRAFTS, response }, { state: "answered" });
  openReview("drafts");
  expect(screen.getByText("Approved edited copy")).toBeTruthy();
  expect(screen.getByText("1 approved")).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit draft" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
  expect(screen.queryByText("Launch guide")).toBeNull();
});

test("the conversation's identity is its newest brief and the site the owner gave, else a fixes page", () => {
  const message = (seq: number, blocks: Message["blocks"]): Message => ({
    id: `message-${seq}`,
    seq,
    role: seq % 2 ? "user" : "bot",
    blocks,
    createdAt: "2026-10-12T09:00:00.000Z",
  });
  expect(marketingIdentity(undefined)).toEqual({});
  expect(marketingIdentity([message(1, [{ kind: "text", text: "Hello" }])])).toEqual({});
  expect(marketingIdentity([message(2, [MARKETING_FIXES])])).toEqual({
    siteUrl: "https://example.com/pricing",
  });
  const renamed = structuredClone(MARKETING_BRIEF);
  if (renamed.card.type === "brief") renamed.card.product = "Morrow Teams";
  expect(
    marketingIdentity([
      message(1, [{ kind: "site", url: "https://old.example.com/" }]),
      message(2, [MARKETING_BRIEF]),
      message(3, [{ kind: "site", url: "https://example.com/" }]),
      message(4, [renamed, MARKETING_FIXES]),
    ]),
  ).toEqual({
    product: "Morrow Teams",
    pitch: "Keep launch work in one place.",
    siteUrl: "https://example.com/",
  });
});

test("each draft previews as a post on its network, from the conversation's brand and site", () => {
  const block = structuredClone(MARKETING_DRAFTS);
  if (block.card.type === "drafts") {
    block.card.drafts.push({
      id: "community",
      channel: "r/SaaS",
      title: "How we run launches",
      body: "One brief per launch, written first.",
    });
  }
  showWithIdentity(block);
  openReview("drafts");
  const pane = within(screen.getByRole("dialog", { name: "Draft review" }));
  const tab = (name: string) =>
    fireEvent.click(
      within(pane.getByRole("navigation", { name: "Drafts" })).getByRole("button", { name }),
    );

  const linkedin = within(pane.getByRole("region", { name: "LinkedIn draft" }));
  const post = linkedin.getByRole("figure", { name: "LinkedIn post preview" });
  expect(post.querySelector(".post-name")?.textContent).toBe("Morrow");
  expect(within(post).getByText("Keep launch work in one place.")).toBeTruthy();
  expect(post.querySelector(".site-icon img")?.getAttribute("src")).toBe(
    "/site-icon/test/example.com",
  );
  // LinkedIn shows no title, so the draft's own heading names it.
  expect(linkedin.getByRole("heading", { level: 4, name: "Launch post" })).toBeTruthy();
  // An edit shows in the preview as soon as the owner looks at it again.
  fireEvent.click(linkedin.getByRole("button", { name: "Edit draft" }));
  expect(linkedin.queryByRole("figure")).toBeNull();
  fireEvent.input(linkedin.getByRole("textbox", { name: "Edit Launch post" }), {
    target: { value: "Edited copy for the preview." },
  });
  fireEvent.click(linkedin.getByRole("button", { name: "Preview" }));
  expect(
    within(linkedin.getByRole("figure")).getByText("Edited copy for the preview."),
  ).toBeTruthy();

  // Reddit takes its community from the draft's channel and shows the title itself.
  tab("r/SaaS");
  const reddit = within(pane.getByRole("region", { name: "r/SaaS draft" }));
  expect(reddit.getByRole("figure", { name: "Reddit post preview in r/SaaS" })).toBeTruthy();
  expect(reddit.getAllByText("How we run launches")).toHaveLength(1);

  tab("Article");
  const article = within(pane.getByRole("region", { name: "Article draft" }));
  const preview = article.getByRole("figure", { name: "Article preview" });
  expect(within(preview).getByRole("figure", { name: /^Search result preview/ })).toBeTruthy();
});

test("a draft for Instagram previews as an Instagram post", () => {
  const block = structuredClone(MARKETING_DRAFTS);
  if (block.card.type === "drafts") block.card.drafts[0]!.channel = "Instagram";
  showWithIdentity(block);
  openReview("drafts");
  const pane = within(screen.getByRole("dialog", { name: "Draft review" }));
  const instagram = within(pane.getByRole("region", { name: "Instagram draft" }));
  const post = instagram.getByRole("figure", { name: "Instagram post preview" });
  expect(within(post).getByText("Image to add")).toBeTruthy();
  expect(instagram.getByRole("meter", { name: /^Caption: \d+ of 2200 characters$/ })).toBeTruthy();
});

test("a draft for a channel no network matches stays plain text, and a conversation without a brand says so", () => {
  const block = structuredClone(MARKETING_DRAFTS);
  if (block.card.type === "drafts") block.card.drafts[1]!.channel = "Podcast";
  show(block);
  openReview("drafts");
  const pane = within(screen.getByRole("dialog", { name: "Draft review" }));
  // Without a brief or a site in the conversation: a placeholder author, a monogram, no image.
  const post = pane.getByRole("figure", { name: "LinkedIn post preview" });
  expect(post.querySelector(".post-name")?.textContent).toBe("Your brand");
  expect(post.querySelector("img")).toBeNull();
  fireEvent.click(
    within(pane.getByRole("navigation", { name: "Drafts" })).getByRole("button", {
      name: "Podcast",
    }),
  );
  const podcast = within(pane.getByRole("region", { name: "Podcast draft" }));
  expect(podcast.queryByRole("figure")).toBeNull();
  expect(podcast.getByText("Start with the audience and one goal.").className).toBe(
    "marketing-draft-body",
  );
});

test("publish items preview on their networks: Reddit quotes its rule there, X notes its cost there", async () => {
  const block = structuredClone(MARKETING_PUBLISH);
  if (block.card.type === "publish") {
    block.card.items[0]!.body = "One brief, one launch. https://news.example.org/launch";
    block.card.items[0]!.estimateCents = 3;
    block.card.items.push({
      id: "hn",
      kind: "post",
      channel: "hacker_news",
      title: "Show HN: Morrow",
      body: "We built a shared launch brief.",
      path: "handoff",
    });
  }
  const { onRespond } = showWithIdentity(block);
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));

  const post = within(pane.getByRole("region", { name: "Launch post" }));
  const x = post.getByRole("figure", { name: "X post preview" });
  // A linked page elsewhere carries its own icon, from the app's origin.
  expect(x.querySelector(".post-link-card img")?.getAttribute("src")).toBe(
    "/site-icon/test/news.example.org",
  );
  expect(within(x).getByText("About $0.03 · a post with a link costs more")).toBeTruthy();
  expect(post.queryByText("About $0.03")).toBeNull();

  const replyRegion = pane.getByRole("region", { name: "Reply in r/sample" });
  const reply = within(replyRegion);
  // A reply answers a thread: a Reddit comment, with no title or title meter of its own.
  const comment = reply.getByRole("figure", { name: "Reddit comment preview in r/sample" });
  expect(within(comment).queryByRole("heading")).toBeNull();
  expect(reply.queryByRole("meter", { name: /^Title/ })).toBeNull();
  expect(comment.querySelector(".post-reddit-context > span:last-child")?.textContent).toBe(
    "Replying in r/sample",
  );
  // So the item's own heading names it, once.
  expect(reply.getByRole("heading", { level: 4, name: "Reply in r/sample" })).toBeTruthy();
  expect(reply.getAllByText("Reply in r/sample")).toHaveLength(1);
  expect(reply.getAllByText("No self-promotion in the first line.")).toHaveLength(1);
  expect(replyRegion.querySelector(".marketing-item-rule")).toBeNull();
  // Editing, the copy is a field and the rule stands beside it.
  fireEvent.click(reply.getByRole("button", { name: "Edit copy" }));
  expect(reply.queryByRole("figure")).toBeNull();
  expect(replyRegion.querySelector(".marketing-item-rule")?.textContent).toBe(
    "Rule No self-promotion in the first line.",
  );
  expect(reply.getByRole("heading", { level: 4, name: "Reply in r/sample" })).toBeTruthy();

  const hn = within(pane.getByRole("region", { name: "Show HN: Morrow" }));
  expect(hn.getByRole("figure", { name: "Hacker News post preview" })).toBeTruthy();
  expect(hn.queryByRole("heading", { level: 4 })).toBeNull();
  expect(hn.getByText("Show HN is for something people can try: add its link.")).toBeTruthy();
  // The document's heading rules stop at a preview: its titles keep their network's look.
  expect(styles).toMatch(/\.marketing-document h4:where\(:not\(\.post-preview \*\)\) \{/);
  expect(styles).toMatch(/\.marketing-item > h4 \{/);
  expect(styles).toMatch(
    /\.marketing-item:not\(\[data-chosen\]\) > :is\(h4, \.marketing-draft-body, \.post-preview\)/,
  );

  fireEvent.click(pane.getByRole("button", { name: "Authorize 3" }));
  await flush(3);
  // The stored browser reply is the owner's to post: it travels as a handoff.
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "publish-card",
    version: 4,
    action: "authorize",
    selectedIds: ["x-post", "reddit-reply", "hn"],
    destinations: [{ id: "reddit-reply", destinationId: null }],
  });
});

/** A card in a task chat under a CMO: the conversation names no brief and no site of its own. */
function showInTask(block: MarketingBlock, cmo: string, identity?: MarketingIdentity) {
  const onRespond = vi.fn(async (_answer: MarketingAnswer, _nonce: string) => true);
  render(() => (
    <MarketingReviewProvider scope="test-task" botName="Launch" cmo={cmo} identity={identity}>
      <MarketingCard block={structuredClone(block)} state="open" onRespond={onRespond} />
    </MarketingReviewProvider>
  ));
}

const CMO_FEED_BRAND = { product: "Example Co", siteUrl: "https://example.com" };

test("a task chat previews as its CMO's brand, never the placeholder, with the icon under the CMO", async () => {
  feed.get.mockResolvedValue({
    waiting: [],
    shipped: [],
    runsToday: 0,
    runsCap: 40,
    editFreeRate: null,
    brand: CMO_FEED_BRAND,
  });
  showInTask(MARKETING_PUBLISH, "test-cmo-root");
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  const x = pane.getByRole("figure", { name: "X post preview" });
  await waitFor(() => expect(x.querySelector(".post-name")?.textContent).toBe("Example Co"));
  expect(within(x).getByText("@exampleco · now")).toBeTruthy();
  // Only the CMO's messages name its site: its icon is asked for under the CMO.
  expect(x.querySelector(".post-avatar img")?.getAttribute("src")).toBe(
    "/site-icon/test-cmo-root/example.com",
  );
  expect(pane.queryByText("Your brand")).toBeNull();
  expect(feed.get).toHaveBeenCalledExactlyOnceWith({ botId: "test-cmo-root" });
});

test("a task chat that names its own site keeps it, and borrows only the product", async () => {
  feed.get.mockResolvedValue({
    waiting: [],
    shipped: [],
    runsToday: 0,
    runsCap: 40,
    editFreeRate: null,
    brand: CMO_FEED_BRAND,
  });
  showInTask(MARKETING_PUBLISH, "test-cmo-site", { siteUrl: "https://example.org/" });
  openReview("publish");
  const x = within(screen.getByRole("dialog", { name: "Ready to publish" })).getByRole("figure", {
    name: "X post preview",
  });
  await waitFor(() => expect(x.querySelector(".post-name")?.textContent).toBe("Example Co"));
  expect(x.querySelector(".post-avatar img")?.getAttribute("src")).toBe(
    "/site-icon/test-task/example.org",
  );
});

test("a conversation with its own brief and site never asks the CMO's feed", () => {
  showInTask(MARKETING_PUBLISH, "test-cmo-own", IDENTITY);
  openReview("publish");
  const x = within(screen.getByRole("dialog", { name: "Ready to publish" })).getByRole("figure", {
    name: "X post preview",
  });
  expect(x.querySelector(".post-name")?.textContent).toBe("Morrow");
  expect(feed.get).not.toHaveBeenCalled();
});

test("a failed response can retry after the user message makes its card historical", async () => {
  const onRespond = vi
    .fn(async (_answer: MarketingAnswer, _nonce: string) => true)
    .mockRejectedValueOnce(new Error("Lost response"));
  const view = show(MARKETING_BRIEF, { onRespond });
  openReview("brief");
  fireEvent.click(screen.getByRole("button", { name: "Use brief" }));
  await flush(3);
  view.setProps({ state: "passed" });
  fireEvent.click(screen.getByRole("button", { name: "Retry response" }));
  await flush(3);
  expect(onRespond.mock.calls[1]).toEqual(onRespond.mock.calls[0]);
});

test("historical and disabled cards remain readable without actionable decisions", () => {
  const view = show(MARKETING_BRIEF, { disabled: true });
  openReview("brief");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use brief" }).disabled).toBe(true);
  view.setProps({ state: "passed", disabled: false });
  expect(screen.getByText("Earlier snapshot")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  openReview("brief");
  expect(screen.getByText("Small product teams")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Use brief" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("results show source, period and baseline before choosing an experiment", async () => {
  const { onRespond } = show(MARKETING_RESULTS);
  openReview("results");
  // The period opens the body as prose, then its source heads the figures.
  expect(within(screen.getByRole("dialog")).getByText("Week one").className).toBe(
    "marketing-lead marketing-document-lead",
  );
  expect(screen.getByText("Owner supplied aggregate totals").className).toBe(
    "marketing-result-source",
  );
  expect(screen.getByText("Baseline 18")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Select experiment" }));
  await flush(3);
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(
    { blockId: "results-card", version: 1, action: "experiment" },
    expect.any(String),
  );
});

test("a publish card shows every item in full with its channel, path and rule, all preselected", () => {
  show(MARKETING_PUBLISH);
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  expect(pane.getByText("Announce the shared launch brief")).toBeTruthy();
  const post = within(pane.getByRole("region", { name: "Launch post" }));
  expect(post.getByText("X · Post")).toBeTruthy();
  expect(post.getByText("You post it")).toBeTruthy();
  expect(
    post.getByText("One brief, one launch. Morrow keeps launch work in one place."),
  ).toBeTruthy();
  const reply = within(pane.getByRole("region", { name: "Reply in r/sample" }));
  expect(reply.getByText("Reddit · Reply")).toBeTruthy();
  expect(reply.getByText("You post it")).toBeTruthy();
  expect(
    reply.getByText("No self-promotion in the first line.").closest("blockquote"),
  ).toBeTruthy();
  const boxes = pane.getAllByRole<HTMLInputElement>("checkbox");
  expect(boxes.map((box) => box.getAttribute("aria-label"))).toEqual([
    "Authorize Launch post",
    "Authorize Reply in r/sample",
  ]);
  expect(boxes.every((box) => box.checked)).toBe(true);
  expect(pane.getByRole("button", { name: "Authorize 2" })).toBeTruthy();
});

test("authorizing sends only the selected items, with the exact edited copy", async () => {
  const { onRespond } = show(MARKETING_PUBLISH);
  openReview("publish");
  const pane = within(screen.getByRole("dialog"));
  fireEvent.click(pane.getByRole("checkbox", { name: "Authorize Reply in r/sample" }));
  expect(pane.getByRole("button", { name: "Authorize 1" })).toBeTruthy();
  fireEvent.click(
    within(pane.getByRole("region", { name: "Launch post" })).getByRole("button", {
      name: "Edit copy",
    }),
  );
  const editor = pane.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit Launch post" });
  expect(editor.maxLength).toBe(4000);
  fireEvent.input(editor, { target: { value: "One brief. One launch." } });
  fireEvent.click(pane.getByRole("button", { name: "Authorize 1" }));
  await flush(3);
  const answer = onRespond.mock.calls[0]?.[0];
  expect(answer).toEqual({
    blockId: "publish-card",
    version: 4,
    action: "authorize",
    selectedIds: ["x-post"],
    edits: [{ id: "x-post", body: "One brief. One launch." }],
  });
  expect(validateMarketingAnswer(MARKETING_PUBLISH, answer)?.snapshot).toMatchObject({
    type: "publish",
    items: [{ id: "x-post", body: "One brief. One launch." }],
  });
});

test("a publish card cannot authorize nothing or a blank body", () => {
  show(MARKETING_PUBLISH);
  openReview("publish");
  const pane = within(screen.getByRole("dialog"));
  fireEvent.click(pane.getByRole("checkbox", { name: "Authorize Launch post" }));
  fireEvent.click(pane.getByRole("checkbox", { name: "Authorize Reply in r/sample" }));
  expect(pane.getByRole<HTMLButtonElement>("button", { name: "Authorize" }).disabled).toBe(true);
  fireEvent.click(pane.getByRole("checkbox", { name: "Authorize Launch post" }));
  fireEvent.click(
    within(pane.getByRole("region", { name: "Launch post" })).getByRole("button", {
      name: "Edit copy",
    }),
  );
  fireEvent.input(pane.getByRole("textbox", { name: "Edit Launch post" }), {
    target: { value: "  " },
  });
  expect(pane.getByRole<HTMLButtonElement>("button", { name: "Authorize 1" }).disabled).toBe(true);
});

test("an authorized publish card shows the items that went out and offers nothing more", () => {
  const response = validateMarketingAnswer(MARKETING_PUBLISH, {
    blockId: MARKETING_PUBLISH.id,
    version: MARKETING_PUBLISH.version,
    action: "authorize",
    selectedIds: ["reddit-reply"],
  })!;
  show({ ...MARKETING_PUBLISH, response }, { state: "answered" });
  openReview("publish");
  expect(screen.getByText("1 authorized")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Reply in r/sample" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Launch post" })).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Authorize/ })).toBeNull();
});

const FAQ_SCHEMA = `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: [
    {
      "@type": "Question",
      name: "What does a launch brief hold?",
      acceptedAnswer: { "@type": "Answer", text: "The audience, the promise and the proof." },
    },
    {
      "@type": "Question",
      name: "Who approves the drafts?",
      acceptedAnswer: { "@type": "Answer", text: "The owner, before anything goes out." },
    },
  ],
})}</script>`;

/** Two pages: the pricing page's title and description, then a guide's title and FAQ markup. */
const FIXES_TWO_PAGES: MarketingBlock = {
  kind: "marketing",
  id: "fixes-pages",
  version: 2,
  card: {
    type: "fixes",
    objective: "Make the pricing page and the launch guide read well in search",
    fixes: [
      ...(MARKETING_FIXES.card.type === "fixes" ? MARKETING_FIXES.card.fixes : []),
      {
        id: "guide-title",
        // The same page as the FAQ fix below, but for its trailing slash.
        url: "https://example.com/guides/launch/",
        kind: "title",
        before: "Launch guide",
        after: "The launch guide for small product teams | Morrow",
        why: "Says who the guide is for.",
        path: "pr",
      },
      {
        id: "guide-faq",
        url: "https://example.com/guides/launch",
        kind: "schema",
        before: "None",
        after: FAQ_SCHEMA,
        why: "The guide answers these questions already.",
        path: "manual",
      },
    ],
  },
};
const PRICING_TITLE = "Morrow pricing: plans for small product teams";
const PRICING_META = "Compare Morrow plans. Start free, upgrade when the team grows.";
const GUIDE_TITLE = "The launch guide for small product teams | Morrow";

/** The fixes pane and its two pages, each a region named by its address. */
function openFixes() {
  openReview("fixes");
  const pane = within(screen.getByRole("dialog", { name: "Site fixes" }));
  return {
    pane,
    pricing: within(pane.getByRole("region", { name: "example.com/pricing" })),
    guide: within(pane.getByRole("region", { name: "example.com/guides/launch" })),
  };
}
const text = (scope: ReturnType<typeof within>, selector: string) =>
  scope.getByRole("figure").querySelector(selector)?.textContent;
const faq = (scope: ReturnType<typeof within>) =>
  [...scope.getByRole("figure").querySelectorAll(".serp-faq li")].map((row) => row.textContent);

test("a fixes document shows each page as a search result, then that page's fixes", async () => {
  const { onRespond } = show(FIXES_TWO_PAGES);
  const { pane, pricing, guide } = openFixes();
  // Pages in the order the card first names them; a trailing slash is the same page.
  expect(pane.getAllByRole("region")).toEqual([
    pane.getByRole("region", { name: "example.com/pricing" }),
    pane.getByRole("region", { name: "example.com/guides/launch" }),
  ]);
  expect(pricing.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();
  expect(text(pricing, ".serp-title")).toBe(PRICING_TITLE);
  expect(text(pricing, ".serp-snippet")).toBe(PRICING_META);
  expect(text(pricing, ".serp-url")).toBe("https://example.com › pricing");
  // No fix touches the guide's description: a placeholder says so.
  expect(text(guide, ".serp-title")).toBe(GUIDE_TITLE);
  expect(
    guide.getByRole("figure").querySelector('.serp-skeleton[data-field="description"]'),
  ).toBeTruthy();
  expect(text(guide, ".serp-note")).toBe("Description unchanged");
  // Lengths under each result, named in characters.
  expect(
    pricing.getByRole("meter", { name: `Title: ${PRICING_TITLE.length} of 60 characters` }),
  ).toBeTruthy();
  expect(guide.queryByRole("meter", { name: /^Description/ })).toBeNull();
  // Each page's rows under its own result.
  expect(pricing.getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual([
    "Apply Title on https://example.com/pricing",
    "Apply Meta description on https://example.com/pricing",
  ]);
  expect(guide.getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual([
    "Apply Title on https://example.com/guides/launch/",
    "Apply Schema on https://example.com/guides/launch",
  ]);
  expect(guide.getByText("Pull request").className).toBe("marketing-badge");
  expect(pricing.getByText("By hand").className).toBe("marketing-badge");
  // The page opens in the browser from its address; the result itself navigates nowhere.
  const page = pricing.getByRole<HTMLAnchorElement>("link", { name: "example.com/pricing" });
  expect([page.href, page.target, page.rel]).toEqual([
    "https://example.com/pricing",
    "_blank",
    "noreferrer",
  ]);
  expect(within(pricing.getByRole("figure")).queryByRole("link")).toBeNull();
  // The site's icon comes from the app's own origin, under this bot, for the page's host.
  for (const scope of [pricing, guide]) {
    expect(scope.getByRole("figure").querySelector("img")?.getAttribute("src")).toBe(
      "/site-icon/test/example.com",
    );
  }

  fireEvent.click(
    guide.getByRole("checkbox", { name: "Apply Title on https://example.com/guides/launch/" }),
  );
  fireEvent.click(pane.getByRole("button", { name: "Apply 3" }));
  await flush(3);
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "fixes-pages",
    version: 2,
    action: "apply",
    selectedIds: ["pricing-title", "pricing-meta", "guide-faq"],
  });
});

test("After shows the page with the selected fixes, Now as it stands, each page on its own side", () => {
  show(FIXES_TWO_PAGES);
  const { pricing, guide } = openFixes();
  const title = pricing.getByRole("checkbox", {
    name: "Apply Title on https://example.com/pricing",
  });
  fireEvent.click(title);
  // Unselected, the title stays as it is even on After; the meter follows what is shown.
  expect(pricing.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();
  expect(text(pricing, ".serp-title")).toBe("Pricing");
  expect(text(pricing, ".serp-snippet")).toBe(PRICING_META);
  expect(pricing.getByRole("meter", { name: "Title: 7 of 60 characters" })).toBeTruthy();

  const switcher = within(pricing.getByRole("group", { name: "Search preview version" }));
  fireEvent.click(switcher.getByRole("button", { name: "Now" }));
  expect(pricing.getByRole("figure", { name: "Search result preview, now" })).toBeTruthy();
  expect(text(pricing, ".serp-snippet")).toBe("Our plans.");
  expect(pricing.getByRole("meter", { name: "Description: 10 of 160 characters" })).toBeTruthy();
  // The other page keeps its own side.
  expect(guide.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();

  fireEvent.click(title);
  expect(text(pricing, ".serp-title")).toBe("Pricing");
  fireEvent.click(switcher.getByRole("button", { name: "After" }));
  expect(text(pricing, ".serp-title")).toBe(PRICING_TITLE);
  expect(switcher.getByRole("button", { name: "After" }).getAttribute("aria-pressed")).toBe("true");
});

test("a selected FAQ schema fix adds its questions under the page's result, on After only", () => {
  show(FIXES_TWO_PAGES);
  const { guide, pricing } = openFixes();
  expect(faq(guide)).toEqual(["What does a launch brief hold?", "Who approves the drafts?"]);
  expect(faq(pricing)).toEqual([]);
  fireEvent.click(guide.getByRole("button", { name: "Now" }));
  expect(faq(guide)).toEqual([]);
  fireEvent.click(guide.getByRole("button", { name: "After" }));
  fireEvent.click(
    guide.getByRole("checkbox", { name: "Apply Schema on https://example.com/guides/launch" }),
  );
  expect(faq(guide)).toEqual([]);
  expect(guide.getByRole("figure").querySelector(".serp-rich")).toBeNull();
});

test.each([
  ["markup that does not parse adds nothing", "{ not json", null],
  [
    "another type adds one line",
    JSON.stringify({ "@context": "https://schema.org", "@type": "Organization", name: "Morrow" }),
    "Rich result: Organization",
  ],
])("a schema fix whose %s, and its row still shows the code", (_name, after, line) => {
  const block = structuredClone(FIXES_TWO_PAGES);
  if (block.card.type === "fixes") block.card.fixes[3]!.after = after;
  show(block);
  const { guide } = openFixes();
  expect(faq(guide)).toEqual([]);
  expect(text(guide, ".serp-rich") ?? null).toBe(line);
  const row = guide
    .getByRole("checkbox", { name: "Apply Schema on https://example.com/guides/launch" })
    .closest("li") as HTMLElement;
  expect(row.querySelector("dl[data-code] ins")?.textContent).toBe(after);
});

test("one Desktop / Mobile choice sizes every result in the document, and stays with it", () => {
  show(FIXES_TWO_PAGES);
  let { pane } = openFixes();
  expect(pane.getAllByRole("group", { name: "Search preview size" })).toHaveLength(1);
  const modes = () => pane.getAllByRole("figure").map((figure) => figure.dataset.mode);
  expect(modes()).toEqual(["desktop", "desktop"]);
  fireEvent.click(pane.getByRole("button", { name: "Mobile" }));
  expect(modes()).toEqual(["mobile", "mobile"]);
  expect(pane.getByRole("button", { name: "Mobile" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(pane.getByRole("button", { name: "Close review" }));
  ({ pane } = openFixes());
  expect(modes()).toEqual(["mobile", "mobile"]);
});

test("applied fixes show the applied ones' results, the rest as they stand, without a switch", () => {
  const response = validateMarketingAnswer(FIXES_TWO_PAGES, {
    blockId: FIXES_TWO_PAGES.id,
    version: 2,
    action: "apply",
    selectedIds: ["pricing-title", "guide-faq"],
  })!;
  show({ ...FIXES_TWO_PAGES, response }, { state: "answered" });
  const { pane, pricing, guide } = openFixes();
  expect(pane.getByText("2 applied")).toBeTruthy();
  expect(pane.queryByRole("checkbox")).toBeNull();
  expect(pane.queryByRole("button", { name: /^Apply/ })).toBeNull();
  expect(pane.queryByRole("group", { name: "Search preview version" })).toBeNull();
  // The applied title, and the description it kept.
  expect(pricing.getByRole("figure", { name: "Search result preview, after fixes" })).toBeTruthy();
  expect(text(pricing, ".serp-title")).toBe(PRICING_TITLE);
  expect(text(pricing, ".serp-snippet")).toBe("Our plans.");
  expect(faq(guide)).toEqual(["What does a launch brief hold?", "Who approves the drafts?"]);
  expect(text(guide, ".serp-title")).toBe("Launch guide");
  // Rows are the snapshot's: what went out.
  expect(pricing.queryByText("Meta description")).toBeNull();
  expect(guide.queryByText("Says who the guide is for.")).toBeNull();
  expect(guide.getByText("The guide answers these questions already.")).toBeTruthy();
});

test("a skipped fixes card shows every page as it stands", () => {
  const response = validateMarketingAnswer(FIXES_TWO_PAGES, {
    blockId: FIXES_TWO_PAGES.id,
    version: 2,
    action: "revise",
    note: "Not this week.",
  })!;
  show({ ...FIXES_TWO_PAGES, response }, { state: "answered" });
  const { pricing, guide } = openFixes();
  expect(text(pricing, ".serp-title")).toBe("Pricing");
  expect(text(pricing, ".serp-snippet")).toBe("Our plans.");
  expect(text(guide, ".serp-title")).toBe("Launch guide");
  expect(faq(guide)).toEqual([]);
  expect(pricing.getAllByRole("listitem").every((row) => !row.hasAttribute("data-chosen"))).toBe(
    true,
  );
});

test("a title or description waits behind Show text, with its lengths; other fixes show their code", () => {
  show(FIXES_TWO_PAGES);
  const { pricing, guide } = openFixes();
  const row = pricing
    .getByRole("checkbox", { name: "Apply Title on https://example.com/pricing" })
    .closest("li") as HTMLElement;
  expect(row.querySelector(".marketing-fix-why")?.textContent).toBe(
    "The title names the product and the audience.",
  );
  const details = row.querySelector("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toBe("Show text");
  expect([...details.querySelectorAll("dt")].map((term) => term.textContent)).toEqual([
    "Before · 7 characters",
    `After · ${PRICING_TITLE.length} characters`,
  ]);
  expect(within(details).getByText("Pricing").tagName).toBe("DEL");
  expect(within(details).getByText(PRICING_TITLE).tagName).toBe("INS");
  // Code is shown as it is, to copy; no disclosure, no lengths.
  const schema = guide
    .getByRole("checkbox", { name: "Apply Schema on https://example.com/guides/launch" })
    .closest("li") as HTMLElement;
  expect(schema.querySelector("details")).toBeNull();
  expect([...schema.querySelectorAll("dl[data-code] dt")].map((term) => term.textContent)).toEqual([
    "Before",
    "After",
  ]);
  expect(schema.querySelector("dl[data-code] ins")?.textContent).toBe(FAQ_SCHEMA);
  expect(styles).toMatch(/\.marketing-diff\[data-code\] \{\s*font-family: var\(--font-mono\);/);
  expect(styles).toMatch(/transition: rotate var\(--motion-fast\) var\(--ease-out\);/);
});

test("a fix whose page is not a web address shows it as text, never a link or an icon", () => {
  const block = structuredClone(MARKETING_FIXES);
  if (block.card.type === "fixes") block.card.fixes[0]!.url = "javascript:alert(1)";
  show(block);
  openReview("fixes");
  const pane = within(screen.getByRole("dialog", { name: "Site fixes" }));
  expect(pane.queryByRole("link", { name: /javascript/ })).toBeNull();
  const page = pane.getByRole("region", { name: "javascript:alert(1)" });
  expect(page.querySelector("h4 > span.marketing-fix-url")?.textContent).toBe(
    "javascript:alert(1)",
  );
  expect(page.querySelector("img")).toBeNull();
  expect(pane.getAllByRole("link")).toHaveLength(1);
});

/** Opens the cms publish card's pane and waits for its destinations to arrive. */
async function openCmsPublish() {
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  await waitFor(() =>
    expect(pane.getByRole("combobox", { name: "Destination for Launch guide" })).toBeTruthy(),
  );
  return pane;
}

test("a publish item offers the connected destinations for its channel, by hand by default", async () => {
  const { onRespond } = show(MARKETING_PUBLISH);
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  await waitFor(() => expect(connections.list).toHaveBeenCalledExactlyOnceWith({ botId: "test" }));
  const picker = await pane.findByRole<HTMLSelectElement>("combobox", {
    name: "Destination for Launch post",
  });
  expect([...picker.options].map((option) => option.textContent)).toEqual([
    "You post it",
    "X account · X",
  ]);
  expect(picker.value).toBe("");
  // A stored social browser item is the owner's to post: no browser route, nothing to pick.
  expect(pane.queryByRole("combobox", { name: "Destination for Reply in r/sample" })).toBeNull();
  expect(
    within(pane.getByRole("region", { name: "Reply in r/sample" })).getByText("You post it"),
  ).toBeTruthy();
  expect(pane.queryByText("Bot’s browser")).toBeNull();
  expect(pane.queryByRole("checkbox", { name: /for 30 days$/ })).toBeNull();
  fireEvent.click(pane.getByRole("button", { name: "Authorize 2" }));
  await flush(3);
  // Nothing picked for the post: its path stands. The stored browser reply travels as the owner's.
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "publish-card",
    version: 4,
    action: "authorize",
    selectedIds: ["x-post", "reddit-reply"],
    destinations: [{ id: "reddit-reply", destinationId: null }],
  });
});

test("picking a destination sends it for you, and choosing by hand again sends nothing", async () => {
  const { onRespond } = show(MARKETING_PUBLISH);
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  const picker = await pane.findByRole<HTMLSelectElement>("combobox", {
    name: "Destination for Launch post",
  });
  const post = within(pane.getByRole("region", { name: "Launch post" }));
  const badge = () => post.getByText(/post it|Connected app/, { selector: ".marketing-badge" });
  expect(badge().textContent).toBe("You post it");
  fireEvent.change(picker, { target: { value: "conn-x:me" } });
  expect(badge().textContent).toBe("Connected app");
  // A social destination never gets a standing grant.
  expect(pane.queryByRole("checkbox", { name: /for 30 days$/ })).toBeNull();
  fireEvent.click(pane.getByRole("checkbox", { name: "Authorize Reply in r/sample" }));
  fireEvent.click(pane.getByRole("button", { name: "Authorize 1" }));
  await flush(3);
  const answer = onRespond.mock.calls[0]?.[0];
  expect(answer).toEqual({
    blockId: "publish-card",
    version: 4,
    action: "authorize",
    selectedIds: ["x-post"],
    destinations: [{ id: "x-post", destinationId: "conn-x:me" }],
  });
  expect(validateMarketingAnswer(MARKETING_PUBLISH, answer)?.snapshot).toMatchObject({
    items: [{ id: "x-post", path: "api", destinationId: "conn-x:me" }],
  });
});

test("a stored social browser proposal is the owner's to post", async () => {
  const source = MARKETING_PUBLISH.card;
  if (source.type !== "publish") throw new Error("Expected publish fixture");
  const browser: MarketingBlock = {
    ...MARKETING_PUBLISH,
    card: { ...source, items: [{ ...source.items[0]!, path: "browser" }] },
  };
  const { onRespond } = show(browser);
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  const picker = await pane.findByRole<HTMLSelectElement>("combobox", {
    name: "Destination for Launch post",
  });
  await waitFor(() => expect(picker.options.length).toBe(2));
  expect([...picker.options].map((option) => option.textContent)).toEqual([
    "You post it",
    "X account · X",
  ]);
  expect(picker.selectedOptions[0]?.textContent).toBe("You post it");
  expect(pane.getByText("You post it", { selector: ".marketing-badge" })).toBeTruthy();
  expect(pane.queryByText(/bot’s browser/)).toBeNull();
  fireEvent.click(pane.getByRole("button", { name: "Authorize 1" }));
  await flush(3);
  const answer = onRespond.mock.calls[0]?.[0];
  expect(answer?.destinations).toEqual([{ id: "x-post", destinationId: null }]);
  expect(validateMarketingAnswer(browser, answer)?.snapshot).toMatchObject({
    items: [{ id: "x-post", path: "handoff", body: source.items[0]!.body }],
  });
});

test("an own-site browser item keeps the bot's browser route", async () => {
  const source = MARKETING_PUBLISH_CMS.card;
  if (source.type !== "publish") throw new Error("Expected publish fixture");
  const { destinationId: _, ...guide } = source.items[0]!;
  const browser: MarketingBlock = {
    ...MARKETING_PUBLISH_CMS,
    card: { ...source, items: [{ ...guide, path: "browser" }] },
  };
  const { onRespond } = show(browser);
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  const picker = await pane.findByRole<HTMLSelectElement>("combobox", {
    name: "Destination for Launch guide",
  });
  await waitFor(() => expect(picker.options.length).toBe(3));
  expect([...picker.options].map((option) => option.textContent)).toEqual([
    "Bot’s browser",
    "You post it",
    "Morrow blog · WordPress",
  ]);
  expect(picker.selectedOptions[0]?.textContent).toBe("Bot’s browser");
  expect(pane.getByText("Bot posts it", { selector: ".marketing-badge" })).toBeTruthy();
  expect(pane.getByText("Publish this to CMS from the bot’s browser.")).toBeTruthy();
  fireEvent.click(pane.getByRole("button", { name: "Authorize 1" }));
  await flush(3);
  const answer = onRespond.mock.calls[0]?.[0];
  expect(answer?.destinations).toBeUndefined();
  expect(validateMarketingAnswer(browser, answer)?.snapshot).toMatchObject({
    items: [{ id: "guide", path: "browser", body: guide.body }],
  });
});

test("a proposed destination that is connected is the default and needs no pick", async () => {
  const { onRespond } = show(MARKETING_PUBLISH_CMS);
  const pane = await openCmsPublish();
  const picker = pane.getByRole<HTMLSelectElement>("combobox", {
    name: "Destination for Launch guide",
  });
  expect(picker.value).toBe("conn-wp:site");
  expect(
    within(pane.getByRole("region", { name: "Launch guide" })).getByText("Connected app"),
  ).toBeTruthy();
  fireEvent.click(pane.getByRole("button", { name: "Authorize 2" }));
  await flush(3);
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "publish-cms-card",
    version: 2,
    action: "authorize",
    selectedIds: ["guide", "x-post"],
  });
});

test("a proposed destination nobody can carry falls back to the owner's hands, and says so", async () => {
  connections.list.mockResolvedValue({ connections: [], destinations: [] });
  const { onRespond } = show(MARKETING_PUBLISH_CMS);
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  await waitFor(() => expect(connections.list).toHaveBeenCalledOnce());
  await flush(3);
  expect(pane.queryByRole("combobox")).toBeNull();
  expect(
    within(pane.getByRole("region", { name: "Launch guide" })).getByText("You post it"),
  ).toBeTruthy();
  // What the pane showed is what gets authorized: the proposal travels back as handoff.
  fireEvent.click(pane.getByRole("button", { name: "Authorize 2" }));
  await flush(3);
  const answer = onRespond.mock.calls[0]?.[0];
  expect(answer).toEqual({
    blockId: "publish-cms-card",
    version: 2,
    action: "authorize",
    selectedIds: ["guide", "x-post"],
    destinations: [{ id: "guide", destinationId: null }],
  });
  const snapshot = validateMarketingAnswer(MARKETING_PUBLISH_CMS, answer)?.snapshot;
  expect(snapshot).toMatchObject({ items: [{ id: "guide", path: "handoff" }, { id: "x-post" }] });
  expect(snapshot?.type === "publish" && snapshot.items[0]?.destinationId).toBeUndefined();
});

test("while the connections are not known, the card's own word stands and nothing travels", async () => {
  connections.list.mockRejectedValue(new Error("offline"));
  const { onRespond } = show(MARKETING_PUBLISH_CMS);
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  await waitFor(() => expect(connections.list).toHaveBeenCalledOnce());
  await flush(3);
  // Nothing to pick from, and no claim either way: the server still checks the connection.
  expect(pane.queryByRole("combobox")).toBeNull();
  expect(
    within(pane.getByRole("region", { name: "Launch guide" })).getByText("Connected app"),
  ).toBeTruthy();
  fireEvent.click(pane.getByRole("button", { name: "Authorize 2" }));
  await flush(3);
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "publish-cms-card",
    version: 2,
    action: "authorize",
    selectedIds: ["guide", "x-post"],
  });
});

test("a pane opened again reads the destinations afresh, keeping the last list meanwhile", async () => {
  show(MARKETING_PUBLISH_CMS);
  const pane = await openCmsPublish();
  expect(connections.list).toHaveBeenCalledOnce();
  fireEvent.click(pane.getByRole("button", { name: "Close review" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  openReview("publish");
  await waitFor(() => expect(connections.list).toHaveBeenCalledTimes(2));
  const again = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  expect(
    again.getByRole<HTMLSelectElement>("combobox", { name: "Destination for Launch guide" }).value,
  ).toBe("conn-wp:site");
});

test("a cms destination offers a standing grant, which travels only with that item authorized", async () => {
  const { onRespond } = show(MARKETING_PUBLISH_CMS);
  const pane = await openCmsPublish();
  const option = pane.getByRole<HTMLInputElement>("checkbox", {
    name: "Let CMO publish drafts here for 30 days",
  });
  expect(option.checked).toBe(false);
  fireEvent.click(option);
  expect(option.checked).toBe(true);
  // Sending the article by hand withdraws the grant with its destination.
  fireEvent.change(pane.getByRole("combobox", { name: "Destination for Launch guide" }), {
    target: { value: "" },
  });
  expect(pane.queryByRole("checkbox", { name: /for 30 days$/ })).toBeNull();
  fireEvent.change(pane.getByRole("combobox", { name: "Destination for Launch guide" }), {
    target: { value: "conn-wp:site" },
  });
  const again = pane.getByRole<HTMLInputElement>("checkbox", {
    name: "Let CMO publish drafts here for 30 days",
  });
  expect(again.checked).toBe(true);
  fireEvent.click(pane.getByRole("checkbox", { name: "Authorize Launch post" }));
  fireEvent.click(pane.getByRole("button", { name: "Authorize 1" }));
  await flush(3);
  const answer = onRespond.mock.calls[0]?.[0];
  // Back on the card's own proposal, no pick needs to travel; the grant names it.
  expect(answer).toEqual({
    blockId: "publish-cms-card",
    version: 2,
    action: "authorize",
    selectedIds: ["guide"],
    standingGrant: { scope: "cms_drafts", destinationId: "conn-wp:site", days: 30, cap: 5 },
  });
  expect(validateMarketingAnswer(MARKETING_PUBLISH_CMS, answer)?.standingGrant).toEqual({
    scope: "cms_drafts",
    destinationId: "conn-wp:site",
    days: 30,
    cap: 5,
  });
});

test("a grant on an item left out of the authorization does not travel", async () => {
  const { onRespond } = show(MARKETING_PUBLISH_CMS);
  const pane = await openCmsPublish();
  fireEvent.click(pane.getByRole("checkbox", { name: "Let CMO publish drafts here for 30 days" }));
  fireEvent.click(pane.getByRole("checkbox", { name: "Authorize Launch guide" }));
  fireEvent.click(pane.getByRole("button", { name: "Authorize 1" }));
  await flush(3);
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "publish-cms-card",
    version: 2,
    action: "authorize",
    selectedIds: ["x-post"],
  });
});

test("an authorized card names where each item went and the grant it gave", async () => {
  const response = validateMarketingAnswer(MARKETING_PUBLISH_CMS, {
    blockId: MARKETING_PUBLISH_CMS.id,
    version: MARKETING_PUBLISH_CMS.version,
    action: "authorize",
    selectedIds: ["guide"],
    standingGrant: { scope: "cms_drafts", destinationId: "conn-wp:site", days: 30, cap: 5 },
  })!;
  show({ ...MARKETING_PUBLISH_CMS, response }, { state: "answered" });
  openReview("publish");
  const pane = within(screen.getByRole("dialog", { name: "Ready to publish" }));
  expect(await pane.findByText("To Morrow blog")).toBeTruthy();
  expect(
    pane.getByText("Standing grant: publish drafts at Morrow blog for 30 days, up to 5 a day."),
  ).toBeTruthy();
  expect(pane.queryByRole("combobox")).toBeNull();
  expect(pane.queryByRole("checkbox")).toBeNull();
});

/** The server's exact saved internal artifact; it carries no publishing approval. */
const decided = (block: MarketingBlock): MarketingBlock => ({
  ...structuredClone(block),
  auto: {
    by: "autopilot",
    at: "2026-10-12T08:00:00.000Z",
    page: { spaceId: "sample-space", pageId: "sample-page", revision: 2 },
    ...(block.card.type === "plan" ? { workMode: "recurring" } : {}),
  },
});

test("an autopilot brief is a saved artifact with a real page, not an owner approval", () => {
  const onRespond = vi.fn(async (_answer: MarketingAnswer, _nonce: string) => true);
  const onOpenPage = vi.fn();
  render(() => (
    <MarketingReviewProvider scope="test" botName="CMO" onOpenPage={onOpenPage}>
      <MarketingCard block={decided(MARKETING_BRIEF)} state="open" onRespond={onRespond} />
      <MarketingTray />
    </MarketingReviewProvider>
  ));
  expect(row("brief").dataset.state).toBe("answered");
  expect(within(row("brief")).getByText("Saved")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Waiting for you" })).toBeNull();
  openReview("brief");
  const pane = within(screen.getByRole("dialog", { name: "Product brief" }));
  expect(pane.getByText("Saved by autopilot")).toBeTruthy();
  expect(pane.getByText("Small product teams")).toBeTruthy();
  expect(pane.queryByRole("checkbox")).toBeNull();
  expect(pane.queryByRole("button", { name: "Use brief" })).toBeNull();
  expect(pane.queryByRole("button", { name: "Request changes" })).toBeNull();
  fireEvent.click(pane.getByRole("button", { name: "Open in Spaces" }));
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith("sample-space", "sample-page");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onRespond).not.toHaveBeenCalled();
});

test("an autopilot plan opens as an informational artifact without work-mode or approval controls", () => {
  show(decided(MARKETING_PLAN));
  expect(row("plan").dataset.state).toBe("answered");
  expect(screen.queryByRole("region", { name: "Waiting for you" })).toBeNull();
  openReview("plan");
  expect(screen.getByText("Saved by autopilot")).toBeTruthy();
  expect(
    screen.getByText(
      "Preparation follows your schedule settings. Publishing still needs permission.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("button", { name: "Use plan" })).toBeNull();
});

test("a newly saved recurring plan refreshes its root bot's work counts once", () => {
  const refresh = vi.fn();
  render(() => (
    <MarketingReviewProvider scope="sample-task" cmo="sample-cmo" onRefreshWorkCounts={refresh}>
      <MarketingCard block={decided(MARKETING_PLAN)} state="open" entering onRespond={vi.fn()} />
    </MarketingReviewProvider>
  ));
  expect(refresh).toHaveBeenCalledExactlyOnceWith("sample-cmo");
  openReview("plan");
  expect(refresh).toHaveBeenCalledOnce();
});

test("the durable setup preference carries into a visible recurring plan choice", async () => {
  const onRespond = vi.fn(async () => true);
  render(() => (
    <MarketingReviewProvider scope="test" identity={{ setupIntent: "review" }}>
      <MarketingCard block={structuredClone(MARKETING_PLAN)} state="open" onRespond={onRespond} />
      <MarketingTray />
    </MarketingReviewProvider>
  ));
  const plan = within(screen.getByRole("region", { name: "Campaign plan" }));
  expect(plan.getByRole<HTMLInputElement>("radio", { name: "Keep working" }).checked).toBe(true);
  // A review setup keeps publishing in the owner's hands until they tick it.
  expect(plan.getByRole<HTMLInputElement>("checkbox", { name: "Publish and reply" }).checked).toBe(
    false,
  );
  expect(plan.getByText(/Measure: daily/).textContent).toContain("Content: Tue, Thu, Sat");
  expect(plan.getByText(/Use plan sets recurring preparation/)).toBeTruthy();
  expect(plan.getByText(/Paused work stays paused/)).toBeTruthy();
  fireEvent.click(plan.getByRole("radio", { name: "Run once" }));
  expect(plan.getByText(/Existing schedules stay as they are/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use plan" }));
  await flush(2);
  expect(onRespond).toHaveBeenCalledWith(
    expect.objectContaining({ workMode: "once" }),
    expect.any(String),
  );
});

test("an autopilot setup preselects publishing from the browser on a plan with browser channels", async () => {
  const onRespond = vi.fn(async () => true);
  render(() => (
    <MarketingReviewProvider scope="test" identity={{ setupIntent: "autopilot" }}>
      <MarketingCard block={structuredClone(MARKETING_PLAN)} state="open" onRespond={onRespond} />
      <MarketingTray />
    </MarketingReviewProvider>
  ));
  const plan = within(screen.getByRole("region", { name: "Campaign plan" }));
  expect(plan.getByRole<HTMLInputElement>("radio", { name: "Keep working" }).checked).toBe(true);
  const execution = plan.getByRole<HTMLInputElement>("checkbox", { name: "Publish and reply" });
  expect(execution.checked).toBe(true);
  expect(plan.getByText(/Growth: daily.*Follow-up: daily/)).toBeTruthy();
  expect(plan.getByText(/Use plan starts daily Growth and Follow-up/)).toBeTruthy();
  // Nothing to sign in to until the plan is confirmed.
  expect(plan.queryByText(SIGN_IN)).toBeNull();
  // The owner can still untick it.
  fireEvent.click(execution);
  expect(execution.checked).toBe(false);
  expect(plan.getByText(/Use plan sets recurring preparation/)).toBeTruthy();
  fireEvent.click(execution);
  fireEvent.click(screen.getByRole("button", { name: "Use plan" }));
  await flush(2);
  expect(onRespond).toHaveBeenCalledWith(
    expect.objectContaining({
      workMode: "recurring",
      executionMode: "publish_and_reply",
      selectedIds: ["linkedin", "article"],
    }),
    expect.any(String),
  );
});

test("setup intent reads only server-owned owner metadata, not assistant prose", () => {
  const base = { id: "setup-owner", seq: 1, createdAt: "2026-10-13T10:00:00.000Z" };
  expect(
    marketingIdentity([
      {
        ...base,
        role: "user",
        blocks: [{ kind: "text", text: "Set up ongoing work.", cmoSetupIntent: "review" }],
      },
    ]).setupIntent,
  ).toBe("review");
  expect(
    marketingIdentity([
      {
        ...base,
        role: "bot",
        blocks: [{ kind: "text", text: "Autopilot on.", cmoSetupIntent: "autopilot" }],
      },
    ]).setupIntent,
  ).toBeUndefined();
});
