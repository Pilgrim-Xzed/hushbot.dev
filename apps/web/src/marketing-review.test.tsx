import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal, onCleanup } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import type { MarketingIdentity } from "./MarketingCard";
import type { MarketingReviewContextValue } from "./MarketingReview";
import { MarketingReviewProvider, useMarketingReview } from "./MarketingReview";
import styles from "./marketing-review.css?raw";
import { flush } from "./test-solid";

afterEach(() => vi.unstubAllGlobals());

function observeWidth() {
  let callback: ResizeObserverCallback = () => {};
  let target: Element | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(next: ResizeObserverCallback) {
        callback = next;
      }
      observe(node: Element) {
        target = node;
      }
      disconnect = disconnect;
    },
  );
  return {
    disconnect,
    resize(width: number) {
      callback([{ target, contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
    },
  };
}

function mountReview() {
  const [scope, setScope] = createSignal("bot-one");
  const [enabled, setEnabled] = createSignal(true);
  const onOpen = vi.fn();
  const contentCleanup = vi.fn();
  const chatCleanup = vi.fn();
  let review!: MarketingReviewContextValue;
  function ReviewContent(props: { id: string }) {
    const [value, setValue] = review.retain(props.id, () => createSignal(`${props.id} original`));
    onCleanup(contentCleanup);
    return (
      <div class="marketing-review-content">
        <label>
          Working copy
          <textarea value={value()} onInput={(event) => setValue(event.currentTarget.value)} />
        </label>
      </div>
    );
  }
  function Chat() {
    review = useMarketingReview()!;
    onCleanup(chatCleanup);
    return (
      <>
        <input aria-label="Message" />
        <button
          type="button"
          onClick={(event) =>
            review.open({
              id: "drafts",
              title: "Campaign drafts",
              trigger: event.currentTarget,
              content: () => <ReviewContent id="drafts" />,
            })
          }
        >
          Review drafts
        </button>
        <button
          type="button"
          onClick={(event) =>
            review.open({
              id: "brief",
              title: "Product brief",
              trigger: event.currentTarget,
              content: () => <ReviewContent id="brief" />,
            })
          }
        >
          Review brief
        </button>
        <button
          type="button"
          onClick={(event) =>
            review.open({
              id: "workflow",
              eyebrow: "Workflow",
              title: "Read acme.example",
              trigger: event.currentTarget,
              content: () => <ReviewContent id="workflow" />,
              size: "panel",
            })
          }
        >
          Open workflow
        </button>
      </>
    );
  }
  const view = render(() => (
    <MarketingReviewProvider scope={scope()} active={enabled()} onOpen={onOpen}>
      <Chat />
    </MarketingReviewProvider>
  ));
  return { ...view, review, setScope, setEnabled, onOpen, contentCleanup, chatCleanup };
}

test("compact review opens a labelled modal, focuses close, and restores its connected trigger", async () => {
  const view = mountReview();
  const trigger = screen.getByRole("button", { name: "Review drafts" });
  const composer = screen.getByRole("textbox", { name: "Message" });
  fireEvent.input(composer, { target: { value: "Unsent message" } });
  trigger.focus();
  fireEvent.click(trigger);

  const dialog = screen.getByRole("dialog", { name: "Campaign drafts" });
  expect(dialog.hasAttribute("open")).toBe(true);
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close review" }));
  expect(view.review.activeId()).toBe("drafts");
  expect(view.onOpen).toHaveBeenCalledOnce();

  fireEvent.click(within(dialog).getByRole("button", { name: "Close review" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await flush();
  expect(document.activeElement).toBe(trigger);
  expect(view.review.activeId()).toBeUndefined();
  expect(screen.getByRole("textbox", { name: "Message" })).toBe(composer);
  expect((composer as HTMLInputElement).value).toBe("Unsent message");
  expect(view.chatCleanup).not.toHaveBeenCalled();
  expect(view.contentCleanup).toHaveBeenCalledOnce();
});

test("native cancel closes compact review once without resurrecting it", async () => {
  mountReview();
  const trigger = screen.getByRole("button", { name: "Review drafts" });
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog");
  const cancel = new Event("cancel", { cancelable: true });
  dialog.dispatchEvent(cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  await flush();
  expect(document.activeElement).toBe(trigger);
  dialog.dispatchEvent(new Event("close"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the layout's own width controls a nonmodal sidebar, with Escape scoped to its content", async () => {
  const observer = observeWidth();
  const view = mountReview();
  observer.resize(900);
  const trigger = screen.getByRole("button", { name: "Review drafts" });
  fireEvent.click(trigger);
  const aside = screen.getByRole("complementary", { name: "Campaign drafts" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(view.container.querySelector(".marketing-review-layout")?.hasAttribute("data-split")).toBe(
    true,
  );
  expect(document.activeElement).toBe(within(aside).getByRole("button", { name: "Close review" }));

  const composer = screen.getByRole("textbox", { name: "Message" });
  composer.focus();
  fireEvent.keyDown(composer, { key: "Escape" });
  expect(screen.getByRole("complementary")).toBe(aside);
  fireEvent.keyDown(within(aside).getByRole("textbox"), { key: "Escape" });
  expect(screen.queryByRole("complementary")).toBeNull();
  await flush();
  expect(document.activeElement).toBe(trigger);
  view.unmount();
  expect(observer.disconnect).toHaveBeenCalledOnce();
});

test("working signals survive close, card switches, and compact-to-split remounts", async () => {
  const observer = observeWidth();
  const view = mountReview();
  const drafts = screen.getByRole("button", { name: "Review drafts" });
  const brief = screen.getByRole("button", { name: "Review brief" });
  fireEvent.click(drafts);
  const firstEditor = screen.getByRole("textbox", { name: "Working copy" });
  fireEvent.input(firstEditor, { target: { value: "Owner's working draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  await flush();
  fireEvent.click(drafts);
  const reopened = screen.getByRole("textbox", { name: "Working copy" }) as HTMLTextAreaElement;
  expect(reopened).not.toBe(firstEditor);
  expect(reopened.value).toBe("Owner's working draft");

  observer.resize(1100);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("complementary", { name: "Campaign drafts" })).toBeTruthy();
  expect((screen.getByRole("textbox", { name: "Working copy" }) as HTMLTextAreaElement).value).toBe(
    "Owner's working draft",
  );
  fireEvent.click(brief);
  expect(screen.getAllByRole("complementary")).toHaveLength(1);
  expect((screen.getByRole("textbox", { name: "Working copy" }) as HTMLTextAreaElement).value).toBe(
    "brief original",
  );
  view.review.close("drafts");
  expect(view.review.activeId()).toBe("brief");
  fireEvent.click(drafts);
  expect((screen.getByRole("textbox", { name: "Working copy" }) as HTMLTextAreaElement).value).toBe(
    "Owner's working draft",
  );
  expect(view.chatCleanup).not.toHaveBeenCalled();
});

test("changing bot scope closes review and clears retained working state", async () => {
  const view = mountReview();
  const trigger = screen.getByRole("button", { name: "Review drafts" });
  fireEvent.click(trigger);
  fireEvent.input(screen.getByRole("textbox", { name: "Working copy" }), {
    target: { value: "Previous bot's work" },
  });
  view.setScope("bot-two");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(view.review.activeId()).toBeUndefined();
  await flush();
  expect(document.activeElement).not.toBe(trigger);
  fireEvent.click(trigger);
  expect((screen.getByRole("textbox", { name: "Working copy" }) as HTMLTextAreaElement).value).toBe(
    "drafts original",
  );
});

test("closing then immediately opening another card leaves focus in the current review", async () => {
  const view = mountReview();
  fireEvent.click(screen.getByRole("button", { name: "Review drafts" }));
  view.review.close();
  fireEvent.click(screen.getByRole("button", { name: "Review brief" }));
  await flush();
  const dialog = screen.getByRole("dialog", { name: "Product brief" });
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close review" }));
  expect(view.review.activeId()).toBe("brief");
});

test.each([0, 1100])(
  "hiding the chat at width %s dismisses review without discarding working state or restoring focus",
  async (width) => {
    const observer = observeWidth();
    const view = mountReview();
    observer.resize(width);
    const trigger = screen.getByRole("button", { name: "Review drafts" });
    fireEvent.click(trigger);
    fireEvent.input(screen.getByRole("textbox", { name: "Working copy" }), {
      target: { value: "Unfinished changes" },
    });
    view.setEnabled(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(view.review.activeId()).toBeUndefined();
    await flush();
    expect(document.activeElement).not.toBe(trigger);
    fireEvent.click(trigger);
    expect(view.review.activeId()).toBeUndefined();
    view.setEnabled(true);
    expect(view.review.activeId()).toBeUndefined();
    fireEvent.click(trigger);
    expect(
      (screen.getByRole("textbox", { name: "Working copy" }) as HTMLTextAreaElement).value,
    ).toBe("Unfinished changes");
  },
);

test("onOpen can reveal the chat before the review is opened", () => {
  const view = mountReview();
  view.setEnabled(false);
  view.onOpen.mockImplementation(() => view.setEnabled(true));
  fireEvent.click(screen.getByRole("button", { name: "Review drafts" }));
  expect(screen.getByRole("dialog", { name: "Campaign drafts" })).toBeTruthy();
  expect(view.review.activeId()).toBe("drafts");
});

test("a pane names what it holds over its title, Review unless told, and its close button follows", async () => {
  const [title, setTitle] = createSignal("Reading acme.example");
  let review!: MarketingReviewContextValue;
  function Chat() {
    review = useMarketingReview()!;
    return (
      <>
        <button
          type="button"
          onClick={(event) =>
            review.open({
              id: "workflow:research",
              eyebrow: "Workflow",
              get title() {
                return title();
              },
              trigger: event.currentTarget,
              content: () => <p>Phases</p>,
              size: "panel",
            })
          }
        >
          Open workflow
        </button>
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
      </>
    );
  }
  render(() => (
    <MarketingReviewProvider scope="bot-one">
      <Chat />
    </MarketingReviewProvider>
  ));
  const trigger = screen.getByRole("button", { name: "Open workflow" });
  fireEvent.click(trigger);
  const pane = screen.getByRole("dialog", { name: "Reading acme.example" });
  expect(pane.querySelector(".marketing-review-eyebrow")?.textContent).toBe("Workflow");
  const close = within(pane).getByRole("button", { name: "Close workflow" });
  expect(document.activeElement).toBe(close);
  expect(within(pane).queryByRole("button", { name: "Close review" })).toBeNull();
  // A title read live follows the work it names.
  setTitle("Read acme.example");
  expect(screen.getByRole("dialog", { name: "Read acme.example" })).toBe(pane);
  fireEvent.click(close);
  await flush();
  expect(document.activeElement).toBe(trigger);

  fireEvent.click(screen.getByRole("button", { name: "Review brief" }));
  const brief = screen.getByRole("dialog", { name: "Product brief" });
  expect(brief.querySelector(".marketing-review-eyebrow")?.textContent).toBe("Review");
  expect(within(brief).getByRole("button", { name: "Close review" })).toBeTruthy();
});

test("a pane that opens on its own does so beside a visible chat only, once per id, never over another, and never takes focus", async () => {
  const observer = observeWidth();
  const view = mountReview();
  const composer = screen.getByRole("textbox", { name: "Message" });
  const trigger = screen.getByRole("button", { name: "Review drafts" });
  const auto = (id: string) =>
    view.review.open({
      id,
      eyebrow: "Workflow",
      title: `Workflow ${id}`,
      trigger,
      content: () => <p>Phases</p>,
      auto: true,
      size: "panel",
    });

  // Narrow, it would be a modal over the chat: nothing opens, and that was its one try.
  auto("narrow");
  expect(view.review.activeId()).toBeUndefined();
  observer.resize(1100);
  auto("narrow");
  expect(view.review.activeId()).toBeUndefined();

  // A hidden chat stays as it is: the computer the owner is watching is not closed for it.
  view.setEnabled(false);
  auto("hidden");
  expect(view.review.activeId()).toBeUndefined();
  expect(view.onOpen).not.toHaveBeenCalled();
  view.setEnabled(true);

  composer.focus();
  auto("first");
  const pane = screen.getByRole("complementary", { name: "Workflow first" });
  expect(document.activeElement).toBe(composer);
  expect(view.onOpen).not.toHaveBeenCalled();
  // Another that opens on its own leaves it be.
  auto("second");
  expect(view.review.activeId()).toBe("first");

  fireEvent.click(within(pane).getByRole("button", { name: "Close workflow" }));
  await flush();
  auto("first");
  expect(view.review.activeId()).toBeUndefined();

  // A review the owner opened is never replaced, and opening one by hand still focuses its close.
  fireEvent.click(trigger);
  expect(document.activeElement).toBe(
    within(screen.getByRole("complementary")).getByRole("button", { name: "Close review" }),
  );
  auto("third");
  expect(view.review.activeId()).toBe("drafts");

  // Each conversation keeps its own tries.
  view.setScope("bot-two");
  auto("first");
  expect(view.review.activeId()).toBe("first");
  view.setScope("bot-one");
  auto("first");
  expect(view.review.activeId()).toBeUndefined();
});

test("a pane that opened on its own goes quietly when the layout narrows under it, unless the owner is in it", () => {
  const observer = observeWidth();
  const view = mountReview();
  observer.resize(1100);
  const composer = screen.getByRole("textbox", { name: "Message" });
  const trigger = screen.getByRole("button", { name: "Review drafts" });
  const auto = (id: string) =>
    view.review.open({
      id,
      eyebrow: "Workflow",
      title: `Workflow ${id}`,
      trigger,
      content: () => <button type="button">Site</button>,
      auto: true,
      size: "panel",
    });

  composer.focus();
  auto("first");
  expect(screen.getByRole("complementary")).toBeTruthy();
  observer.resize(800);
  // A manual panel would still fit, but automatic work leaves the conversation room.
  // No modal over the owner's typing, and focus stays where it was.
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(view.review.activeId()).toBeUndefined();
  expect(document.activeElement).toBe(composer);
  // It had its one chance.
  observer.resize(1100);
  auto("first");
  expect(view.review.activeId()).toBeUndefined();

  // The owner is reading it: it stays, as a dialog now.
  auto("second");
  within(screen.getByRole("complementary")).getByRole("button", { name: "Site" }).focus();
  observer.resize(600);
  expect(screen.getByRole("dialog", { name: "Workflow second" })).toBeTruthy();
  expect(view.review.activeId()).toBe("second");
});

const layout = () => document.querySelector<HTMLElement>(".marketing-review-layout") as HTMLElement;

test("a document opens beside the chat as a Spaces page does, its bar naming it over the reading column", () => {
  const observer = observeWidth();
  mountReview();
  observer.resize(1100);
  fireEvent.click(screen.getByRole("button", { name: "Review drafts" }));
  const pane = screen.getByRole("complementary", { name: "Campaign drafts" });
  expect(layout().hasAttribute("data-split")).toBe(true);
  expect(layout().dataset.size).toBe("document");
  expect(pane.dataset.size).toBe("document");
  // Spaces' own proportions: the chat keeps 320px, the page 440px, and the rest splits.
  expect(styles).toMatch(
    /\.marketing-review-layout\[data-split\]\[data-size="document"\]:not\(\[data-expanded\]\) \{\s*grid-template-columns: minmax\(320px, 1fr\) minmax\(440px, 1\.08fr\);/,
  );
  // A slim bar: what it holds, then its title, then expand and close.
  const bar = pane.querySelector(".marketing-review-bar") as HTMLElement;
  expect(bar.querySelector(".marketing-review-eyebrow")?.textContent).toBe("Review");
  expect(within(bar).getByRole("heading", { level: 2, name: "Campaign drafts" })).toBeTruthy();
  expect(
    within(bar)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Expand document", "Close review"]);
  expect(bar.parentElement?.classList.contains("marketing-review-body")).toBe(true);
  // Paper, a hairline, and the document in the workspace column, as a Spaces page.
  expect(styles).toMatch(
    /\.marketing-review-pane\[data-size="document"\] \{[^}]*--review-column: min\(100% - 2 \* var\(--review-gutter\), var\(--workspace-column\)\);[^}]*background: var\(--paper\);/,
  );
  expect(styles).toMatch(
    /\.marketing-review-bar \{[^}]*position: sticky;[^}]*min-block-size: 34px;/,
  );
  expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b/i);
});

test("expanding a document hides the chat and keeps focus on the toggle; it ends with the pane, and Escape still closes", async () => {
  const observer = observeWidth();
  mountReview();
  observer.resize(1100);
  const drafts = screen.getByRole("button", { name: "Review drafts" });
  fireEvent.click(drafts);
  const toggle = screen.getByRole("button", { name: "Expand document" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  toggle.focus();
  fireEvent.click(toggle);
  expect(layout().hasAttribute("data-expanded")).toBe(true);
  expect(toggle.getAttribute("aria-label")).toBe("Collapse document");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(toggle);
  // Hidden, the chat leaves the tab order and the accessibility tree; the document takes the stage.
  const chat = layout().querySelector(".marketing-chat-column") as HTMLElement;
  expect(chat.hasAttribute("inert")).toBe(true);
  expect(styles).toMatch(
    /\.marketing-review-layout\[data-expanded\] \{\s*grid-template-columns: 0 minmax\(0, 1fr\);/,
  );
  fireEvent.click(toggle);
  expect(layout().hasAttribute("data-expanded")).toBe(false);
  expect(layout().hasAttribute("data-split")).toBe(true);
  expect(chat.hasAttribute("inert")).toBe(false);
  expect(toggle.getAttribute("aria-label")).toBe("Expand document");
  expect(document.activeElement).toBe(toggle);

  // Closing ends it: the document reopens beside the chat.
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  expect(layout().hasAttribute("data-expanded")).toBe(false);
  await flush();
  fireEvent.click(drafts);
  expect(layout().hasAttribute("data-expanded")).toBe(false);
  expect(screen.getByRole("button", { name: "Expand document" }).getAttribute("aria-pressed")).toBe(
    "false",
  );

  // So does another document taking its place.
  fireEvent.click(screen.getByRole("button", { name: "Expand document" }));
  fireEvent.click(screen.getByRole("button", { name: "Review brief" }));
  expect(screen.getByRole("complementary", { name: "Product brief" })).toBeTruthy();
  expect(layout().hasAttribute("data-expanded")).toBe(false);

  // Expanded, Escape still closes, and focus goes back to the chat it came from.
  const expand = screen.getByRole("button", { name: "Expand document" });
  fireEvent.click(expand);
  fireEvent.keyDown(expand, { key: "Escape" });
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(layout().hasAttribute("data-expanded")).toBe(false);
  await flush();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Review brief" }));
});

test("an expanded document keeps the chat where the owner left it, and its close button hands the chat back", async () => {
  const observer = observeWidth();
  mountReview();
  observer.resize(1100);
  const brief = screen.getByRole("button", { name: "Review brief" });
  fireEvent.click(brief);
  fireEvent.click(screen.getByRole("button", { name: "Expand document" }));
  const chat = layout().querySelector(".marketing-chat-column") as HTMLElement;
  expect(chat.hasAttribute("inert")).toBe(true);
  // Unrendered, not removed: display: none would drop the transcript's scroll,
  // and the thread would come back pinned to its latest message.
  expect(styles).toMatch(
    /\.marketing-review-layout\[data-expanded\] > \.marketing-chat-column \{\s*content-visibility: hidden;\s*\}/,
  );
  expect(styles).not.toMatch(/\.marketing-chat-column \{[^}]*display: none/);

  fireEvent.click(screen.getByRole("button", { name: "Close review" }));
  expect(chat.hasAttribute("inert")).toBe(false);
  expect(layout().hasAttribute("data-expanded")).toBe(false);
  await flush();
  expect(document.activeElement).toBe(brief);
});

test("keyboard focus in a document scrolls clear of its sticky bar and pinned actions", () => {
  expect(styles).toMatch(
    /\.marketing-review-pane\[data-size="document"\] \.marketing-review-body \{\s*scroll-padding-block: 56px 88px;/,
  );
});

test("a panel keeps today's sidebar and header, with nothing to expand", () => {
  const observer = observeWidth();
  mountReview();
  observer.resize(1100);
  fireEvent.click(screen.getByRole("button", { name: "Open workflow" }));
  const pane = screen.getByRole("complementary", { name: "Read acme.example" });
  expect(layout().hasAttribute("data-split")).toBe(true);
  expect(layout().dataset.size).toBe("panel");
  expect(pane.dataset.size).toBe("panel");
  expect(
    pane.querySelector(".marketing-review-header .marketing-review-eyebrow")?.textContent,
  ).toBe("Workflow");
  expect(pane.querySelector(".marketing-review-bar")).toBeNull();
  expect(within(pane).queryByRole("button", { name: /document$/ })).toBeNull();
  expect(styles).toMatch(
    /\.marketing-review-layout\[data-split\]\[data-size="panel"\] \{\s*grid-template-columns: minmax\(0, 1fr\) min\(40%, 440px\);/,
  );
});

test("documents and panels split from 780px of layout; narrower, both open as a dialog", async () => {
  const observer = observeWidth();
  mountReview();
  const close = async () => {
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await flush();
  };
  observer.resize(800);
  fireEvent.click(screen.getByRole("button", { name: "Review drafts" }));
  expect(screen.getByRole("complementary", { name: "Campaign drafts" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  await close();
  fireEvent.click(screen.getByRole("button", { name: "Open workflow" }));
  expect(screen.getByRole("complementary", { name: "Read acme.example" })).toBeTruthy();
  expect(layout().hasAttribute("data-split")).toBe(true);
  await close();

  observer.resize(700);
  for (const [name, title] of [
    ["Review drafts", "Campaign drafts"],
    ["Open workflow", "Read acme.example"],
  ] as const) {
    fireEvent.click(screen.getByRole("button", { name }));
    const dialog = screen.getByRole("dialog", { name: title });
    expect(screen.queryByRole("complementary")).toBeNull();
    // A dialog has no stage to expand over.
    expect(within(dialog).queryByRole("button", { name: "Expand document" })).toBeNull();
    await close();
  }

  // An open document follows the layout across the threshold.
  observer.resize(800);
  fireEvent.click(screen.getByRole("button", { name: "Review drafts" }));
  expect(screen.getByRole("complementary")).toBeTruthy();
  observer.resize(779);
  expect(screen.getByRole("dialog", { name: "Campaign drafts" })).toBeTruthy();
  observer.resize(780);
  expect(screen.getByRole("complementary", { name: "Campaign drafts" })).toBeTruthy();
});

test("the review names its bot and the conversation's brand, and documents follow only a real change", () => {
  const [scope, setScope] = createSignal("bot-one");
  const [identity, setIdentity] = createSignal<MarketingIdentity | undefined>({
    product: "Morrow",
    siteUrl: "https://example.com/",
  });
  let review!: MarketingReviewContextValue;
  function Probe() {
    review = useMarketingReview()!;
    return null;
  }
  render(() => (
    <MarketingReviewProvider scope={scope()} identity={identity()}>
      <Probe />
    </MarketingReviewProvider>
  ));
  // The site icon route is asked under the conversation's bot.
  expect(review.botId()).toBe("bot-one");
  setScope("bot-two");
  expect(review.botId()).toBe("bot-two");
  const first = review.identity();
  expect(first).toEqual({ product: "Morrow", siteUrl: "https://example.com/" });
  // The conversation streams on; an equal identity is the same one to its documents.
  setIdentity({ product: "Morrow", siteUrl: "https://example.com/" });
  expect(review.identity()).toBe(first);
  setIdentity({ product: "Morrow Teams", siteUrl: "https://example.com/" });
  expect(review.identity().product).toBe("Morrow Teams");
  // A conversation that names neither has an empty identity, never a missing one.
  setIdentity(undefined);
  expect(review.identity()).toEqual({});
});
