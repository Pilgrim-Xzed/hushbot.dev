import type { MarketingItem } from "@hush/contracts";
import { splitXThread } from "@hush/contracts";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import type { FeedPostProps } from "./FeedPost";
import { FeedPost } from "./FeedPost";
import { goesOutIn } from "./lib/autopilot";
import { clockLabel } from "./lib/feed";
import type { ItemActions } from "./lib/item-actions";
import { QUEUED_ARTICLE, QUEUED_X } from "./test-autopilot";
import {
  DESTINATIONS,
  FEED_BRAND,
  PROPOSED_ARTICLE,
  PROPOSED_LINKEDIN,
  PROPOSED_X,
  WAITING_REDDIT_COMMENT,
  WAITING_REDDIT_POST,
} from "./test-marketing";

const NOW = new Date("2026-10-12T08:00:00.000Z");

afterEach(() => {
  vi.unstubAllGlobals();
});

/** How the row's actions stand in a test: busy, failed or noted, and what Save resolves to. */
type RowState = {
  busy?: boolean;
  failure?: string;
  notice?: string;
  edit?: (item: MarketingItem, body: string) => Promise<boolean>;
};

function renderPost(
  item: MarketingItem,
  overrides: Partial<Omit<FeedPostProps, "actions">> & RowState = {},
) {
  const { busy = false, failure = null, notice = null, edit, ...rest } = overrides;
  const actions = {
    busy: vi.fn(() => busy),
    failure: vi.fn(() => failure),
    notice: vi.fn(() => notice),
    toast: () => null,
    showToast: vi.fn(),
    approve: vi.fn(async (_item: MarketingItem) => true),
    edit: vi.fn(edit ?? (async (_item: MarketingItem, _body: string) => true)),
    markPosted: vi.fn(async (_item: MarketingItem, _url: string) => true),
    dismiss: vi.fn(async (_item: MarketingItem) => true),
    retry: vi.fn(async (_item: MarketingItem) => true),
    stop: vi.fn(async (_item: MarketingItem) => true),
    postNow: vi.fn(async (_item: MarketingItem) => true),
    takeDown: vi.fn(async (_item: MarketingItem) => true),
    act: vi.fn(async (_id: string, _run: () => Promise<void>) => true),
    reloaded: vi.fn(),
  } satisfies ItemActions;
  const onOpenPage = vi.fn();
  // Merged here: Solid's own merge would let an explicit undefined fall back to the handler.
  const props: FeedPostProps = {
    item,
    botId: "test-cmo",
    brand: FEED_BRAND,
    destinations: DESTINATIONS,
    timeZone: "UTC",
    now: NOW,
    actions,
    onOpenPage,
    ...rest,
  };
  render(() => (
    <ul>
      <FeedPost {...props} />
    </ul>
  ));
  return { actions, onOpenPage, row: within(screen.getByRole("listitem", { name: item.title })) };
}

const xPost = (body: string): MarketingItem => ({ ...PROPOSED_X, body });

