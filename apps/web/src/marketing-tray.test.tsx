import type { MarketingAnswer, MarketingBlock } from "@hush/contracts";
import { validateMarketingAnswer } from "@hush/contracts";
import { fireEvent, screen, within } from "@solidjs/testing-library";
import { Index } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import type { QuestionState } from "./lib/question";
import { MarketingCard } from "./MarketingCard";
import type { MarketingReviewContextValue } from "./MarketingReview";
import { MarketingReviewProvider, MarketingTray, useMarketingReview } from "./MarketingReview";
import {
  MARKETING_BRIEF,
  MARKETING_DRAFTS,
  MARKETING_FIXES,
  MARKETING_PUBLISH,
  MARKETING_PUBLISH_CMS,
} from "./test-marketing";
import { flush, renderWithProps } from "./test-solid";

const connections = vi.hoisted(() => ({
  list: vi.fn(async () => ({ connections: [], destinations: [] })),
}));
vi.mock("./lib/rpc", () => ({ rpc: { connections } }));

afterEach(() => vi.restoreAllMocks());

type Doc = { block: MarketingBlock; state: QuestionState; entering?: boolean };
type HarnessProps = {
  scope: string;
  docs: Doc[];
  onRespond: (answer: MarketingAnswer, nonce: string) => Promise<boolean>;
};

/**
 * A conversation's documents above a dock holding the tray and the composer's
 * field. Like the thread, a document keeps its place as the conversation grows.
 */
function Harness(props: HarnessProps) {
  return (
    <MarketingReviewProvider scope={props.scope}>
      <div role="log">
        <Index each={props.docs}>
          {(doc) => (
            <MarketingCard
              block={doc().block}
              state={doc().state}
              entering={doc().entering}
              onRespond={(answer, nonce) => props.onRespond(answer, nonce)}
            />
          )}
        </Index>
      </div>
      <div class="chat-compose-dock">
        <MarketingTray />
        <textarea class="message-composer-input" aria-label="Message" />
      </div>
    </MarketingReviewProvider>
  );
}

function mount(
  docs: Doc[],
  onRespond = vi.fn(async (_answer: MarketingAnswer, _nonce: string) => true),
) {
  const view = renderWithProps(Harness, { scope: "bot-one", docs, onRespond });
  return { ...view, onRespond };
}

const tray = () => screen.queryByRole("region", { name: "Waiting for you" });
const bar = (name: RegExp) => within(tray()!).getByRole("button", { name });

test("the bar authorizes a publish card as proposed when no pane showed its destinations", async () => {
  const { onRespond } = mount([{ block: structuredClone(MARKETING_PUBLISH_CMS), state: "open" }]);
  fireEvent.click(bar(/^Authorize 2$/));
  await flush(3);
  // The connections are not known yet, so no pick travels: the card's proposal stands as is.
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "publish-cms-card",
    version: 2,
    action: "authorize",
    selectedIds: ["guide", "x-post"],
  });
});