test("an X proposal shows the thread as X splits it, with a meter per post, and posts in one tap", () => {
  const { row, actions } = renderPost(PROPOSED_X);
  const parts = splitXThread(PROPOSED_X.body);
  expect(parts.length).toBeGreaterThan(1);
  const figure = within(
    row.getByRole("figure", { name: `X thread preview, ${parts.length} posts` }),
  );
  // The author is the product with the site's icon; the handle comes from the name.
  expect(figure.getAllByText("Example Co")[0]?.className).toBe("post-name");
  expect(figure.getAllByText("@exampleco · now")).toHaveLength(parts.length);
  expect(document.querySelector(".post-avatar img")?.getAttribute("src")).toBe(
    "/site-icon/test-cmo/example.com",
  );
  expect(row.getByRole("meter", { name: /^Post 1: \d+ of 280 characters$/ })).toBeTruthy();
  expect(row.getByRole("meter", { name: /^Post 2: \d+ of 280 characters$/ })).toBeTruthy();
  // One link part costs 20 cents, each other part 1.5: rounded up to the cent.
  expect(row.getByText("To X · About $0.23")).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Post" }));
  expect(actions.approve).toHaveBeenCalledExactlyOnceWith(PROPOSED_X);
  expect(row.getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(row.getByRole("button", { name: "Not now" })).toBeTruthy();
  // One tap sends it: no copy, no receipt field.
  expect(row.queryByRole("button", { name: "I posted it" })).toBeNull();
  expect(row.queryByRole("link")).toBeNull();
});

test("a short X post costs about two cents and names its own title", () => {
  const { row } = renderPost(xPost("One page per launch. That is the whole trick."));
  expect(row.getByRole("figure", { name: "X post preview" })).toBeTruthy();
  expect(row.getByRole("heading", { level: 5, name: "Why one brief" })).toBeTruthy();
  expect(row.getByText("To X · About $0.02")).toBeTruthy();
});

test("a proposal with a time says when it goes out, on the app's clock: Post at 10:30 AM", () => {
  const at = "2026-10-12T10:30:00.000Z";
  const { row } = renderPost({ ...PROPOSED_X, scheduledFor: at });
  const when = clockLabel(at, { timeZone: "UTC", now: NOW });
  // Today: the time alone, 12-hour, as every other time in the app reads.
  expect(when).toMatch(/^10:30\s(AM|am)$/);
  expect(row.getByRole("button", { name: `Post at ${when}` })).toBeTruthy();
});

test("a proposal for another day names its date", () => {
  const at = "2026-10-13T09:05:00.000Z";
  const { row } = renderPost({ ...PROPOSED_X, scheduledFor: at });
  const when = clockLabel(at, { timeZone: "UTC", now: NOW });
  expect(when).toMatch(/13/);
  expect(when).toMatch(/9:05\s(AM|am)$/);
  expect(row.getByRole("button", { name: `Post at ${when}` })).toBeTruthy();
});

test("a time already past reads as a plain Post", () => {
  const { row } = renderPost({ ...PROPOSED_X, scheduledFor: "2026-10-12T07:30:00.000Z" });
  expect(row.getByRole("button", { name: "Post" })).toBeTruthy();
});

test("LinkedIn folds at see more and goes to LinkedIn", () => {
  const { row } = renderPost(PROPOSED_LINKEDIN);
  const figure = within(row.getByRole("figure", { name: "LinkedIn post preview" }));
  expect(figure.getByRole("button", { name: "see more" })).toBeTruthy();
  expect(row.getByText("To LinkedIn")).toBeTruthy();
  expect(row.getByRole("button", { name: "Post" })).toBeTruthy();
});

test("an article publishes to its blog, and its page opens to edit", () => {
  const { row, onOpenPage, actions } = renderPost(PROPOSED_ARTICLE);
  const figure = within(row.getByRole("figure", { name: "Article preview" }));
  expect(figure.getByRole("figure", { name: /^Search result preview/ })).toBeTruthy();
  // The preview prints the title itself.
  expect(row.queryByRole("heading", { level: 5 })).toBeNull();
  expect(row.getByText("To Morrow blog")).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Edit page" }));
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith("page-article");
  expect(row.queryByRole("button", { name: "Edit" })).toBeNull();
  fireEvent.click(row.getByRole("button", { name: "Publish" }));
  expect(actions.approve).toHaveBeenCalledExactlyOnceWith(PROPOSED_ARTICLE);
});

test("a page-bound article has no Edit where pages cannot open", () => {
  const { row } = renderPost(PROPOSED_ARTICLE, { onOpenPage: undefined });
  expect(row.queryByRole("button", { name: /^Edit/ })).toBeNull();
  expect(row.getByRole("button", { name: "Publish" })).toBeTruthy();
});

test("a Reddit post shows its community and rule, copies first, then opens its submit page", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const { row, actions } = renderPost(WAITING_REDDIT_POST);
  const figure = within(row.getByRole("figure", { name: "Reddit post preview in r/SaaS" }));
  expect(figure.getByText(WAITING_REDDIT_POST.rule!)).toBeTruthy();
  expect(figure.getByText("Rule checked")).toBeTruthy();
  // The owner posts it: no Post, no cost line.
  expect(row.queryByRole("button", { name: "Post" })).toBeNull();
  expect(row.queryByText(/^To /)).toBeNull();
  const open = row.getByRole("link", { name: "Open r/SaaS" });
  expect(open.getAttribute("href")).toBe("https://www.reddit.com/r/SaaS/submit");
  expect(open.getAttribute("target")).toBe("_blank");
  open.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(open);
  await waitFor(() => expect(actions.showToast).toHaveBeenCalledWith("Copied. Paste it there."));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(WAITING_REDDIT_POST.body);
  expect(row.getByRole("button", { name: `Copy ${WAITING_REDDIT_POST.title}` })).toBeTruthy();
  expect(row.getByRole("button", { name: "Not now" })).toBeTruthy();
});

test("a Reddit comment previews as a comment in its thread, opens that thread, and says it is one", () => {
  const { row } = renderPost(WAITING_REDDIT_COMMENT);
  const figure = row.getByRole("figure", { name: "Reddit comment preview in r/startups" });
  expect(figure.querySelector(".post-reddit-context > span:last-child")?.textContent).toBe(
    "Replying in r/startups",
  );
  // A comment has no title on Reddit: no title in the preview and no title meter.
  expect(within(figure).queryByRole("heading")).toBeNull();
  expect(row.queryByRole("meter", { name: /^Title/ })).toBeNull();
  expect(within(figure).getByText("u/exampleco").className).toBe("post-name");
  expect(within(figure).getByText(WAITING_REDDIT_COMMENT.rule!)).toBeTruthy();
  expect(within(figure).getByText("Rule checked")).toBeTruthy();
  // The row names it for the owner instead, with its kind.
  expect(row.getByRole("heading", { level: 5, name: WAITING_REDDIT_COMMENT.title })).toBeTruthy();
  expect(row.getByText("Comment")).toBeTruthy();
  expect(row.getByRole("link", { name: "Open thread" }).getAttribute("href")).toBe(
    "https://www.reddit.com/comments/abc123",
  );
});

test("an item that names the thread it answers previews as a comment, whatever its kind", () => {
  const { row } = renderPost({ ...WAITING_REDDIT_COMMENT, kind: "post" });
  expect(row.getByRole("figure", { name: "Reddit comment preview in r/startups" })).toBeTruthy();
});

test("an X post nobody connected opens X's composer with the first post filled in", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const { row, actions } = renderPost({
    ...PROPOSED_X,
    status: "waiting",
    path: "handoff",
    destinationId: undefined,
  });
  const open = row.getByRole("link", { name: "Open X" });
  const url = new URL(open.getAttribute("href") ?? "");
  expect(`${url.origin}${url.pathname}`).toBe("https://x.com/intent/post");
  const parts = splitXThread(PROPOSED_X.body);
  expect(url.searchParams.get("text")).toBe(parts[0]);
  expect(row.getByRole("button", { name: "I posted it" })).toBeTruthy();
  // The composer holds post 1: the clipboard gets the rest of the thread, not post 1 again.
  open.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(open);
  await waitFor(() => expect(actions.showToast).toHaveBeenCalledWith("Copied. Paste it there."));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(parts.slice(1).join("\n\n"));
});

test("a single X post opens written in: nothing to paste, so nothing is copied or said", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const { row, actions } = renderPost({
    ...xPost("One page per launch."),
    status: "waiting",
    path: "handoff",
    destinationId: undefined,
  });
  const open = row.getByRole("link", { name: "Open X" });
  expect(new URL(open.getAttribute("href") ?? "").searchParams.get("text")).toBe(
    "One page per launch.",
  );
  open.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(open);
  await Promise.resolve();
  expect(writeText).not.toHaveBeenCalled();
  expect(actions.showToast).not.toHaveBeenCalled();
});

test("a waiting handoff row offers the bot computer when the Feed can open it", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const onOpenPost = vi.fn(async (_item: MarketingItem) => {});
  const { row, actions } = renderPost(WAITING_REDDIT_POST, { onOpenPost });
  // The owner-device link stays beside the new button.
  expect(row.getByRole("link", { name: "Open r/SaaS" })).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Open on the bot computer" }));
  // The text goes to the clipboard first, then the row's action runs the opener.
  expect(writeText).toHaveBeenCalledExactlyOnceWith(WAITING_REDDIT_POST.body);
  expect(actions.act).toHaveBeenCalledExactlyOnceWith(
    WAITING_REDDIT_POST.id,
    expect.any(Function),
    "computer",
  );
  expect(onOpenPost).not.toHaveBeenCalled();
  await actions.act.mock.calls[0]![1]();
  expect(onOpenPost).toHaveBeenCalledExactlyOnceWith(WAITING_REDDIT_POST);
  await waitFor(() => expect(actions.showToast).toHaveBeenCalledWith("Copied. Paste it there."));
});

test("without an opener, or on a proposal, the row keeps the owner-device link only", () => {
  const { row: handoff } = renderPost(WAITING_REDDIT_POST);
  expect(handoff.queryByRole("button", { name: "Open on the bot computer" })).toBeNull();
  expect(handoff.getByRole("link", { name: "Open r/SaaS" })).toBeTruthy();
  const { row: proposal } = renderPost(
    { ...PROPOSED_X, destinationId: undefined },
    { onOpenPost: vi.fn(async (_item: MarketingItem) => {}) },
  );
  expect(proposal.queryByRole("button", { name: "Open on the bot computer" })).toBeNull();
  expect(proposal.getByRole("link", { name: "Open X" })).toBeTruthy();
});