test("a document waiting on the owner rides on the composer and opens its review", () => {
  mount([{ block: structuredClone(MARKETING_BRIEF), state: "open" }]);
  const open = bar(/^Product brief v1, Waiting for you, Review$/);
  expect(within(tray()!).getAllByRole("button", { name: /Waiting for you/ })).toHaveLength(1);
  expect(open.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(open);
  expect(screen.getByRole("dialog", { name: "Product brief" })).toBeTruthy();
  expect(open.getAttribute("aria-expanded")).toBe("true");
  // The same line in the transcript reports the same open review.
  expect(
    screen.getByRole("button", { name: /^Product brief v1:/ }).getAttribute("aria-expanded"),
  ).toBe("true");
});

test("answered and earlier documents never wait on the owner", () => {
  const response = validateMarketingAnswer(MARKETING_DRAFTS, {
    blockId: MARKETING_DRAFTS.id,
    version: 3,
    action: "approve",
    selectedIds: ["post"],
  })!;
  const answered: Doc = {
    block: { ...structuredClone(MARKETING_DRAFTS), response },
    state: "answered",
  };
  const view = mount([answered, { block: structuredClone(MARKETING_BRIEF), state: "open" }]);
  expect(within(tray()!).getAllByRole("button", { name: /Waiting for you/ })).toHaveLength(1);
  // A newer message makes the open brief history: nothing waits any more.
  view.setProps({
    docs: [answered, { block: structuredClone(MARKETING_BRIEF), state: "passed" }],
  });
  expect(tray()).toBeNull();
  // Both documents stay readable from their lines.
  expect(screen.getByRole("button", { name: /^Draft review v3:/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Product brief v1:/ })).toBeTruthy();
});

test("a sent response clears the bar and hands focus back to the field", async () => {
  let resolve!: (sent: boolean) => void;
  const onRespond = vi.fn(
    () =>
      new Promise<boolean>((done) => {
        resolve = done;
      }),
  );
  const view = mount([{ block: structuredClone(MARKETING_BRIEF), state: "open" }], onRespond);
  fireEvent.click(bar(/^Product brief v1/));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Use brief" }));
  expect(bar(/^Product brief v1, Sending…$/)).toBeTruthy();
  // Nothing to dismiss while the response is on its way.
  expect(within(tray()!).queryByRole("button", { name: "Dismiss Product brief" })).toBeNull();

  resolve(true);
  await flush(3);
  view.setProps({ docs: [{ block: structuredClone(MARKETING_BRIEF), state: "passed" }] });
  expect(tray()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  await flush(2);
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
});

test("a response that didn't send stays on the composer and retries the exact payload", async () => {
  const onRespond = vi
    .fn(async (_answer: MarketingAnswer, _nonce: string) => true)
    .mockRejectedValueOnce(new Error("Lost response"));
  const view = mount([{ block: structuredClone(MARKETING_BRIEF), state: "open" }], onRespond);
  fireEvent.click(bar(/^Product brief v1/));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Use brief" }));
  await flush(3);
  // The owner's message made the brief history, but its response still needs sending.
  view.setProps({ docs: [{ block: structuredClone(MARKETING_BRIEF), state: "passed" }] });
  expect(bar(/^Product brief v1, Not sent$/)).toBeTruthy();

  fireEvent.click(within(tray()!).getByRole("button", { name: "Retry" }));
  await flush(3);
  expect(onRespond.mock.calls[1]).toEqual(onRespond.mock.calls[0]);
  expect(tray()).toBeNull();
});

test("dismissing is only 'not now': focus returns to the field and a new status brings it back", async () => {
  const onRespond = vi
    .fn(async (_answer: MarketingAnswer, _nonce: string) => true)
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockRejectedValueOnce(new Error("Lost again"));
  mount([{ block: structuredClone(MARKETING_BRIEF), state: "open" }], onRespond);
  fireEvent.click(within(tray()!).getByRole("button", { name: "Dismiss Product brief" }));
  await flush(2);
  expect(tray()).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));

  // Still decidable from its line; a failed send needs the owner again.
  fireEvent.click(screen.getByRole("button", { name: /^Product brief v1:/ }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Use brief" }));
  await flush(3);
  expect(bar(/^Product brief v1, Not sent$/)).toBeTruthy();

  // Dismissed while not sent, then failing again: it is back.
  fireEvent.click(within(tray()!).getByRole("button", { name: "Dismiss Product brief" }));
  await flush(2);
  expect(tray()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry response" }));
  await flush(3);
  expect(onRespond).toHaveBeenCalledTimes(2);
  expect(bar(/^Product brief v1, Not sent$/)).toBeTruthy();
});

test("another conversation forgets what was dismissed in this one", async () => {
  const view = mount([{ block: structuredClone(MARKETING_BRIEF), state: "open" }]);
  fireEvent.click(within(tray()!).getByRole("button", { name: "Dismiss Product brief" }));
  await flush(2);
  expect(tray()).toBeNull();
  view.setProps({ scope: "bot-two" });
  await flush(2);
  expect(bar(/^Product brief v1, Waiting for you, Review$/)).toBeTruthy();
});

test("Use brief keeps focus on the bar while it sends, then hands it to the field", async () => {
  let resolve!: (sent: boolean) => void;
  const onRespond = vi.fn(
    () =>
      new Promise<boolean>((done) => {
        resolve = done;
      }),
  );
  const view = mount([{ block: structuredClone(MARKETING_BRIEF), state: "open" }], onRespond);
  const use = within(tray()!).getByRole("button", { name: "Use brief" });
  use.focus();
  fireEvent.click(use);
  await flush(2);
  expect(document.activeElement).toBe(bar(/^Product brief v1, Sending…$/));
  // Sending is announced; the bars themselves stay quiet.
  expect(screen.getByRole("status").textContent).toBe("Product brief v1, Sending…");

  resolve(true);
  await flush(3);
  view.setProps({ docs: [{ block: structuredClone(MARKETING_BRIEF), state: "passed" }] });
  await flush(2);
  expect(tray()).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
});

test("a card remounted under the same id keeps its bar when the old one leaves", () => {
  let review!: MarketingReviewContextValue;
  function Probe() {
    review = useMarketingReview()!;
    return null;
  }
  renderWithProps(
    (props: { scope: string }) => (
      <MarketingReviewProvider scope={props.scope}>
        <Probe />
        <div class="chat-compose-dock">
          <MarketingTray />
        </div>
      </MarketingReviewProvider>
    ),
    { scope: "bot-one" },
  );
  const item = (title: string) => () => ({
    id: "brief:1",
    type: "brief" as const,
    title,
    version: 1,
    status: "review" as const,
    entering: false,
    open: () => {},
    retry: () => {},
  });
  const before = item("Product brief");
  const after = item("Product brief");
  // The stored copy's card mounts before the live copy's card is disposed.
  review.offer("brief:1", before);
  review.offer("brief:1", after);
  review.withdraw("brief:1", before);
  expect(bar(/^Product brief v1, Waiting for you, Review$/)).toBeTruthy();
  review.withdraw("brief:1", after);
  expect(tray()).toBeNull();
});

test("only a document that arrives live rises onto the composer", () => {
  const view = mount([{ block: structuredClone(MARKETING_BRIEF), state: "open" }]);
  const item = () => bar(/^Product brief/).closest(".marketing-tray-item");
  expect(item()?.hasAttribute("data-entering")).toBe(false);
  view.setProps({
    docs: [
      { block: structuredClone(MARKETING_BRIEF), state: "passed" },
      { block: structuredClone(MARKETING_DRAFTS), state: "open", entering: true },
    ],
  });
  expect(
    bar(/^Draft review v3/)
      .closest(".marketing-tray-item")
      ?.hasAttribute("data-entering"),
  ).toBe(true);
});

test("the bar carries the document's own decision when it needs no choices", async () => {
  const { onRespond } = mount([{ block: structuredClone(MARKETING_BRIEF), state: "open" }]);
  fireEvent.click(within(tray()!).getByRole("button", { name: "Use brief" }));
  await flush(3);
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(
    { blockId: MARKETING_BRIEF.id, version: MARKETING_BRIEF.version, action: "confirm" },
    expect.any(String),
  );
  // The same decision the pane would send, without opening it.
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("drafts keep only Review: the owner picks which ones to approve", () => {
  mount([{ block: structuredClone(MARKETING_DRAFTS), state: "open" }]);
  expect(bar(/^Draft review v3, Waiting for you, Review$/)).toBeTruthy();
  expect(within(tray()!).queryByRole("button", { name: /^Approve/ })).toBeNull();
  expect(
    within(tray()!)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([expect.stringContaining("Review"), ""]);
});

test("the bar authorizes a publish card and applies a fixes card without opening the pane", async () => {
  const { onRespond } = mount([
    { block: structuredClone(MARKETING_PUBLISH), state: "open" },
    { block: structuredClone(MARKETING_FIXES), state: "open" },
  ]);
  const region = within(tray()!);
  expect(
    region.getByRole("button", { name: /^Ready to publish v4, Waiting for you/ }),
  ).toBeTruthy();
  fireEvent.click(region.getByRole("button", { name: "Authorize 2" }));
  fireEvent.click(region.getByRole("button", { name: "Apply 2" }));
  await flush(3);
  expect(onRespond.mock.calls.map(([answer]) => answer)).toEqual([
    {
      blockId: "publish-card",
      version: 4,
      action: "authorize",
      selectedIds: ["x-post", "reddit-reply"],
      // The stored browser reply is the owner’s to post: it travels as a handoff.
      destinations: [{ id: "reddit-reply", destinationId: null }],
    },
    {
      blockId: "fixes-card",
      version: 1,
      action: "apply",
      selectedIds: ["pricing-title", "pricing-meta"],
    },
  ]);
});

test("the bar's count follows the items chosen in the pane", () => {
  mount([{ block: structuredClone(MARKETING_PUBLISH), state: "open" }]);
  fireEvent.click(bar(/^Ready to publish v4/));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("checkbox", { name: "Authorize Launch post" }),
  );
  expect(within(tray()!).getByRole("button", { name: "Authorize 1" })).toBeTruthy();
});

test("the bar's Apply count follows a fix unchecked under its page's search result", async () => {
  const { onRespond } = mount([{ block: structuredClone(MARKETING_FIXES), state: "open" }]);
  fireEvent.click(bar(/^Site fixes v1/));
  const page = within(
    within(screen.getByRole("dialog")).getByRole("region", { name: "example.com/pricing" }),
  );
  fireEvent.click(
    page.getByRole("checkbox", { name: "Apply Meta description on https://example.com/pricing" }),
  );
  fireEvent.click(within(tray()!).getByRole("button", { name: "Apply 1" }));
  await flush(3);
  expect(onRespond.mock.calls[0]?.[0]).toEqual({
    blockId: "fixes-card",
    version: 1,
    action: "apply",
    selectedIds: ["pricing-title"],
  });
});