test("I posted it reveals the link field; Save sends the trimmed link", () => {
  const { row, actions } = renderPost(WAITING_REDDIT_POST);
  const toggle = row.getByRole("button", { name: "I posted it" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  // It names the field it controls only while the field is there.
  expect(toggle.hasAttribute("aria-controls")).toBe(false);
  expect(row.queryByRole("textbox")).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const field = row.getByRole("textbox", { name: `Link to ${WAITING_REDDIT_POST.title}` });
  expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")).toBe(
    field.closest("form"),
  );
  expect(field.getAttribute("placeholder")).toBe("Paste the post's link");
  const save = row.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);
  fireEvent.input(field, {
    target: { value: "  https://www.reddit.com/r/SaaS/comments/xyz789/  " },
  });
  fireEvent.click(save);
  expect(actions.markPosted).toHaveBeenCalledExactlyOnceWith(
    WAITING_REDDIT_POST,
    "https://www.reddit.com/r/SaaS/comments/xyz789/",
  );
});

test("Edit opens the text under a live preview: meters and cost follow the typing, Save sends it", async () => {
  const short = xPost("One page per launch.");
  const { row, actions } = renderPost(short);
  fireEvent.click(row.getByRole("button", { name: "Edit" }));
  const box = row.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit post" });
  expect(box.value).toBe("One page per launch.");
  // Nothing to save until it changes.
  const save = row.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);
  expect(row.queryByRole("button", { name: "Post" })).toBeNull();

  fireEvent.input(box, {
    target: { value: "One page per launch. Read it: https://example.com/brief " },
  });
  const figure = within(row.getByRole("figure", { name: "X post preview" }));
  expect(figure.getByText(/One page per launch\. Read it:/)).toBeTruthy();
  expect(row.getByRole("meter", { name: "Post: 53 of 280 characters" })).toBeTruthy();
  // A link makes the post cost more, as X prices it.
  expect(row.getByText("To X · About $0.20")).toBeTruthy();
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  expect(actions.edit).toHaveBeenCalledExactlyOnceWith(
    short,
    "One page per launch. Read it: https://example.com/brief",
  );
  await waitFor(() => expect(row.queryByRole("textbox", { name: "Edit post" })).toBeNull());
  expect(row.getByRole("button", { name: "Post" })).toBeTruthy();
});

test("an edit the server refused keeps the editor open; Cancel puts the post back", async () => {
  const { row, actions } = renderPost(xPost("One page per launch."), {
    edit: async () => false,
  });
  fireEvent.click(row.getByRole("button", { name: "Edit" }));
  const box = row.getByRole("textbox", { name: "Edit post" });
  fireEvent.input(box, { target: { value: "Two pages per launch." } });
  fireEvent.click(row.getByRole("button", { name: "Save" }));
  await Promise.resolve();
  expect(row.getByRole("textbox", { name: "Edit post" })).toBeTruthy();
  fireEvent.click(row.getByRole("button", { name: "Cancel" }));
  expect(row.queryByRole("textbox")).toBeNull();
  expect(row.getByText("One page per launch.")).toBeTruthy();
  expect(actions.edit).not.toHaveBeenCalledWith(expect.anything(), "One page per launch.");
});

test("an X edit past six posts cannot be saved and says why", () => {
  const { row } = renderPost(xPost("One page per launch."));
  fireEvent.click(row.getByRole("button", { name: "Edit" }));
  const paragraph = "A".repeat(270);
  fireEvent.input(row.getByRole("textbox", { name: "Edit post" }), {
    target: { value: Array.from({ length: 7 }, () => paragraph).join("\n\n") },
  });
  expect(row.getByText("Too long for X: keep it to 6 posts.")).toBeTruthy();
  expect(row.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
});

test("a row shows its failure and its notice, and is disabled while busy", () => {
  const { row } = renderPost(PROPOSED_X, {
    busy: true,
    failure: "That item can’t change that way.",
    notice: "X isn’t connected. Post it yourself.",
  });
  expect(row.getByRole("alert").textContent).toBe("That item can’t change that way.");
  expect(row.getByText("X isn’t connected. Post it yourself.")).toBeTruthy();
  expect(row.getByRole<HTMLButtonElement>("button", { name: "Post" }).disabled).toBe(true);
  expect(row.getByRole<HTMLButtonElement>("button", { name: "Not now" }).disabled).toBe(true);
});

test("copy no network shows reads as plain text, folded when long", () => {
  const fix: MarketingItem = {
    ...WAITING_REDDIT_POST,
    id: "item-fix",
    kind: "fix",
    channel: "site",
    community: undefined,
    rule: undefined,
    title: "Title on /pricing",
    body: `title on https://example.com/pricing: ${"Plans ".repeat(60)}`,
  };
  const { row } = renderPost(fix);
  expect(row.queryByRole("figure")).toBeNull();
  const text = document.querySelector(".feed-post-text");
  expect(text?.hasAttribute("data-folded")).toBe(true);
  fireEvent.click(row.getByRole("button", { name: "More" }));
  expect(text?.hasAttribute("data-folded")).toBe(false);
});

test("hostile copy renders as text", () => {
  const { row } = renderPost(xPost('<img src=x onerror="alert(1)"> plain'));
  expect(row.getByText(/<img src=x onerror="alert\(1\)"> plain/)).toBeTruthy();
  expect(document.querySelector("img[onerror]")).toBeNull();
});

test("closing the editor puts focus back on Edit, after Cancel and after Save", async () => {
  const { row } = renderPost(xPost("One page per launch."));
  fireEvent.click(row.getByRole("button", { name: "Edit" }));
  await Promise.resolve();
  expect(document.activeElement).toBe(row.getByRole("textbox", { name: "Edit post" }));
  fireEvent.click(row.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(row.getByRole("button", { name: "Edit" }));

  fireEvent.click(row.getByRole("button", { name: "Edit" }));
  fireEvent.input(row.getByRole("textbox", { name: "Edit post" }), {
    target: { value: "Two pages per launch." },
  });
  fireEvent.click(row.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(row.queryByRole("textbox", { name: "Edit post" })).toBeNull());
  expect(document.activeElement).toBe(row.getByRole("button", { name: "Edit" }));
});

test("Not now and every other action go to the row's actions with the item", () => {
  const { row, actions } = renderPost(PROPOSED_LINKEDIN);
  fireEvent.click(row.getByRole("button", { name: "Not now" }));
  expect(actions.dismiss).toHaveBeenCalledExactlyOnceWith(PROPOSED_LINKEDIN);
  expect(actions.busy).toHaveBeenCalledWith(PROPOSED_LINKEDIN.id);
  expect(actions.failure).toHaveBeenCalledWith(PROPOSED_LINKEDIN.id);
  expect(actions.notice).toHaveBeenCalledWith(PROPOSED_LINKEDIN.id);
});

test("a preview handed in stands in for the item's own, with the row's actions kept", () => {
  const { row } = renderPost(PROPOSED_X, {
    preview: <p data-testid="handed-in">Search result preview</p>,
  });
  expect(row.getByTestId("handed-in").textContent).toBe("Search result preview");
  expect(row.queryByRole("figure")).toBeNull();
  expect(row.getByRole("button", { name: "Post" })).toBeTruthy();
  expect(row.getByRole("button", { name: "Edit" })).toBeTruthy();
});

/* Autopilot: why a post waits, and what the owner can do while one waits out its hold. */

test("a held proposal carries its chip; a plain one, or a code this web doesn't know, none", () => {
  const chips: [string, string][] = [
    ["first_post", "First post"],
    ["sensitive", "Sensitive"],
    ["check", "Check this"],
    ["budget", "Over the fee limit"],
    ["paused", "Autopilot paused"],
    ["missed", "Missed its time"],
    ["stopped", "You stopped it"],
  ];
  for (const [needs, label] of chips) {
    const { row } = renderPost({
      ...PROPOSED_X,
      id: `item-${needs}`,
      title: `Held ${needs}`,
      needs,
    });
    const chip = row.getByText(label);
    expect(chip.classList.contains("marketing-badge")).toBe(true);
    expect(chip.getAttribute("data-need")).toBe(needs);
    // The actions stay as for any proposal: Post, Edit, Not now.
    expect(row.getByRole("button", { name: "Post" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Not now" })).toBeTruthy();
  }
  const { row: plain } = renderPost({ ...PROPOSED_X, id: "item-plain", title: "Plain" });
  expect(plain.queryByText(/First post|Sensitive|Check this/)).toBeNull();
  for (const needs of ["no_mandate", "by_hand", "brand_new_code"]) {
    const { row } = renderPost({
      ...PROPOSED_X,
      id: `item-${needs}`,
      title: `Odd ${needs}`,
      needs,
    });
    expect(
      row.getByRole("button", { name: "Post" }).closest("li")?.querySelector(".feed-post-chip"),
    ).toBeNull();
  }
});

test("an autopilot post in Going out says when it goes and how long, with Stop, Edit and Post now", () => {
  const { row, actions } = renderPost(QUEUED_X);
  const when = clockLabel(QUEUED_X.scheduledFor!, { timeZone: "UTC", now: NOW });
  expect(
    row.getByText(`Goes out ${when} · ${goesOutIn(QUEUED_X.scheduledFor!, NOW)}`),
  ).toBeTruthy();
  expect(row.getByText(`Goes out ${when} · in 6 h 30 m`)).toBeTruthy();
  // The post as it will look.
  expect(row.getByRole("figure", { name: "X post preview" })).toBeTruthy();
  const names = row
    .getAllByRole("button")
    .filter((button) => button.closest(".feed-post-actions"))
    .map((button) => button.textContent);
  expect(names).toEqual(["Stop", "Edit", "Post now"]);
  expect(row.queryByRole("button", { name: "Not now" })).toBeNull();
  expect(row.queryByRole("button", { name: "Post" })).toBeNull();
  fireEvent.click(row.getByRole("button", { name: "Stop" }));
  expect(actions.stop).toHaveBeenCalledExactlyOnceWith(QUEUED_X);
  fireEvent.click(row.getByRole("button", { name: "Post now" }));
  expect(actions.postNow).toHaveBeenCalledExactlyOnceWith(QUEUED_X);
});

test("Edit on an autopilot post saves in place: it stays in Going out with its time", async () => {
  const { row, actions } = renderPost(QUEUED_X);
  fireEvent.click(row.getByRole("button", { name: "Edit" }));
  const box = row.getByRole("textbox", { name: "Edit post" });
  // While editing, the line still says when it goes.
  expect(row.getByText(/^Goes out .+ · in 6 h 30 m$/)).toBeTruthy();
  fireEvent.input(box, { target: { value: "Proof first. Promises after." } });
  fireEvent.click(row.getByRole("button", { name: "Save" }));
  expect(actions.edit).toHaveBeenCalledExactlyOnceWith(QUEUED_X, "Proof first. Promises after.");
  await waitFor(() => expect(row.queryByRole("textbox", { name: "Edit post" })).toBeNull());
  expect(row.getByRole("button", { name: "Stop" })).toBeTruthy();
});

test("an autopilot article in Going out edits on its page and publishes now", () => {
  const { row, onOpenPage, actions } = renderPost(QUEUED_ARTICLE);
  const names = row
    .getAllByRole("button")
    .filter((button) => button.closest(".feed-post-actions"))
    .map((button) => button.textContent);
  expect(names).toEqual(["Stop", "Edit page", "Publish now"]);
  fireEvent.click(row.getByRole("button", { name: "Edit page" }));
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith(QUEUED_ARTICLE.pageId);
  fireEvent.click(row.getByRole("button", { name: "Publish now" }));
  expect(actions.postNow).toHaveBeenCalledExactlyOnceWith(QUEUED_ARTICLE);
});

test("a live article says it ends with the AI line only while the owner keeps that on", () => {
  const { row } = renderPost(QUEUED_ARTICLE, { discloseAi: true });
  expect(row.getByText("Ends with “Drafted with AI.”")).toBeTruthy();
  const { row: post } = renderPost(QUEUED_X, { discloseAi: true });
  expect(post.queryByText(/Drafted with AI/)).toBeNull();
  const { row: off } = renderPost({ ...PROPOSED_ARTICLE, id: "item-off", title: "Off" });
  expect(off.queryByText(/Drafted with AI/)).toBeNull();
});

test("an autopilot post past its time reads Sending… and can still be stopped", () => {
  const { row } = renderPost(QUEUED_X, { now: new Date("2026-10-12T15:00:00.000Z") });
  expect(row.getByText("Sending…")).toBeTruthy();
  expect(row.getByRole("button", { name: "Stop" })).toBeTruthy();
});

test("an owner-approved post with a time is not autopilot's: no Stop", () => {
  const approved = { ...QUEUED_X, status: "proposed" as const, approvedAt: undefined };
  const { row } = renderPost(approved);
  expect(row.queryByRole("button", { name: "Stop" })).toBeNull();
});
